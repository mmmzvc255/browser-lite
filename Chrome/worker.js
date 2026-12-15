let enabled=false, generation='', port, retries=0
const sites=['http://*/*','https://*/*']
const usable=t=>!!t&&!t.incognito&&/^https?:\/\//i.test(t.url)&&!/^https?:\/\/(chromewebstore\.google\.com\/|chrome\.google\.com\/webstore)/i.test(t.url)
async function paint(){
 const state=!enabled?'OFF':port?'ON':'!'
 await Promise.all([
  chrome.action.setBadgeText({text:state}),
  chrome.action.setBadgeBackgroundColor({color:state==='ON'?'#08794e':'#9b3030'}),
  chrome.action.setTitle({title:'Browser Lite '+state+' — '+(enabled?'остановить доступ ко всем вкладкам':'возобновить доступ к веб-вкладкам')})
 ])
}
async function setEnabled(on){
 enabled=false
 generation=crypto.randomUUID()
 await chrome.storage.local.set({enabled:on})
 enabled=on
 await paint()
 return enabled?'ON':'OFF'
}
let queue=Promise.resolve()
function transition(fn){
 const result=queue.then(fn)
 queue=result.catch(()=>{enabled=false;return paint()})
 return result
}
function connect(){
 if(port)return
 const p=port=chrome.runtime.connectNative('local.browser_lite')
 paint()
 p.onDisconnect.addListener(()=>{
  if(p!==port)return
  void chrome.runtime.lastError
  port=null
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
  enabled=(await chrome.storage.local.get({enabled:true})).enabled===true
  generation=crypto.randomUUID()
  connect()
  await paint()
 })
}
chrome.runtime.onStartup.addListener(()=>{if(!port)boot()})
chrome.runtime.onInstalled.addListener(()=>{if(!port)boot()})
chrome.action.onClicked.addListener(()=>transition(async()=>{
 if(!port){retries=0;connect()}
 await setEnabled(!enabled)
}))
boot()
async function handle({steps,limit,offset=0}){
 const [head,...lines]=steps.trim().split(/\r?\n/).filter(Boolean)
 if(head==='bg stop')return transition(()=>setEnabled(false))
 if(head==='bg status')return enabled?'ON':'OFF'
 const session=generation
 const check=()=>{if(!enabled||session!==generation)throw Error('OFF')}
 check()
 if(head==='bg tabs'||head.startsWith('bg tabs ')){
  const q=head.slice(7).trim().toLowerCase()
  const rows=[]
  let skip=offset
  const tabs=await chrome.tabs.query({url:sites,windowType:'normal'})
  check()
  for(const t of tabs){
   if(!usable(t))continue
   const u=new URL(t.url)
   const label=u.host+' '+(t.title||'').replace(/\s+/g,' ')
   if(!label.toLowerCase().includes(q))continue
   if(skip>0){skip--;continue}
   if(rows.length>=Math.min(limit||10,40)){rows.push('…');break}
   rows.push(t.id+' '+(t.active?'*':t.discarded?'~':'')+label.slice(0,90))
  }
  return rows.join('\n')||'(empty)'
 }
 if(!/^bg \d+$/.test(head)||lines.length>15)throw Error('Use bg tabs or bg ID and up to 15 steps')
 const id=Number(head.slice(3))
 let origin
 if(lines.some((line,i)=>i<lines.length-1&&/^(read|view|quiet)( |$)/.test(line)))throw Error('Observation must be last')
 if(!/^(read|view|quiet)( |$)/.test(lines.at(-1)||''))lines.push('view')
 for(const [index,line] of lines.entries()){
  check()
  const t=await chrome.tabs.get(id)
  check()
  if(!usable(t)||t.active||t.discarded||t.status!=='complete'||t.pendingUrl)throw Error('Paused before step '+(index+1))
  origin??=new URL(t.url).origin
  if(origin!==new URL(t.url).origin)throw Error('Site changed')
  const [r]=await chrome.scripting.executeScript({target:{tabId:id},func:step,args:[line,origin,limit||0,offset,session]})
  check()
  if(!r?.result||r.result.error)throw Error('Step '+(index+1)+': '+(r?.result?.error||'check page before retry'))
  if(r.result.text!==undefined)return r.result.text
 }
}
function step(line,origin,limit,offset,session){
 if(location.origin!==origin||document.visibilityState!=='hidden'||document.hasFocus())return {error:'Tab visible or changed'}
 const [op,...rest]=line.split(' '),arg=rest.join(' '),q=arg.toLowerCase()
 if(op==='quiet')return {text:'ok'}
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
  for(const el of document.querySelectorAll('button,a[href],input,textarea,select,summary,[role=button],[role=link],[contenteditable=true]')){
   if(!el.getClientRects().length||getComputedStyle(el).visibility!=='visible')continue
   const label=el.getAttribute('aria-label')||el.labels?.[0]?.innerText||el.placeholder||(el.localName==='select'?Array.from(el.options,o=>o.text).join('|'):el.innerText)||el.title||el.name||''
   const name=((el.type||el.localName)+' '+label+(el.checked?' ✓':'')+(el.disabled?' disabled':'')).replace(/\s+/g,' ').slice(0,110)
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
 if(!el?.isConnected||el.matches(':disabled')||!el.getClientRects().length)return {error:'Refresh view'}
 if(op==='click'){
  const link=el.closest('a[href]')
  if(link){
   if(link.origin!==origin||link.hasAttribute('download'))return {error:'External link or download'}
   location.assign(link.href)
  }else{
   if(el.closest('[target]:not([target="_self"]),[formtarget]')||el.form?.target&&el.form.target!=='_self'||el.type==='file')return {error:'May open another window'}
   el.click()
  }
 }else if(op==='fill'||op==='select'){
  if(op==='select'&&el instanceof HTMLSelectElement){
   const opt=Array.from(el.options).find(o=>o.label===value)
   if(!opt)return {error:'Unknown option'}
   el.value=opt.value
  }else if(op==='fill'&&(el instanceof HTMLTextAreaElement||el instanceof HTMLInputElement&&/^(text|search|email|url|tel|number)$/.test(el.type))&&!el.readOnly){
   Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,value)
  }else return {error:'Unsupported field'}
  el.dispatchEvent(new Event('input',{bubbles:true}))
  el.dispatchEvent(new Event('change',{bubbles:true}))
 }else return {error:'Unsupported background action'}
 return {}
}


