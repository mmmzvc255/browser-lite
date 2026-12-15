"""Run with Python, tiktoken and Node.js. Optionally supply the previous release root."""
import pathlib, subprocess, sys, json, tiktoken
root = pathlib.Path(__file__).resolve().parents[1]
enc = tiktoken.get_encoding('o200k_base')
def count(text):
    return len(enc.encode_ordinary(text))
def profile(folder):
    base = folder / 'browser-lite'
    rpc = b'{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n'
    response = subprocess.check_output(['node', base/'server.cjs'], input=rpc, timeout=10)
    tool = json.loads(response)['result']['tools'][0]
    skill = count((base/'skills/browser-lite/SKILL.md').read_text(encoding='utf-8'))
    schema = count(json.dumps(tool,ensure_ascii=False,separators=(',',':')))
    print('skill, tool, total', skill, schema, skill+schema)
if len(sys.argv)>1:
    profile(pathlib.Path(sys.argv[1]).resolve())
profile(root)
data = json.loads(subprocess.check_output(['node',root/'tests/token-paths.cjs']))
print({k:count(v) for k,v in data.items()})
print('2 reads vs read+diff',2*count(data['read']),count(data['read'])+count(data['diff']))

