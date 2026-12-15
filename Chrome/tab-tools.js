'use strict'
// Plans are private to the worker. They never include page text in receipts.
const plans = new Map()
const listFlags = ['active','audible','muted','pinned','discarded']
const flagsOf = t=>listFlags.filter(f=>f==='muted'?t.mutedInfo?.muted:t[f])
const summary = t=>({id:t.id,window:t.windowId,flags:flagsOf(t),group:t.groupId,
  host:new URL(t.url).host,title:(t.title||'').replace(/\s+/g,' ').slice(0,100)})
const snapshot = t=>JSON.stringify([t.id,t.windowId,t.url,t.pendingUrl,t.groupId,t.pinned,t.mutedInfo?.muted,t.discarded,t.active])
function remember(value){
  const key=crypto.randomUUID()
  for(const [id,p] of plans) if(p.until<=Date.now()) plans.delete(id)
  if(plans.size>=50) plans.delete(plans.keys().next().value)
  plans.set(key,{...value,until:Date.now()+120000})
  return key
}
function take(key,type){
  const plan=plans.get(key)
  if(plan?.type!==type||plan.until<=Date.now()) throw Error('Missing or expired plan. Preview again.')
  plans.delete(key)
  return plan
}
async function webTab(id,check){
  check()
  const t=await webext.tabs.get(id)
  check()
  assertTab(t)
  if(!usable(t)||t.pendingUrl) throw Error('Unavailable web tab')
  const win=await webext.windows.get(t.windowId)
  check()
  if(win.incognito||win.type!=='normal') throw Error('Regular window required')
  return t
}
async function listTabs(line,limit,offset,check){
  const [query,...words]=line.split(' -- ')
  const [,kind,...terms]=query.split(' ')
  const filters=terms.filter(t=>listFlags.includes(t))
  const windows=terms.filter(t=>/^window=\d+$/.test(t))
  if(windows.length>1||windows.length+filters.length!==terms.length)
    throw Error('Use active audible muted pinned discarded window=N [-- text]')
  const options={url:sites,windowType:'normal'}
  if(windows.length) options.windowId=Number(windows[0].slice(7))
  const q=words.join(' -- ').toLowerCase()
  const tabs=(await webext.tabs.query(options)).filter(t=>usable(t) && tabAllowed(t) &&
    filters.every(f=>flagsOf(t).includes(f)) &&
    (new URL(t.url).host+' '+(t.title||'')).toLowerCase().includes(q))
  check()
  const max=Math.min(limit||10,30)
  if(kind==='find') return JSON.stringify({total:tabs.length,tabs:tabs.slice(offset,offset+max).map(summary)})
  // Compare exact URLs in memory, including fragments and parameters. Only return IDs.
  const groups=new Map()
  for(const t of tabs){
    if(!groups.has(t.url)) groups.set(t.url,[])
    groups.get(t.url).push(t)
  }
  const sets=[...groups.values()].filter(g=>g.length>1)
  return JSON.stringify({total:sets.length,duplicates:sets.slice(offset,offset+max).map(g=>({
    host:new URL(g[0].url).host,count:g.length,ids:g.slice(0,40).map(t=>t.id)}))})
}
async function previewGroup(line,check){
  if(!/^bg group preview(?: \d+){2,20}$/.test(line)) throw Error('Use bg group preview ID ID ... (2-20 tabs)')
  const ids=line.split(' ').slice(3).map(Number)
  if(new Set(ids).size!==ids.length) throw Error('Duplicate tab ID')
  const tabs=await Promise.all(ids.map(id=>webTab(id,check)))
  check()
  if(tabs.some(t=>t.windowId!==tabs[0].windowId||t.groupId!==-1||t.pinned))
    throw Error('Select unpinned, ungrouped tabs in one window')
  const token=remember({type:'group',ids,states:tabs.map(snapshot)})
  return JSON.stringify({preview:token,expiresInSec:120,tabs:tabs.map(summary)})
}
async function navigate(id,op,check,dispatch){
  const t=await webTab(id,check)
  if(t.discarded||t.status!=='complete') throw Error('Tab unavailable')
  const method={reload:'reload',back:'goBack',forward:'goForward'}[op]
  dispatch()
  await webext.tabs[method](id)
  check()
  return {id,action:op,state:'dispatched',next:'Refresh view after navigation'}
}
async function toggle(id,field,value,check,dispatch,expected){
  const t=await webTab(id,check)
  if(expected && snapshot(t)!==expected) throw Error('Tab changed. Undo cancelled.')
  if(field==='pinned'&&t.groupId!==-1) throw Error('Pinning would change a group')
  const state=tab=>field==='pinned'?tab.pinned:!!tab.mutedInfo?.muted
  const previous=state(t)
  if(previous===value) return {id,field,previous,value,changed:false}
  dispatch()
  await webext.tabs.update(id,{[field]:value})
  const after=await webTab(id,check)
  if(after.url!==t.url||after.windowId!==t.windowId||state(after)!==value) throw Error('Tab state changed')
  const undo=expected?undefined:remember({type:'undo',id,field,previous,expected:snapshot(after)})
  return {id,field,previous,value,changed:true,undo}
}
// Keep only creation evidence in this worker session. Never grant access to a child.
const recentTabs=new Map()
let creationTimer
function expireCreations(){
  clearTimeout(creationTimer)
  const now=Date.now()
  for(const [id,entry] of recentTabs){
    const remaining=entry.time+120000-now
    if(remaining>0){
      creationTimer=setTimeout(expireCreations,remaining)
      break
    }
    recentTabs.delete(id)
  }
}
function trackCreation(tab){
  if(!enabled||tab.incognito||expired()||restricted()&&!tabAllowed(tab))return
  if(recentTabs.size>=100)recentTabs.delete(recentTabs.keys().next().value)
  const entry={opener:tab.openerTabId,time:Date.now()}
  recentTabs.set(tab.id,entry)
  expireCreations()
  // Chrome may attach openerTabId just after onCreated, before navigation commits.
  if(entry.opener==null)webext.tabs.get(tab.id).then(current=>{
    if(recentTabs.get(tab.id)===entry)entry.opener=current.openerTabId
  }).catch(()=>{if(recentTabs.get(tab.id)===entry)recentTabs.delete(tab.id)})
}
async function relatedTabs(line,check){
  const parsed=/^bg related ([1-9]\d*) (https?:\/\/[^\s/?#]+)\/?(?: within=([1-9]\d{0,2}))?$/.exec(line)
  const seconds=Number(parsed?.[3]||30)
  if(!parsed||seconds>120)throw Error('Use bg related ID https://host [within=1..120]')
  const expected=new URL(parsed[2])
  if(expected.username||expected.password||expected.pathname!=='/'||parsed[2].includes('\\'))throw Error('Use an HTTP(S) origin')
  const id=Number(parsed[1])
  if(restricted()&&!grant.tabs.some(t=>t.id===id))throw Error('Outside task scope')
  const source=await webTab(id,check)
  const tabs=await webext.tabs.query({windowType:'normal',url:sites})
  check()
  const current=await webTab(source.id,check)
  if(current.url!==source.url)throw Error('Source changed. Check again.')
  const candidates=[]
  for(const tab of tabs){
    const entry=recentTabs.get(tab.id)
    if(!entry||tab.id===source.id||!tabAllowed(tab)||!usable(tab))continue
    const age=Date.now()-entry.time
    if(age<0||age>seconds*1000)continue
    if(entry.opener!=null&&entry.opener!==source.id||tab.openerTabId!=null&&tab.openerTabId!==source.id)continue
    const origin=new URL(tab.url).origin
    const linked=entry.opener===source.id&&tab.openerTabId===source.id
    if(!linked&&origin!==expected.origin)continue
    const ready=tab.status==='complete'&&!tab.pendingUrl&&!tab.discarded&&!tab.frozen
    const status=!ready?'unavailable':origin!==expected.origin?'different-site':linked?'linked':'unconfirmed'
    candidates.push({id:tab.id,window:tab.windowId,origin,status,ageMs:age})
  }
  const status=!candidates.length?'none':candidates.length===1&&candidates[0].status==='linked'?'linked':'review'
  return JSON.stringify({source:source.id,expected:expected.origin,status,candidates})
}

// Invalidate even if a manual switch or navigation is later reversed.
function cancelReturns(matches){
  for(const [key,plan] of plans){
    if(plan.type==='return'&&matches(plan))plans.delete(key)
  }
}
function tabLeft(id){
  recentTabs.delete(id)
  cancelReturns(plan=>plan.from===id||plan.to===id)
}
webext.tabs.onCreated?.addListener(trackCreation)
webext.tabs.onRemoved?.addListener(tabLeft)
webext.tabs.onReplaced?.addListener((added,removed)=>tabLeft(removed))
webext.tabs.onDetached?.addListener(tabLeft)
webext.tabs.onUpdated?.addListener((id,changes)=>{
  if(changes.url!==undefined||changes.status==='loading'||changes.discarded)
    cancelReturns(plan=>plan.from===id||plan.to===id)
  if(changes.status==='loading'||changes.url!==undefined){
    for(const [child,entry] of recentTabs)if(entry.opener===id)recentTabs.delete(child)
  }
})
webext.tabs.onActivated?.addListener(({windowId,tabId})=>{
  cancelReturns(plan=>windowId===plan.toWindow?tabId!==plan.to:
    windowId===plan.fromWindow&&tabId!==plan.from)
})
webext.windows?.onFocusChanged?.addListener(windowId=>{
  cancelReturns(plan=>windowId!==plan.toWindow&&(!plan.switching||windowId!==webext.windows.WINDOW_ID_NONE))
})
function readyForReturn(tab){
  return tab&&usable(tab)&&tabAllowed(tab)&&!tab.pendingUrl&&!tab.discarded&&!tab.frozen&&tab.status==='complete'
}
async function prepareReturn(target,focus,check){
  if(!readyForReturn(target))throw Error('Destination unavailable')
  const windows=focus?(await webext.windows.getAll()).filter(w=>w.focused):[await webext.windows.get(target.windowId)]
  const win=windows[0]
  check()
  if(windows.length!==1||win.type!=='normal'||win.incognito)throw Error('Previous window unavailable')
  const [previous]=await webext.tabs.query({windowId:win.id,active:true})
  check()
  if(!readyForReturn(previous)||previous.windowId!==win.id)throw Error('Previous tab unavailable or outside scope')
  if(previous.id===target.id)return
  return remember({type:'return',from:previous.id,fromWindow:win.id,to:target.id,
    toWindow:target.windowId,focus,switching:true})
}
async function returnTab(key,check,dispatch){
  const plan=plans.get(key)
  if(plan?.type!=='return'||plan.switching||plan.busy)throw Error('Return unavailable')
  plan.busy=true
  try{
    const [from,to,win]=await Promise.all([
      webTab(plan.from,check),webTab(plan.to,check),webext.windows.get(plan.toWindow)
    ])
    check()
    const cross=plan.fromWindow!==plan.toWindow
    if(plans.get(key)!==plan||plan.until<=Date.now()||!readyForReturn(from)||!readyForReturn(to)||
       from.windowId!==plan.fromWindow||to.windowId!==plan.toWindow||!to.active||
       plan.focus&&!win.focused||cross&&!from.active)throw Error('Tab or window changed. Return cancelled.')
    dispatch()
    if(cross)await webext.windows.update(plan.fromWindow,{focused:true})
    else await webext.tabs.update(plan.from,{active:true})
    check()
    const restored=await webTab(plan.from,check)
    const previousWindow=await webext.windows.get(plan.fromWindow)
    check()
    if(!restored.active||restored.windowId!==plan.fromWindow||restored.url!==from.url||
       plan.focus&&!previousWindow.focused)throw Error('Check active tab. Return not confirmed.')
    return {id:plan.from,window:plan.fromWindow,active:true,focused:previousWindow.focused}
  }finally{plans.delete(key)}
}
async function activateTab(id,focus,check,dispatch,rememberTab=false){
  const before=await webTab(id,check)
  const window=before.windowId
  const key=rememberTab?await prepareReturn(before,focus,check):undefined
  async function verify(){
    const tab=await webTab(id,check)
    if(!tab.active||tab.windowId!==window||tab.url!==before.url) throw Error('Tab changed. Check active tab.')
    return tab
  }
  if(key){
    const target=await webTab(id,check)
    if(!plans.has(key)||target.windowId!==window||target.url!==before.url||target.active!==before.active)
      throw Error('Tab changed. Check active tab.')
  }
  if(!before.active){
    dispatch()
    await webext.tabs.update(id,{active:true})
    check()
  }
  let after=await verify()
  let win=await webext.windows.get(window)
  check()
  const raise=focus&&!win.focused
  if(raise){
    await verify()
    if(key&&!plans.has(key))throw Error('Window changed. Check active window.')
    dispatch()
    await webext.windows.update(window,{focused:true})
    check()
    after=await verify()
    win=await webext.windows.get(window)
    check()
    if(!win.focused)throw Error('Focus not confirmed. Check active window.')
  }
  const plan=plans.get(key)
  if(plan){
    plan.switching=false
    plan.until=Date.now()+120000
  }
  return {id,window,active:true,focused:win.focused,changed:!before.active||raise,
    ...(plan?{returnToken:key,expiresInSec:120}:{}),
    ...(after.discarded||after.status!=='complete'?{loading:true}:{})}
}
async function manageTab(line,id,check,dispatch){
  let match
  if((match=/^bg open (\S+) window=(\d+)$/.exec(line))){
    const url=new URL(match[1]),windowId=Number(match[2])
    if(!usable({url:url.href})||url.username||url.password||url.href.length>4096) throw Error('Regular HTTP(S) URL required')
    const win=await webext.windows.get(windowId)
    check()
    if(win.type!=='normal'||win.incognito) throw Error('Regular window required')
    dispatch()
    const created=await webext.tabs.create({windowId,active:false,url:url.href})
    check()
    const until=Date.now()+6000
    while(Date.now()<until){
      const t=await webext.tabs.get(created.id)
      check()
      if(t.status==='complete'&&!t.pendingUrl && t.url!=='about:blank'){
        if(!usable(t)||new URL(t.url).origin!==url.origin) throw Error('Tab '+created.id+' redirected. Check destination.')
        return {id:t.id,window:t.windowId,host:url.host,active:t.active}
      }
      await sleep(120)
      check()
    }
    return {id:created.id,window:windowId,state:'dispatched',next:'Check tab after loading'}
  }
  if((match=/^bg group apply ([a-f0-9-]+)$/.exec(line))){
    const plan=take(match[1],'group')
    const current=await Promise.all(plan.ids.map(i=>webTab(i,check)))
    check()
    if(current.some((t,i)=>snapshot(t)!==plan.states[i])) throw Error('Tab changed. Preview again.')
    dispatch()
    const group=await webext.tabs.group({tabIds:plan.ids})
    check()
    const result=await Promise.all(plan.ids.map(i=>webTab(i,check)))
    if(result.some(t=>t.groupId!==group)) throw Error('Check group membership')
    return {group,ids:plan.ids}
  }
  if((match=/^bg undo ([a-f0-9-]+)$/.exec(line))){
    const plan=take(match[1],'undo')
    return toggle(plan.id,plan.field,plan.previous,check,dispatch,plan.expected)
  }
  if(id && /^show [a-f0-9]{16}$/.test(line))return searchTab(id,line,undefined,0,check,dispatch)
  if((match=/^bg return ([a-f0-9-]{36})$/.exec(line)))return returnTab(match[1],check,dispatch)
  if(id&&/^activate(?: focus)?(?: remember)?$/.test(line))
    return activateTab(id,line.includes(' focus'),check,dispatch,line.endsWith(' remember'))
  if(id && (match=/^(pin|mute) (on|off)$/.exec(line)))
    return toggle(id,match[1]==='pin'?'pinned':'muted',match[2]==='on',check,dispatch)
  if(id && /^(reload|back|forward)$/.test(line)) return navigate(id,line,check,dispatch)
  throw Error('Invalid tab command')
}
