'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const {base,pause}=require('./harness.cjs')
const {testPipe}=require('./pipe.cjs')
const {createRequire}=require('node:module')
let chromium
try { ({chromium}=require('playwright-core')) }
catch { ({chromium}=createRequire(process.execPath)('playwright-core')) }
test('2.0 • isolated Chrome, panel, access boundaries, guided workflows and receipts',{timeout:60000},async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'bl-panel-'))
  const ext=path.join(dir,'Chrome')
  fs.cpSync(path.join(base,'Chrome'),ext,{recursive:true})
  const file=path.join(ext,'worker.js')
  fs.writeFileSync(file,fs.readFileSync(file,'utf8').replace("chrome.runtime.connectNative('local.browser_lite')","({onMessage:{addListener(){}},onDisconnect:{addListener(){}}})"))
  const ctx=await chromium.launchPersistentContext(path.join(dir,'profile'),{
    headless:true,channel:'chromium',args:['--disable-extensions-except='+ext,'--load-extension='+ext]
  })
  let pipe
  t.after(async()=>{await pipe?.close();await ctx.close();fs.rmSync(dir,{recursive:true,force:true,maxRetries:3})})
  const worker=ctx.serviceWorkers()[0]||await ctx.waitForEvent('serviceworker',{timeout:8000})
  const options=await worker.evaluate(async()=>({side:await chrome.sidePanel.getOptions({}),commands:await chrome.commands.getAll()}))
  assert.equal(options.side.path,'panel.html')
  assert.ok(options.commands.some(x=>x.name==='show-panel'))
  const backend=async req=>{
    const v=await worker.evaluate(async data=>{try{return {text:await handle(data)}}catch(e){return {error:e.message}}},req)
    if(v.error)throw Error(v.error)
    return v.text
  }
  pipe=await testPipe(dir,backend)
  const {run}=pipe
  const json=async s=>JSON.parse(await run(s))
  const server=require('node:http').createServer((req,res)=>{
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'})
    res.end('<title>'+(req.url==='/other'?'Excluded document':'Заказы за декабрь')+'</title><h1>Готово</h1><input aria-label="Name"><button onclick="window.actions++">Показать</button><script>window.actions=0</script><table><tr><th>Товар</th></tr><tr><td>USB</td></tr></table>')
  })
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  t.after(()=>server.close())
  const root='http://127.0.0.1:'+server.address().port
  const page=ctx.pages()[0],other=await ctx.newPage(),panel=await ctx.newPage()
  await page.goto(root+'/report')
  await other.goto(root+'/other')
  const rows=(await json('bg find')).tabs
  const id=rows.find(t=>t.title.includes('Заказы')).id,excluded=rows.find(t=>t.id!==id).id
  const bg='bg '+id+'\n'
  panel.setDefaultTimeout(4500)
  const errors=[]
  panel.on('pageerror',e=>errors.push(e.message))
  await panel.setViewportSize({width:378,height:840})
  await panel.goto(new URL('panel.html',worker.url()).href)
  const send=(type,body={})=>panel.evaluate(({type,body})=>chrome.runtime.sendMessage({type,...body}),{type,body})
  const ui=async(type,body)=>{const r=await send(type,body);if(r.error)throw Error(r.error);return r.value}
  const shot=async label=>{if(process.env.BL_SCREENSHOTS)await panel.screenshot({path:path.join(process.env.BL_SCREENSHOTS,label+'.png'),fullPage:true})}
  await panel.locator('.tab').first().waitFor()
  await panel.locator('.tab').filter({hasText:'Заказы'}).locator('input').check()
  await panel.locator('#apply').click()
  await panel.locator('#message').filter({hasText:'применены'}).waitFor()
  await shot('scope')
  await t.test('read scope masks unrelated tab titles and prevents writes before first step',async()=>{
    assert.deepEqual((await json('bg scope')).ids,[id])
    assert.equal((await json('bg find')).total,1)
    assert.ok(!(await run('bg tabs')).includes('Excluded'))
    assert.equal((await json('bg compare '+id+' '+excluded+' -- Готово')).rows[1].status,'unavailable')
    await assert.rejects(run('bg '+excluded+'\nr'),/scope/)
    const v=await run(bg+'v')
    const field=v.match(/(\d+) text Name/)[1],btn=v.match(/(\d+) submit/)[1]
    for(const cmd of ['f '+field+' SECRET','c '+btn,'dl '+btn,'scroll 200','pin on','reload','f '+field+' SECRET\nr']){
      await assert.rejects(run(bg+cmd),/Read-only/)
    }
    await assert.rejects(run('bg open '+root+'/ window='+rows[0].window),/scope/)
    await assert.rejects(backend({steps:'bg panel-session'}),/Popup/)
    await assert.rejects(run('bg update off'),/task scope/)
    await assert.rejects(run('bg private'),/Use bg/)
    await assert.rejects(run('bg scope write'),/Use bg/)
    assert.equal(await page.evaluate(()=>window.actions),0)
    assert.equal(await page.locator('input').inputValue(),'')
  })
  await t.test('template saved in UI resolves a fresh target and returns a complete table',async()=>{
    await panel.click('[data-show=flows]')
    await panel.click('summary')
    await panel.fill('#name','Отчёт')
    await panel.fill('#steps','wait Готово\nbutton Показать\ntable 1')
    await panel.click('#save')
    await panel.locator('.plan').first().waitFor()
    assert.equal((await json('bg flows'))[0].name,'Отчёт')
    const direct=await json(bg+'extract table 1')
    const saved=await json(bg+'flow Отчёт')
    assert.deepEqual(saved,direct)
    assert.deepEqual(await JSON.parse(await run(bg+'flow Отчёт',undefined,{offset:1})),await JSON.parse(await run(bg+'extract table 1',undefined,{offset:1})))
    await shot('flows')
    await assert.rejects(ui('saveFlow',{name:'Код',steps:['read 123456']}))
    await assert.rejects(ui('saveFlow',{name:'Поле',steps:['f 5 Value']}))
    await page.evaluate(()=>document.body.appendChild(document.querySelector('button').cloneNode(true)))
    await assert.rejects(run(bg+'flow Отчёт'),/Step 2: ambiguous/)
    await page.evaluate(()=>document.querySelectorAll('button')[1].remove())
    await ui('saveFlow',{name:'Действие',steps:['confirm Показать']})
    await assert.rejects(run(bg+'flow Действие'),/confirmation/)
    await assert.rejects(ui('runFlow',{id,name:'Действие'}),/Read-only/)
  })
  await t.test('scoped popup needs separate consent, a unique matching tab and a valid site',async()=>{
    await ui('configure',{mode:'write',tabs:[{id,origin:root}],minutes:5,popups:true})
    assert.match(await backend({steps:'bg panel-session',caption:'Заказы за декабрь - Google Chrome'}).catch(()=>'inactive'),/inactive|^[a-f0-9-]{36}$/)
    await assert.rejects(backend({steps:'bg panel-session',caption:'Excluded document - Google Chrome'}),/allowed tab/)
    await page.bringToFront()
    assert.match(await backend({steps:'bg panel-session',caption:'Заказы за декабрь - Google Chrome'}),/^[a-f0-9-]{36}$/)
    await panel.bringToFront()
  })
  await t.test('write scope respects origin and separate, one-use approval, reversible changes only',async()=>{
    await ui('configure',{mode:'write',tabs:[{id,origin:root}],minutes:5,popups:false})
    await assert.rejects(backend({steps:'bg panel-session'}),/Popup/)
    const plan=await ui('runFlow',{id,name:'Действие'})
    assert.equal(await page.evaluate(()=>window.actions),0)
    await ui('confirm',{token:plan.token})
    await assert.rejects(ui('confirm',{token:plan.token}),/expired/)
    assert.equal(await page.evaluate(()=>window.actions),1)
    await run(bg+'mute on')
    const rows=(await ui('state')).journal
    assert.ok(rows[0].undo)
    await ui('undo',{token:rows[0].undo})
    assert.equal((await json('bg find muted')).total,0)
    await panel.click('[data-show=history]')
    await panel.locator('.log').first().waitFor()
    await shot('journal')
    const log=JSON.stringify((await ui('state')).journal)
    for(const s of ['SECRET','127.0.0.1','Заказы','Показать','Excluded','/report'])assert.ok(!log.includes(s),s)
    for(let i=0;i<53;i++)await backend({steps:'bg tabs'})
    assert.equal((await ui('state')).journal.length,50)
    await ui('clear')
    assert.deepEqual((await ui('state')).journal,[])
    await ui('saveFlow',{name:'Срок',steps:['wait Никогда','read']})
    await assert.rejects(run(bg+'flow Срок'),/Step 1: Timeout/)
    await ui('saveFlow',{name:'Смена',steps:['wait Загрузка','read']})
    const execution=run(bg+'flow Смена')
    const fails=assert.rejects(execution,/Step 1/)
    await pause(250)
    await page.goto('data:text/html,Outside')
    await fails
    assert.equal((await json('bg find')).total,0)
    await assert.rejects(run(bg+'r'),/scope/)
  })
  await t.test('expiry enforced even with delayed timers and across panel closure',async()=>{
    await panel.close()
    assert.equal((await json('bg scope')).mode,'write')
    await worker.evaluate(()=>{grant.until=Date.now()-1})
    assert.equal(await run('bg status'),'OFF')
    await assert.rejects(run('bg tabs'),/OFF/)
    assert.equal((await json('bg scope')).mode,'expired')
    assert.deepEqual(errors,[])
  })
})
