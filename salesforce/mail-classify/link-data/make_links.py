# threads.json → scripts/link_threads.apex (child → head). Head = the request in the thread (open, with a request date
# first), otherwise the earliest case. Reversible: every link is HTL_Link_Method__c = 'thread'.
import json, os

threads = json.load(open('threads.json', encoding='utf-8'))
# בקשה של 2021 ללפ"מ (שני עותקים של אותה בקשה) והמענים של 2022 על דו"חות לפ"מ: הנושאים קצרים מדי לזיהוי אוטומטי
MANUAL = [('00001252', ['00001147', '00006509', '00007713']),
          # אותו נושא גנרי מאותה רשות קטנה בהפרש של יום-יומיים
          ('00025267', ['00025269']), ('00028825', ['00028872'])]

plans = []  # (head number, [children], foi thread?)
for g in threads:
    reqs = [n for n in g if n['request']]
    reqs.sort(key=lambda n: (n['closed'], not n['req_d'], n['date']))
    head = reqs[0] if reqs else g[0]
    foi = any(n['cat'] == 'FOI' or n['request'] for n in g)
    plans.append((head['num'], [n['num'] for n in g if n['num'] != head['num']], foi))
manual_nums = {c for _, cs in MANUAL for c in cs}
plans = [(h, [c for c in cs if c not in manual_nums], f) for h, cs, f in plans]
plans = [p for p in plans if p[1] and p[0] not in manual_nums] + [(h, cs, True) for h, cs in MANUAL]

lines = ['// נוצר ע"י link-data/make_links.py: מקשר מענים ועדכונים לבקשה / לראש השרשור',
         "Id reqRt = HtlEmailRouter.requestRecordTypeId();",
         "Map<String, List<String>> links = new Map<String, List<String>>();",
         "Set<String> foiThreads = new Set<String>();"]
for h, cs, foi in plans:
    lines.append("links.put('%s', new List<String>{ %s });" % (h, ', '.join("'%s'" % c for c in cs)))
    if foi: lines.append("foiThreads.add('%s');" % h)
lines += [
    "Set<String> nums = new Set<String>(links.keySet());",
    "for (List<String> cs : links.values()) nums.addAll(cs);",
    "Map<String, Case> byNum = new Map<String, Case>();",
    "for (Case c : [SELECT Id, CaseNumber, RecordTypeId, ParentId, HTL_Mail_Category__c, Owner.Username FROM Case WHERE CaseNumber IN :nums]) byNum.put(c.CaseNumber, c);",
    "List<Case> ups = new List<Case>();",
    "for (String h : links.keySet()) {",
    "    Case head = byNum.get(h);",
    "    if (head == null || head.Owner.Username != 'zomer@octopus.org.il') { System.debug('LINK skip head ' + h); continue; }",
    "    Boolean foi = foiThreads.contains(h);",
    "    if (foi && head.HTL_Mail_Category__c != HtlMailClassifier.C_FOI) ups.add(new Case(Id = head.Id, HTL_Mail_Category__c = HtlMailClassifier.C_FOI, RecordTypeId = reqRt));",
    "    for (String n : links.get(h)) {",
    "        Case c = byNum.get(n);",
    "        if (c == null || c.ParentId != null || c.Owner.Username != 'zomer@octopus.org.il') { System.debug('LINK skip ' + n); continue; }",
    "        Case u = new Case(Id = c.Id, ParentId = head.Id, HTL_Link_Method__c = 'thread');",
    "        if (foi) { u.HTL_Mail_Category__c = HtlMailClassifier.C_FOI; u.RecordTypeId = reqRt; }",
    "        if (foi || c.RecordTypeId == reqRt) u.Status = HtlEmailRouter.S_LINKED;",
    "        ups.add(u);",
    "    }",
    "}",
    "Integer ok = 0;",
    "for (Database.SaveResult sr : Database.update(ups, false)) { if (sr.isSuccess()) ok++; else System.debug('LINK fail ' + sr.getId() + ' ' + sr.getErrors()); }",
    "System.debug('LINK done ' + ok + '/' + ups.size());",
]
os.makedirs('../scripts', exist_ok=True)
open('../scripts/link_threads.apex', 'w', encoding='utf-8', newline='\n').write('\n'.join(lines) + '\n')
for h, cs, f in plans: print(h, '<-', cs, 'FOI' if f else '')
