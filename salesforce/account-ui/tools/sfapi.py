# Minimal REST helper over `sf api request rest` (alias htl); the CLI hides the raw token.
import json, subprocess, urllib.parse
V = 'v62.0'

def get(path):
    r = subprocess.run(['sf', 'api', 'request', 'rest', path, '-o', 'htl'], capture_output=True, text=True, encoding='utf-8', shell=True)
    return json.loads(r.stdout)

def query(soql, tooling=False):
    p = f'/services/data/{V}/{"tooling/" if tooling else ""}query?q=' + urllib.parse.quote(soql)
    out = []
    while p:
        d = get(p)
        if isinstance(d, list): raise RuntimeError(d)
        out += d['records']; p = d.get('nextRecordsUrl')
    return out

def describe(obj):
    return get(f'/services/data/{V}/sobjects/{obj}/describe')
