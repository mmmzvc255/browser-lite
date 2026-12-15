'use strict'
// A recipe is a small, user-authored read plan. No URLs, selectors, stored handles or field values.
function labelOnly(value){
  const s=typeof value==='string'?value.trim():''
  if(!/^[\p{L}][\p{L}\p{M} ._–-]{0,47}$/u.test(s)||/[a-zA-Z]{25}/.test(s))
    throw Error('Введите короткую подпись без кодов, адресов и цифр')
  return s
}
function recipe(name,raw){
  name=labelOnly(name)
  if(!Array.isArray(raw)||!raw.length||raw.length>6)throw Error('Нужно от 1 до 6 шагов')
  const steps=raw.map((line,i)=>{
    const text=String(line).trim()
    const match=/^(wait|button|read|table|links|confirm)(?: (.+))?$/.exec(text)
    if(!match)throw Error('Неизвестный шаг '+(i+1))
    const [,op,value]=match
    if(i===raw.length-1?!['read','table','links','confirm'].includes(op):!['wait','button'].includes(op))
      throw Error('Сначала условия, затем один результат')
    if(op==='table'&&/^[1-9]\d?$/.test(value))return text
    if(op==='links'&&!value||op==='read'&&!value)return op
    if(['read','button','wait','confirm'].includes(op))return op+' '+labelOnly(value)
    throw Error('Проверьте параметры шага '+(i+1))
  })
  return {name,steps}
}
async function flowList(){
  const raw=(await webext.storage.local.get({recipes:[]})).recipes||[]
  return raw.slice(0,20).map(item=>recipe(item.name,item.steps))
}
async function saveFlow(input){
  const plan=recipe(input.name,input.steps)
  const list=await flowList()
  const i=list.findIndex(f=>f.name===plan.name)
  if(i>=0)list[i]=plan
  else if(list.length<20)list.push(plan)
  else throw Error('Сохранено уже 20 сценариев')
  await webext.storage.local.set({recipes:list})
  return list
}
async function deleteFlow(name){
  const recipes=(await flowList()).filter(f=>f.name!==name)
  await webext.storage.local.set({recipes})
  return recipes
}
function findFlowControl(label,href,action,deadline){
  if(location.href!==href||document.prerendering)return 'changed'
  const controls=[]
  const scan=root=>{
    for(const el of root.querySelectorAll('*')){
      if(el.shadowRoot)scan(el.shadowRoot)
      if(!el.matches('button,[role=button],input[type=button]')||!el.getClientRects().length||
         getComputedStyle(el).visibility!=='visible')continue
      const refs=(el.getAttribute('aria-labelledby')||'').split(/\s+/).map(key=>root.getElementById(key)?.textContent).join(' ').trim()
      const name=(refs||el.getAttribute('aria-label')||el.innerText||el.value||'').replace(/\s+/g,' ').trim()
      if(name===label)controls.push(el)
    }
  }
  scan(document)
  if(controls.length>1)return 'ambiguous'
  if(!controls.length)return 'missing'
  const el=controls[0]
  if(el.matches(':disabled,[aria-disabled=true]')||el.closest('a, [formtarget], [target]'))return 'disabled'
  if(action){
    if(Date.now()>=deadline)return 'timeout'
    el.click()
    return 'dispatched'
  }
  return 'matched'
}
async function runRecipe(id,name,req,check,session,ui=false,progress=[],binding=null){
  const plan=binding?.plan??(await flowList()).find(f=>f.name===name)
  if(!plan)throw Error('Unknown scenario')
  const confirm=plan.steps.at(-1).startsWith('confirm ')
  if(confirm&&!ui)throw Error('This scenario requires confirmation in the side panel')
  if(confirm&&grant?.mode==='read')throw Error('Read-only task')
  const until=binding?.until??Date.now()+15000
  const verify=()=>{check();if(Date.now()>=until)throw Error('Timeout')}
  const tab=await webTab(id,verify)
  if(tab.discarded||tab.frozen||tab.status!=='complete')throw Error('Page unavailable')
  const href=tab.url,origin=new URL(href).origin
  if(binding&&binding.href!==href)throw Error('Page changed')
  const [doc]=await webext.scripting.executeScript({target:{tabId:id},func:inspectFrame})
  verify()
  if(!doc?.documentId||doc.result?.url!==href)throw Error('Page changed')
  if(binding?.documentId&&binding.documentId!==doc.documentId)throw Error('Document changed')
  if(binding)binding.documentId=doc.documentId
  const documentId=doc.documentId,target={tabId:id,documentIds:[documentId]}
  for(const [i,line] of plan.steps.entries()){
    const item={step:i+1,state:'pending'}
    progress.push(item)
    const [op,...rest]=line.split(' '),arg=rest.join(' ')
    const expires=Math.min(until,Date.now()+5000)
    try{
      for(;;){
        const current=await webTab(id,verify)
        verify()
        if(current.url!==href)throw Error('Page changed')
        if(op==='table'||op==='links'||op==='read'){
          const value=op==='read'?await invoke(id,line,origin,req.limit||600,req.offset||0,session,verify,href,documentId):
            {text:await extract(current,{url:href,documentId},'extract '+line,req.limit,req.offset||0,verify)}
          verify()
          if(typeof value?.text!=='string')throw Error(value?.error||'Cannot read result')
          item.state='verified'
          return {output:value.text}
        }
        let status
        if(op==='wait'){
          const [frame]=await webext.scripting.executeScript({target,func:checkCondition,args:['text',arg,session,href]})
          if(frame?.result?.error)throw Error('Page changed')
          status=frame?.result?.match?'matched':'missing'
        }else{
          const [frame]=await webext.scripting.executeScript({target,func:findFlowControl,args:[arg,href,false,0]})
          status=frame?.result
        }
        verify()
        if(status==='matched'){
          item.state='verified'
          if(op==='confirm'){
            const token=remember({type:'flow',id,href,documentId,label:arg,session})
            return {token,label:arg,id,origin}
          }
          break
        }
        if(status!=='missing')throw Error(status||'Document changed')
        if(Date.now()>=expires)throw Error('Timeout')
        await sleep(Math.min(175,expires-Date.now()))
      }
    }catch(error){
      item.state='rejected'
      throw Error('Step '+(i+1)+': '+(/ambiguous|Timeout|changed|OFF|scope|disabled/.test(error.message)?error.message:'Document unavailable'))
    }
  }
}
async function flowTask(job,id,name,req,session,check){
  const result=await runRecipe(id,name,req,check,session,false,job.public.steps)
  check()
  job.output=result.output
  job.cleanup=setTimeout(()=>{delete job.output},15000)
  job.public.state='verified'
}
function sessionCheck(session){
  checkTime()
  if(!enabled||generation!==session)throw Error('OFF')
}
async function panelFlow(input){
  const session=generation,check=()=>sessionCheck(session)
  check()
  const entry=logStart('flow',input.id)
  try{
    const result=await updater.activity(()=>runRecipe(input.id,input.name,{},check,session,true))
    check()
    logEnd(entry,result.token?'confirmation':'verified')
    return result
  }catch(error){logEnd(entry,'rejected',error.message);throw error}
}
async function confirmFlow({token}){
  const p=take(token,'flow'),check=()=>sessionCheck(p.session)
  check()
  if(grant?.mode==='read')throw Error('Read-only task')
  const tab=await webTab(p.id,check)
  if(tab.url!==p.href)throw Error('Page changed')
  check()
  const entry=logStart('click',p.id)
  try{
    const [result]=await webext.scripting.executeScript({target:{tabId:p.id,documentIds:[p.documentId]},
      func:findFlowControl,args:[p.label,p.href,true,Math.min(p.until,grant?.until||Infinity)]})
    if(result?.result!=='dispatched')throw Error(result?.result||'Document changed')
    logEnd(entry,'dispatched')
    return 'dispatched'
  }catch(error){logEnd(entry,'unknown',error.message);throw error}
}
