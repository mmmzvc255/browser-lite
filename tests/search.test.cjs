'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const {base,pause,harness}=require('./harness.cjs')
const {testPipe}=require('./pipe.cjs')
let chromium
try{({chromium}=require('playwright-core'))}
catch{({chromium}=require('node:module').createRequire(process.execPath)('playwright-core'))}
test('search and show reject malformed input, mixed actions and older peers',async()=>{
  const h=await harness()
  const run=h.client(async req=>{
    assert.equal(req.steps,'bg caps')
    return JSON.stringify({protocol:2,session:'old',bg:'find',status:'ON',features:{}})
  })
  for(const s of ['search X','show 0123456789abcdef'])await assert.rejects(run('bg 42\n'+s),/2\.2/)
  for(const s of ['show 2','show all','scroll 1\nsearch X','frame 2\nsearch X','show 0123456789abcdef\nr'])
    await assert.rejects(run('bg 42\n'+s),/match ID|Unsupported|main document/)
})
test('2.2 • main document text search via MCP and an isolated Chrome profile',{timeout:45000},async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'bl-search-')),ext=path.join(dir,'Chrome')
  fs.cpSync(path.join(base,'Chrome'),ext,{recursive:true})
  const file=path.join(ext,'worker.js')
  fs.writeFileSync(file,fs.readFileSync(file,'utf8').replace("chrome.runtime.connectNative('local.browser_lite')","({onMessage:{addListener(){}},onDisconnect:{addListener(){}}})"))
  const ctx=await chromium.launchPersistentContext(path.join(dir,'profile'),{headless:true,channel:'chromium',args:['--disable-extensions-except='+ext,'--load-extension='+ext]})
  let pipe
  t.after(async()=>{if(pipe)await pipe.close();await ctx.close();fs.rmSync(dir,{recursive:true,force:true,maxRetries:3})})
  const worker=ctx.serviceWorkers()[0]||await ctx.waitForEvent('serviceworker',{timeout:10000})
  pipe=await testPipe(dir,req=>worker.evaluate(data=>handle(data),req))
  const {run}=pipe
  const server=require('node:http').createServer((req,res)=>{
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'})
    res.end('<title>Returns</title><h2>Правила</h2><p>Покупка</p><p>Воз<b>врат</b> денег за 10 дней</p><p>Кроме <a href="/sale?token=hidden#x">распродажи</a></p><p>Возврат денег за доставку</p><p>0 ₽</p><div hidden>Возврат СЕКРЕТ</div><p style="opacity:0">Возврат тайна</p><textarea>Возврат текст</textarea><div style="height:2600px"></div><h2>Правила</h2><p id="last">Возврат денег [*] за 2 дня</p><p>Полный текст</p>')
  })
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  t.after(()=>server.close())
  const root='http://127.0.0.1:'+server.address().port
  const page=ctx.pages()[0],other=await ctx.newPage()
  await page.goto(root+'/returns?private=1')
  await other.goto(root+'/other')
  await other.bringToFront()
  const tabs=JSON.parse(await run('bg find')).tabs
  const id=await worker.evaluate(async url=>(await chrome.tabs.query({})).find(t=>t.url===url).id,page.url())
  const bg='bg '+id+'\n',json=async (line,opts)=>JSON.parse(await run(bg+line,undefined,opts))
  const focus=()=>other.evaluate(()=>document.hasFocus())
  const hits=await json('search ВОЗВРАТ денег')
  await t.test('overlap, duplicate headings, links, literal regex and pagination',async()=>{
    assert.equal(hits.total,3)
    assert.equal(hits.source,root+'/returns')
    assert.equal(hits.results.length,2)
    assert.deepEqual(hits.results.map(g=>g.section),['Правила','Правила'])
    assert.equal(hits.results[0].ids.length,2)
    assert.equal(hits.results[0].text,'Покупка\nВозврат денег за 10 дней\nКроме распродажи\nВозврат денег за доставку\n0 ₽')
    assert.deepEqual(hits.results[0].links,[root+'/sale'])
    assert.doesNotMatch(JSON.stringify(hits),/private|token|СЕКРЕТ|тайна/)
    assert.equal((await json('search [*]')).total,1)
    assert.equal((await json('search отсутствует')).total,0)
    assert.equal((await json('search Возврат')).total,3)
    assert.equal((await json('search Возврат',{limit:1})).nextOffset,1)
    const last=await json('search context=0 Возврат',{offset:2,limit:1})
    assert.equal(last.nextOffset,null)
    assert.equal(last.results[0].text,'Возврат денег [*] за 2 дня')
    assert.equal(await page.evaluate(()=>scrollY),0)
    assert.equal(await focus(),true)
  })
  await t.test('multi-tab overview equals individual counts and leaves highlight handles intact',async()=>{
    const otherId=tabs.find(t=>t.id!==id).id
    const targets=[otherId,id,999999999]
    await other.evaluate(()=>{document.body.innerText='Проверка'})
    const rows=JSON.parse(await run('bg search '+targets.join(' ')+' -- Возврат денег')).rows
    assert.deepEqual(rows.map(r=>r.id),targets)
    assert.deepEqual(rows.map(r=>r.status),['no-match','matched','unavailable'])
    assert.deepEqual(rows.map(r=>r.total),[0,3,null])
    assert.equal(rows[1].source,hits.source)
    assert.match(rows[1].context,/Возврат денег за 10 дней/)
    for(const row of rows.slice(0,2)){
      const one=JSON.parse(await run('bg '+row.id+'\nsearch Возврат денег'))
      assert.equal(row.total,one.total)
      assert.equal(row.source,one.source)
    }
    await other.evaluate(()=>document.body.dataset.virtualized='true')
    const partial=JSON.parse(await run('bg search '+id+' '+otherId+' -- absent')).rows
    assert.equal(partial[1].status,'partial')
    assert.equal(await focus(),true)
  })
  await t.test('show once, keep selection and focus, remove highlight after 5 seconds',async()=>{
    await page.evaluate(()=>getSelection().selectAllChildren(document.querySelector('h2')))
    const key=hits.results[1].ids[0]
    const wrong=JSON.parse(await run('bg '+tabs.find(t=>t.id!==id).id+'\nshow '+key))
    assert.equal(wrong.state,'rejected')
    const result=JSON.parse(await run(bg+'show '+key,'show-once'))
    assert.equal(result.state,'verified',JSON.stringify(result))
    assert.ok(await page.evaluate(()=>scrollY>1000))
    assert.equal(await page.evaluate(()=>getSelection().toString()),'Правила')
    assert.equal(await focus(),true)
    const count=()=>page.evaluate(()=>document.adoptedStyleSheets.length)
    assert.equal(await count(),1)
    await page.evaluate(()=>scrollTo(0,0))
    assert.equal(JSON.parse(await run(bg+'show '+key,'show-once')).state,'verified')
    assert.equal((await json('show '+key)).state,'rejected')
    assert.equal(await page.evaluate(()=>scrollY),0)
    await pause(5300)
    assert.equal(await count(),0)
  })
  await t.test('changed block, replaced document, clipping and OFF',async()=>{
    const neighbor=(await json('search [*]')).results[0].ids[0]
    await page.locator('#last + p').evaluate(n=>n.textContent='Другое исключение')
    assert.equal((await json('show '+neighbor)).state,'rejected')
    const old=(await json('search [*]')).results[0].ids[0]
    await page.locator('#last').evaluate(el=>el.textContent+=' изменено')
    assert.equal((await json('show '+old)).state,'rejected')
    const before=(await json('search [*]')).results[0].ids[0]
    await page.reload()
    assert.equal((await json('show '+before)).state,'rejected')
    await page.evaluate(()=>{
      document.querySelector('#last').textContent='К'.repeat(5000)+' Нужное '+ 'Я'.repeat(5000)
      document.body.dataset.virtualized='true'
    })
    const long=await json('search Нужное')
    assert.equal(long.partial,true)
    assert.equal(long.results[0].clipped,true)
    assert.match(long.results[0].text,/Нужное/)
    await page.evaluate(()=>document.body.innerHTML='<p>'+'Фраза '.repeat(14)+'</p>')
    const again=await json('search Фраза',{limit:100})
    assert.equal(again.total,14)
    assert.equal(again.nextOffset,10)
    assert.equal(new Set(again.results[0].ids).size,10)
    assert.equal((await json('search Фраза',{offset:10})).results[0].ids.length,4)
    await assert.rejects(run(bg+'search context=4 x'),/context/)
    await run('bg stop')
    await assert.rejects(run(bg+'show '+long.results[0].ids[0]),/OFF/)
    await assert.rejects(run(bg+'search Покупка'),/OFF/)
  })
})
