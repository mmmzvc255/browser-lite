"""Compare synthetic MCP requests and responses with a local 2.5.0 checkout."""
import json, pathlib, statistics, subprocess, sys
import tiktoken
root = pathlib.Path(__file__).resolve().parents[1]
enc = tiktoken.get_encoding('o200k_base')
def count(text):
    return len(enc.encode_ordinary(text))
versions = {}
for path in [pathlib.Path(sys.argv[1]).resolve(),root]:
    plugin = path / 'browser-lite'
    version = json.loads((plugin/'plugin.json').read_text(encoding='utf-8'))['version']
    rpc = b'{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n'
    response = subprocess.check_output(['node',plugin/'server.cjs'],input=rpc,timeout=10)
    tool = json.loads(response)['result']['tools'][0]
    static = count((plugin/'skills/browser-lite/SKILL.md').read_text(encoding='utf-8')) + count(json.dumps(tool,ensure_ascii=False,separators=(',',':')))
    versions[version] = {'profile':static,'tasks':[]}
assert set(versions)=={'2.5.0','2.6.0'}
process = subprocess.Popen(['node',root/'tests/scenarios.cjs',*sys.argv[1:]],stdout=subprocess.PIPE,encoding='utf-8')
for line in process.stdout:
    sample = json.loads(line)
    entry = versions[sample['version']]
    sample.pop('version')
    sample['calls'] = len(sample['in'])
    for key in ['in','out']:
        sample[key] = sum(map(count,sample[key]))
    sample['total'] = entry['profile'] + sample['in'] + sample['out']
    entry['tasks'].append(sample)
if process.wait():
    raise RuntimeError('Scenario failed')
for entry in versions.values():
    rows=entry['tasks']
    assert len(rows)==30 and len({(r['round'],r['id']) for r in rows})==30
    totals=sorted(row['total'] for row in rows)
    entry['median']=statistics.median(totals)
    entry['p95']=totals[28]
    entry['median_ms']=statistics.median(row['ms'] for row in rows)
    for k in ('calls','in','out','total'):
        entry[k]=sum(row[k] for row in rows)
print(json.dumps(versions,indent=2))
