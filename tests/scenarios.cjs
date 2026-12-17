'use strict'
// Synthetic data only. Run via scenario-cost.py, which aggregates in memory.
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const {base,pause}=require('./harness.cjs')
const {testPipe}=require('./pipe.cjs')
let chromium
try{({chromium}=require('playwright-core'))}
catch{({chromium}=require('node:module').createRequire(process.execPath)('playwright-core'))}
const filler=Array.from({length:24},(_,i)=>'<p>Раздел '+(i+1)+'. Заказы доставляются в рабочие дни.</p>').join('')
const pages={
  '/policy':'<title>Условия магазина</title>'+filler+'<h2>Покупка</h2><p>Сохраните чек.</p><p>Возврат в течение 14 дней.</p><p>Исключение — товары на заказ.</p>'+filler,
  '/cart':'<title>Корзина 3007</title><p id="a">Кабель 8 шт.</p><p id="b">Чехол 2 шт.</p>',
  '/table':'<title>Склад</title><table><tr><th>SKU</th><th>Кол-во</th></tr>'+Array.from({length:23},(_,i)=>'<tr><td>R'+i+'</td><td>'+i+'</td></tr>').join('')+'</table>',
  '/rub':'<title>Рубли</title><p>Цена 120 ₽</p>',
  '/eur':'<title>Евро</title><p>Цена 2 €</p>',
  '/missing':'<title>Пусто</title><p>Недоступно</p>',
  '/choice':'<title>Выбор</title><h2>Москва</h2><p>Тариф 200 ₽</p>'+filler+'<h2>Пермь</h2><p>Тариф 300 ₽</p>'
}
async function batch(source,root,round){
  const version=JSON.parse(fs.readFileSync(path.join(source,'browser-lite/plugin.json'))).version
  assert.ok(['2.7.0','2.8.0'].includes(version))
  const yandex=process.argv[2]==='Yandex'
  const edge=!yandex&&process.argv[3]==='Edge'
  const installed=process.argv[3]==='Chrome'&&process.argv[4]
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'bl-cost-')),ext=path.join(dir,yandex?'Yandex':'Chrome')
  if(yandex)require('../build-browsers.cjs').build('Yandex',dir)
  else fs.cpSync(path.join(source,'Chrome'),ext,{recursive:true})
  const file=path.join(ext,'worker.js')
  const src=fs.readFileSync(file,'utf8')
  const stub=src.replace("chrome.runtime.connectNative('local.browser_lite')","({onMessage:{addListener(){}},onDisconnect:{addListener(){}}})")
  assert.notEqual(stub,src)
  fs.writeFileSync(file,stub)
  const profile=path.join(dir,'profile')
  const {launchUnpacked,extensionId}=require('./unpacked.cjs')
  const ctx=yandex||installed?await launchUnpacked(chromium,profile,path.resolve(yandex?process.argv[3]:installed),ext):
    await chromium.launchPersistentContext(profile,{executablePath:edge?path.join(process.env['ProgramFiles(x86)'],'Microsoft/Edge/Application/msedge.exe'):undefined,
    headless:true,channel:'chromium',args:['--disable-extensions-except='+ext,'--load-extension='+ext]})
  let pipe,record
  try{
    const ours=w=>w.url()==='chrome-extension://'+extensionId+'/worker.js'
    const worker=ctx.serviceWorkers().find(ours)||await ctx.waitForEvent('serviceworker',{predicate:ours,timeout:10000})
    if(yandex)assert.equal(await worker.evaluate(async()=>{await initialized;return adapter.identity().browser}),'Yandex')
    pipe=await testPipe(dir,req=>worker.evaluate(data=>handle(data),req),source,(direction,s)=>record?.[direction].push(s))
    const {run}=pipe
    const tabs={},ids={}
    for(const key of Object.keys(pages)){
      const page=tabs[key]=await ctx.newPage()
      await page.goto(root+key)
      ids[key]=await worker.evaluate(async url=>(await chrome.tabs.query({})).find(t=>t.url===url).id,root+key)
    }
    const header=k=>'bg '+ids[k]+'\n'
    const read=(k,s,options)=>run(header(k)+s,undefined,options)
    const cart=tabs['/cart']
    async function task(id,fn){
      record={id,version,round,in:[],out:[]}
      const start=performance.now()
      await fn()
      record.ms=Math.round(performance.now()-start)
      assert.equal(record.in.length,record.out.length)
      console.log(JSON.stringify(record))
      record=null
    }
    await task(1,async()=>assert.match(await run('bg tabs 3007'),new RegExp('^'+ids['/cart']+' ')))
    await task(2,async()=>{
      const result=JSON.parse(await run(header('/cart')+'activate focus','activate-cart'))
      assert.equal(result.state,'verified')
      assert.equal(result.tab.id,ids['/cart'])
      assert.equal(await cart.evaluate(()=>document.hasFocus()),true)
    })
    async function excerpts(k,q,n){
      const result=JSON.parse(await read(k,'search '+q))
      assert.equal(result.source,root+k)
      assert.equal(result.total,n)
      assert.equal(result.nextOffset,null)
      assert.ok(!result.partial&&result.results.every(r=>!r.clipped))
      return result.results.map(x=>(x.section||'')+'\n'+x.text).join('\n')
    }
    await task(3,async()=>{
      const text=await excerpts('/choice','Тариф',2)
      assert.match(text,/Москва\s+Тариф 200 ₽/)
      assert.match(text,/Пермь\s+Тариф 300 ₽/)
      assert.equal(await cart.evaluate(()=>document.hasFocus()),true)
    })
    await task(4,async()=>{
      assert.match(await run('bg help search'),/context/)
      assert.match(await excerpts('/policy','Возврат',1),/Сохраните чек.\s+Возврат в течение 14 дней.\s+Исключение — товары на заказ\./)
    })
    await task(5,async()=>{
      assert.match(await read('/cart','r'),/Кабель 8 шт./)
      assert.equal(await read('/cart','d'),'=')
    })
    await task(6,async()=>{
      assert.match(await read('/cart','r Кабель'),/8 шт./)
      await cart.locator('#a').evaluate(n=>n.textContent='Кабель 0 шт.')
      assert.equal(await read('/cart','d Кабель'),'Кабель 0 шт.')
    })
    await task(7,async()=>{
      assert.match(await read('/cart','r'),/Чехол 2 шт./)
      await cart.locator('#b').evaluate(n=>n.remove())
      assert.equal(await read('/cart','d'),'Кабель 0 шт.')
    })
    await task(8,async()=>{
      let offset=0,rows=[]
      do{
        const data=JSON.parse(await read('/table','extract table 1 rows=20',{offset}))
        assert.equal(data.source,root+'/table')
        assert.deepEqual(data.columns,['SKU','Кол-во'])
        rows.push(...data.rows)
        offset=data.nextOffset
      }while(offset!==null)
      assert.deepEqual(rows,Array.from({length:23},(_,i)=>['R'+i,String(i)]))
    })
    await task(9,async()=>{
      const keys=['/rub','/eur','/missing']
      const data=JSON.parse(await run('bg compare '+keys.map(k=>ids[k]).join(' ')+' -- Цена'))
      assert.deepEqual(data.rows.map(r=>r.value),['120 ₽','2 €',null])
      assert.deepEqual(data.rows.map(r=>r.source),keys.map(k=>root+k))
      assert.equal(data.rows[2].status,'missing')
    })
    await task(10,async()=>{
      const wait=assert.rejects(read('/cart','wait text 4000 Never'),/OFF|Stopped/)
      await pause(140)
      assert.equal(await run('bg stop'),'OFF')
      await wait
      await assert.rejects(run(header('/choice')+'activate'),/OFF/)
      assert.equal(await cart.evaluate(()=>document.hasFocus()),true)
    })
  }finally{
    if(pipe)await pipe.close()
    await ctx.close()
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:3})
  }
}
async function main(){
  const old=process.argv[2]==='Yandex'?null:path.resolve(process.argv[2])
  const server=require('node:http').createServer((req,res)=>{
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'})
    res.end(pages[req.url]||'')
  })
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  try{
    const root='http://127.0.0.1:'+server.address().port
    for(let i=1;i<=3;i++)for(const source of !old?[base]:i===2?[base,old]:[old,base])await batch(source,root,i)
  }finally{server.close()}
}
module.exports={pages}
if(require.main===module)main().catch(e=>{console.error(e);process.exitCode=1})
