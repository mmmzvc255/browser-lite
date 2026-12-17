'use strict'
const fs=require('node:fs')
const path=require('node:path')
const {execFile}=require('node:child_process')

// Use trusted install directories, never the document's URL, a shell or the current directory.
function binary(name){
  const dirs=[process.env.BROWSER_LITE_POPPLER,
    path.resolve(path.dirname(process.execPath),'../../native/poppler/Library/bin'),
    ...(process.env.PATH||'').split(path.delimiter)]
  for(const dir of dirs){
    if(!dir||!path.isAbsolute(dir)||dir===process.cwd())continue
    const file=path.join(dir,name+(process.platform==='win32'?'.exe':''))
    if(fs.existsSync(file))return file
  }
  throw Error('PDF needs Poppler (pdfinfo, pdftoppm)')
}
function poppler(name,args,bytes){
  const file=binary(name)
  return new Promise((resolve,reject)=>{
    const child=execFile(file,[...args,'-'],{windowsHide:true,timeout:6000,maxBuffer:3145728,
      encoding:'buffer',env:{...process.env,LC_ALL:'C'}},(err,out,stderr)=>{
      if(!err)return resolve(out)
      const reason=String(stderr)
      if(/password|encrypted/i.test(reason))return reject(Error('PDF locked'))
      if(/page range|last page/i.test(reason))return reject(Error('PDF page out of range'))
      if(err.code==='ERR_CHILD_PROCESS_STDIO_MAXBUFFER')return reject(Error('PDF too large. Use crop=x,y,w,h'))
      reject(Error(err.killed?'PDF timeout':'PDF rendering failed'))
    })
    child.stdin.on('error',()=>{}) // The renderer may exit early on invalid input.
    child.stdin.end(bytes)
  })
}
async function renderPDF(bytes,page,crop,guard){
  if(bytes.length>6291456||bytes.toString('ascii',0,5)!=='%PDF-')throw Error('Invalid PDF')
  const range=['-f',String(page),'-l',String(page)]
  const info=(await poppler('pdfinfo',range,bytes)).toString()
  guard()
  if(/^Encrypted:\s+yes/m.test(info))throw Error('PDF locked')
  const size=/^Page\s+\d+\s+size:\s+([\d.]+)\s+x\s+([\d.]+)\s+pts/m.exec(info)
  if(!size)throw Error('PDF dimensions unavailable')
  let [w,h]=size.slice(1).map(n=>Math.ceil(Number(n)*2))
  if(/^Page\s+\d+\s+rot:\s+(90|270)\b/m.test(info))[w,h]=[h,w]
  if(!w||!h||w>65536||h>65536)throw Error('Invalid PDF dimensions')
  const [x,y,width,height]=crop||[0,0,w,h]
  if(!width||!height||x+width>w||y+height>h)throw Error('Invalid crop. Page '+w+'x'+h)
  if(width>8192||height>8192||width*height>4194304)
    throw Error('Page '+w+'x'+h+'. Use crop=x,y,w,h')
  const args=[...range,'-singlefile','-r','144','-png','-x',String(x),'-y',String(y),'-W',String(width),'-H',String(height)]
  const output=await poppler('pdftoppm',args,bytes)
  guard()
  if(output.length<24||output.toString('hex',0,8)!=='89504e470d0a1a0a'||
     output.readUInt32BE(16)!==width||output.readUInt32BE(20)!==height)throw Error('Incomplete PDF image')
  return output.toString('base64')
}
module.exports=renderPDF
