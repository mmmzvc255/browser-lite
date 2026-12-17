'use strict'

// Injected in the extension's isolated world. No new requests, scroll or screenshots.
async function figurePage(spec){
  const {session,href,until,id,crop,verify}=spec
  const stale=()=>document.prerendering||location.href!==href||Date.now()>=until
  if(stale())return {error:'stale'}
  const visible=e=>e?.isConnected && !e.closest('[hidden],[aria-hidden=true]') &&
    e.getClientRects().length && e.checkVisibility({opacityProperty:true,visibilityProperty:true})
  const clean=s=>(s||'').replace(/\s+/gu,' ').trim()
  function describe(img){
    const figure=img.closest('figure')
    const explicit=figure?Array.from(figure.querySelectorAll(':scope > figcaption')):[]
    const described=(img.getAttribute('aria-describedby')||'').trim().split(/\s+/).slice(0,8)
      .filter(Boolean).map(key=>document.getElementById(key))
    const anchor=figure||img.closest('picture')||img
    const adjacent=[anchor.previousElementSibling,anchor.nextElementSibling]
    for(const [source,nodes] of [['figcaption',explicit],['aria-describedby',described],['nearby',adjacent]]){
      const candidates=source==='nearby'?nodes.filter(e=>
        e?.matches('p,div,span,small,figcaption') && !e.querySelector('img') &&
        /^(?:рис(?:унок|\.)?|fig(?:ure|\.)?)\s*№?\s*\d/iu.test(clean(e.textContent))):nodes
      const texts=[...new Set(candidates.filter(visible).map(e=>clean(e.innerText)).filter(Boolean))]
      if(texts.length>1)return {captionSource:'ambiguous'}
      if(texts.length)return {caption:texts[0],captionSource:source}
    }
    return {}
  }
  const key='browserLiteFigureRefs'
  if(globalThis[key]?.session!==session){
    if(id)return {error:'stale'}
    globalThis[key]={session,refs:new Map()}
  }
  const store=globalThis[key], refs=store.refs
  const expire=()=>{
    clearTimeout(store.timer)
    for(const [k,v] of refs)if(v.until<=Date.now()||!v.img.isConnected)refs.delete(k)
    if(refs.size)store.timer=setTimeout(expire,Math.max(1,refs.values().next().value.until-Date.now()+1))
  }
  expire()
  if(!id){
    if(!store.bound){
      addEventListener('pagehide',()=>{refs.clear();clearTimeout(store.timer);store.bound=false},{once:true})
      store.bound=true
    }
    const figures=[]
    let skipped=0,more=false,partial=!!document.querySelector('iframe,canvas,embed,object'),clipped=false
    const images=document.images
    for(let i=0;i<images.length;i++){
      if(i>=10000){partial=true;break}
      const img=images[i]
      if(!visible(img))continue
      if(skipped<spec.offset){skipped++;continue}
      if(figures.length>=spec.limit){more=true;break}
      const {caption,captionSource}=describe(img)
      const alt=clean(img.alt)
      if(caption?.length>180||alt.length>120)clipped=true
      const handle='f'+crypto.getRandomValues(new Uint32Array(1))[0].toString(16).padStart(8,'0')
      const width=img.naturalWidth,height=img.naturalHeight
      const status=img.complete&&width&&height?'ready':'not_loaded'
      const label=caption?.slice(0,180)
      const altText=alt.slice(0,120)||undefined
      refs.set(handle,{img,src:img.currentSrc,href,until,caption:label,captionSource,alt:altText})
      if(refs.size>128)refs.delete(refs.keys().next().value)
      figures.push({id:handle,caption:label,captionSource,alt:altText,width,height,status})
    }
    expire()
    return {figures,nextOffset:more?spec.offset+figures.length:null,partial:partial||undefined,clipped:clipped||undefined}
  }
  const ref=refs.get(id)
  if(!ref)return {error:'stale'}
  const img=ref.img
  const valid=()=>{
    if(stale()||globalThis[key]!==store||Date.now()>=ref.until||ref.href!==href||
       !visible(img)||img.currentSrc!==ref.src)return false
    const {caption,captionSource}=describe(img)
    return caption?.slice(0,180)===ref.caption&&captionSource===ref.captionSource&&
      (clean(img.alt).slice(0,120)||undefined)===ref.alt
  }
  if(!valid())return {error:'stale'}
  if(verify)return {verified:true}
  if(!img.complete||!img.naturalWidth||!img.naturalHeight)return {error:'not_loaded'}
  const [x,y,width,height]=crop||[0,0,img.naturalWidth,img.naturalHeight]
  if(width<1||height<1||x+width>img.naturalWidth||y+height>img.naturalHeight)return {error:'Invalid crop'}
  if(width>8192||height>8192||width*height>4194304)return {error:'Too large. Use crop=x,y,w,h'}
  const canvas=document.createElement('canvas')
  let timer
  try{
    const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('timeout')),4000)})
    await Promise.race([img.decode(),timeout])
    if(!valid())return {error:'stale'}
    canvas.width=width
    canvas.height=height
    const ctx=canvas.getContext('2d')
    if(!ctx)return {error:'unsupported'}
    ctx.drawImage(img,x,y,width,height,0,0,width,height)
    const png=await Promise.race([new Promise(resolve=>canvas.toBlob(resolve,'image/png')),timeout])
    if(!png)return {error:'unsupported'}
    if(png.size>3145728)return {error:'Too large. Use crop=x,y,w,h'}
    const reader=new FileReader()
    const encoded=new Promise((resolve,reject)=>{
      reader.onload=()=>resolve(reader.result.split(',')[1])
      reader.onerror=()=>reject(Error('unsupported'))
      reader.readAsDataURL(png)
    })
    const data=await Promise.race([encoded,timeout])
    return valid()?{width,height,data}:{error:'stale'}
  }catch(e){
    return {error:e.name==='SecurityError'?'blocked':e.message==='timeout'?'timeout':'unsupported'}
  }finally{clearTimeout(timer);canvas.width=0}
}

// Native messages have a hard 64 KiB limit including the outer JSON envelope.
const figureTransfers=new Map()
function dropFigures(tabId){
  for(const [key,t] of figureTransfers)if(tabId===undefined||t.tabId===tabId){
    clearTimeout(t.timer)
    figureTransfers.delete(key)
  }
}
webext.tabs.onRemoved.addListener(id=>dropFigures(id))
webext.tabs.onUpdated.addListener((id,change)=>{
  if(change.url!==undefined||change.status==='loading'||change.discarded)dropFigures(id)
})
function figureReply(value){
  const text=JSON.stringify(value)
  if(new TextEncoder().encode(JSON.stringify({text})).length>58000)throw Error('Shorten figure list')
  return text
}
async function extractFigures(tab,scope,req,line,check){
  if(adapter.identity().browser!=='Chrome'||req.featureSession!==generation)throw Error('Figures unavailable')
  const session=generation,tabId=tab.id,href=scope.url
  const until=Math.min(Date.now()+120000,grant?.until||Infinity)
  const target=scope.documentId?{tabId,documentIds:[scope.documentId]}:{tabId}
  const run=async spec=>{
    check()
    const [frame]=await webext.scripting.executeScript({target,func:figurePage,args:[{session,href,until,...spec}]})
    check()
    if(!frame?.result||frame.result.error)throw Error(frame?.result?.error||'stale')
    return frame
  }
  if(line==='extract figures'){
    const {offset=0,limit=8}=req
    if(!Number.isSafeInteger(offset)||offset<0||!Number.isInteger(limit)||limit<1||limit>16)
      throw Error('Use 1–16 figures and a valid offset')
    return figureReply((await run({offset,limit})).result)
  }
  const match=/^extract figure (f[a-f0-9]{8})(?: crop=(\d{1,7},\d{1,7},\d{1,7},\d{1,7}))?$/.exec(line)
  if(!match)throw Error('Use extract figures or extract figure ID [crop=x,y,w,h]')
  const id=match[1]
  let transfer
  if(req.part){
    const {token,index}=req.part
    transfer=figureTransfers.get(token)
    if(!transfer||transfer.session!==session||transfer.tabId!==tabId||transfer.frameId!==req.frameId||
        transfer.line!==line||transfer.index!==index||transfer.until<=Date.now())throw Error('stale')
    const frame=await run({id,verify:true})
    if(frame.documentId!==transfer.documentId||figureTransfers.get(token)!==transfer)throw Error('stale')
    clearTimeout(transfer.timer)
    figureTransfers.delete(token)
  }else{
    const {documentId,result}=await run({id,crop:match[2]?.split(',').map(Number)})
    const {width,height,data}=result
    const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(data))
    const hash=Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('')
    if((await run({id,verify:true})).documentId!==documentId)throw Error('stale')
    transfer={tabId,session,documentId,frameId:req.frameId,line,index:0,width,height,data,hash,
      until:Math.min(until,Date.now()+20000)}
  }
  check()
  if(Date.now()>=transfer.until)throw Error('stale')
  const {index,width,height,data,hash}=transfer
  const chunk=data.slice(index*56000,(index+1)*56000)
  let token
  if((index+1)*56000<data.length){
    if(figureTransfers.size>=4)throw Error('Too many figure transfers')
    token=crypto.randomUUID()
    transfer.index++
    transfer.timer=setTimeout(()=>figureTransfers.delete(token),transfer.until-Date.now())
    figureTransfers.set(token,transfer)
  }
  return figureReply({id,index,width,height,size:data.length,hash,chunk,token})
}
