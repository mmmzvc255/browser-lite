'use strict'
const {createHash}=require('node:crypto')

// Only this explicit read can produce MCP image content. Chunks never enter model text.
async function receiveFigure(request,send,guard){
  const match=/\nextract figure (f[a-f0-9]{8})(?: page=([1-9]\d{0,4}))?(?: crop=(\d{1,7},\d{1,7},\d{1,7},\d{1,7}))?$/.exec(request.steps)
  if(!match)throw Error('Use extract figures or extract figure ID [page=N] [crop=x,y,w,h]')
  const page=Number(match[2]||0)
  const parts=[],deadline=Date.now()+25000
  const invalid=()=>{throw Error('Incomplete or invalid image')}
  let first,part,length=0
  do{
    guard()
    const raw=await send({...request,part})
    guard()
    if(Date.now()>deadline)throw Error('Figure timed out')
    if(Buffer.byteLength(raw)>58000)invalid()
    const value=JSON.parse(raw)
    const {id,index,width,height,size,hash,chunk,token}=value
    first??=value
    if(id!==match[1]||index!==parts.length||value.format!==(page?'pdf':undefined)||
       !(page?[size]:[width,height,size]).every(n=>Number.isSafeInteger(n)&&n>0)||
       width>8192||height>8192||width*height>4194304||size>(page?8388608:4194304)||size%4||
       width!==first.width||height!==first.height||size!==first.size||hash!==first.hash||
       typeof chunk!=='string'||chunk.length!==Math.min(size-length,56000)||
       !/^[a-zA-Z0-9+/]+={0,2}$/.test(chunk))invalid()
    parts.push(chunk)
    length+=chunk.length
    if(length<size){
      if(!/^[a-f0-9-]{36}$/.test(token)||chunk.endsWith('='))invalid()
      part={token,index:index+1}
    }else if(token!==undefined)invalid()
  }while(length<first.size)
  let data=parts.join('')
  if(createHash('sha256').update(data).digest('hex')!==first.hash)invalid()
  if(page){
    data=await require('./pdf.cjs')(Buffer.from(data,'base64'),page,match[3]?.split(',').map(Number),guard)
    if(await send({...request,verifyFigure:true})!=='verified')throw Error('stale')
  }
  const png=Buffer.from(data.slice(0,32),'base64')
  if(png.length<24||png.toString('hex',0,8)!=='89504e470d0a1a0a'||
     (!page&&(png.readUInt32BE(16)!==first.width||png.readUInt32BE(20)!==first.height)))invalid()
  guard()
  return [{type:'text',text:first.id+(page?' page='+page:'')+(match[3]?' crop='+match[3]:'')},
    {type:'image',mimeType:'image/png',data}]
}
module.exports=receiveFigure
