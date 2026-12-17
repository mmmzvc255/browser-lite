'use strict'
// Windows, unpacked Chromium and the installed Browser Lite native host.
// The only commands sent outside the disposable profile are read-only discovery.
const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
const http=require('node:http')
const {spawn}=require('node:child_process')
const {once}=require('node:events')
const {createInterface}=require('node:readline')
const {createRequire}=require('node:module')
const visual=require('./visual.cjs')
let pw
try{pw=require('playwright-core')}catch{pw=createRequire(process.execPath)('playwright-core')}
const root=path.resolve(__dirname,'..')
const plugin=process.env.BROWSER_LITE_PLUGIN||path.join(root,'browser-lite')
const extension=process.env.BROWSER_LITE_EXTENSION||path.join(root,'Chrome')

function mcp(t,dir){
  const server=path.join(dir,'server.cjs')
  assert(fs.existsSync(server),'Missing '+server)
  const child=spawn(process.execPath,[server],{stdio:['pipe','pipe','inherit'],windowsHide:true})
  const pending=new Map()
  child.once('exit',code=>{
    for(const {reject} of pending.values())reject(Error('MCP exited ('+code+')'))
    pending.clear()
  })
  createInterface({input:child.stdout}).on('line',line=>{
    const msg=JSON.parse(line)
    const callback=pending.get(msg.id)
    pending.delete(msg.id)
    callback.resolve(msg)
  })
  let serial=0
  t.after(()=>child.stdin.end())
  async function rpc(method,params){
    const id=++serial
    const msg=await new Promise((resolve,reject)=>{
      pending.set(id,{resolve,reject})
      child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n')
    })
    assert.equal(msg.id,id)
    assert(!msg.error)
    return msg.result
  }
  return {
    init:()=>rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'figures-test',version:'1'}}),
    async call(steps,options={}){
      const result=await rpc('tools/call',{name:'browser',arguments:{steps,...options}})
      if(result.isError){
        assert.deepEqual(result.content.map(x=>x.type),['text'])
        throw Error(result.content[0].text)
      }
      return result.content
    }
  }
}

async function fixture(t){
  const state={year:'2024'}
  const server=http.createServer((req,res)=>{
    if(req.url==='/sources'){res.setHeader('Content-Type','text/html');res.end(visual.html);return}
    if(req.url==='/scan.pdf')return visual.serve(req,res)
    if(req.url==='/denied.pdf'){res.writeHead(403);res.end();return}
    if(req.url==='/bad.pdf'){res.setHeader('content-type','text/html');res.end('Not PDF');return}
    const file=req.url.slice(1)
    if(!['index.html','catalog.svg','book.svg'].includes(file)){res.writeHead(404);res.end();return}
    res.setHeader('content-type',file.endsWith('.html')?'text/html; charset=utf-8':'image/svg+xml')
    res.setHeader('cache-control','no-store')
    res.end(fs.readFileSync(path.join(__dirname,'figures',file),'utf8').replace('2024',state.year))
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>{server.closeAllConnections();server.close()})
  state.origin='http://127.0.0.1:'+server.address().port
  return state
}

// Independent reference rendering. Compare every PNG byte, including small lettering.
async function reference(page,index,crop){
  return page.evaluate(([i,rect])=>{
    const img=document.images[i]
    const [x,y,w,h]=rect||[0,0,img.naturalWidth,img.naturalHeight]
    const canvas=document.createElement('canvas')
    canvas.width=w;canvas.height=h
    canvas.getContext('2d').drawImage(img,-x,-y)
    return canvas.toDataURL().split(',')[1]
  },[index,crop])
}
function imageOf(result){
  assert.deepEqual(result.map(x=>x.type),['text','image'])
  assert.equal(result[1].mimeType,'image/png')
  assert(result[0].text.length<80)
  return result[1].data
}
function save(name,data){
  if(process.env.FIGURE_PREVIEWS){
    fs.mkdirSync(process.env.FIGURE_PREVIEWS,{recursive:true})
    fs.writeFileSync(path.join(process.env.FIGURE_PREVIEWS,name+'.png'),Buffer.from(data,'base64'))
  }
}
test('2.8 Chrome extension → native host → MCP',{timeout:90000},async t=>{
  const main=await fixture(t),other=await fixture(t)
  const ctx=await pw.chromium.launchPersistentContext('',{
    executablePath:process.env.BROWSER_LITE_CHROMIUM,headless:true,
    args:['--disable-extensions-except='+extension,'--load-extension='+extension]
  })
  t.after(()=>ctx.close())
  const worker=ctx.serviceWorkers()[0]||await ctx.waitForEvent('serviceworker',{timeout:7000})
  const profile=await worker.evaluate(async()=>{await initialized;return adapter.identity().profile})
  const page=ctx.pages()[0]
  await page.goto(main.origin+'/index.html')
  await page.evaluate(()=>window.scrollTo(0,40))
  const active=await ctx.newPage()
  await active.goto(other.origin+'/index.html')
  const client=mcp(t,plugin)
  assert.equal((await client.init()).serverInfo.version,'2.8.0')
  const connections=JSON.parse((await client.call('bg connections'))[0].text)
  const matches=connections.filter(r=>r.profile===profile)
  assert.equal(matches.length,1,'Isolated native bridge missing or ambiguous')
  const route='bg '+matches[0].id+' '
  const bg=async line=>(await client.call(route+line))[0].text
  const caps=JSON.parse(await bg('caps'))
  const tab=Number((await bg('tabs '+new URL(main.origin).host)).split(' ')[0])
  assert(tab>0)
  const run=(cmd,opt)=>client.call(route+tab+'\n'+cmd,opt)
  const read=async(cmd,opt)=>(await run(cmd,opt))[0].text
  const json=async(cmd,opt)=>JSON.parse(await read(cmd,opt))
  const figure=async(id,suffix='')=>imageOf(await run('extract figure '+id+suffix))
  const fingerprint=async()=>[await bg('tabs'),await page.evaluate(()=>[scrollX,scrollY,document.hasFocus()])]
  async function stable(){
    // The built-in PDF viewer starts a second navigation after the initial load event.
    let ready=0
    for(let n=0;n<150;n++){
      await new Promise(resolve=>setTimeout(resolve,100))
      ready=await worker.evaluate(async id=>(await chrome.tabs.get(id)).status==='complete',tab)?ready+1:0
      if(ready===7)return
    }
    assert.fail('PDF viewer still loading')
  }
  const before=await fingerprint()
  assert(!before[0].includes(tab+' *'))
  const plain=await read('r')
  assert.match(plain,/Рисунок 2/)
  assert.doesNotMatch(plain,/2024|740|Речной дом/)
  if(process.env.BROWSER_LITE_LEGACY==='1'){
    assert.equal(caps.extension,'2.6.0')
    assert.equal(caps.features.figures,undefined)
    await assert.rejects(run('extract figures'),/require Browser Lite 2.7/)
    assert.equal(await read('r'),plain)
    return
  }
  assert.equal(caps.features.figures,1)
  if(caps.extension==='2.7.0'&&process.env.BROWSER_LITE_LEGACY==='2.7'){
    const first=(await json('extract figures')).figures[0]
    assert(await figure(first.id)===await reference(page,0))
    await assert.rejects(figure(first.id,' page=1'),/PDF requires 2.8/)
    return
  }
  assert.equal(caps.extension,'2.8.0')
  assert.equal(await read('d'),'=')
  assert.equal(await read('v'),'(empty)')
  assert.equal((await json('search Рисунок')).total,2)
  const list=await json('extract figures')
  const brief=await bg('brief '+tab+'\nextract figures')
  const compact=JSON.parse(brief).figures
  assert(brief.length<JSON.stringify(list).length)
  const expanded=compact.values.map(row=>({...compact.common,...Object.fromEntries(compact.fields.map((k,i)=>[k,row[i]]))}))
  const omitId=({id,...data})=>data
  assert.deepEqual(expanded.map(omitId),list.figures.map(omitId))
  assert.equal(list.nextOffset,null)
  const [a,b]=list.figures
  assert.deepEqual(list.figures.map(x=>[x.caption,x.captionSource,x.width,x.height,x.status]),[
    ['Рисунок 1. Каталог книг','figcaption',860,292,'ready'],
    ['Рисунок 2. Карточка книги','figcaption',860,364,'ready']
  ])
  assert.notEqual(a.id,b.id)
  const png1=await figure(a.id),png2=await figure(b.id)
  assert(png1===await reference(page,0))
  assert(png2===await reference(page,1))
  save('catalog',png1);save('book',png2)
  const crop=[243,218,460,82]
  const fields=await figure(b.id,' crop='+crop)
  assert(fields===await reference(page,1,crop))
  save('fields',fields)
  await assert.rejects(figure(b.id,' crop=800,0,100,10'),/Invalid crop/)
  await assert.rejects(run('extract figures',{requestId:'invalid'}),/Read-only/)
  await assert.rejects(run('extract figures',{limit:17}),/1–16/)
  assert.deepEqual(await fingerprint(),before)
  assert.equal(await read('r'),plain)
  t.diagnostic('Both PNGs and crop match, focus unchanged. List chars '+JSON.stringify(list).length+' → '+brief.length)
  main.year='2025'
  await page.reload()
  await assert.rejects(figure(b.id),/stale/)
  assert.equal((await json('extract figures',{limit:1})).nextOffset,1)
  const revised=(await json('extract figures',{offset:1})).figures[0]
  const changed=await figure(revised.id)
  assert(changed!==png2&&changed===await reference(page,1))
  save('revised',changed)
  await page.evaluate(()=>document.querySelectorAll('figcaption')[1].textContent='Changed')
  await assert.rejects(figure(revised.id),/stale/)
  const old=process.env.BROWSER_LITE_OLD_PLUGIN&&mcp(t,process.env.BROWSER_LITE_OLD_PLUGIN)
  if(old){
    assert(['2.6.0','2.7.0'].includes((await old.init()).serverInfo.version))
    assert.equal((await old.call(route+tab+'\nr'))[0].text,await read('r'))
  }
  await page.goto(main.origin+'/sources')
  await stable()
  const previews=await visual.checkVisual(page,run)
  for(const [i,name] of ['red','blue','chart','cover','scan-1','scan-2','scan-crop'].entries())save(name,previews[i].toString('base64'))
  const mixedList=await json('extract figures')
  const packed=await bg('brief '+tab+'\nextract figures')
  t.diagnostic('Mixed figures chars '+JSON.stringify(mixedList).length+' → '+packed.length)
  const columns=JSON.parse(packed).figures
  const restored=columns.values.map(row=>({...columns.common,...Object.fromEntries(columns.fields
    .map((key,i)=>[key,row[i]]).filter(([,v])=>v!==null))}))
  assert.deepEqual(restored.map(omitId),mixedList.figures.map(omitId))
  const newRefs=mixedList.figures
  await page.evaluate(()=>{
    document.querySelector('svg rect').setAttribute('width','17')
    document.querySelector('[aria-label=Cover]').style.backgroundImage='url(/book.svg)'
    document.querySelector('canvas').width=25
  })
  for(const i of [0,2,3])await assert.rejects(figure(newRefs[i].id),/stale/)
  await page.evaluate(async origin=>{
    const img=new Image()
    img.src=origin+'/book.svg'
    await img.decode()
    document.querySelector('canvas').getContext('2d').drawImage(img,0,0)
    document.querySelector('[aria-label=Cover]').style.backgroundImage='url('+origin+'/book.svg)'
    await Promise.all([origin+'/scan.pdf','/denied.pdf','/bad.pdf'].map(src=>new Promise(resolve=>{
      const frame=document.createElement('iframe')
      frame.onload=resolve;frame.src=src;document.body.appendChild(frame)
    })))
  },other.origin)
  await stable()
  const restricted=(await json('extract figures',{limit:16})).figures
  for(const i of [0,3])await assert.rejects(figure(restricted[i].id),/blocked/)
  for(const [i,reason] of [[6,/same-origin/],[7,/HTTP 403/],[8,/Expected application\/pdf/]])
    await assert.rejects(figure(restricted[i].id,' page=1'),reason)
  await page.goto(main.origin+'/scan.pdf')
  await page.waitForFunction(()=>document.readyState==='complete')
  await stable()
  const direct=await json('extract figures')
  assert.equal(direct.figures[0]?.kind,'pdf')
  assert.equal(await figure(direct.figures[0].id,' page=2'),previews[5].toString('base64'))
  await page.goto(main.origin+'/index.html')
  await page.evaluate(async origin=>{
    document.body.innerHTML='<section><picture><img src="book.svg"></picture><p>Рисунок 3</p></section>'+
      '<section><p>Рис. 4</p><img src="catalog.svg"><p>Рисунок 5</p></section>'+
      '<section><img src="catalog.svg" alt="No caption"></section>'+
      '<section><img src="book.svg" aria-describedby="desc"><div id="desc">Description</div></section>'+
      '<img src="missing.svg" width="100" height="100"><img hidden src="book.svg">'+
      '<img src="'+origin+'/catalog.svg"><table><tr><th>Title</th></tr><tr><td>Book</td></tr></table>'+
      '<a href="book.svg?secret=1">Book</a><button>Verify</button>'
    await Promise.allSettled(Array.from(document.images,img=>img.decode()))
  },other.origin)
  const mixed=(await json('extract figures')).figures
  assert.equal(mixed.length,6)
  assert.deepEqual(mixed.map(r=>r.captionSource),['nearby','ambiguous',undefined,'aria-describedby',undefined,undefined])
  assert.equal(mixed[4].status,'not_loaded')
  assert(await figure(mixed[1].id)===await reference(page,1))
  await assert.rejects(figure(mixed[4].id),/not_loaded/)
  await assert.rejects(figure(mixed[5].id),/blocked/)
  await page.evaluate(async()=>{
    const img=document.images[2]
    img.src='book.svg'
    await img.decode()
  })
  await assert.rejects(figure(mixed[2].id),/stale/)
  assert.match(await read('v'),/Verify/)
  assert.deepEqual((await json('extract table 1')).rows,[['Book']])
  if(old)assert.equal((await old.call(route+tab+'\nextract table 1'))[0].text,await read('extract table 1'))
  assert.doesNotMatch(await read('extract links'),/secret/)
  await page.evaluate(async()=>{
    const img=new Image()
    img.src='data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="3000" height="2000"><rect width="100%" height="100%" fill="green"/></svg>')
    document.body.replaceChildren(img)
    await img.decode()
  })
  const huge=(await json('extract figures')).figures[0]
  await assert.rejects(figure(huge.id),/Too large/)
  assert(await figure(huge.id,' crop=90,80,40,30')===await reference(page,0,[90,80,40,30]))
  await page.evaluate(async()=>{
    const c=document.createElement('canvas')
    c.width=c.height=480
    const g=c.getContext('2d'),d=g.createImageData(480,480)
    let n=7
    for(let i=0;i<d.data.length;i++)d.data[i]=i%4===3?255:(n=(Math.imul(n,1664525)+1013904223)>>>0)>>>24
    g.putImageData(d,0,0)
    const img=new Image()
    img.src=c.toDataURL()
    document.body.replaceChildren(img)
    await img.decode()
  })
  const big=(await json('extract figures')).figures[0]
  const large=await figure(big.id)
  assert(Buffer.from(large,'base64').length>65536&&large===await reference(page,0))
  t.diagnostic('Multipart lossless PNG bytes '+Buffer.from(large,'base64').length)
  await page.evaluate(async origin=>{
    for(const src of ['/index.html',origin+'/index.html'])await new Promise(resolve=>{
      const f=document.createElement('iframe')
      f.onload=resolve;f.src=src;document.body.appendChild(f)
    })
  },other.origin)
  assert.equal((await json('extract figures')).partial,true)
  const frames=(await json('frames')).frames
  const local=frames.find(f=>f.id&&f.ref.startsWith(main.origin))
  const foreign=frames.find(f=>f.ref.startsWith(other.origin))
  assert(local&&foreign)
  const frame='frame '+local.id+'\n'
  assert(JSON.parse(await bg('brief '+tab+'\n'+frame+'extract figures')).figures.fields.includes('id'))
  const inside=(await json(frame+'extract figures')).figures[0]
  assert(imageOf(await run(frame+'extract figure '+inside.id))===png1)
  await assert.rejects(figure(inside.id),/stale/)
  await worker.evaluate(async({tab,origin})=>configure({mode:'read',minutes:5,tabs:[{id:tab,origin}]}),{tab,origin:main.origin})
  await bg('caps')
  await assert.rejects(figure(big.id),/stale/)
  assert(!(await json('frames')).frames.some(f=>f.ref.startsWith(other.origin)))
  await assert.rejects(run('frame '+foreign.id+'\nextract figures'),/Frame|scope/)
  const allowed=(await json('extract figures')).figures[0]
  assert(await figure(allowed.id)===large)
  // Only the disposable connection. A global stop would affect unrelated profiles.
  const observed=worker.evaluate(async()=>{
    const end=Date.now()+5000
    while(!figureTransfers.size&&Date.now()<end)await new Promise(resolve=>setTimeout(resolve,2))
    return figureTransfers.size
  })
  const interrupted=assert.rejects(figure(allowed.id),/OFF|Session changed|Stopped|stale/)
  assert.equal(await observed,1)
  assert.equal(await bg('stop'),'OFF')
  await interrupted
  assert.equal(await bg('status'),'OFF')
  assert.equal(await worker.evaluate(()=>figureTransfers.size),0)
})
