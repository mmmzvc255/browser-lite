'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const vm=require('node:vm'),path=require('node:path'),fs=require('node:fs'),os=require('node:os')
const {createRequire}=require('node:module')
const {webcrypto}=require('node:crypto')
const {base,harness,sandbox,source}=require('./harness.cjs')
const {build,gecko,origin}=require('../build-browsers.cjs')
const first='BrowserLite_olalfhbh_'+'1'.repeat(32),second=first.replace(/1/g,'2')
function routed(table){
  const env=sandbox({module:{},require:createRequire(path.join(base,'browser-lite/background.cjs')),
    list:()=>[...table.keys()],send:(data,name)=>table.get(name)(data)})
  vm.runInContext(source('browser-lite/background.cjs')+'\nmodule.exports=router(createClient,list,send)',env)
  return async (steps,requestId)=>(await env.module.exports({steps,requestId}))[0].text
}
async function fixture(label){
  const writes=[]
  const h=await harness(async({args:[line]})=>{
    if(line.startsWith('fill '))writes.push(line)
    return [{documentId:'doc',result:{text:line==='view'?'abcdef01-1 City':label}}]
  })
  h.writes=writes
  return h
}
test('same tab and title, independent windows, scopes, view IDs, deltas and receipts',async()=>{
  const a=await fixture('A'),b=await fixture('B')
  b.tab.windowId=8
  const table=new Map([[first,a.handle],[second,b.handle]])
  const run=routed(table)
  const [x,y]=JSON.parse(await run('bg connections'))
  assert.notEqual(x.profile,y.profile)
  const A='bg '+x.id+' ',B='bg '+y.id+' '
  await assert.rejects(run('bg 42\nactivate'),/Select a profile/)
  await assert.rejects(run('bg @ffffffff tabs'),/unavailable/)
  assert.match(await run(A+'tabs'),/^42 /)
  assert.match(await run(B+'tabs'),/^42 /)
  assert.equal(await run(A+'42\nr'),'A')
  assert.equal(await run(B+'42\nd'),'B')
  assert.equal(await run(A+'42\nd'),'=')
  assert.equal(await run(A+'42\nv'),'1 City')
  assert.equal(await run(B+'42\nv'),'2 City')
  await assert.rejects(run(B+'42\nf 1 x'),/Refresh view/)
  const submit=()=>run(A+'42\nf 1 x','once')
  await submit()
  await submit()
  assert.equal(a.writes.length,1)
  await assert.rejects(run(B+'42\nf 2 y','once'),/another connection/)
  assert.equal(JSON.parse(await run(B+'result once')).state,'unknown')
  assert.deepEqual(b.writes,[])
  await a.worker.configure({mode:'read',minutes:5,tabs:[{id:42,origin:'https://fixture.test'}]})
  await assert.rejects(run(A+'42\nr'),/Session changed/)
  await run('bg connections')
  await assert.rejects(run(A+'42\nactivate'),/Read-only/)
  assert.equal(JSON.parse(await run(B+'scope')).mode,'normal')
  b.chrome.tabs.update=async()=>{b.tab.active=true}
  assert.equal(JSON.parse(await run(B+'42\nactivate')).tab.window,8)
  assert.equal(await run('bg stop'),'OFF')
  assert.equal(await a.handle({steps:'bg status'}),'OFF')
  assert.equal(await b.handle({steps:'bg status'}),'OFF')
  await a.worker.configure({mode:'normal'})
})
test('disconnect cannot redirect outstanding calls or reuse IDs, partial stop is reported',async()=>{
  const a=await fixture('A'),b=await fixture('B')
  const table=new Map([[first,a.handle]])
  const run=routed(table)
  assert.equal(await run('bg 42\nv'),'1 City')
  table.delete(first)
  table.set(second,b.handle)
  await assert.rejects(run('bg 42\nr'),/Select a profile/)
  await assert.rejects(run('bg @11111111 42\nf 1 retry'),/unavailable/)
  await assert.rejects(run('bg @22222222 42\nf 1 retry'),/Refresh view/)
  table.set(first,async()=>{throw Error('lost')})
  await assert.rejects(run('bg stop'),/@11111111 unknown/)
  assert.equal(await b.handle({steps:'bg status'}),'OFF')
  assert.deepEqual(b.writes,[])
})
test('adapter refuses missing APIs before dispatch, opens options with the same scope',async()=>{
  const h=await fixture('A')
  let actions=0
  h.chrome.tabs.update=async()=>{actions++}
  h.chrome.runtime.openOptionsPage=async()=>{actions++}
  delete h.chrome.windows.update
  delete h.chrome.downloads
  delete h.chrome.runtime.reload
  const info=JSON.parse(await h.handle({steps:'bg caps'}))
  assert.equal(info.features.focus,0)
  assert.equal(info.features.downloads,0)
  assert.equal(info.features.panel,'options')
  for(const steps of ['bg 42\nactivate focus','bg group preview 42 43','bg files','bg update now'])
    await assert.rejects(h.handle({steps}),/unavailable|extension manager/)
  assert.equal(actions,0)
  await vm.runInContext('adapter.openPanel({windowId:3})',h.worker)
  assert.equal(actions,1)
})
test('Edge, Yandex and Firefox manifests and guarded Firefox frame injections',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'bl-pack-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const edge=build('Edge',dir),ya=build('Yandex',dir),ff=build('Firefox',dir)
  assert.equal(JSON.parse(source('bridge/host.example.json')).allowed_origins[0],origin)
  assert.equal(edge.key,ya.key)
  assert.equal(edge.side_panel.default_path,'panel.html')
  assert.ok(!ya.permissions.includes('sidePanel'))
  assert.equal(ff.browser_specific_settings.gecko.id,gecko)
  assert.ok(source('bridge/Bridge.cs').includes(gecko)&&source('build-windows.ps1').includes(gecko))
  assert.equal(ff.sidebar_action.default_panel,'panel.html')
  const h=await harness()
  const file=name=>fs.readFileSync(path.join(dir,'Firefox',name),'utf8')
  const doc=()=>sandbox({crypto:webcrypto,location:{href:h.tab.url,protocol:'https:',origin:'https://fixture.test'},
    document:{title:'Fixture',body:{innerText:'ready'}},self:{origin:'https://fixture.test'},window:{length:0}})
  let frame=doc()
  h.chrome.runtime.getManifest=()=>ff
  h.chrome.scripting.executeScript=async({target,func,args})=>{
    frame.params=args
    const result=vm.runInContext('('+func.toString()+')(...params)',frame)
    return [{frameId:target.frameIds?.[0]||0,result}]
  }
  const worker=sandbox({browser:h.chrome,navigator:{userAgent:'Firefox/150.0'}})
  for(const script of ff.background.scripts)vm.runInContext(file(script),worker,{filename:script})
  await vm.runInContext('initialized',worker)
  const inject=()=>vm.runInContext('webext.scripting.executeScript({target:{tabId:42,frameIds:[5]},func:inspectFrame})',worker)
  const [original]=await inject()
  assert.equal(original.result.url,h.tab.url)
  worker.token=original.documentId
  const repeat=()=>vm.runInContext('webext.scripting.executeScript({target:{tabId:42,documentIds:[token]},func:inspectFrame})',worker)
  assert.equal((await repeat())[0].documentId,original.documentId)
  frame=doc()
  await assert.rejects(repeat(),/Document changed/)
  assert.equal(await worker.handle({steps:'bg 42\nread'}),'ready')
  assert.equal(JSON.parse(await worker.handle({steps:'bg caps'})).features.localUpdate,0)
})

test('verification follows tested Windows versions, explicit browser and available APIs',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'bl-yandex-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  build('Yandex',dir)
  const code=fs.readFileSync(path.join(dir,'Yandex','adapter.js'),'utf8')
  const h=await harness()
  let opened=0
  h.chrome.sidePanel={open:()=>assert.fail('side panel requested without a permission')}
  h.chrome.runtime.openOptionsPage=async()=>{opened++}
  function load(userAgent,script=code,brand='Chromium'){
    const env=sandbox({chrome:h.chrome,navigator:{userAgent,userAgentData:{brands:[{brand}]}}})
    return vm.runInContext(script+'\nadapter',env)
  }
  const ua='Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/154.0.0.0 YaBrowser/26.11.0.0'
  const ya=load(ua)
  await ya.identify()
  assert.equal(ya.identity().browser,'Yandex')
  assert.equal(ya.identity().verification,'Базовые команды проверены')
  assert.equal(ya.panel,'options')
  await ya.openPanel({windowId:3})
  assert.equal(opened,1)
  assert.equal(ya.localUpdate,false)
  assert.throws(()=>ya.require('bg update now'),/extension manager/)
  assert.equal(load(ua.replace('26.11','26.12')).identity().verification,'Не проверено')
  assert.equal(load(ua.replace('Windows NT','Linux')).identity().verification,'Не проверено')
  await assert.rejects(load(ua.replace('YaBrowser','Edg')).identify(),/mismatch/)
  const common=source('Chrome/adapter.js')
  const chromium='Windows NT 10.0 Chrome/158.0.0.0'
  assert.equal(load(chromium,common).identity().verification,'Не проверено')
  assert.equal(load(chromium,common,'Google Chrome').identity().verification,'Базовые команды проверены')
  assert.equal(load('Windows NT 10.0 Firefox/153.0',common).identity().verification,'Базовые команды проверены')
  assert.equal(load(chromium+' Edg/159.0.0.0',common).identity().verification,'Базовые команды проверены')
})
