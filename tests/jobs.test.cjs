'use strict'
const test=require('node:test')
const vm=require('node:vm')
const assert=require('node:assert/strict')
const {harness,pause,sandbox,source,base}=require('./harness.cjs')
const {createRequire}=require('node:module')
const path=require('node:path')
const {Readable}=require('node:stream')
async function fixture(){
  const data={count:0,match:false,doc:'doc1'}
  const h=await harness(async({func,args,target})=>{
    if(target.documentIds && !target.documentIds.includes(data.doc)) throw Error('Wrong document')
    const result=func.name==='checkCondition'?{match:data.match}:
      args[0]==='view'?{text:'deadbeef-1 button Save'}:
      args[0]==='read'?{text:'report'}:(data.count++,{})
    return [{documentId:data.doc,result}]
  })
  return {...h,data,call:h.client()}
}
test('14, 15, 14+read pass; invalid step 16 and malformed condition send nothing',async()=>{
  const {call,data}=await fixture()
  for(const n of [14,15]){
    data.count=0
    assert.equal(await call('bg 42\n'+'scroll 5\n'.repeat(n)),'ok')
    assert.equal(data.count,n)
  }
  data.count=0
  assert.equal(await call('bg 42\n'+'scroll 5\n'.repeat(14)+'r'),'report')
  assert.equal(data.count,14)
  data.count=0
  await assert.rejects(call('bg 42\n'+'scroll 5\n'.repeat(16)),/15/)
  await assert.rejects(call('bg 42\nscroll 1\nscroll nope'),/Invalid step/)
  await assert.rejects(call('bg 42\nscroll 1\nexpect text 50001 X'),/30000/)
  await assert.rejects(call('bg 42\nscroll 1\nbad'),/Unsupported/)
  assert.equal(data.count,0)
})
test('new and old peers, offline, OFF, old-ID invalidation, filtered diff',async()=>{
  const {call,client,icon}=await fixture()
  assert.equal(JSON.parse(await call('bg caps')).protocol,2)
  assert.equal(await call('bg 42\nr'),'report')
  assert.equal(await call('bg 42\nd'),'=')
  assert.match(await call('bg 42\nv'),/^1 /)
  assert.equal(await call('bg stop'),'OFF')
  const c=JSON.parse(await call('bg caps'))
  assert.equal(c.status,'OFF')
  assert.ok(!c.session && !JSON.stringify(c).includes('fixture'))
  await assert.rejects(call('bg 42\nr'),/OFF/)
  await icon()
  await assert.rejects(call('bg 42\nc 1'),/Refresh view/)
  let writes=0
  const old=client(async({steps})=>{
    if(steps==='bg caps') throw Error('Use bg tabs or bg ID and up to 15 steps')
    assert.equal(steps.split('\n').at(-1),'quiet')
    writes++
    return 'ok'
  })
  assert.equal(JSON.parse(await old('bg caps')).maxActions,14)
  await old('bg 42\n'+'scroll 1\n'.repeat(14))
  await assert.rejects(old('bg 42\n'+'scroll 1\n'.repeat(15)),/Reload/)
  await assert.rejects(old('bg 42\nscroll 1\nwait text 100 X'),/Reload/)
  assert.equal(writes,1)
  const offline=client(async()=>{throw Error('offline')})
  assert.equal(JSON.parse(await offline('bg caps')).bridge,'unavailable')
})
test('100 lost acknowledgements. Duplicate operation IDs never click twice',async()=>{
  const {handle,client,data}=await fixture()
  const run=client(async req=>{
    const value=await handle(req)
    if(req.protocol) throw Error('Connection lost')
    return value
  })
  await run('bg 42\nv')
  for(let n=0;n<100;n++){
    const id='failure-'+n
    await assert.rejects(run('bg 42\nc 1',id),/unknown/)
    await pause(1)
    assert.equal(JSON.parse(await run('bg 42\nc 1',id)).state,'dispatched')
    assert.equal(data.count,n+1)
    await assert.rejects(run('bg 42\nscroll 5',id),/different batch/)
  }
})
test('same id from another MCP process does not replay a write',async()=>{
  const {call,client,data}=await fixture()
  const second=client()
  await call('bg 42\nscroll 2','shared')
  await second('bg 42\nscroll 2','shared')
  assert.equal(data.count,1)
})
test('wait timeout, preexisting text, replacement document and navigation',async()=>{
  const {call,data}=await fixture()
  assert.equal(JSON.parse(await call('bg 42\nwait text 50 ready')).state,'timeout')
  data.match=true
  assert.equal(JSON.parse(await call('bg 42\nscroll 5\nexpect text 300 ready')).state,'rejected')
  assert.equal(data.count,0)
  data.match=false
  setTimeout(()=>{data.doc='doc2';data.match=true},30)
  const changed=JSON.parse(await call('bg 42\nwait text 500 ready'))
  assert.notEqual(changed.state,'matched')
  setTimeout(()=>{data.doc='doc3'},30)
  assert.equal(JSON.parse(await call('bg 42\nwait navigation 700')).state,'matched')
})
test('stop between two writes and reject IDs from previous session',async()=>{
  const {call,handle,icon,chrome,data}=await fixture()
  const real=chrome.scripting.executeScript
  chrome.scripting.executeScript=async req=>{
    const value=await real(req)
    if(data.count===1)await handle({steps:'bg stop'})
    return value
  }
  await call('bg 42\nv')
  await assert.rejects(call('bg 42\nc 1\nc 1'),/OFF/)
  assert.equal(data.count,1)
  await icon()
  chrome.scripting.executeScript=real
  await assert.rejects(call('bg 42\nc 1'),/Refresh view/)
  assert.equal(data.count,1)
})
test('JSON-RPC stop bypasses running wait and cancels queued writes',async()=>{
  const {call,handle,data}=await fixture()
  const input=new Readable({read(){}})
  const output=new Map()
  const req=createRequire(path.join(base,'browser-lite/server.cjs'))
  const env=sandbox({process:{stdin:input,execPath:process.execPath},console:{error:console.error,log:s=>{const r=JSON.parse(s);output.set(r.id,r.result)}},
    require:name=>name==='./background.cjs'?async opts=>[{type:'text',text:await call(opts.steps,opts.requestId)}]:req(name)})
  const running=vm.runInContext(source('browser-lite/server.cjs'),env)
  const send=(id,steps)=>input.push(JSON.stringify({id,method:'tools/call',params:{name:'browser',arguments:{steps}}})+'\n')
  send(1,'bg 42\nwait text 30000 never')
  send(2,'bg 42\nscroll 1')
  await pause(30)
  send(3,'bg stop')
  input.push(null)
  await running
  assert.equal(output.get(3).content[0].text,'OFF')
  assert.equal(output.get(1).isError,true)
  assert.equal(output.get(2).isError,true)
  assert.equal(data.count,0)
  assert.equal(await handle({steps:'bg status'}),'OFF')
})
