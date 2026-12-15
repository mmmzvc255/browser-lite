'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const {harness}=require('./harness.cjs')
const cmd='bg 42\nactivate'
test('activation requires one valid command and explicit feature support',async()=>{
  const h=await harness()
  const sent=[]
  const run=h.client(async req=>{
    sent.push(req.steps)
    return JSON.stringify({protocol:2,session:'old',bg:'find',status:'ON',features:{}})
  })
  for(const s of [cmd+' now',cmd+'\nr',cmd+' focus\nc 3','bg 42\nframe 1\nactivate','bg 42\nscroll 1\nactivate'])
    await assert.rejects(run(s),/activate|Unsupported step/)
  assert.deepEqual(sent,[])
  await assert.rejects(run(cmd),/2.1/)
  assert.deepEqual(sent,['bg caps'])
})
test('unavailable tab, revoked focus request and changed target never report success',async()=>{
  const h=await harness(),run=h.client()
  let writes=0,raised=0
  h.chrome.windows={get:async()=>({type:'normal',focused:false}),update:async()=>{raised++}}
  h.chrome.tabs.update=async()=>{writes++;h.tab.url='https://changed.test/';h.tab.active=true}
  h.tab.pendingUrl='https://loading.test'
  assert.equal(JSON.parse(await run(cmd)).state,'rejected')
  delete h.tab.pendingUrl
  assert.equal(writes,0)
  assert.equal(JSON.parse(await run(cmd+' focus')).state,'unknown')
  assert.equal(raised,0)
  assert.equal(writes,1)
  assert.equal(JSON.parse(await run(cmd+' focus')).state,'unknown')
  assert.equal(raised,1)
})
test('stop between selection and focus blocks window update',async()=>{
  const h=await harness(),run=h.client()
  let focused=false
  h.chrome.windows={get:async()=>({type:'normal',focused:false}),update:async()=>{focused=true}}
  h.chrome.tabs.update=async()=>{h.tab.active=true;await h.handle({steps:'bg stop'})}
  await assert.rejects(run(cmd+' focus'),/OFF/)
  assert.equal(focused,false)
})
