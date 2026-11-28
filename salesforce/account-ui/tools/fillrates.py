# Fill rates of Account / Contact fields on real authorities (excludes "The Octopus RA" placeholders).
import sys
sys.stdout.reconfigure(encoding='utf-8')
from sfapi import query, describe

def run(obj, where):
    d = describe(obj)
    fields = [f for f in d['fields'] if f['type'] not in ('address', 'location', 'base64') and f['name'] != 'Id']
    total = query(f'SELECT COUNT(Id) n FROM {obj} WHERE {where}')[0]['n']
    res = {}
    countable = [f for f in fields if f['groupable'] or f['type'] in ('double', 'currency', 'percent', 'date', 'datetime', 'int', 'reference', 'string', 'email', 'phone', 'url', 'picklist', 'id')]
    countable = [f for f in countable if f['type'] != 'boolean' and f['aggregatable']]
    for i in range(0, len(countable), 40):
        chunk = countable[i:i+40]
        sel = ', '.join(f"COUNT({f['name']}) c{j}" for j, f in enumerate(chunk))
        r = query(f'SELECT {sel} FROM {obj} WHERE {where}')[0]
        for j, f in enumerate(chunk): res[f['name']] = r[f'c{j}']
    for f in fields:
        if f['name'] in res: continue
        if f['type'] == 'boolean' and f['filterable']:
            res[f['name']] = query(f"SELECT COUNT(Id) n FROM {obj} WHERE {where} AND {f['name']} = true")[0]['n']
        elif f['filterable']:
            res[f['name']] = query(f"SELECT COUNT(Id) n FROM {obj} WHERE {where} AND {f['name']} != null")[0]['n']
        elif f['type'] == 'boolean': res[f['name']] = 0
        else:  # long text: sample
            recs = query(f"SELECT {f['name']} FROM {obj} WHERE {where}")
            res[f['name']] = sum(1 for x in recs if x[f['name']])
    print(f'\n## {obj}  ({total} records, WHERE {where})')
    for f in sorted(fields, key=lambda f: -res[f['name']]):
        n = res[f['name']]
        print(f"{100*n/total:5.1f}% {n:>6}  {f['name']:35} {f['label']:38} {f['type']:10} {'custom' if f['custom'] else ''}")

run('Account', "Name != 'The Octopus RA'")
run('Contact', "Account.Name != 'The Octopus RA'")
