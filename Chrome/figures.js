'use strict'

// Injected in the isolated world. Listing never loads resources or changes scroll.
async function figurePage(spec){
  const {session,href,until,id,crop,verify,page}=spec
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
  const pdfDocument=document.contentType==='application/pdf'
  const source=(node,kind)=>{
    if(kind==='pdf')return pdfDocument?href:node.data||node.src
    if(kind==='background')return getComputedStyle(node).backgroundImage
    if(kind==='svg')return node.outerHTML
    if(kind==='canvas')return node.width+'x'+node.height
    return node.currentSrc||node.src
  }
  const backgroundURL=css=>/^url\("([^"\\]+)"\)$/.exec(css)?.[1]
  const labelOf=node=>clean(node.alt||node.getAttribute('aria-label')||node.getAttribute('title'))
  const fileReader=blob=>new Promise((resolve,reject)=>{
    const reader=new FileReader()
    reader.onload=()=>resolve(reader.result.split(',')[1])
    reader.onerror=()=>reject(Error('unsupported'))
    reader.readAsDataURL(blob)
  })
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
    let skipped=0,more=false,partial=false,clipped=false,visited=0
    const walker=document.createTreeWalker(document.documentElement,NodeFilter.SHOW_ELEMENT)
    for(let img=pdfDocument?document.documentElement:walker.nextNode();img;img=pdfDocument?null:walker.nextNode()){
      if(++visited>12000){partial=true;break}
      if(img.shadowRoot||img.matches('[aria-busy=true],[data-virtualized=true]'))partial=true
      if(img.ownerSVGElement)continue
      let kind
      if(pdfDocument)kind='pdf'
      else if(img.matches('img,canvas,svg'))kind=img.localName
      else if(img.matches('embed,object,iframe')){
        if(img.getAttribute('type')==='application/pdf'||/\.pdf(?:$|[?#])/i.test(img.data||img.src||''))kind='pdf'
        else{partial=true;continue}
      }else{
        const css=getComputedStyle(img).backgroundImage
        if(!backgroundURL(css)){if(css.includes('url('))partial=true;continue}
        kind='background'
      }
      if(!visible(img))continue
      if(kind==='svg'&&(img.outerHTML.length>524288||img.querySelectorAll('*').length>3000)){partial=true;continue}
      if(skipped<spec.offset){skipped++;continue}
      if(figures.length>=spec.limit){more=true;break}
      const {caption,captionSource}=describe(img)
      const alt=labelOf(img)
      if(caption?.length>180||alt.length>120)clipped=true
      const handle='f'+crypto.getRandomValues(new Uint32Array(1))[0].toString(16).padStart(8,'0')
      const width=kind==='img'?img.naturalWidth:kind==='canvas'?img.width:Math.ceil(img.getBoundingClientRect().width)
      const height=kind==='img'?img.naturalHeight:kind==='canvas'?img.height:Math.ceil(img.getBoundingClientRect().height)
      const status=kind==='pdf'?'page_required':kind==='background'?'unverified':
        (kind!=='img'||img.complete)&&width&&height?'ready':'not_loaded'
      if(status==='not_loaded'||(kind==='img'&&img.hasAttribute('data-src')&&img.getAttribute('data-src')!==img.getAttribute('src')))partial=true
      const label=caption?.slice(0,180)
      const altText=alt.slice(0,120)||undefined
      refs.set(handle,{img,kind,src:source(img,kind),href,until,caption:label,captionSource,alt:altText})
      if(refs.size>128)refs.delete(refs.keys().next().value)
      figures.push({id:handle,kind:kind==='img'?undefined:kind,caption:label,captionSource,alt:altText,
        width:kind==='pdf'?undefined:width,height:kind==='pdf'?undefined:height,status})
    }
    expire()
    return {figures,nextOffset:more?spec.offset+figures.length:null,partial:partial||undefined,clipped:clipped||undefined}
  }
  const ref=refs.get(id)
  if(!ref)return {error:'stale'}
  const {img,kind}=ref
  const valid=()=>{
    if(stale()||globalThis[key]!==store||Date.now()>=ref.until||ref.href!==href||
       !visible(img)||source(img,kind)!==ref.src)return false
    const {caption,captionSource}=describe(img)
    return caption?.slice(0,180)===ref.caption&&captionSource===ref.captionSource&&
      (labelOf(img).slice(0,120)||undefined)===ref.alt
  }
  if(!valid())return {error:'stale'}
  if(verify)return {verified:true}
  if(kind==='pdf'){
    if(!page)return {error:'Use page=N for PDF'}
    try{
      const url=new URL(ref.src)
      if(!/^https?:$/.test(url.protocol)||url.origin!==location.origin||url.username||url.password||
        /^(drive|docs)\.google\.com$/i.test(url.hostname))
        return {error:'PDF blocked: same-origin HTTP(S) only'}
      const response=await fetch(url.href,{mode:'same-origin',credentials:'omit',redirect:'error',
        referrerPolicy:'no-referrer',signal:AbortSignal.timeout(5000)})
      if(!response.ok)return {error:'PDF unavailable: HTTP '+response.status}
      if(!/^application\/pdf(?:;|$)/i.test(response.headers.get('Content-Type')||''))return {error:'Expected application/pdf'}
      const reader=response.body.getReader(),chunks=[]
      let size=0
      for(;;){
        const {value,done}=await reader.read()
        if(done)break
        size+=value.length
        if(size>6291456||stale()){
          await reader.cancel()
          return {error:size>6291456?'PDF exceeds 6 MiB':'stale'}
        }
        chunks.push(value)
      }
      if(!valid())return {error:'stale'}
      const data=await fileReader(new Blob(chunks))
      if(!data.startsWith('JVBERi0'))return {error:'Invalid PDF'}
      return valid()?{data,format:'pdf'}:{error:'stale'}
    }catch(e){return {error:e.name==='TimeoutError'?'PDF timeout':'PDF blocked: viewer, network or redirect'}}
  }
  if(page)return {error:'page=N requires a PDF'}
  const canvas=document.createElement('canvas')
  let timer
  try{
    const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('timeout')),4000)})
    let image=img
    if(kind==='background'||kind==='svg'){
      image=new Image()
      if(kind==='background'){
        const url=new URL(backgroundURL(ref.src))
        if(url.origin!==location.origin&&!/^data:image\//i.test(url.href))return {error:'blocked'}
        image.referrerPolicy='no-referrer'
        image.src=url.href
      }else{
        // Standalone image mode has no script execution. Reject external dependencies.
        if(img.querySelector('foreignObject,script,image,animate,animateMotion,animateTransform,set')||
            Array.from(img.querySelectorAll('use')).some(e=>!e.href.baseVal.startsWith('#')))
          return {error:'unsupported SVG dependencies'}
        const clone=img.cloneNode(true),rect=img.getBoundingClientRect()
        clone.setAttribute('width',Math.ceil(rect.width))
        clone.setAttribute('height',Math.ceil(rect.height))
        const originals=[img,...img.querySelectorAll('*')],copies=[clone,...clone.querySelectorAll('*')]
        for(let i=0;i<originals.length;i++){
          const style=getComputedStyle(originals[i])
          for(const k of ['fill','stroke','stroke-width','color','font-size','font-weight','font-family','opacity','visibility','display','text-anchor'])
            copies[i].style.setProperty(k,style.getPropertyValue(k))
        }
        const xml=new XMLSerializer().serializeToString(clone)
        if(xml.length>2097152)return {error:'SVG too large'}
        image.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(xml)
      }
    }
    if(kind!=='canvas'){
      if(kind==='img'&&!img.complete){
        // Wait only on the explicit read. Never mutate loading/src or force a scroll.
        const end=Date.now()+1500
        while(!img.complete&&Date.now()<end&&valid())await new Promise(resolve=>setTimeout(resolve,60))
      }
      if(!valid())return {error:'stale'}
      if(kind==='img'&&(!img.complete||!img.naturalWidth))return {error:'not_loaded'}
      await Promise.race([image.decode(),timeout])
    }
    if(!valid())return {error:'stale'}
    const w=kind==='canvas'?img.width:image.naturalWidth,h=kind==='canvas'?img.height:image.naturalHeight
    const [x,y,width,height]=crop||[0,0,w,h]
    if(width<1||height<1||x+width>w||y+height>h)return {error:'Invalid crop'}
    if(width>8192||height>8192||width*height>4194304)return {error:'Too large. Use crop=x,y,w,h'}
    canvas.width=width
    canvas.height=height
    const ctx=canvas.getContext('2d')
    if(!ctx)return {error:'unsupported'}
    ctx.drawImage(image,x,y,width,height,0,0,width,height)
    const png=await Promise.race([new Promise(resolve=>canvas.toBlob(resolve,'image/png')),timeout])
    if(!png)return {error:'unsupported'}
    if(png.size>3145728)return {error:'Too large. Use crop=x,y,w,h'}
    const data=await Promise.race([fileReader(png),timeout])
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
  if(req.featureSession!==generation)throw Error('Figures unavailable')
  const session=generation,tabId=tab.id,href=scope.url
  const until=Math.min(Date.now()+120000,grant?.until||Infinity)
  const target=scope.documentId?{tabId,documentIds:[scope.documentId]}:{tabId}
  const run=async spec=>{
    check()
    const [frame]=await webext.scripting.executeScript({target,func:figurePage,args:[{session,href,until,...spec}]})
      .catch(()=>{check();throw Error('Viewer blocked: document injection unavailable')})
    check()
    if(!frame?.result)throw Error('Viewer blocked: document injection unavailable')
    if(frame.result.error)throw Error(frame.result.error)
    return frame
  }
  if(line==='extract figures'){
    const {offset=0,limit=8}=req
    if(!Number.isSafeInteger(offset)||offset<0||!Number.isInteger(limit)||limit<1||limit>16)
      throw Error('Use 1–16 figures and a valid offset')
    return figureReply((await run({offset,limit})).result)
  }
  const match=/^extract figure (f[a-f0-9]{8})(?: page=([1-9]\d{0,4}))?(?: crop=(\d{1,7},\d{1,7},\d{1,7},\d{1,7}))?$/.exec(line)
  if(!match)throw Error('Use extract figures or extract figure ID [page=N] [crop=x,y,w,h]')
  const id=match[1]
  if(req.verifyFigure){
    await run({id,verify:true})
    return 'verified'
  }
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
    const {documentId,result}=await run({id,page:Number(match[2]||0),crop:match[3]?.split(',').map(Number)})
    const {width,height,data,format}=result
    const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(data))
    const hash=Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('')
    if((await run({id,verify:true})).documentId!==documentId)throw Error('stale')
    transfer={tabId,session,documentId,frameId:req.frameId,line,index:0,width,height,data,format,hash,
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
  return figureReply({id,index,width,height,format:transfer.format,size:data.length,hash,chunk,token})
}
