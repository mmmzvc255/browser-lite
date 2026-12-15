'use strict'
// Runs in the extension's isolated world. Handles live only in this document and session.
function searchDocument(spec){
  const {href,session,deadline}=spec
  const stale=()=>location.href!==href||document.prerendering||Date.now()>=deadline
  if(stale()||!document.body)return {error:'Page changed or access expired'}
  const clean=s=>s.replace(/\s+/gu,' ').trim()
  const state=globalThis.browserLiteSearch
  if(state?.session!==session){
    if(state)clearTimeout(state.timer)
    globalThis.browserLiteSearch={session,refs:new Map()}
  }
  const store=globalThis.browserLiteSearch
  const expire=()=>{
    clearTimeout(store.timer)
    for(const [key,value] of store.refs)if(value.until<=Date.now())store.refs.delete(key)
    if(store.refs.size)store.timer=setTimeout(expire,Math.max(1,store.refs.values().next().value.until-Date.now()))
  }
  expire()
  const saved=spec.show&&store.refs.get(spec.show)
  const missing={error:'Match expired or changed. Search again.'}
  if(spec.show&&(!saved||saved.href!==href))return missing
  const blocks=[]
  const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT|NodeFilter.SHOW_ELEMENT)
  const skip='script,style,noscript,template,textarea,select,input,[hidden],[aria-hidden=true],[contenteditable]:not([contenteditable=false]),[role=textbox]'
  const heading='h1,h2,h3,h4,h5,h6,[role=heading]'
  let current,section='',partial=!!document.querySelector('iframe,[data-virtualized=true],[aria-busy=true],[aria-rowcount]'),size=0,visited=0
  for(let n=walker.nextNode();n;n=walker.nextNode()){
    if(++visited>60000||size>1000000){partial=true;break}
    if(n.nodeType===1){
      if(n.tagName==='BR')current=null
      if(n.shadowRoot)partial=true
      continue
    }
    const el=n.parentElement
    if(!n.length||el.closest(skip)||el.isContentEditable||getComputedStyle(el).visibility!=='visible'||
      !el.checkVisibility({opacityProperty:true,visibilityProperty:true}))continue
    const block=el.closest(heading+',p,li,dt,dd,pre,td,th,div,section,article,blockquote,figcaption,header,footer,main,aside,nav,body')||el
    if(current?.block!==block){
      if(!n.data.trim())continue
      current={block,raw:'',nodes:[],links:new Set()}
      blocks.push(current)
    }
    if(n.length>1000000-size){partial=true;break}
    const anchor=el.closest('a[href]')
    if(anchor&&/^https?:$/.test(anchor.protocol))current.links.add(anchor.href)
    current.nodes.push([current.raw.length,n])
    current.raw+=n.data
    size+=n.length
  }
  for(const b of blocks){
    b.text=clean(b.raw)
    if(b.block.matches(heading))section=b.text
    b.section=section
  }
  const surroundings=(lo,hi)=>blocks.slice(lo,hi+1).map(b=>[b.raw,...b.links])
  function locate(b,at){
    const [start,node]=b.nodes.findLast(([start])=>at>=start)
    return [node,at-start]
  }
  if(saved){
    const {index,start,end,raw,section,first,last}=saved,b=blocks[index]
    if(!b||JSON.stringify(surroundings(saved.lo,saved.hi))!==JSON.stringify(saved.context)||b.raw!==raw||section!==b.section||b.block!==saved.block||
      locate(b,start)[0]!==first||locate(b,end-1)[0]!==last||saved.until<=Date.now())return missing
    const r=document.createRange()
    r.setStart(...locate(b,start))
    const [node,pos]=locate(b,end-1)
    r.setEnd(node,pos+1)
    if(!r.getClientRects().length||stale())return missing
    if(!CSS.highlights||!globalThis.Highlight)return {error:'Highlight unsupported'}
    const name='bl-'+spec.show
    const sheet=new CSSStyleSheet()
    sheet.replaceSync('::highlight('+name+'){background-color:#ffe065;color:#161616}')
    document.adoptedStyleSheets=[...document.adoptedStyleSheets,sheet]
    const clear=()=>{
      CSS.highlights.delete(name)
      document.adoptedStyleSheets=document.adoptedStyleSheets.filter(s=>s!==sheet)
    }
    try{
      CSS.highlights.set(name,new Highlight(r))
      store.refs.delete(spec.show)
      first.parentElement.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'})
      const rect=r.getBoundingClientRect()
      if(rect.top<0||rect.bottom>innerHeight)window.scrollBy({top:rect.top-innerHeight/2,behavior:'instant'})
      const visible=Array.from(r.getClientRects()).some(x=>x.bottom>0&&x.top<innerHeight&&x.right>0&&x.left<innerWidth)
      setTimeout(clear,5000)
      return {visible}
    }catch(error){clear();throw error}
  }
  const pattern=new RegExp(spec.query.split(/\s+/u).map(s=>s.replace(/[.*+?^\${}()|[\]\\]/g,'\\$&')).join('\\s+'),'giu')
  const matches=[]
  let total=0
  for(const [index,b] of blocks.entries()){
    if(!b.nodes.length)continue
    for(const m of b.raw.matchAll(pattern)){
      if(total>=spec.offset&&matches.length<spec.limit)matches.push({index,start:m.index,end:m.index+m[0].length})
      total++
    }
  }
  if(stale())return {error:'Page changed or access expired'}
  if(spec.overview){
    const first=matches[0]
    if(!first)return {total,partial}
    const raw=blocks[first.index].raw
    const start=Math.max(0,first.start-80),end=Math.min(raw.length,first.end+80)
    const matched=clean(raw.slice(first.start,first.end))
    const context=(start?'…':'')+raw.slice(start,first.start)+matched+raw.slice(first.end,end)+(end<raw.length?'…':'')
    return {total,partial,context:clean(context)}
  }
  const groups=[]
  const until=Math.min(deadline,Date.now()+120000)
  for(const hit of matches){
    const {index,start,end}=hit,b=blocks[index]
    const key=crypto.randomUUID().replaceAll('-','').slice(0,16)
    if(store.refs.size>=50)store.refs.delete(store.refs.keys().next().value)
    const lo=Math.max(0,index-spec.context),hi=Math.min(blocks.length-1,index+spec.context)
    store.refs.set(key,{...hit,until,href,lo,hi,context:surroundings(lo,hi),raw:b.raw,section:b.section,block:b.block,first:locate(b,start)[0],last:locate(b,end-1)[0]})
    let group=groups.at(-1)
    if(!group||lo>group.hi||hi-group.lo>8||b.section!==group.section||b.raw.length>900||group.long){
      group={lo,hi,section:b.section,ids:[],long:b.raw.length>900,index,start,end}
      groups.push(group)
    }
    group.hi=hi
    group.ids.push(key)
  }
  expire()
  const results=groups.map(group=>{
    const {lo,hi,section,ids,index,start,end}=group
    let clipped=section.length>160
    const links=new Set()
    const lines=blocks.slice(lo,hi+1).map((b,i)=>{
      for(const url of b.links){
        if(links.size<8&&url.length<=2048)links.add(url)
        else clipped=true
      }
      if(b.text.length<=900&&!(i+lo===index&&group.long))return b.text
      clipped=true
      if(i+lo!==index)return i+lo<index?'…'+b.text.slice(-400):b.text.slice(0,400)+'…'
      const a=Math.max(0,start-300),z=Math.min(b.raw.length,end+300)
      return (a?'…':'')+clean(b.raw.slice(a,z))+(z<b.raw.length?'…':'')
    })
    return {block:index+1,section:section?.slice(0,160)||undefined,ids,text:lines.join('\n'),
      links:[...links],clipped:clipped||undefined}
  })
  return {total,partial:partial||undefined,results}
}

async function searchTab(id,line,limit,offset,check,dispatch,overview=false){
  const show=/^show ([a-f0-9]{16})$/.exec(line)
  const search=/^search (?:context=([0-3]) )?(.+)$/.exec(line)
  if(!show&&(!search||!search[2].trim()||search[2].length>200||/^context=/.test(search[2].trim())))
    throw Error('Use search [context=0..3] text (1-200 characters)')
  if(!show&&(!Number.isSafeInteger(offset)||offset<0||limit!==undefined&&(!Number.isSafeInteger(limit)||limit<1)))throw Error('Invalid search range')
  const t=await webTab(id,check)
  if(t.discarded||t.frozen||t.status!=='complete')throw Error('Page unavailable')
  const spec={overview,href:t.url,session:generation,deadline:grant?.until||Number.MAX_SAFE_INTEGER}
  if(show){
    if(grant?.mode==='read'||!dispatch)throw Error('Read-only task')
    spec.show=show[1]
    dispatch()
  }else Object.assign(spec,{query:search[2].trim(),context:Number(search[1]??1),limit:Math.min(limit||5,10),offset})
  const [frame]=await chrome.scripting.executeScript({target:{tabId:id},func:searchDocument,args:[spec]})
  check()
  const r=frame?.result
  if(!r)throw Error('Document unavailable')
  if(r.error){
    if(show)return {id,state:'rejected',reason:r.error}
    throw Error(r.error)
  }
  if(show)return {id,visible:r.visible,state:r.visible?'verified':'dispatched'}
  if(overview){
    const status=r.total?'matched':r.partial?'partial':'no-match'
    return JSON.stringify({id,source:reference(t.url),status,...r})
  }
  const out={source:reference(t.url),coverage:'rendered',total:r.total,partial:r.partial,results:[],nextOffset:null}
  let count=0
  for(const group of r.results){
    const links=[]
    for(const href of group.links){
      try{links.push(reference(href))}catch{group.clipped=true}
    }
    if(links.length)group.links=links
    else delete group.links
    out.results.push(group)
    if(new TextEncoder().encode(JSON.stringify(JSON.stringify(out))).length>57000){
      out.results.pop()
      if(!count)throw Error('Reduce search context or limit')
      break
    }
    count+=group.ids.length
  }
  if(offset+count<out.total)out.nextOffset=offset+count
  return JSON.stringify(out)
}
