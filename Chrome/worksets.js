'use strict'
// Only panel messages can change local sets. No tab titles or stripped URLs are saved.
function publicPage(href){
  if(typeof href!=='string'||href.length>512||!usable({url:href}))return null
  const url=new URL(href)
  if(url.username||url.password||href.includes('?')||href.includes('#'))return null
  const path=url.pathname
  if(!/^\/[a-zA-Z0-9._/-]*$/.test(path)||path.includes('//'))return null
  const sensitive=/(?:^|[./_-])(?:key|auth|oauth|login|password|reset|invite|share|signed|session|download|account|profile|users?|people|mail|private|temporary|temp|magic|callback|verify|access|logout|signin|signout|unsubscribe|delete|remove|confirm|passwordless|tickets?|credentials?|email|phones?|contacts?|otp|sso|bearer|secrets?|tokens?|redeem)(?:[./_-]|$)/i
  if(/^(?:t\.co|bit\.ly|tinyurl\.com|goo\.gl|clck\.ru|t\.me)$/i.test(url.hostname))return null
  if(sensitive.test(url.hostname+path)||/\d{5}|[a-z0-9_-]{24,}/i.test(url.hostname+path))return null
  if(path.split('/').some(part=>/[a-z]/i.test(part)&&/\d/.test(part)&&part.length>=10))return null
  return url.href
}
function allowWorksets(session){
  sessionCheck(session)
  if(restricted())throw Error('Для наборов нужен обычный режим')
}
async function listWorksets(){
  const {worksets}=await webext.storage.local.get({worksets:[]})
  return worksets
}
async function previewSet({tabs}){
  const session=generation
  allowWorksets(session)
  if(!Array.isArray(tabs)||!tabs.length||tabs.length>20)throw Error('Выберите от 1 до 20 вкладок')
  const pages=await Promise.all(tabs.map(async id=>{
    const tab=await webTab(id,()=>allowWorksets(session))
    return {id,url:publicPage(tab.url)}
  }))
  allowWorksets(session)
  const urls=[...new Set(pages.map(page=>page.url).filter(Boolean))]
  const token=urls.length?remember({type:'workset',session,urls}):null
  return {token,urls,excluded:pages.filter(page=>!page.url).map(page=>page.id)}
}
let setQueue=Promise.resolve()
function changeWorkset(input){
  const session=generation
  const job=setQueue.then(()=>updater.activity(()=>applyWorkset(input,session)))
  setQueue=job.catch(()=>{})
  return job
}
async function applyWorkset(input,session){
  const sets=await listWorksets()
  const check=()=>allowWorksets(session)
  check()
  if(input.type==='saveSet'){
    const name=labelOnly(input.name)
    if(sets.length>=20)throw Error('Сохранено уже 20 наборов')
    if(sets.some(set=>set.name===name))throw Error('Выберите другое название')
    const plan=take(input.token,'workset')
    if(plan.session!==session)throw Error('Повторите просмотр')
    sets.push({id:crypto.randomUUID(),name,urls:plan.urls})
    await webext.storage.local.set({worksets:sets})
    return sets
  }
  const set=sets.find(item=>item.id===input.id)
  if(!set)throw Error('Обновите список наборов')
  if(input.type==='deleteSet'){
    const worksets=sets.filter(item=>item.id!==input.id)
    await webext.storage.local.set({worksets})
    return worksets
  }
  const window=await webext.windows.getLastFocused({windowTypes:['normal']})
  check()
  if(window.incognito||window.type!=='normal')throw Error('Выберите обычное окно браузера')
  const result={opened:0,existing:0,skipped:0}
  for(const url of set.urls){
    check()
    if(publicPage(url)!==url){result.skipped++;continue}
    const tabs=await webext.tabs.query({windowType:'normal'})
    check()
    const addresses=tabs.filter(t=>!t.incognito).flatMap(t=>[t.url,t.pendingUrl]).filter(Boolean)
    if(addresses.includes(url)){result.existing++;continue}
    if(addresses.some(address=>address.split(/[?#]/,1)[0]===url)){
      result.skipped++
      continue
    }
    try{
      await webext.tabs.create({windowId:window.id,active:false,url})
      result.opened++
    }catch{result.skipped++}
    check()
  }
  return result
}
