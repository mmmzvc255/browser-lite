'use strict'
const { createRequire } = require('node:module')
const { createInterface } = require('node:readline')
const { existsSync } = require('node:fs')
const { join } = require('node:path')
const runBackground = require('./background.cjs')
const version = require('./plugin.json').version
let chromium
try { ({chromium}=require('playwright-core')) }
catch { ({chromium}=createRequire(process.execPath)('playwright-core')) }

const tool={name:'browser',description:'Chrome: bg stop/status/caps, bg update [status|check|now|on|off] for local extension releases, bg result requestId, bg tabs [filter], bg file N, bg files [state], bg compare ID ID -- label. bg find/duplicates, bg open URL window=N, bg group preview/apply, bg undo. bg ID then mute/pin on|off or back/forward/reload. bg ID then frames, or optional frame N then extract table N [rows=20], extract links, check ID on|off. bg ID or bg popup [seconds] then f ID text, c ID. Tabs: s ID label, scroll px, dl ID, ref [ID]. End v/r/d [filter] or wait/expect text|gone|enabled|navigation ms [value].',
 inputSchema:{type:'object',properties:{steps:{type:'string'},requestId:{type:'string',pattern:'^[a-zA-Z0-9_-]{1,64}$',description:'Unique ID for a bg tab batch. Reuse only to query the same operation in this session.'},offset:{type:'integer',minimum:0,description:'Skip matches (read: characters)'},limit:{type:'integer',minimum:1,description:'Background: 12 controls or 600 chars'}},required:['steps'],additionalProperties:false}}
let browser,ctx,page,serial=0,tabId=0
const tabs=new Map(), refs=new Map()
const clean=s=>s.replace(/\s+/g,' ').trim()
const txt=s=>({type:'text',text:s})
async function clear(){
 const old=[...refs.values()]
 refs.clear()
 await Promise.allSettled(old.map(h=>h.dispose()))
}
const pending=new Set(), saved=[]
async function persist(download){
 const fs=require('node:fs/promises')
 const {basename,parse}=require('node:path')
 const dir=join(require('node:os').homedir(),'Downloads')
 const name=basename(download.suggestedFilename()).replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').replace(/[. ]+$/,'')||'file'
 const {name:stem,ext}=parse(name)
 const src=await download.path()
 await fs.mkdir(dir,{recursive:true})
 for(let i=0;i<1000;i++){
  const path=join(dir,i?stem+' ('+i+')'+ext:name)
  try{await fs.copyFile(src,path,fs.constants.COPYFILE_EXCL);return 'Saved '+path}
  catch(e){if(e.code!=='EEXIST')throw e}
 }
 throw Error('Name collision')
}
function register(p){
 p.on('download',d=>{
  const job=persist(d).catch(e=>'Download failed: '+e.message.slice(0,120)).then(m=>{
   pending.delete(job);saved.push(m);if(saved.length>10)saved.shift()
  })
  pending.add(job)
 })
 tabs.set(++tabId,p)
 p.on('close',()=>{ for(const [id,t] of tabs) if(t===p) tabs.delete(id) })
 p.setDefaultTimeout(4000)
 p.setDefaultNavigationTimeout(15000)
}
async function start(){
 if(!browser?.isConnected()){
  const exe=['Google/Chrome/Application/chrome.exe','Microsoft/Edge/Application/msedge.exe'].flatMap(f=>
    [process.env.ProgramFiles,process.env['ProgramFiles(x86)'],process.env.LOCALAPPDATA].filter(Boolean).map(d=>join(d,f))).find(existsSync)
  browser=await chromium.launch({executablePath:exe,headless:false})
  ctx=await browser.newContext({viewport:null,acceptDownloads:true})
  ctx.on('page',register)
 }
 if(!page || page.isClosed()){
  await clear()
  page=[...tabs.values()].at(-1) || await ctx.newPage()
 }
}
async function stop(){
 await Promise.all([...pending])
 await clear()
 await browser?.close()
 tabs.clear()
 browser=ctx=page=null
}
function header(p){
 const id=[...tabs].find(([,t])=>t===p)?.[0]
 return (p===page?'*':'')+id+' '+p.url().split(/[?#]/)[0].slice(0,120)
}
async function view(filter,offset,limit){
 await clear()
 const lines=[header(page)+(tabs.size>1?' ('+tabs.size+' tabs)':'')]
 let remaining=Math.min(limit||18,60),budget=2000
 for(const frame of page.frames()){
  if(frame.isDetached()) continue
  const list=await frame.evaluateHandle(({q,skip,count})=>{
   const out=[],seen=new Set()
   const visit=root=>{
    for(const e of root.querySelectorAll('*')){
     if(out.length>=count+1) return
     if(e.shadowRoot) visit(e.shadowRoot)
     if(!e.matches('a[href],button,input,textarea,select,summary,[contenteditable=true],[onclick],[tabindex],[role]')) continue
     const role=e.getAttribute('role')|| (e.localName==='input'?e.type:e.localName)
     if(!e.matches('a[href],button,input,textarea,select,summary,[contenteditable=true],[onclick],[tabindex]') &&
       !/^(link|button|tab|checkbox|radio|switch|textbox|combobox|option|menuitem|slider|treeitem)$/.test(role)) continue
     if(!e.getClientRects().length || getComputedStyle(e).visibility!=='visible') continue
     const label=(e.getAttribute('aria-labelledby')||'').split(' ').map(id=>e.ownerDocument.getElementById(id)?.innerText).join(' ').trim()
     const name=e.getAttribute('aria-label')||label||e.labels?.[0]?.innerText||e.placeholder||
      (e.localName==='select'?Array.from(e.options,o=>o.text).join('|'):e.innerText)||e.title||e.alt||
      (['submit','button'].includes(e.type)?e.value:'')||e.name||e.querySelector('img')?.alt||''
     const line=(role+' '+name+(e.checked?' ✓':'')+(e.matches(':disabled,[aria-disabled=true]')?' disabled':'')).replace(/\s+/g,' ').trim()
     if(!line.toLowerCase().includes(q)) continue
     if(seen.size<skip){seen.add(e);continue}
     out.push({e,line:line.slice(0,90)})
    }
   }
   visit(document)
   return {out,skipped:seen.size}
  },{q:filter.toLowerCase(),skip:offset,count:remaining})
  try{
   const {labels,skipped}=await list.evaluate(x=>({labels:x.out.map(o=>o.line),skipped:x.skipped}))
   offset-=skipped
   for(const [i,label] of labels.entries()){
    if(!remaining || budget<label.length+10) return lines.concat('… more').join('\n')
    refs.set(++serial,await list.evaluateHandle((x,i)=>x.out[i].e,i))
    lines.push(serial+' '+label)
    remaining--;budget-=label.length+10
   }
  }finally{await list.dispose()}
 }
 return lines.join('\n')
}
async function read(filter,offset,limit){
 const max=Math.min(limit||900,5000)
 let result=''
 for(const frame of page.frames()){
  if(frame.isDetached()) continue
  const part=await frame.evaluate(({q,skip,n})=>{
   let s=document.body?.innerText||''
   if(q) s=s.split('\n').filter(l=>l.toLowerCase().includes(q)).join('\n')
   s=s.replace(/[ \t]+/g,' ').replace(/\n+/g,'\n').trim()
   return [s.length,s.slice(skip,skip+n)]
  },{q:filter.toLowerCase(),skip:offset,n:max+1-result.length})
  offset=Math.max(0,offset-part[0])
  if(part[1]) result+=(result?'\n':'')+part[1]
  if(result.length>max) break
 }
 return result.slice(0,max)+(result.length>max?'…':'')||'(empty)'
}
async function run({steps,offset=0,limit,requestId}){
 if(/^(live|attach|current|chrome)\b/i.test(steps.trim())) throw Error('Use bg tabs. No window started.')
 const cmds=steps.trim().split(/\r?\n/).filter(Boolean)
 if(cmds.length>30 || !cmds.length || !Number.isSafeInteger(offset)||offset<0||
   (limit!==undefined&&(!Number.isSafeInteger(limit)||limit<1))) throw Error('Use 1–30 steps and valid bounds')
 if(/^bg\b/.test(cmds[0]))return runBackground({steps,limit,offset,requestId})
 if(requestId!==undefined)throw Error('requestId only supports background tabs')
 if(cmds.shift()!=='private'||!cmds.length) throw Error('Use bg tabs or bg ID. Isolated window requires private prefix.')
 let i=0
 try{
  for(const line of cmds){
   i++
   const [op,...parts]=line.trimStart().split(' '),arg=parts.join(' '),id=Number(parts[0]),value=parts.slice(1).join(' ')
   if(op==='stop'){await stop();return [txt('stopped')]}
   if(op==='files')return [txt(saved.splice(0).concat(pending.size?['Pending '+pending.size]:[]).join('\n')||'(empty)')]
   await start()
   const h=refs.get(id)
   if(['click','hover','fill','select','dl','download'].includes(op)&&!h) throw Error('Unknown ID. Request view')
   switch(op){
    case 'open':case 'new':{
     if(arg && !/^https?:\/\//i.test(arg)) throw Error('HTTP(S) URL required')
     if(!arg&&op==='open') throw Error('URL required')
     await clear()
     if(op==='new') page=await ctx.newPage()
     if(arg) await page.goto(arg,{waitUntil:'domcontentloaded'})
     break
    }
    case 'tabs':return [txt([...tabs.values()].map(header).join('\n').slice(0,2000))]
    case 'tab':if(!tabs.has(id)) throw Error('Unknown tab')
     await clear();page=tabs.get(id);await page.bringToFront();break
    case 'close':await clear();await page.close();if(!tabs.size)return [txt('closed')];await start();break
    case 'back':case 'forward':case 'reload':
     await clear();await page[{back:'goBack',forward:'goForward',reload:'reload'}[op]]({waitUntil:'domcontentloaded'});break
    case 'dl':case 'download':{
     const event=page.waitForEvent('download',{timeout:5000}).catch(()=>null)
     await h.click()
     if(!await event)return [txt('Click sent. Check files before retrying.')]
     await Promise.race([Promise.all([...pending]),new Promise(resolve=>setTimeout(resolve,2000).unref())])
     return [txt(saved.splice(0).join('\n')||'Pending. Check files')]
    }
    case 'hover':case 'click':await h[op]();break
    case 'fill':await h.fill(value);break
    case 'select':await h.selectOption({label:value});break
    case 'key':await page.keyboard.press(arg);break
    case 'type':await page.keyboard.insertText(arg);break
    case 'scroll':await page.mouse.wheel(0,Number(arg));await page.waitForTimeout(100);break
    case 'tap':await page.mouse.click(id,Number(value));break
    case 'wait':await page.getByText(arg,{exact:false}).first().waitFor({state:'visible',timeout:8000});break
    case 'view':return [txt(await view(arg,offset,limit))]
    case 'read':return [txt(await read(arg,offset,limit))]
    case 'quiet':return [txt('ok')]
    case 'shot':return [{type:'image',mimeType:'image/jpeg',data:(await page.screenshot({type:'jpeg',quality:65,scale:'css'})).toString('base64')}]
    default:throw Error('Unknown command')
   }
  }
  await start()
  return [txt(await view('',offset,limit))]
 }catch(e){throw Error('Step '+i+': '+clean(e.message.split('\n')[0]).slice(0,160)+'. Check state before retrying.')}
}
let stopEpoch=0
async function dispatch(r,epoch){
 const send=o=>console.log(JSON.stringify({jsonrpc:'2.0',id:r.id,...o}))
 if(r.id===undefined)return
 switch(r.method){
  case 'initialize':return send({result:{protocolVersion:['2024-11-05','2025-03-26','2025-06-18','2025-11-25'].includes(r.params.protocolVersion)?r.params.protocolVersion:'2025-06-18',capabilities:{tools:{}},serverInfo:{name:'browser-lite',version}}})
  case 'ping':return send({result:{}})
  case 'tools/list':return send({result:{tools:[tool]}})
  case 'tools/call':
   try{
    if(r.params.name!=='browser')throw Error('Unknown tool')
    if(epoch!==stopEpoch && /^bg\b/.test(r.params.arguments.steps.trim()))throw Error('Cancelled by bg stop')
    return send({result:{content:await run(r.params.arguments)}})
   }catch(e){return send({result:{isError:true,content:[txt(e.message)]}})}
  default:return send({error:{code:-32601,message:'Method not found'}})
 }
}
;(async()=>{
 let queue=Promise.resolve()
 for await(const line of createInterface({input:process.stdin,crlfDelay:Infinity})){
  try{
   const r=JSON.parse(line)
   const urgent=r.id!==undefined&&r.method==='tools/call'&&r.params?.name==='browser'&&
     r.params.arguments?.steps?.trim()==='bg stop'&&r.params.arguments.requestId===undefined
   if(urgent){
    const stopping=dispatch(r,++stopEpoch)
    queue=Promise.allSettled([queue,stopping])
   }else{
    const epoch=stopEpoch
    queue=queue.then(()=>dispatch(r,epoch)).catch(e=>console.error(e.message))
   }
  }catch(e){console.error(e.message)}
 }
 await queue
 await stop()
})()






