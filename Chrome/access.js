'use strict'
// Only the extension's own panel may configure a grant. The native endpoint can inspect it, never expand it.
let grant=null,expiryTimer,expiring=false
const logRows=[]
const restricted=()=>grant!==null
const expired=()=>restricted()&&Date.now()>=grant.until
function tabAllowed(tab){
  return !restricted()||(!expired()&&!!tab&&!tab.pendingUrl&&usable(tab)&&
    grant.tabs.some(item=>item.id===tab.id&&item.origin===new URL(tab.url).origin))
}
function assertTab(tab){
  if(!tabAllowed(tab))throw Error('Outside task scope')
}
function assertFrame(tabId,url){
  if(restricted()&&!grant.tabs.some(t=>t.id===tabId&&t.origin===new URL(url).origin))
    throw Error('Frame outside task scope')
}
function inspectAccess(){
  return {enabled:enabled&&!expired(),mode:!grant?'normal':expired()?'expired':grant.mode,
    ...(grant?{ids:grant.tabs.map(t=>t.id),until:grant.until,popups:grant.popups}:{} )}
}
function checkTime(){
  if(!expired())return
  if(enabled&&!expiring){
    expiring=true
    void transition(()=>setEnabled(false)).finally(()=>{expiring=false})
  }
  throw Error('OFF')
}
function armDeadline(){
  clearTimeout(expiryTimer)
  if(grant&&!expired())expiryTimer=setTimeout(()=>{try{checkTime()}catch{}},Math.max(1,grant.until-Date.now()+1))
}
async function restoreAccess(){
  const local=await webext.storage.local.get({taskLocked:false})
  grant=null
  if(local.taskLocked){
    const value=(await webext.storage.session.get('taskGrant')).taskGrant
    grant=value&&Array.isArray(value.tabs)&&Number.isFinite(value.until)&&['read','write'].includes(value.mode)?
      value:{mode:'read',tabs:[],until:0,popups:false}
    if(expired()){
      enabled=false
      await webext.storage.local.set({enabled:false})
    }
  }
  armDeadline()
}
function guardRequest(req){
  if(!restricted())return
  checkTime()
  const [head,...lines]=req.steps.trim().split(/\r?\n/).filter(Boolean)
  const read=grant.mode==='read'
  if(head==='bg panel-session'){
    if(read||!grant.popups)throw Error('Popup access not granted')
    return
  }
  if(/^bg (?:open|group|file|files)(?: |$)/.test(head)||/^bg (?:undo|return) /.test(head)&&read)
    throw Error('Not available in task scope')
  if(!/^bg \d+$/.test(head))return
  if(!grant.tabs.some(t=>t.id===Number(head.slice(3))))throw Error('Outside task scope')
  if(read&&lines.some(line=>!/^(?:read|view|quiet|ref|wait|search|delta|frames|extract|flow)(?: |$)/.test(line)))
    throw Error('Read-only task')
  if(lines.some(line=>/^(?:back|forward|download)(?: |$)/.test(line)))
    throw Error('Not available in task scope')
}
async function configure(input){
  let next=null
  if(input.mode!=='normal'){
    if(!['read','write'].includes(input.mode)||![5,15,30,60].includes(input.minutes)||
       !Array.isArray(input.tabs)||!input.tabs.length||input.tabs.length>50)throw Error('Выберите вкладки и срок')
    const tabs=await Promise.all(input.tabs.map(async entry=>{
      const t=await webext.tabs.get(entry.id)
      if(!usable(t)||t.pendingUrl||new URL(t.url).origin!==entry.origin)throw Error('Вкладка изменилась. Обновите список.')
      return {id:t.id,origin:entry.origin}
    }))
    next={mode:input.mode,until:Date.now()+input.minutes*60000,tabs,popups:input.mode==='write'&&input.popups===true}
  }
  const wasEnabled=enabled&&!expired()
  await transition(async()=>{
    // Revoke the old session before any storage I/O. A missing grant after a restart stays locked.
    const resume=wasEnabled&&enabled&&!expired()
    enabled=false
    clearSnapshots()
    generation=crypto.randomUUID()
    await webext.storage.local.set({taskLocked:true,enabled:false})
    grant=next
    await webext.storage.session.set({taskGrant:next})
    if(!next)await webext.storage.local.set({taskLocked:false})
    armDeadline()
    await setEnabled(resume)
  })
}
function reasonCode(reason){
  if(!reason)return ''
  if(/OFF|cancel/i.test(reason))return 'stopped'
  if(/scope|grant|read-only/i.test(reason))return 'scope'
  if(/timeout|timed out/i.test(reason))return 'timeout'
  if(/changed|refresh|missing tab/i.test(reason))return 'changed'
  if(/ambiguous/i.test(reason))return 'ambiguous'
  if(/field in use/i.test(reason))return 'busy'
  return 'failed'
}
function logStart(op,id){
  const row={time:Date.now(),op,id:id??null,state:'pending',reason:''}
  logRows.unshift(row)
  if(logRows.length>50)logRows.pop()
  return row
}
function logEnd(entry,state,reason,undo){
  if(!entry)return
  entry.state=state
  entry.reason=reasonCode(reason)
  if(undo)entry.undo=undo
}
function safeLog(){
  return logRows.map(({undo,...item})=>({...item,undo:enabled&&!expired()&&plans.get(undo)?.until>Date.now()?undo:undefined}))
}
const knownActions=new Set('batch retry report stop tabs related return find duplicates files file frames extract view read ref check click fill select scroll download wait expect mute pin activate delta search show open group undo back forward reload flow flows'.split(' '))
async function audited(req){
  const [head,...lines]=req.steps.trim().split(/\r?\n/).filter(Boolean)
  const id=/^bg \d+$/.test(head)?Number(head.slice(3)):null
  const action=id===null?head.split(' ')[1]:(lines.find(x=>!/^(view|read|quiet|ref)( |$)/.test(x))||lines[0]||'view').split(' ')[0]
  const entry=knownActions.has(action)&&!req.part&&!req.verifyFigure?logStart(action,id):null
  try{
    guardRequest(req)
    const result=await handleRequest(req)
    if(entry){
      const job=req.requestId&&receipts.get(req.requestId)
      if(job){
        const done=()=>logEnd(entry,job.public.state,job.public.reason,job.public.tab?.undo)
        job.finished.then(done,done)
      }else logEnd(entry,action==='stop'?'stopped':/^(click|fill|select|scroll|download)$/.test(action)?'dispatched':'verified')
    }
    return result
  }catch(e){logEnd(entry,'rejected',e.message);throw e}
}
async function panelState(includeTabs=false){
  try{checkTime()}catch{}
  const state={...adapter.identity(),panel:adapter.panel,localUpdate:adapter.localUpdate,access:inspectAccess(),journal:safeLog(),version:webext.runtime.getManifest().version,
    automatic:updater.summary().automatic,flows:await flowList(),reports:reportList()}
  if(includeTabs){
    const tabs=await webext.tabs.query({url:sites,windowType:'normal'})
    state.tabs=tabs.filter(t=>usable(t)&&!t.pendingUrl).map(t=>({id:t.id,origin:new URL(t.url).origin,
      title:(t.title||'').slice(0,120),active:t.active,selected:!!grant&&!expired()&&tabAllowed(t)}))
  }
  return state
}
async function panelAction(input){
  await initialized
  switch(input.type){
    case 'state':return panelState(input.tabs===true)
    case 'configure':await configure(input);return panelState(true)
    case 'clear':logRows.length=0;return panelState()
    case 'stop':await handle({steps:'bg stop'});return panelState()
    case 'undo':{
      const session=generation
      const check=()=>{checkTime();if(!enabled||session!==generation)throw Error('OFF')}
      check()
      guardRequest({steps:'bg undo '+input.token})
      const entry=logStart('undo',plans.get(input.token)?.id)
      try{
        const result=await manageTab('bg undo '+input.token,null,check,()=>{check();entry.state='dispatched'})
        logEnd(entry,'verified')
        return result
      }catch(e){logEnd(entry,entry.state==='dispatched'?'unknown':'rejected',e.message);throw e}
    }
    case 'worksets':return listWorksets()
    case 'previewSet':return previewSet(input)
    case 'saveSet':case 'deleteSet':case 'openSet':return changeWorkset(input)
    case 'batch':return startReport(input,generation)
    case 'previewReport':return reportPreview(input.token)
    case 'exportCSV':return updater.activity(()=>exportReport(input))
    case 'saveFlow':return saveFlow(input)
    case 'deleteFlow':return deleteFlow(input.name)
    case 'runFlow':return panelFlow(input)
    case 'confirm':return confirmFlow(input)
    default:throw Error('Unknown panel control')
  }
}
webext.runtime.onMessage?.addListener((input,sender,reply)=>{
  if(sender.id!==webext.runtime.id||sender.url!==webext.runtime.getURL('panel.html'))return
  panelAction(input).then(value=>reply({value}),error=>reply({error:error.message}))
  return true
})
webext.commands?.onCommand.addListener((command,tab)=>{
  if(command==='show-panel')adapter.openPanel(tab).catch(()=>{})
})
