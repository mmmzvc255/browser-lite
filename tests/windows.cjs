'use strict'
// Invoked only by windows.ps1. Never attach to a user's existing browser or pipe.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http')
const assert=require('node:assert/strict')
const {base,pause}=require('./harness.cjs')
const {build}=require('../build-browsers.cjs')
let chromium
try{({chromium}=require('playwright-core'))}
catch{({chromium}=require('node:module').createRequire(process.execPath)('playwright-core'))}
const {launchUnpacked,extensionId}=require('./unpacked.cjs')
const visual=require('./visual.cjs')
const [nonce,dir,mode,yandex]=process.argv.slice(2)
assert.match(nonce,/^[a-f0-9]{32}$/)
assert.equal(path.basename(dir),'bl-'+nonce)
const plugin=path.join(dir,'browser-lite')
fs.cpSync(path.join(base,'browser-lite'),plugin,{recursive:true})
for(const file of ['connections.cjs','background.cjs']){
  const name=path.join(plugin,file)
  const code=fs.readFileSync(name,'utf8').replaceAll('BrowserLite_olalfhbh','BrowserLite_'+nonce)
  assert.ok(code.includes('BrowserLite_'+nonce)&&!code.includes('olalfhbh'))
  fs.writeFileSync(name,code)
}
const browser=require(path.join(plugin,'background.cjs'))
const run=async steps=>(await browser({steps}))[0].text
const sessions=[]
const server=http.createServer((req,res)=>{
  if(visual.serve(req,res))return
  if(req.url==='/fixture.csv'){
    res.setHeader('Content-Type','text/csv')
    res.setHeader('Content-Disposition','attachment; filename="fixture.csv"')
    return res.end('id,value\n1,ok\n')
  }
  res.setHeader('content-type','text/html')
  res.end('<title>Report</title><p>Fixture '+req.url.slice(1)+'</p><input placeholder="City"><a href="/fixture.csv" download="fixture.csv">Sample</a>'+visual.html)
})
function selectTestHost(ext,family){
  const file=path.join(ext,'worker.js')
  const host='local.browser_lite_test_'+nonce+(family==='Edge'?'_edge':'')
  const code=fs.readFileSync(file,'utf8').replace("'local.browser_lite'",JSON.stringify(host))
  assert.ok(code.includes(host)&&!code.includes("'local.browser_lite'"))
  fs.writeFileSync(file,code)
}
async function launch(name,executablePath,root,restart=false){
  if(executablePath&&!fs.existsSync(executablePath))return console.log(name,'binary absent')
  const dirName=path.join(dir,name)
  const family=['Edge','Yandex'].includes(name)?name:'Chrome'
  const ext=path.join(dirName,family)
  if(restart)assert.ok(fs.existsSync(ext))
  else if(family!=='Chrome')build(family,dirName)
  else fs.cpSync(path.join(base,'Chrome'),ext,{recursive:true})
  selectTestHost(ext,family)
  const profileDir=path.join(dirName,'profile')
  const downloadsPath=path.join(dirName,'downloads')
  if(!restart){
    fs.mkdirSync(downloadsPath,{recursive:true})
    fs.mkdirSync(path.join(profileDir,'Default'),{recursive:true})
    fs.writeFileSync(path.join(profileDir,'Default','Preferences'),JSON.stringify({
      download:{default_directory:downloadsPath,prompt_for_download:false}
    }),{flag:'wx'})
  }
  const ctx=['Chrome','Yandex'].includes(name)?await launchUnpacked(chromium,profileDir,executablePath,ext,downloadsPath):
    await chromium.launchPersistentContext(profileDir,{
    downloadsPath,headless:true,channel:'chromium',executablePath,timeout:15000,
    args:['--disable-extensions-except='+ext,'--load-extension='+ext]
  })
  const item={ctx,name,ext,downloadsPath}
  sessions.push(item)
  const ours=w=>w.url()==='chrome-extension://'+extensionId+'/worker.js'
  const worker=ctx.serviceWorkers().find(ours)||await ctx.waitForEvent('serviceworker',{predicate:ours,timeout:6000})
  const profile=await worker.evaluate(async()=>{await initialized;return adapter.identity().profile})
  let connection
  for(let i=0;i<20&&!connection;i++){
    await pause(120)
    connection=JSON.parse(await run('bg connections')).find(x=>x.profile===profile)
  }
  assert.ok(connection,name+' native connection unavailable')
  assert.equal(connection.browser,family)
  const tested={Yandex:/^26\.11\./,Chrome:/^158\./,Edge:/^159\./}[name]
  if(tested?.test(connection.version))assert.equal(connection.verification,'Базовые команды проверены')
  const page=ctx.pages()[0]||await ctx.newPage()
  // Match a developer's unpacked install in the temporary Chrome for Testing profile.
  if(!executablePath){
    await page.goto('chrome://extensions/')
    const dev=page.locator('#devMode')
    if((await dev.getAttribute('aria-pressed'))!=='true')await dev.click({timeout:3000})
  }
  await page.goto(root+'/foreground')
  const second=await worker.evaluate(url=>chrome.windows.create({url,focused:false}),root+'/second')
  const target=root+'/'+name
  const {id}=await worker.evaluate(({windowId,url})=>chrome.tabs.create({windowId,active:false,url}),{windowId:second.id,url:target})
  let background
  for(let i=0;i<60&&!background;i++){
    await pause(50)
    background=ctx.pages().find(p=>p.url()===target)
  }
  assert.ok(background,'missing fixture page')
  await background.waitForLoadState()
  await page.bringToFront()
  Object.assign(item,{worker,id,page:background,foreground:page,profile,connection})
  console.log(name,connection.browser,connection.version,ctx.browser()?.version(),connection.verification,'ready')
  return item
}
async function check({name,worker,id,page,connection,ctx,ext,profile,downloadsPath,foreground},root){
  const prefix='bg '+connection.id+' '
  const tab=step=>run(prefix+id+'\n'+step)
  await checkNewSources()
  async function checkNewSources(){
    const features=JSON.parse(await run(prefix+'caps')).features
    assert.equal(features.figures,1)
    assert.equal(features.pdf,1)
    await visual.checkVisual(page,steps=>browser({steps:prefix+id+'\n'+steps}))
    console.log(name,'canvas, SVG, background, PDF, lazy loading OK')
  }
  assert.match(await run(prefix+'tabs Report'),new RegExp('\\b'+id+' '))
  assert.match(await tab('r'),new RegExp('Fixture '+name))
  assert.equal(JSON.parse(await tab('search Fixture')).total,1)
  await foreground.bringToFront()
  assert.equal(await worker.evaluate(async id=>(await chrome.windows.get((await chrome.tabs.get(id)).windowId)).focused,id),false)
  const selected=JSON.parse(await tab('activate'))
  assert.equal(selected.tab?.active,true,JSON.stringify(selected))
  assert.equal(selected.tab.focused,false,name+' unexpectedly raised the window')
  assert.equal(await foreground.evaluate(()=>document.hasFocus()),true)
  assert.equal(JSON.parse(await tab('activate focus')).tab.focused,true)
  const commands=await worker.evaluate(()=>chrome.commands.getAll())
  const shortcut=commands.find(c=>c.name==='show-panel')
  console.log(name,'shortcut',shortcut?.shortcut,'panel',JSON.parse(await run(prefix+'caps')).features.panel)
  assert.equal(shortcut?.shortcut,'Alt+Shift+L')
  const panel=await ctx.newPage()
  await panel.goto(new URL('panel.html',worker.url()).href)
  await panel.waitForFunction(id=>document.querySelector('#profile').textContent.includes(id),profile,{timeout:5000})
  await panel.close()
  assert.equal(JSON.parse(await run(prefix+'files')).total,0)
  const link=(await tab('v Sample')).split(' ')[0]
  const result=await tab('dl '+link)
  console.log(name,'download',result.split(' ')[0])
  const report=JSON.parse(await run(prefix+'files'))
  assert.equal(report.files.length,1)
  assert.equal(report.files[0].state,'saved',JSON.stringify(report))
  assert.ok(fs.readdirSync(downloadsPath).some(file=>fs.readFileSync(path.join(downloadsPath,file),'utf8')==='id,value\n1,ok\n'))
  const input=(await tab('v City')).split(' ')[0]
  await tab('f '+input+' Test')
  assert.equal(await page.locator('input').inputValue(),'Test')
  await worker.evaluate(({id,root})=>configure({mode:'read',tabs:[{id,origin:root}],minutes:5}),{id,root})
  await run('bg connections')
  await assert.rejects(tab('activate'),/Read-only/)
  await worker.evaluate(()=>configure({mode:'normal'}))
  await run('bg connections')
  if(name==='Yandex'){
    await assert.rejects(run(prefix+'update check'),/extension manager/)
    assert.equal(JSON.parse(await run(prefix+'caps')).features.panel,'options')
    const options=ctx.waitForEvent('page',{timeout:5000})
    await worker.evaluate(()=>adapter.openPanel())
    const settings=await options
    await settings.waitForURL(new URL('panel.html',worker.url()).href,{timeout:5000})
    await settings.close()
    // Simulate updating the unpacked files with the browser closed.
    await ctx.close()
    const file=path.join(ext,'manifest.json')
    const manifest=JSON.parse(fs.readFileSync(file))
    manifest.version='2.8.1'
    fs.writeFileSync(file,JSON.stringify(manifest))
    require('../release.cjs')(ext)
    const next=await launch('Yandex',yandex,root,true)
    assert.notEqual(next.connection.id,connection.id)
    assert.equal(JSON.parse(await run('bg '+next.connection.id+' info')).extension,'2.8.1')
    assert.equal(next.profile,profile,'profile changed after restart')
    await assert.rejects(tab('r'),/unavailable/)
    const fresh='bg '+next.connection.id+' '+next.id+'\n'
    assert.match(await run(fresh+'r'),/Fixture Yandex/)
    await assert.rejects(run(fresh+'f '+input+' Retry'),/Refresh view/)
    assert.equal(await next.page.locator('input').inputValue(),'')
    console.log(name,'activation, options, form, restrictions and restart OK')
    return
  }
  assert.equal(JSON.parse(await run(prefix+'update check')).state,'current')
  const manifest=path.join(ext,'manifest.json')
  const m=JSON.parse(fs.readFileSync(manifest))
  m.version='2.8.1'
  fs.writeFileSync(manifest,JSON.stringify(m))
  require('../release.cjs')(ext)
  const update=JSON.parse(await run(prefix+'update now'))
  assert.equal(update.state,'scheduled',JSON.stringify(update))
  let next
  for(let i=0;i<45&&!next;i++){
    await pause(250)
    next=JSON.parse(await run('bg connections')).find(x=>x.profile===profile&&x.id!==connection.id)
  }
  if(!next){
    console.log(name,await run('bg connections'),await Promise.all(ctx.serviceWorkers().map(w=>w.evaluate(()=>[adapter.identity(),!!port,updater.summary()]).catch(e=>e.message))))
    throw Error('no new connection after update')
  }
  await assert.rejects(tab('r'),/unavailable/)
  assert.equal(JSON.parse(await run('bg '+next.id+' info')).extension,'2.8.1')
  await assert.rejects(run('bg '+next.id+' '+id+'\nf '+input+' Retry'),/Refresh view/)
  console.log(name,'read, search, focus, form, panel, restrictions, update and reconnect OK')
}
async function main(){
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  const root='http://127.0.0.1:'+server.address().port
  try{
    await launch('Chrome',path.join(process.env.ProgramFiles,'Google/Chrome/Application/chrome.exe'),root)
    if(mode==='Yandex')await launch('Yandex',yandex,root)
    await launch('Edge',path.join(process.env['ProgramFiles(x86)'],'Microsoft/Edge/Application/msedge.exe'),root)
    await launch('ChromiumA',undefined,root)
    await launch('ChromiumB',undefined,root)
    const ready=sessions.filter(s=>s.connection)
    if(mode==='Yandex')for(const name of ['Chrome','Edge','Yandex'])assert.ok(ready.some(s=>s.name===name),name+' missing')
    assert.ok(ready.length>=2,'Two native connections required')
    await assert.rejects(run('bg tabs'),/Select a profile/)
    for(const s of ready)await check(s,root)
    assert.equal(await run('bg stop'),'OFF')
    const stopped=JSON.parse(await run('bg connections'))
    assert.equal(stopped.length,ready.length)
    assert.ok(stopped.every(c=>c.status==='OFF'))
    for(const c of stopped)await assert.rejects(run('bg '+c.id+' tabs'),/OFF/)
    console.log('global stop OK')
  }finally{
    await Promise.allSettled(sessions.map(s=>s.ctx.close()))
    server.close()
  }
}
if(mode==='Firefox'){
  build('Firefox',dir)
  selectTestHost(path.join(dir,'Firefox'),'Firefox')
}else main().catch(e=>{console.error(e.stack);process.exitCode=1})
