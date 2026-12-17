importScripts('adapter.js','tasks.js','tab-tools.js','data.js','downloads.js','updates.js','access.js','flows.js','search.js','delta.js','worksets.js','reports.js','figures.js')
let enabled=false, generation='', port, retries=0

const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))
function reference(href){
 const u=new URL(href)
 if(!/^https?:$/.test(u.protocol)||u.username||u.password)throw Error('Unsupported link')
 if(['drive.google.com','docs.google.com'].includes(u.hostname)){
  const key=u.pathname.match(/\/(?:d|folders)\/([a-zA-Z0-9_-]+)/)?.[1]||u.searchParams.get('id')
  if(key&&/^[\w-]{1,256}$/.test(key))return ('Drive '+key+' '+u.origin+u.pathname+(u.searchParams.has('id')?'?id='+key:'')).slice(0,1024)
 }
 return (u.origin+u.pathname).slice(0,512)
}
async function invoke(id,line,origin,limit,offset,session,check,pageURL,documentId){
 const listen=line.startsWith('download ')
 const candidates=new Set()
 const created=item=>{
   if(!item.incognito&&item.referrer===pageURL&&!item.byExtensionId)candidates.add(item.id)
 }
 if(listen)webext.downloads.onCreated.addListener(created)
 try{
  const target=documentId?{tabId:id,documentIds:[documentId]}:{tabId:id}
  const [r]=await webext.scripting.executeScript({target,func:step,args:[line,origin,limit||0,offset,session,pageURL,grant?.until||0,adapter.downloads]})
  check()
  const result=r?.result
  if(!result||result.error)return result
  result.documentId=r.documentId
  if(result.href)return {text:reference(result.href)}
  if(result.file){
   if(!adapter.downloads)throw Error('Downloads unavailable')
   const url=new URL(result.file)
   if(!/^https?:$/.test(url.protocol)||url.username||url.password)throw Error('Unsupported download URL')
   if(['drive.google.com','docs.google.com'].includes(url.hostname)&&!/(?:\/export(?:\/|$)|^\/(?:uc|download)$)/.test(url.pathname))
    throw Error('Drive preview. Use ref and Google Drive fetch/export or its Download control.')
   const options={url:url.href,saveAs:false,conflictAction:'uniquify'}
   if(result.name&&/^[^\\/:*?"<>|\x00-\x1f]{1,160}$/.test(result.name)&&!/[ .]$/.test(result.name))options.filename=result.name
   const job=await webext.downloads.download(options)
   check()
   return {text:await track(job,check)}
  }
  if(result.triggered){
   // Wait through the matching window even after the first event.
   for(let i=0;i<12&&candidates.size<2;i++){check();await sleep(120)}
   check()
   if(candidates.size!==1)return {uncertain:true,text:'unknown: '+candidates.size+' matching downloads. Check the browser before retrying.'}
   return {text:await track([...candidates][0],check)}
  }
  return result
 }finally{if(listen)webext.downloads.onCreated.removeListener(created)}
}
const sites=['http://*/*','https://*/*']
const usable=t=>!!t&&!t.incognito&&/^https?:\/\//i.test(t.url)&&!/^https?:\/\/(chromewebstore\.google\.com\/|chrome\.google\.com\/webstore)/i.test(t.url)
async function paint(){
 const state=!enabled?'OFF':port?'ON':'!'
 await Promise.all([
  webext.action.setBadgeText({text:state}),
  webext.action.setBadgeBackgroundColor({color:state==='ON'?'#08794e':'#9b3030'}),
  webext.action.setTitle({title:'Browser Lite '+state+' — '+(enabled?'остановить доступ ко всем вкладкам':'возобновить доступ к веб-вкладкам')})
 ])
}
function resetSession(){
 dropFigures()
 frameIndex.clear()
 clearSnapshots()
 clearReports()
 for(const job of receipts.values())clearTimeout(job.cleanup)
 receipts.clear()
 plans.clear()
 clearTimeout(creationTimer)
 recentTabs.clear()
 generation=crypto.randomUUID()
}
async function setEnabled(on){
 enabled=false
 updater.accessChanged()
 jobs.clear()
 resetSession()
 await webext.storage.local.set({enabled:on&&!expired()})
 await persistJobs()
 enabled=on&&!expired()
 updater.accessChanged()
 await paint()
 return enabled?'ON':'OFF'
}
let queue=Promise.resolve()
function transition(fn){
 const result=queue.then(fn)
 queue=result.catch(()=>{enabled=false;return paint()})
 return result
}
function connectHost(chrome){
 return chrome.runtime.connectNative('local.browser_lite')
}
function connect(){
 if(port)return
 const p=port=connectHost(webext)
 paint()
 p.onDisconnect.addListener(()=>{
  if(p!==port)return
  void webext.runtime.lastError
  port=null
  resetSession()
  updater.accessChanged()
  paint()
  if(++retries<=4)setTimeout(connect,1000*retries)
 })
 p.onMessage.addListener(async req=>{
  retries=0
  let reply
  try{reply={text:await handle(req)}}catch(e){reply={error:e.message.slice(0,160)}}
  if(p===port)p.postMessage(reply)
 })
}
function boot(){
 return transition(async()=>{
  enabled=(await webext.storage.local.get({enabled:true})).enabled===true
  await adapter.identify()
  await restoreAccess()
  await loadJobs(enabled)
  await updater.boot()
  generation=crypto.randomUUID()
  connect()
  await paint()
 })
}
webext.runtime.onStartup.addListener(()=>{if(!port)boot()})
webext.runtime.onInstalled.addListener(()=>{if(!port)boot()})
webext.action.onClicked.addListener(()=>transition(async()=>{
 if(!port){retries=0;connect()}
 await setEnabled(!enabled)
}))
const initialized=boot()
async function handle(req){
 await initialized
 const command=req.steps.trim()
 if(req.routeSession!==undefined&&req.routeSession!==generation)throw Error('Session changed. Refresh view.')
 adapter.require(command)
 const update=/^bg update(?: (status|check|now|on|off))?$/.exec(command)
 if(command==='bg scope')return JSON.stringify(inspectAccess())
 if(expired()&&enabled)await transition(()=>setEnabled(false))
 if(update&&restricted()&&!['status','check'].includes(update[1]))throw Error('Updates paused in task scope')
 if(update)return updater.run(update[1]||'now')
 if(command==='bg status'||command==='bg caps')return handleRequest(req)
 return updater.activity(()=>audited(req))
}
async function handleRequest(req){
 const {steps,limit,offset=0,caption}=req
 const [head,...lines]=steps.trim().split(/\r?\n/).filter(Boolean)
 if(head==='bg stop')return transition(()=>setEnabled(false))
 if(head==='bg status')return enabled?'ON':'OFF'
 if(head==='bg caps')return capabilities()
 const session=generation
 const check=()=>{checkTime();if(!enabled||session!==generation)throw Error('OFF')}
 check()
 if(head==='bg flows'&&!lines.length){const items=await flowList();check();return JSON.stringify(items)}
 if(req.featureSession!==undefined&&req.featureSession!==session)throw Error('Session changed. Refresh view.')
 if(!lines.length&&/^bg (batch|retry|report)\b/.test(head)){
  if(req.featureSession!==session)throw Error('Refresh session')
  return reportRequest(head,session)
 }
 if(!lines.length && /^bg files(?: (?:all|pending|saved|interrupted|missing|unknown))?$/.test(head))
  return fileList(head.split(' ')[2],offset,limit,check)
 if(/^bg result [a-zA-Z0-9_-]{1,64}$/.test(head))return receipt(head.slice(10),req.consume===true)
 if(!lines.length&&head.startsWith('bg related ')){
  if(req.featureSession!==session)throw Error('Refresh session')
  return relatedTabs(head,check)
 }
 if(!lines.length && /^bg (?:find|duplicates)(?: |$)/.test(head)) return listTabs(head,limit,offset,check)
 if(!lines.length && head.startsWith('bg group preview ')) return previewGroup(head,check)
 if(!lines.length && /^bg (?:open|group apply|undo|return) /.test(head)) return startTask(req,null,[head],session,check)
 if(head==='bg panel-session'){
  if(caption!==undefined){
   const tabs=await webext.tabs.query({active:true,windowType:'normal',url:sites})
   check()
   const clean=s=>s.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g,'').trim()
   if(typeof caption!=='string')throw Error('Open panel on a regular web tab')
   const matches=tabs.filter(t=>usable(t)&&t.title&&clean(caption).startsWith(clean(t.title))&&/^\s+[-–—]\s+Google Chrome/.test(clean(caption).slice(clean(t.title).length)))
   if(!matches.length||restricted()&&(matches.length!==1||!tabAllowed(matches[0])))throw Error('Open panel on an unambiguous allowed tab')
  }
  return session
 }
 if(/^bg file \d+$/.test(head))return report(Number(head.slice(8)),check)
 if(head==='bg tabs'||head.startsWith('bg tabs ')){
  const q=head.slice(7).trim().toLowerCase()
  const rows=[]
  let skip=offset
  const tabs=await webext.tabs.query({url:sites})
  check()
  for(const t of tabs){
   if(!usable(t)||!tabAllowed(t))continue
   const u=new URL(t.url)
   const label=u.host+' '+(t.title||'').replace(/\s+/g,' ')
   if(!label.toLowerCase().includes(q))continue
   if(skip>0){skip--;continue}
   if(rows.length>=Math.min(limit||10,40)){rows.push('…');break}
   rows.push(t.id+' '+(t.discarded?'~':t.active?'*':'')+label.slice(0,90))
  }
  return rows.join('\n')||'(empty)'
 }
 if(!/^bg \d+$/.test(head)||lines.length>15)throw Error('Use bg tabs or bg ID and up to 15 steps')
 const id=Number(head.slice(3))
 if(restricted()){
  const allowed=await webext.tabs.get(id);check();assertTab(allowed)
 }
 if(req.frameId!==undefined&&(!Number.isSafeInteger(req.frameId)||req.frameId<0))throw Error('Invalid frame ID')
 if(lines.length===1&&lines[0].startsWith('search ')){
  if(req.frameId!==undefined||req.protocol!==undefined||req.featureSession!==session)throw Error('Use search in the main document')
  return searchTab(id,lines[0],limit,offset,check,undefined,req.overview===true)
 }
 if(req.protocol!==undefined)return startTask(req,id,lines,session,check)
 if(lines.length===1 && /^(?:frames$|delta(?: |$)|extract )/.test(lines[0])){
  const tab=await webext.tabs.get(id)
  check()
  assertTab(tab)
  if(!usable(tab)||tab.discarded||tab.frozen||tab.status==='loading'||tab.pendingUrl)throw Error('Page unavailable')
  if(lines[0]==='frames')return framesOf(tab,check)
  const scope=await resolveFrame(tab,req.frameId,check)
  check()
  if(/^delta(?: |$)/.test(lines[0])){
   if(req.featureSession!==session)throw Error('Refresh session')
   return readDelta(tab,scope,lines[0],limit,offset,check)
  }
  if(/^extract figures?\b/.test(lines[0]))return extractFigures(tab,scope,req,lines[0],check)
  return extract(tab,scope,lines[0],limit,offset,check)
 }
 let origin
 if(lines.some((line,i)=>i<lines.length-1&&/^(read|view|quiet|ref|download)( |$)/.test(line)))throw Error('Observation or download must be last')
 if(!/^(read|view|quiet|ref|download)( |$)/.test(lines.at(-1)||''))lines.push('view')
 for(const [index,line] of lines.entries()){
  check()
  const t=await webext.tabs.get(id)
  check()
  assertTab(t)
  if(!usable(t)||t.discarded||t.status==='loading'||t.pendingUrl)throw Error('Page unavailable before step '+(index+1))
  const scope=await resolveFrame(t,req.frameId,check)
  check()
  origin??=new URL(scope.url).origin
  if(origin!==new URL(scope.url).origin)throw Error('Site changed')
  const result=await invoke(id,line,origin,limit,offset,session,check,scope.url,scope.documentId)
  check()
  if(!result||result.error)throw Error('Step '+(index+1)+': '+(result?.error||'check page before retry'))
  if(result.text!==undefined)return result.text
 }
}
function step(line,origin,limit,offset,session,pageURL,deadline,downloads){
 if(deadline&&Date.now()>=deadline)return {error:'OFF'}
 if(location.origin!==origin||location.href!==pageURL||document.prerendering)return {error:'Site changed'}
 const [op,...rest]=line.split(' '),arg=rest.join(' '),q=arg.toLowerCase()
 if(op==='quiet')return {text:'ok'}
 if(op==='ref'&&!arg)return {href:location.href}
 if(op==='read'){
  const n=Math.min(limit||900,4500)
  const s=(document.body?.innerText||'').split('\n').filter(l=>l.toLowerCase().includes(q)).join('\n')
  return {text:s.slice(offset,offset+n)+(s.length>offset+n?'…':'')||'(empty)'}
 }
 if(op==='scroll'){window.scrollBy({top:Number(arg),behavior:'instant'});return {}}
 if(globalThis.browserLiteState?.session!==session)delete globalThis.browserLiteState
 const state=globalThis.browserLiteState??={session,refs:new Map(),prefix:Array.from(crypto.getRandomValues(new Uint8Array(4)),x=>x.toString(16).padStart(2,'0')).join(''),n:0}
 if(op==='view'){
  state.refs.clear()
  const rows=[]
  function* controls(root){
   for(const e of root.querySelectorAll('*')){
    if(e.shadowRoot)yield* controls(e.shadowRoot)
    if(e.matches('button,a[href],input,textarea,select,summary,[role=button],[role=link],[role=menuitem],[role=option],[role=tab],[role=checkbox],[role=switch],[contenteditable=true],[contenteditable=""],[contenteditable=plaintext-only]'))yield e
   }
  }
  for(const el of controls(document)){
   if(!el.getClientRects().length||getComputedStyle(el).visibility!=='visible')continue
   const root=el.getRootNode()
   const labelled=(el.getAttribute('aria-labelledby')||'').trim().split(/\s+/).filter(Boolean)
    .map(id=>root.getElementById(id)?.textContent||'').join(' ').trim()
   const label=labelled||el.getAttribute('aria-label')||el.labels?.[0]?.innerText||el.placeholder||
    (el.localName==='select'?Array.from(el.options,o=>o.text).join('|'):el.isContentEditable?'':el.innerText)||el.title||el.name||''
   const role=el.hasAttribute('download')?'dl':el.getAttribute('role')||el.type||(el.isContentEditable?'textbox':el.localName)
   const flags=[]
   if(el.matches('input[type=checkbox],input[type=radio]'))flags.push('checked='+(el.indeterminate?'mixed':el.checked))
   else if(el.hasAttribute('aria-checked'))flags.push('checked='+el.getAttribute('aria-checked').slice(0,5))
   if(el.hasAttribute('aria-expanded'))flags.push('expanded='+(el.getAttribute('aria-expanded')==='true'))
   if(el.matches(':disabled,[aria-disabled=true]'))flags.push('disabled')
   if(el.type==='password')flags.push('protected')
   const name=[(role+' '+label).replace(/\s+/g,' ').trim().slice(0,110),...flags].join(' ')
   if(!name.toLowerCase().includes(q))continue
   if(offset>0){offset--;continue}
   if(rows.length>=Math.min(limit||18,35)){rows.push('…');break}
   const key=state.prefix+'-'+(++state.n)
   state.refs.set(key,el)
   rows.push(key+' '+name)
  }
  return {text:rows.join('\n')||'(empty)'}
 }
 const el=state.refs.get(rest[0]),value=rest.slice(1).join(' ')
 if(!el?.isConnected||el.matches(':disabled,[aria-disabled=true]')||!el.getClientRects().length||getComputedStyle(el).visibility!=='visible')return {error:'Refresh view'}
 if(el.matches('input[type=password]'))return {error:'Protected password field'}
 if(['fill','select','check'].includes(op)){
  const active=el.getRootNode().activeElement
  if(active===el||el.contains(active))return {error:'Field in use. Leave this field first.'}
  if(el.matches('[aria-readonly=true]'))return {error:'Read only field'}
 }
 if(op==='check'){
  const native=el.matches('input[type=checkbox]')
  if(!native&&!el.matches('[role=checkbox],[role=switch]'))return {error:'Expected checkbox or switch'}
  const current=()=>native?(el.indeterminate?'mixed':String(el.checked)):el.getAttribute('aria-checked')
  const expected=String(value==='on')
  if(!['on','off'].includes(value)||!['false','true'].includes(current()))return {error:'Unknown checkbox state'}
  if(current()!==expected)el.click()
  if(!el.isConnected||current()!==expected)return {uncertain:true,text:'Check state not confirmed. Refresh view.'}
  return {verified:true}
 }
 if(op==='ref'){
  const a=el.closest('a[href]')
  return a?{href:a.href}:{error:'No link'}
 }
 if(op==='click'||op==='download'){
  const link=el.closest('a[href]')
  if(link){
   if(op==='download'||link.hasAttribute('download')){
    if(!downloads)return {error:'Downloads unavailable'}
    if(deadline)return {error:'Downloads outside task scope'}
    if(link.protocol==='blob:'||link.protocol==='data:'){
     const a=document.createElement('a')
     a.href=link.href;a.download=link.download||'';a.click()
     return {triggered:op==='download'}
    }
    return {file:link.href,name:link.download}
   }
   if(link.origin!==origin)return {error:'External link: use ref for connector or dl for file'}
   location.assign(link.href)
  }else{
   if(el.closest('[target]:not([target="_self"]),[formtarget]')||el.form?.target&&el.form.target!=='_self'||el.type==='file')return {error:'May open another window'}
   el.click()
   if(op==='download')return {triggered:true}
  }
 }else if(op==='fill'||op==='select'){
  if(op==='select'&&el instanceof HTMLSelectElement){
   const opt=Array.from(el.options).find(o=>o.label===value)
   if(!opt)return {error:'Unknown option'}
   el.value=opt.value
  }else if(op==='fill'&&el.isContentEditable){
   if(el.parentElement?.isContentEditable||[...el.children].some(child=>child.localName!=='br'))
    return {error:'Only simple contenteditable fields supported'}
   el.textContent=value
  }else if(op==='fill'&&(el instanceof HTMLTextAreaElement||el instanceof HTMLInputElement&&/^(text|search|email|url|tel|number)$/.test(el.type))&&!el.readOnly){
   Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,value)
  }else return {error:'Unsupported field'}
  el.dispatchEvent(new Event('input',{bubbles:true}))
  el.dispatchEvent(new Event('change',{bubbles:true}))
 }else return {error:'Unsupported background action'}
 return {}
}



