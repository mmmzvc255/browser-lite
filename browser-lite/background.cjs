const net=require('node:net')
const maps=new Map(), last=new Map()
let serial=0
module.exports=async function background({steps,limit,offset}){
 const [head,...lines]=steps.trim().split(/\r?\n/).filter(Boolean)
 if(/^bg popup\b/.test(head))return require('./panel.cjs').panel({steps,limit,offset})
 if(head==='bg stop'||head==='bg status'||/^bg (tabs(?: |$)|file \d+$)/.test(head)){
  if(lines.length)throw Error('Use a single control command')
  const result=await send({steps:head,limit,offset})
  if(result[0].text==='OFF'){maps.clear();last.clear();require('./panel.cjs').reset()}
  return result
 }
 const ids=maps.get(head)
 const aliases={v:'view',r:'read',c:'click',f:'fill',s:'select',q:'quiet',d:'diff',dl:'download'}
 const cmds=lines.map(line=>{
  const [op,...parts]=line.split(' '),cmd=aliases[op]||op
  if(['click','fill','select','download','ref'].includes(cmd)&&/^\d+$/.test(parts[0])){
   if(!ids?.has(parts[0]))throw Error('Refresh view')
   parts[0]=ids.get(parts[0])
  }
  return [cmd,...parts].join(' ')
 })
 if(!cmds.length)cmds.push('view')
 const final=cmds.at(-1),diff=/^diff( |$)/.test(final)
 if(diff)cmds[cmds.length-1]=final.replace(/^diff/,'read')
 else if(!/^(read|view|quiet|ref|download)( |$)/.test(final))cmds.push('quiet')
 const view=/^view( |$)/.test(cmds.at(-1))
 const out=await send({steps:[head,...cmds].join('\n'),limit:limit||(view?12:600),offset})
 let text=out[0].text
 if(view){
  const refs=new Map()
  text=text.replace(/^([0-9a-f]{8}-\d+) /gm,(_,key)=>{
   const id=String(++serial)
   refs.set(id,key)
   return id+' '
  })
  maps.set(head,refs)
  if(maps.size>64)maps.delete(maps.keys().next().value)
 }else if(/^read( |$)/.test(cmds.at(-1))){
  const key=JSON.stringify([head,cmds.at(-1),limit,offset])
  const hash=require('node:crypto').createHash('sha256').update(text).digest('hex')
  if(diff&&last.get(key)===hash)text='='
  last.set(key,hash)
  if(last.size>64)last.delete(last.keys().next().value)
 }
 return [{type:'text',text}]
}
function send({steps,limit,offset}){
 return new Promise((resolve,reject)=>{
  const data=Buffer.from(JSON.stringify({steps,limit,offset}))
  if(data.length>32000)return reject(Error('Shorten batch'))
  const s=net.createConnection('\\\\.\\pipe\\BrowserLite_olalfhbh')
  let buf=Buffer.alloc(0),sent=false
  const fail=()=>{s.destroy();reject(Error(sent?'Connection lost. Verify before retrying.':'Chrome bridge offline. Check extension. Never use foreground fallback.'))}
  s.setTimeout(14000,fail)
  s.on('error',fail).on('close',()=>{if(buf.length<4||buf.length<4+buf.readUInt32LE())fail()})
  s.once('connect',()=>{
   sent=true
   const h=Buffer.alloc(4);h.writeUInt32LE(data.length)
   s.write(Buffer.concat([h,data]))
  })
  s.on('data',b=>{
   buf=Buffer.concat([buf,b])
   if(buf.length<4||buf.length<4+buf.readUInt32LE())return
   try{
    const r=JSON.parse(buf.subarray(4).toString())
    if(r.error)reject(Error(r.error));else resolve([{type:'text',text:r.text}])
   }catch{fail()}
   s.destroy()
  })
 })
}

