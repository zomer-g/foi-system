# Run a UI-API GraphQL query (file arg) with variables (json arg) via sf api request rest.
import sys, json, subprocess, tempfile, os
sys.stdout.reconfigure(encoding='utf-8')
q = open(sys.argv[1], encoding='utf-8').read()
body = json.dumps({'query': q, 'variables': json.loads(sys.argv[2]) if len(sys.argv) > 2 else {}}, ensure_ascii=False)
fd, p = tempfile.mkstemp(suffix='.json'); os.write(fd, body.encode('utf-8')); os.close(fd)
r = subprocess.run(['sf', 'api', 'request', 'rest', '/services/data/v62.0/graphql', '--method', 'POST', '--body', '@' + p, '-o', 'htl'], capture_output=True, text=True, encoding='utf-8', shell=True)
print(r.stdout[:6000] or r.stderr[:3000])
