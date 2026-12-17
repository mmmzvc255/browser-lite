'use strict'
// A task lives only in the current worker session. Keep receipts, never page snapshots.
// A single short-lived output is delivered to the requesting MCP client once.
const receipts = new Map()
const validRequest = /^[a-zA-Z0-9_-]{1,64}$/
function capabilities(){
  return JSON.stringify({protocol:2,...adapter.identity(),extension:webext.runtime.getManifest().version,
    session:generation,status:enabled?'ON':'OFF',maxSteps:15,
    bg:adapter.commands('batch retry report related return search scope flows flow status stop caps update tabs file files result find duplicates open group undo compare | view read ref click fill select check scroll download quiet wait expect mute pin activate search show delta reload back forward frames frame extract'),
    features:{figures:Number(adapter.identity().browser==='Chrome'),connections:1,panel:adapter.panel,groups:Number(!!webext.tabs.group),focus:Number(!!webext.windows?.update),worksets:1,batch:1,csv:1,related:1,returnTab:1,searchTabs:1,delta:1,columns:1,fields:1,search:1,activate:Number(adapter.activate),scopes:1,flows:1,data:1,localUpdate:Number(adapter.localUpdate),compareTabs:10,rows:50,downloads:adapter.downloads?100:0,frames:40},
    automaticUpdates:updater.summary().automatic,
    conditions:['text','gone','enabled','navigation'],maxWaitMs:30000})
}
function receipt(id,consume=false){
  const job=receipts.get(id)
  if(!job) return JSON.stringify({requestId:id,state:'unknown',reason:'No receipt in current session. Verify before retrying.'})
  const copy={...job.public}
  if(consume && job.output!==undefined){
    copy.output=job.output
    delete job.output
    clearTimeout(job.cleanup)
  }
  return JSON.stringify(copy)
}
function parseBatch(lines){
  if(!lines.length || lines.length>15) throw Error('Use 1-15 steps')
  const actions=lines.slice()
  const last=actions.at(-1)
  let condition
  if(/^(wait|expect)\b/.test(last)){
    const match=/^(wait|expect) (text|gone|enabled|navigation) ([1-9]\d{0,4})(?: (.+))?$/.exec(last)
    if(!match || Number(match[3])>30000) throw Error('Use wait/expect text|gone|enabled|navigation 1-30000 [value]')
    const [,mode,kind,ms,value]=match
    if(kind==='navigation' ? value!==undefined : !value?.trim()) throw Error('Invalid condition value')
    if(kind==='enabled' && !/^[0-9a-f]{8}-\d+$/.test(value)) throw Error('Refresh view')
    actions.pop()
    if(mode==='expect' && !actions.length) throw Error('expect requires an action')
    condition={mode,kind,ms:Number(ms),value:value||''}
  }
  for(const [i,line] of actions.entries()){
    if(/^(?:click [a-f0-9]{8}-\d+|check [a-f0-9]{8}-\d+ (?:on|off)|(?:fill|select) [a-f0-9]{8}-\d+(?: .*)?|scroll -?\d{1,7})$/.test(line)) continue
    if(i===actions.length-1 && !condition && /^(?:(?:view|read)(?: .*)?|ref(?: [a-f0-9]{8}-\d+)?|download [a-f0-9]{8}-\d+|quiet)$/.test(line)) continue
    throw Error('Invalid step '+(i+1)+'. No actions sent.')
  }
  return {actions,condition}
}
function startTask(req,id,lines,session,check){
  const {requestId:key,fingerprint}=req
  if(req.protocol!==2 || req.session!==session) throw Error('Session changed. Refresh view.')
  if(typeof key!=='string'||!validRequest.test(key)||!/^[a-f0-9]{64}$/.test(fingerprint)) throw Error('Invalid request ID or digest')
  if(receipts.has(key)){
    if(receipts.get(key).fingerprint!==fingerprint) throw Error('requestId belongs to a different batch')
    return receipt(key)
  }
  if(receipts.size>=4096) throw Error('Receipt limit reached for this session')
  const management=lines.length===1 && (id===null||/^(show|activate|mute|pin|reload|back|forward)\b/.test(lines[0]))
  const flow=lines.length===1&&/^flow /.test(lines[0])
  const batch=management||flow?null:parseBatch(lines)
  if(req.frameId!==undefined&&(management||flow||batch.condition?.kind==='navigation'))
    throw Error('Use navigation and tab controls without a frame')
  const job={fingerprint,public:{requestId:key,state:'pending',steps:[]}}
  receipts.set(key,job)
  // Start after registration. No polling command can ever dispatch a write.
  const work=flow?flowTask(job,id,lines[0].slice(5),req,session,check):management?tabTask(job,id,lines[0],check):executeTask(job,id,batch.actions,batch.condition,req,session,check)
  job.finished=work.catch(error=>{
    const report=job.public
    if(report.steps.at(-1)?.state==='pending') report.steps.at(-1).state='unknown'
    report.state=report.steps.some(s=>['unknown','dispatched'].includes(s.state))?'unknown':'rejected'
    report.reason=String(error.message).slice(0,120)
  })
  return receipt(key)
}
async function tabTask(job,id,line,check){
  const item={step:1,state:'rejected'}
  job.public.steps.push(item)
  const result=await manageTab(line,id,check,()=>{check();item.state='dispatched'})
  check()
  if(result.reason)job.public.reason=result.reason
  job.public.tab=result
  job.public.state=item.state=result.state||'verified'
}
function checkCondition(kind,value,session,href){
  if(document.prerendering||location.href!==href) return {error:'Page changed'}
  if(kind==='enabled'){
    const state=globalThis.browserLiteState
    const el=state?.session===session && state.refs.get(value)
    if(!el?.isConnected) return {error:'Refresh view'}
    return {match:!!el.getClientRects().length && getComputedStyle(el).visibility==='visible' &&
      !el.matches(':disabled,[aria-disabled=true]')}
  }
  if(kind==='navigation') return {match:false}
  if(!document.body) return {match:false}
  const found=document.body.innerText.toLowerCase().includes(value.toLowerCase())
  return {match:kind==='gone'?!found:found}
}
async function executeTask(job,id,actions,condition,req,session,check){
  const report=job.public
  let documentId,href,origin
  async function tab(allowNavigation=false){
    check()
    const t=await webext.tabs.get(id)
    check()
    assertTab(t)
    if(!usable(t)||t.discarded||t.frozen) throw Error('Page unavailable')
    if(t.pendingUrl||t.status==='loading'){
      if(allowNavigation) return null
      throw Error('Page loading')
    }
    if(req.frameId!==undefined){
      const scope=await resolveFrame(t,req.frameId,check)
      check()
      if(documentId&&documentId!==scope.documentId)throw Error('Frame changed. Refresh frames.')
      documentId=scope.documentId
      t.url=scope.url
    }
    const u=new URL(t.url)
    origin??=u.origin
    href??=t.url
    if(origin!==u.origin) throw Error('Site changed')
    if(!allowNavigation && href!==t.url) throw Error('Page changed')
    return t
  }
  async function probe(after){
    const navigation=condition.kind==='navigation' && after
    const t=await tab(navigation)
    if(!t) return false
    const target=documentId&&!navigation?{tabId:id,documentIds:[documentId]}:{tabId:id}
    const [frame]=await webext.scripting.executeScript({target,func:checkCondition,args:[condition.kind,condition.value,session,t.url]})
    check()
    if(!frame?.documentId||!frame.result||frame.result.error) throw Error(frame?.result?.error||'Cannot inspect document')
    if(navigation) return frame.documentId!==documentId || t.url!==href
    if(documentId && documentId!==frame.documentId) throw Error('Document changed')
    documentId=frame.documentId
    return frame.result.match
  }
  if(condition){
    const baseline=await probe(false)
    if(condition.mode==='expect' && baseline) throw Error('Condition already true. No actions sent.')
    if(!actions.length && baseline){
      report.steps.push({step:1,state:'verified'})
      report.state='matched'
      return
    }
  }
  for(const [i,line] of actions.entries()){
    const item={step:i+1,state:'rejected'}
    report.steps.push(item)
    const t=await tab()
    if(condition?.mode==='expect' && i===actions.length-1 && i>0 && await probe(false)){
      item.state='rejected'
      throw Error('Condition already true before final action')
    }
    check()
    item.state='pending'
    const data=await invoke(id,line,origin,req.limit,req.offset,session,check,t.url,documentId)
    check()
    if(data?.error){item.state='rejected';throw Error('Step '+(i+1)+': '+data.error)}
    if(!data) throw Error('No action receipt')
    documentId??=data.documentId
    if(data.uncertain){
      item.state='unknown'
      report.state='unknown'
      report.reason=data.text
      return
    }
    item.state=data.verified||/^(read|view|quiet|ref)\b/.test(line)?'verified':'dispatched'
    if(data.text!==undefined){
      if(condition||i<actions.length-1) throw Error('Action produced a separate result. Check before continuing.')
      job.output=data.text
      job.cleanup=setTimeout(()=>{delete job.output},15000)
      if(/^Saved /.test(data.text)) item.state='verified'
    }
    if(i<actions.length-1) await sleep(0)
  }
  if(!condition){
    report.state=report.steps.some(s=>s.state==='dispatched')?'dispatched':'verified'
    return
  }
  const item={step:actions.length+1,state:'pending'}
  report.steps.push(item)
  const until=Date.now()+condition.ms
  while(Date.now()<until){
    const matched=await probe(true)
    if(matched && Date.now()<=until){
      item.state='verified'
      if(condition.mode==='expect') report.steps.at(-2).state='verified'
      report.state=condition.mode==='expect'?'verified':'matched'
      return
    }
    await sleep(Math.min(125,Math.max(0,until-Date.now())))
    check()
  }
  item.state='timeout'
  report.state=actions.length?'unknown':'timeout'
  if(actions.length) report.reason='Condition timed out after dispatch. Verify before retrying.'
}
