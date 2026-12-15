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
  const t=await chrome.tabs.get(id)
  check()
  assertTab(t)
  if(!usable(t)||t.pendingUrl) throw Error('Unavailable web tab')
  const win=await chrome.windows.get(t.windowId)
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
  const tabs=(await chrome.tabs.query(options)).filter(t=>usable(t) && tabAllowed(t) &&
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
  await chrome.tabs[method](id)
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
  await chrome.tabs.update(id,{[field]:value})
  const after=await webTab(id,check)
  if(after.url!==t.url||after.windowId!==t.windowId||state(after)!==value) throw Error('Tab state changed')
  const undo=expected?undefined:remember({type:'undo',id,field,previous,expected:snapshot(after)})
  return {id,field,previous,value,changed:true,undo}
}
async function activateTab(id,focus,check,dispatch){
  const before=await webTab(id,check)
  const window=before.windowId
  async function verify(){
    const tab=await webTab(id,check)
    if(!tab.active||tab.windowId!==window||tab.url!==before.url) throw Error('Tab changed. Check active tab.')
    return tab
  }
  if(!before.active){
    dispatch()
    await chrome.tabs.update(id,{active:true})
    check()
  }
  let after=await verify()
  let win=await chrome.windows.get(window)
  check()
  const raise=focus&&!win.focused
  if(raise){
    await verify()
    dispatch()
    await chrome.windows.update(window,{focused:true})
    check()
    after=await verify()
    win=await chrome.windows.get(window)
    check()
    if(!win.focused)throw Error('Focus not confirmed. Check active window.')
  }
  return {id,window,active:true,focused:win.focused,changed:!before.active||raise,
    ...(after.discarded||after.status!=='complete'?{loading:true}:{})}
}
async function manageTab(line,id,check,dispatch){
  let match
  if((match=/^bg open (\S+) window=(\d+)$/.exec(line))){
    const url=new URL(match[1]),windowId=Number(match[2])
    if(!usable({url:url.href})||url.username||url.password||url.href.length>4096) throw Error('Regular HTTP(S) URL required')
    const win=await chrome.windows.get(windowId)
    check()
    if(win.type!=='normal'||win.incognito) throw Error('Regular window required')
    dispatch()
    const created=await chrome.tabs.create({windowId,active:false,url:url.href})
    check()
    const until=Date.now()+6000
    while(Date.now()<until){
      const t=await chrome.tabs.get(created.id)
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
    const group=await chrome.tabs.group({tabIds:plan.ids})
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
  if(id && /^(?:activate|activate focus)$/.test(line)) return activateTab(id,line==='activate focus',check,dispatch)
  if(id && (match=/^(pin|mute) (on|off)$/.exec(line)))
    return toggle(id,match[1]==='pin'?'pinned':'muted',match[2]==='on',check,dispatch)
  if(id && /^(reload|back|forward)$/.test(line)) return navigate(id,line,check,dispatch)
  throw Error('Invalid tab command')
}
