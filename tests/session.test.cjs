'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const {harness,pause}=require('./harness.cjs')
const sample=(id,state='complete',extra={})=>({id,state,bytesReceived:10,exists:true,filename:'C:\\Downloads\\file-'+id+'.csv',...extra})
test('new worker restores only tracked IDs, reconciles and clears the session at OFF',async()=>{
  const storage={}
  const first=await harness(null,storage)
  const check=()=>{}
  first.chrome.downloads.search=async({id})=>[sample(id)]
  for(let id=1;id<=5;id++)await first.worker.track(id,check)
  await pause(1)
  assert.deepEqual(storage.browserLiteDownloads,Array.from({length:5},(_,i)=>[i+1,'saved']))
  const restored=await harness(null,storage)
  const query=restored.client()
  const records=[sample(1,'in_progress'),sample(2,'interrupted',{error:'NETWORK_TIMEOUT'}),
    sample(3,'complete',{exists:false}),sample(4),sample(99)]
  const inspected=new Set()
  restored.chrome.downloads.search=async({id})=>{inspected.add(id);return records.filter(x=>x.id===id)}
  const out=JSON.parse(await query('bg files'))
  assert.deepEqual(out.files.map(x=>x.state),['unknown','saved','missing','interrupted','pending'])
  assert.deepEqual([...inspected],[5,4,3,2,1])
  assert.equal(JSON.parse(await query('bg files pending')).files[0].id,1)
  assert.equal(JSON.parse(await query('bg files',undefined,{offset:1,limit:2})).nextOffset,3)
  assert.equal(await query('bg file 3'),'Missing 3')
  await assert.rejects(query('bg file 2'),/NETWORK_TIMEOUT/)
  await assert.rejects(query('bg file 99'),/Unknown download/)
  assert.equal(JSON.stringify(storage).includes('Downloads\\'),false)
  await query('bg stop')
  assert.deepEqual(storage.browserLiteDownloads,[])
  await restored.icon()
  assert.equal(JSON.parse(await query('bg files')).total,0)
})
test('ambiguous onCreated does not claim either candidate',async()=>{
  let notify,removed=false,clicks=0
  const storage={}
  const h=await harness(async({args})=>{
    if(args[0]==='view')return [{documentId:'D',result:{text:'deadbeef-1 button Save file'}}]
    clicks++
    for(const id of [7,8])notify({id,referrer:h.tab.url})
    return [{documentId:'D',result:{triggered:true}}]
  },storage)
  h.chrome.downloads.onCreated={addListener(fn){notify=fn},removeListener(fn){removed=fn===notify}}
  const run=h.client()
  await run('bg 42\nv')
  const result=JSON.parse(await run('bg 42\ndl 1','ambiguous'))
  assert.equal(result.state,'unknown')
  assert.match(result.reason,/2 matching/)
  assert.equal(JSON.parse(await run('bg files')).total,0)
  assert.equal(removed,true)
  await run('bg 42\ndl 1','ambiguous')
  assert.equal(clicks,1)
})
test('feature negotiation blocks every 1.9-only command on previous worker',async()=>{
  let sends=0
  const {client}=await harness()
  const run=client(async req=>{
    if(req.steps==='bg caps')return JSON.stringify({session:'a',extension:'1.8.0',protocol:2,status:'ON'})
    if(req.steps==='bg 42\nview')return 'deadbeef-1 checkbox'
    sends++
    throw Error('Must never dispatch')
  })
  await run('bg 42\nv')
  for(const steps of ['bg 42\nframe 7\nv','bg files','bg compare 42 57 -- price','bg 42\ncheck 1 on','bg 42\nextract links','bg 42\nframes']){
    await assert.rejects(run(steps),/1.9/)
  }
  assert.equal(sends,0)
})
test('OFF between compare requests prevents further inspection',async()=>{
  const {client,handle}=await harness()
  const ids=[]
  const run=client(async req=>{
    if(req.steps.includes('extract match')){
      ids.push(req.steps.split('\n')[0])
      if(ids.length===1)return '{"status":"matched"}'
      throw Object.assign(Error('OFF'),{remote:true})
    }
    return handle(req)
  })
  await assert.rejects(run('bg compare 2 3 4 -- price'),/Stopped|OFF/)
  assert.deepEqual(ids,['bg 2','bg 3'])
})
test('2.3 reads never dispatch to an older extension',async()=>{
  const {client}=await harness()
  const run=client(async req=>{
    assert.equal(req.steps,'bg caps')
    return JSON.stringify({session:'a',protocol:2,status:'ON',features:{data:1}})
  })
  for(const steps of ['bg 42\ndelta','bg brief 42\nextract table 1 cols=Price','bg compare 42 57 --fields Price|Stock']){
    await assert.rejects(run(steps),/Requires Browser Lite 2\.3/)
  }
})
test('line edits reconstruct repeated rows including insertion and deletion at both ends',async()=>{
  const {worker}=await harness()
  const blocks=[[],[''],['a'],['a','b'],['b','a','a'],['a','','b','a'],['x','y','x','z']]
  for(const before of blocks)for(const after of blocks){
    const rebuilt=before.slice()
    for(const edit of worker.lineEdits(before,after))rebuilt.splice(...edit)
    assert.deepEqual(rebuilt,after)
  }
  assert.equal(worker.lineEdits(Array(501).fill('x'),Array(501).fill('y')),null)
})
