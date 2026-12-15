'use strict'
// Only IDs returned by our own downloads or uniquely matched to a requested click.
const jobs=new Map()
const jobKey='browserLiteDownloads'
let writes=Promise.resolve()
function persistJobs(){
  const snapshot=[...jobs]
  const write=writes.then(()=>webext.storage.session.set({[jobKey]:snapshot}))
  writes=write.catch(()=>{})
  return write
}
async function loadJobs(on){
  jobs.clear()
  if(!on) return persistJobs()
  const records=(await webext.storage.session.get(jobKey))?.[jobKey]
  if(Array.isArray(records)){
    for(const [id,state] of records.slice(-100)){
      if(Number.isSafeInteger(id)&&id>=0&&['pending','saved','interrupted','missing','unknown'].includes(state))
        jobs.set(id,state)
    }
  }
}
function changed(id,state){
  if(!enabled||!jobs.has(id)||jobs.get(id)===state)return
  jobs.set(id,state)
  void persistJobs().catch(()=>{})
}
webext.downloads?.onChanged?.addListener(change=>{
  const state=change.state?.current
  if(change.exists?.current===false&&jobs.get(change.id)==='saved')changed(change.id,'missing')
  else if(state)changed(change.id,state==='interrupted'?'interrupted':state==='in_progress'?'pending':'unknown')
})
webext.downloads?.onErased?.addListener(id=>changed(id,'unknown'))
async function inspectDownload(id,check){
  check()
  if(!jobs.has(id))throw Error('Unknown download')
  const [item]=await webext.downloads.search({id}).catch(()=>[])
  check()
  let state='unknown'
  if(item&&!item.incognito && item.id===id){
    if(item.state==='complete')state=item.exists===false?'missing':item.exists===true?'saved':'unknown'
    if(item.state==='interrupted')state='interrupted'
    if(item.state==='in_progress')state='pending'
  }
  changed(id,state)
  if(state==='unknown')return {id,state}
  return {id,state,bytes:item.bytesReceived,total:item.totalBytes>=0?item.totalBytes:undefined,
    reason:state==='interrupted'?item.error||'interrupted':undefined,
    file:state==='saved'?item.filename:undefined}
}
async function fileList(filter,offset,limit,check){
  const files=[]
  const ids=[...jobs.keys()].reverse()
  for(let i=0;i<ids.length;i+=10){
    check()
    const rows=await Promise.all(ids.slice(i,i+10).map(id=>inspectDownload(id,check)))
    check()
    for(const {file,...row} of rows){
      if(filter&&filter!=='all'&&row.state!==filter)continue
      if(file)row.name=file.split(/[/\\]/).at(-1).slice(0,160)
      files.push(row)
    }
  }
  const end=offset+Math.min(limit||10,25)
  return JSON.stringify({files:files.slice(offset,end),total:files.length,nextOffset:end<files.length?end:null})
}
async function report(id,check,wait=0){
  const until=Date.now()+wait
  for(;;){
    const row=await inspectDownload(id,check)
    switch(row.state){
      case 'saved':return 'Saved '+id+' '+row.file+' ('+row.bytes+' B)'
      case 'missing':return 'Missing '+id
      case 'interrupted':throw Error('Download '+id+': '+row.reason)
      case 'unknown':return 'Unknown download '+id
    }
    if(Date.now()>=until)return 'Pending '+id+' '+row.bytes+' B'
    await sleep(150)
  }
}
async function track(id,check){
  check()
  jobs.set(id,'pending')
  if(jobs.size>100)jobs.delete(jobs.keys().next().value)
  await persistJobs()
  check()
  return report(id,check,2000)
}
