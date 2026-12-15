'use strict'
// Injected functions have no access to the worker's closure.
function inspectFrame(){
  if(document.prerendering||!/^https?:$/.test(location.protocol)||self.origin==='null') return null
  return {url:location.href,title:document.title.slice(0,120),children:window.length}
}
const frameIndex=new Map()
async function framesOf(tab,check){
  const found=await chrome.scripting.executeScript({target:{tabId:tab.id,allFrames:true},func:inspectFrame})
  check()
  const main=found.find(r=>r.frameId===0)
  if(main?.result?.url!==tab.url) throw Error('Page changed. Refresh frames.')
  const frames=[], ids=new Map()
  let expected=1,budget=54000
  for(const frame of found){
    if(!frame.result||!frame.documentId||!usable(frame.result))continue
    const {url,title,children}=frame.result
    if(restricted()&&new URL(url).origin!==new URL(tab.url).origin)continue
    expected+=children
    let ref
    try{ref=reference(url)}catch{continue}
    if(frames.length>=40)continue
    const entry={id:frame.frameId,title,ref}
    budget-=new TextEncoder().encode(JSON.stringify(JSON.stringify(entry))).length+2
    if(budget<0)continue
    frames.push(entry)
    ids.set(frame.frameId,frame.documentId)
  }
  frameIndex.set(tab.id,ids)
  if(frameIndex.size>64)frameIndex.delete(frameIndex.keys().next().value)
  return JSON.stringify({frames,unavailable:Math.max(0,expected-frames.length),
    reason:expected>frames.length?'Some frames are inaccessible, unsupported or beyond the 40-frame limit.':undefined})
}
async function resolveFrame(tab,frameId,check){
  if(frameId===undefined)return {url:tab.url}
  const doc=frameIndex.get(tab.id)?.get(frameId)
  if(!doc) throw Error('Run frames first. Frame unavailable or not listed.')
  const [frame]=await chrome.scripting.executeScript({target:{tabId:tab.id,frameIds:[frameId]},func:inspectFrame})
    .catch(()=>[])
  check()
  if(frame?.documentId!==doc || !usable(frame.result)) throw Error('Frame changed. Refresh frames and view.')
  assertFrame(tab.id,frame.result.url)
  return {url:frame.result.url,documentId:doc}
}
function extractPage(spec,href){
  if(location.href!==href||document.prerendering)return {error:'Page changed'}
  const visible=e=>e.getClientRects().length>0 && getComputedStyle(e).visibility==='visible' &&
    !e.closest('[hidden],[aria-hidden=true]') && (!e.checkVisibility||e.checkVisibility({opacityProperty:true}))
  const clean=s=>String(s||'').replace(/\s+/g,' ').trim()
  const text=e=>clean(e.innerText)
  const {kind,offset,limit}=spec
  if(kind==='match'){
    const needle=spec.label.toLowerCase(),values=[]
    const exact=s=>s.toLowerCase().replace(/[:：]$/,'').trim()===needle
    const add=(line,value)=>values.push({text:line.slice(0,240),value:value?value.slice(0,200):null})
    const structured=[]
    // Resolve a table column or definition list only when the label matches exactly.
    for(const node of document.querySelectorAll('dt,th')){
      if(!visible(node)||!exact(text(node)))continue
      const next=node.nextElementSibling
      if(node.matches('dt')||node.scope==='row'||next?.matches('td')){
        if(next?.matches('dd,td')&&visible(next))structured.push(text(next))
      }else if(node.colSpan===1&&node.rowSpan===1){
        const table=node.closest('table')
        if(!table)continue
        for(const row of table.rows){
          const cell=row.cells[node.cellIndex]
          if(cell?.matches('td')&&cell.colSpan===1&&visible(cell))structured.push(text(cell))
          if(structured.length>=6)break
        }
      }
      if(structured.length>=6)break
    }
    // Keep literal strings. An empty value is not a zero and repeated matches matter.
    for(const entry of (document.body?.innerText||'').split('\n')){
      const s=clean(entry)
      const lower=s.toLowerCase()
      let start=lower.indexOf(needle)
      if(start<0)continue
      if(structured.length&&entry.split('\t').some(cell=>exact(clean(cell))))continue
      while(start>=0&&values.length<6){
        const end=start+needle.length,next=lower.indexOf(needle,end)
        const tail=s.slice(end,next<0?undefined:next).replace(/^[\s:：–—=]+/,'').trim()
        add(s,tail)
        start=next
      }
      if(values.length===6)break
    }
    for(const value of structured)add(spec.label+' '+value,value)
    const status=values.length>1?'ambiguous':values[0]?.value?'matched':'missing'
    return {title:clean(document.title).slice(0,140),status,
      value:status==='matched'?values[0].value:null,matches:values.slice(0,5),truncated:values.length>5}
  }
  if(kind==='links'){
    const links=[]
    let total=0
    for(const el of document.querySelectorAll('a[href]')){
      if(!visible(el)||!/^https?:$/.test(el.protocol)||el.username||el.password||el.href.length>8192)continue
      if(total++<offset||links.length>=limit)continue
      links.push({label:clean(el.getAttribute('aria-label')||text(el)||el.title).slice(0,160),href:el.href})
    }
    return {links,total}
  }
  const tables=[...document.querySelectorAll('table')].filter(visible)
  const table=tables[spec.index-1]
  if(!table)return {error:'No such visible HTML table. Found '+tables.length}
  const all=[...table.rows].filter(visible)
  const headers=all.filter(r=>r.parentElement===table.tHead)
  if(!headers.length && all[0]?.cells.length && [...all[0].cells].every(c=>c.tagName==='TH'))headers.push(all[0])
  const skip=new Set(headers)
  const data=all.filter(r=>!skip.has(r))
  let merged=headers.length>1,clipped=false
  const cells=row=>{
    const visibleCells=[...row.cells].filter(visible)
    if(visibleCells.length>40)clipped=true
    return visibleCells.slice(0,40).map(c=>{
      if(c.colSpan!==1||c.rowSpan!==1)merged=true
      const str=text(c)
      if(str.length>300)clipped=true
      return str.slice(0,300)
    })
  }
  const columns=headers.length?cells(headers.at(-1)):Array.from({length:Math.min(data[0]?.cells.length||0,40)},(_,i)=>'Column '+(i+1))
  const rows=data.slice(offset,offset+limit).map(cells)
  const declared=Number(table.getAttribute('aria-rowcount')||table.closest('[aria-rowcount]')?.getAttribute('aria-rowcount')||0)
  const virtual=declared===-1||declared>all.length||!!table.closest('[data-virtualized=true],[data-virtualizer],.ReactVirtualized__Table')||
    all.some((row,i)=>row.hasAttribute('aria-rowindex')&&Number(row.getAttribute('aria-rowindex'))!==i+1)
  return {table:spec.index,tableCount:tables.length,caption:table.caption?text(table.caption).slice(0,160):'',
    columns,rows,total:data.length,merged,clipped,coverage:virtual?'partial':'rendered',declaredRows:declared||undefined}
}
async function extract(tab,scope,line,limit,offset,check){
  const parsed=/^extract (table ([1-9]\d{0,3})|links)(?: rows=([1-9]\d?))?$/.exec(line)
  const label=/^extract match (.{1,120})$/.exec(line)?.[1]?.trim()
  if(!parsed&&!label) throw Error('Use extract table N [rows=1-50] or extract links [rows=1-50]')
  const count=Number(parsed?.[3]||limit||20)
  if(count>50)throw Error('At most 50 rows per request')
  const spec={kind:label?'match':parsed[1]==='links'?'links':'table',label,index:Number(parsed?.[2]||1),offset,limit:count}
  const target=scope.documentId?{tabId:tab.id,documentIds:[scope.documentId]}:{tabId:tab.id}
  const [frame]=await chrome.scripting.executeScript({target,func:extractPage,args:[spec,scope.url]})
  check()
  const data=frame?.result
  if(!data||data.error)throw Error(data?.error||'Cannot read document')
  const source=reference(scope.url)
  if(spec.kind==='match')return JSON.stringify({id:tab.id,source,...data})
  if(data.links)data.links=data.links.map(({label,href})=>{
    const ref=reference(href)
    return {label:/^https?:\/\//i.test(label)?ref:label,ref}
  })
  const rows=data.rows||data.links
  // Leave headroom for UTF-8 and the outer JSON envelope in the native 64 KiB frame.
  const encoder=new TextEncoder()
  for(;;){
    const next=offset+rows.length
    const result=JSON.stringify({...data,source,offset,nextOffset:next<data.total?next:null,
      truncated:next<data.total||!!data.clipped||data.coverage==='partial'})
    if(encoder.encode(JSON.stringify({text:result})).length<58000)return result
    if(rows.length<=1)throw Error('Row exceeds native transport size. Reduce the table width.')
    rows.pop()
  }
}
