const allowed=new Map()
let port
const badge=(tabId,text)=>chrome.action.setBadgeText({tabId,text}).catch(()=>{})
function remove(id){
 if(!allowed.delete(id))return
 badge(id,'')
 if(!allowed.size&&port){port.disconnect();port=null}
}
chrome.tabs.onRemoved.addListener(remove)
chrome.tabs.onUpdated.addListener((id,change)=>{
 if(allowed.has(id)&&change.url&&new URL(change.url).origin!==allowed.get(id))remove(id)
})
chrome.action.onClicked.addListener(toggle)
function toggle(tab){
 const id=tab.id
 if(allowed.has(id))return remove(id)
 if(!/^https?:\/\//i.test(tab.url)||tab.incognito)return badge(id,'X')
 allowed.set(id,new URL(tab.url).origin)
 badge(id,'ON')
 if(port)return
 const p=port=chrome.runtime.connectNative('local.browser_lite')
 p.onDisconnect.addListener(()=>{
  if(p!==port)return
  console.warn(chrome.runtime.lastError?.message||'Disconnected')
  for(const key of allowed.keys())badge(key,'!')
  allowed.clear();port=null
 })
 p.onMessage.addListener(async req=>{
  let reply
  try{reply={text:await handle(req)}}catch(e){reply={error:e.message.slice(0,200)}}
  if(p===port)p.postMessage(reply)
 })
}
async function handle({steps,limit,offset=0}){
 const [head,...lines]=steps.trim().split(/\r?\n/).filter(Boolean)
 if(head==='bg tabs'){
  const rows=[]
  for(const id of [...allowed.keys()]){
   const t=await chrome.tabs.get(id).catch(()=>null)
   if(!t?.url||new URL(t.url).origin!==allowed.get(id)){remove(id);continue}
   rows.push(id+' '+(t.active?'paused ':'')+allowed.get(id)+' '+(t.title||'').slice(0,80))
  }
  return rows.slice(offset,offset+Math.min(limit||18,40)).join('\n').slice(0,2500)||'No matching tabs'
 }
 if(!/^bg \d+$/.test(head)||lines.length>15)throw Error('Use bg tabs or bg ID followed by up to 15 steps')
 const id=Number(head.slice(3)),origin=allowed.get(id)
 if(!origin)throw Error('Tab not shared')
 if(lines.some((line,i)=>i<lines.length-1&&/^(read|view|quiet)( |$)/.test(line)))throw Error('Observation must be last')
 if(!/^(read|view|quiet)( |$)/.test(lines.at(-1)||''))lines.push('view')
 for(const [index,line] of lines.entries()){
  const t=await chrome.tabs.get(id)
  if(t.active||t.discarded||t.status!=='complete'||allowed.get(id)!==origin||!t.url||new URL(t.url).origin!==origin)
   throw Error('Paused before step '+(index+1)+'. Check tab, loading state and access.')
  const [r]=await chrome.scripting.executeScript({target:{tabId:id},func:step,args:[line,origin,limit||0,offset]})
  if(!r?.result||r.result.error)throw Error('Step '+(index+1)+': '+(r?.result?.error||'check page before retry'))
  if(r.result.text!==undefined)return r.result.text
 }
}
function step(line,origin,limit,offset){
 if(location.origin!==origin||document.visibilityState!=='hidden'||document.hasFocus())return {error:'Tab visible or changed'}
 const [op,...rest]=line.split(' '),arg=rest.join(' '),q=arg.toLowerCase()
 if(op==='quiet')return {text:'ok'}
 if(op==='read'){
  const n=Math.min(limit||900,4500)
  const s=(document.body?.innerText||'').split('\n').filter(l=>l.toLowerCase().includes(q)).join('\n')
  return {text:s.slice(offset,offset+n)+(s.length>offset+n?'…':'')||'(empty)'}
 }
 if(op==='scroll'){window.scrollBy({top:Number(arg),behavior:'instant'});return {}}
 const state=globalThis.browserLiteState??={refs:new Map(),prefix:Array.from(crypto.getRandomValues(new Uint8Array(4)),x=>x.toString(16).padStart(2,'0')).join(''),n:0}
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


 chrome.runtime.onInstalled.addListener(async()=>{
 const t=await chrome.tabs.create({url:'http://127.0.0.1:62348/test'})
 setTimeout(async()=>{
 toggle(await chrome.tabs.get(t.id))
 setTimeout(async()=>{
 const front=await chrome.tabs.create({url:'http://127.0.0.1:62348/front'})
 setTimeout(async()=>{
 await chrome.scripting.executeScript({target:{tabId:front.id},func:()=>{window.loss=0;document.onvisibilitychange=()=>loss++;window.onblur=()=>loss++;const f=document.querySelector('input');f.focus();f.value='keep';setTimeout(()=>fetch('/check/'+[document.visibilityState,document.hasFocus(),document.activeElement.value,loss].join('-')),2400)}})
 },450)
 },2000)
 },600)
 })
 