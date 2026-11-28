# Groups octopus FOI cases (requests, replies, updates) into threads. Read-only: reads the JSON dumps, writes threads.json.
import json, re, collections, io, sys

em = json.load(open('em_all.json', encoding='utf-8'))['result']['records']
cases = {c['Id']: c for c in json.load(open('cases.json', encoding='utf-8'))['result']['records']}
comm = {}
for c in json.load(open('comm.json', encoding='utf-8'))['result']['records']:
    comm[c['Email'].lower()] = (c['Account'] or {}).get('Name')

OURS = re.compile(r'octopus\.org\.il|zomerg@gmail\.com|htl\.org\.il|man-barak')
FOI_WORDS = re.compile(r'חופש ה?מידע|בקשת מידע|בקשה לקבלת מידע|לקבלת מידע|ארכה|אורכה|הארכ')
GOV = re.compile(r'\.(gov|muni)\.il$|@court\.gov\.il$')
STOP = set('חוק חופש המידע מידע בקשה בקשת לפי סימוכין בעניין לבקשת לבקשתך מענה החלטה ארכת הארכת אורכה ראשונה נוספת ממונה מנכל עמותת התמנון פניה פנייה פנייתך בנושא לקבלת תשובה תשובתנו אישור קבלת השלמת חלק מספר מספרנו הנדון מכוח מכח תיק גיא זומר לפנייתך מיום fwd re fw השב הועבר'.split())


def domain(a):
    m = re.search(r'@([a-z0-9.-]+)', (a or '').lower())
    return m.group(1).removeprefix('mail.') if m else None


def org(d):
    # tehila/govx are shared gateways; keep the leftmost meaningful label otherwise
    if not d: return None
    parts = d.split('.')
    if d.endswith('gov.il') and len(parts) >= 3: return parts[-3]
    if d.endswith('muni.il') and len(parts) >= 3: return parts[-3]
    return '.'.join(parts[-2:])


def stem(w):
    if len(w) > 4: w = re.sub(r'^(וה|שה|מה|לה|בה|ה|ו|ב|ל|מ|ש)', '', w)
    if len(w) > 4: w = re.sub(r'(יות|ים|ות|ית)$', '', w)
    return w


def tokens(s):
    s = re.sub(r'(?i)^((re|fw|fwd|השב|הועבר)\s*:\s*)+', '', s or '')
    s = re.sub('(?<=[֐-׿])["״\'׳](?=[֐-׿])', '', s)  # דו"חות → דוחות
    s = re.sub('[^֐-׿a-zA-Z0-9 ]', ' ', s)
    out = set()
    for w in s.split():
        t = w.lower()
        if re.fullmatch(r'20[12]\d', t): out.add(t)
        elif len(t) > 2 and t not in STOP and not t.isdigit(): out.add(stem(t))
    return out


REF_PATTERNS = [r'סימוכין\s*:?\s*([0-9]{4}-[0-9]{2}-[0-9]{3,6})', r'שמספרה\s*:?\s*([0-9][0-9-]{4,})',
                r'מספר פני(?:י)?ה\s*:?\s*([0-9-]{4,})', r'מספרנו\s*[-:]?\s*([0-9]{3,})', r'(?:בקשה|תיק)\s+(?:מס\'?\s*)?([0-9]{1,4}-[0-9]{2})\b',
                r'סימוכין\s*:?\s*([0-9]{5,})', r'\b([0-9]{4}-[0-9]{2}-[0-9]{3,6})\b', r'\b([0-9]{2,4}-2[0-9])\s+תשובתנו',
                r'-\s*([0-9]{1,4}-2[0-9])\s*$']


def refs(s):
    out = set()
    for p in REF_PATTERNS:
        for m in re.finditer(p, s or ''): out.add(m.group(1))
    return out


def msgrefs(h):
    out = set()
    for m in re.finditer(r'(?im)^(?:In-Reply-To|References):((?:.*)(?:\r?\n[ \t].*)*)', h or ''):
        out.update(re.findall(r'<[^>\s]+>', m.group(1)))
    return out


by_case = collections.defaultdict(list)
for e in em: by_case[e['ParentId']].append(e)

nodes = {}
mid_owner = {}
for cid, ms in by_case.items():
    c = cases.get(cid)
    if not c or c['ParentId']: continue
    ms.sort(key=lambda e: e['MessageDate'] or '')
    f = ms[0]
    frm = (f['FromAddress'] or '').lower()
    outgoing = (not f['Incoming']) or bool(OURS.search(frm))
    auth_addrs = []
    for e in ms:
        a = (e['FromAddress'] or '').lower()
        if e['Incoming'] and not OURS.search(a): auth_addrs.append(a)
        else:
            auth_addrs += [x.lower() for x in re.findall(r'[\w.+-]+@[\w.-]+', (e['ToAddress'] or '') + ';' + (e['CcAddress'] or '')) if not OURS.search(x.lower())]
    orgs = {org(domain(a)) for a in auth_addrs} - {None, 'gmail.com'}
    text = ' '.join((e['Subject'] or '') + ' ' + (e['TextBody'] or '')[:3000] for e in ms[:2])
    subj = c['Subject'] or f['Subject'] or ''
    is_gov = any(GOV.search(a) or a in comm for a in auth_addrs)
    foiish = bool(FOI_WORDS.search(subj)) or any(a in comm for a in auth_addrs) or (is_gov and bool(FOI_WORDS.search(text[:1500])))
    req_words = bool(re.search(r'חופש ה?מידע|בקשת מידע|בקשה לקבלת מידע|בקשת ', subj))
    request_like = outgoing and req_words and not re.match(r'(?i)\s*(re|השב)\s*:', subj)
    n = dict(id=cid, num=c['CaseNumber'], subj=subj, date=(f['MessageDate'] or c['CreatedDate'])[:10], cat=c['HTL_Mail_Category__c'],
             req_d=c['Request_d__c'], closed=c['IsClosed'], orgs=sorted(orgs), gov=is_gov, foi=foiish, request=(bool(c['Request_d__c']) and req_words) or request_like,
             outgoing=outgoing, refs=sorted(refs(subj) | refs(text[:1500])), words=sorted(tokens(subj)),
             body_words=sorted(tokens(text[:3000])), inreply=sorted(set().union(*[msgrefs(e['Headers']) for e in ms])),
             frm=frm, n_msgs=len(ms))
    nodes[cid] = n
    for e in ms:
        if e['MessageIdentifier']: mid_owner[e['MessageIdentifier']] = cid

foi_nodes = {k: v for k, v in nodes.items() if (v['foi'] or v['request']) and (v['gov'] or v['request'])}

# union-find
par = {k: k for k in foi_nodes}
def find(x):
    while par[x] != x:
        par[x] = par[par[x]]; x = par[x]
    return x
edges = []
def union(a, b, why):
    ra, rb = find(a), find(b)
    if ra != rb: par[ra] = rb
    edges.append((a, b, why))

ids = sorted(foi_nodes, key=lambda k: foi_nodes[k]['date'])
for k in ids:
    for m in foi_nodes[k]['inreply']:
        o = mid_owner.get(m)
        if o and o != k and o in foi_nodes: union(k, o, 'header')
by_ref = collections.defaultdict(list)
for k in ids:
    for r in foi_nodes[k]['refs']:
        for o in foi_nodes[k]['orgs'] or ['?']: by_ref[(o, r)].append(k)
for (o, r), ks in by_ref.items():
    for k in ks[1:]: union(ks[0], k, 'ref ' + r)
from datetime import date
org_count = collections.Counter(o for v in foi_nodes.values() for o in v['orgs'])
def small_org(A, B):
    shared = set(A['orgs']) & set(B['orgs'])
    return any(org_count[o] <= 4 for o in shared)
def d(s): return date.fromisoformat(s)
for i, a in enumerate(ids):
    A = foi_nodes[a]
    for b in ids[i + 1:]:
        B = foi_nodes[b]
        if (d(B['date']) - d(A['date'])).days > 400: break
        if not set(A['orgs']) & set(B['orgs']): continue
        wa, wb = set(A['words']), set(B['words'])
        if len(wa) < 2 or len(wb) < 2: continue
        hit = len(wa & wb) / min(len(wa), len(wb))
        ra, rb = set(A['refs']), set(B['refs'])
        if ra and rb and not ra & rb: continue  # מספרי סימוכין שונים = בקשות שונות
        if hit >= 0.6 and len(wa & wb) >= 2: union(a, b, 'subject %.2f' % hit)
        elif A['foi'] and B['foi'] and wa & wb and small_org(A, B) and (d(B['date']) - d(A['date'])).days <= 120:
            union(a, b, 'small-org ' + ','.join(sorted(wa & wb)))
        elif A['foi'] and B['foi']:
            # generic reply subject; request's words in the reply body
            small, big = (A, B) if len(wa) <= len(wb) else (B, A)
            sw = set(foi_nodes[small['id']]['words'])
            bw = set(big['body_words'])
            if len(sw) >= 4 and len(sw & bw) / len(sw) >= 0.75 and wa & wb: union(a, b, 'body')

groups = collections.defaultdict(list)
for k in foi_nodes: groups[find(k)].append(k)
threads = [sorted(g, key=lambda k: foi_nodes[k]['date']) for g in groups.values() if len(g) > 1]
threads.sort(key=lambda g: foi_nodes[g[0]]['date'])
why = collections.defaultdict(list)
for a, b, w in edges: why[a].append(w); why[b].append(w)
out = []
for g in threads:
    out.append([dict(foi_nodes[k], why=sorted(set(why[k]))) for k in g])
json.dump(out, open('threads.json', 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
print('foi nodes', len(foi_nodes), 'threads', len(threads), 'cases in threads', sum(len(g) for g in threads))
for g in out:
    print('---')
    for n in g:
        print(' ', n['date'], n['num'], str(n['cat'])[:7].ljust(7), ('REQ ' if n['request'] else '    ') + ('C' if n['closed'] else 'O'), ','.join(n['orgs'])[:18].ljust(18), '|', n['subj'][:75], '||', ';'.join(n['why'])[:40])
