'use strict'
const fs=require('node:fs')
const path=require('node:path')
const assert=require('node:assert/strict')
const dir=path.join(__dirname,'figures')
const html=fs.readFileSync(path.join(dir,'sources.html'),'utf8')
function serve(req,res){
  if(!['/scan.pdf','/catalog.svg','/book.svg'].includes(req.url))return false
  res.setHeader('content-type',req.url.endsWith('.pdf')?'application/pdf':'image/svg+xml')
  res.end(fs.readFileSync(path.join(dir,req.url)))
  return true
}
async function checkVisual(page,call){
  const list=async()=>JSON.parse((await call('extract figures'))[0].text)
  let first
  for(let i=0;i<60&&!first;i++){
    try{first=await list()}
    catch(e){
      if(!/Page unavailable/.test(e.message))throw e
      await new Promise(resolve=>setTimeout(resolve,100))
    }
  }
  assert(first,'PDF viewer did not finish loading')
  const {figures,partial}=first
  assert.equal(partial,true)
  assert.deepEqual(figures.map(f=>f.kind||'img'),['canvas','canvas','svg','background','pdf','img'])
  const read=(i,s='')=>call('extract figure '+figures[i].id+s)
  const results=[]
  const y=await page.evaluate(()=>scrollY)
  async function check(i,w,h,arg='',color){
    const result=await read(i,arg)
    assert.deepEqual(result.map(r=>r.type),['text','image'])
    assert.equal(result[1].mimeType,'image/png')
    const data=result[1].data
    const bytes=Buffer.from(data,'base64')
    assert.equal(bytes.readUInt32BE(16),w)
    assert.equal(bytes.readUInt32BE(20),h)
    if(color){
      const actual=await page.evaluate(async data=>{
        const img=new Image()
        img.src='data:image/png;base64,'+data
        await img.decode()
        const ctx=document.createElement('canvas').getContext('2d')
        ctx.drawImage(img,0,0)
        return Array.from(ctx.getImageData(5,5,1,1).data)
      },data)
      assert.deepEqual(actual,color)
    }
    results.push(bytes)
  }
  await check(0,32,24,'',[255,0,0,255])
  await check(1,12,10,' crop=1,2,12,10',[0,0,255,255])
  await check(2,100,50,'',[0,128,0,255])
  await check(3,860,292,'',[237,243,238,255])
  await assert.rejects(read(4),/page=N/)
  await check(4,860,292,' page=1')
  await check(4,860,364,' page=2')
  await check(4,460,82,' page=2 crop=243,218,460,82')
  await assert.rejects(read(4,' page=3'),/page out of range/)
  await assert.rejects(read(4,' page=1 crop=800,0,100,100'),/Invalid crop/)
  await assert.rejects(read(0,' page=1'),/requires a PDF/)
  assert.equal(figures[5].status,'not_loaded')
  await assert.rejects(read(5),/not_loaded/)
  await page.evaluate(()=>window.loadDeferred())
  await assert.rejects(read(5),/stale/)
  const deferred=(await list()).figures[5]
  assert.equal(deferred.status,'ready')
  const loaded=await call('extract figure '+deferred.id)
  assert.equal(Buffer.from(loaded[1].data,'base64').readUInt32BE(20),364)
  assert.equal(await page.evaluate(()=>scrollY),y)
  return results
}
module.exports={html,serve,checkVisual}
