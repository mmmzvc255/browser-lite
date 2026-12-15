'use strict'
// Invoked only by windows.ps1. Never attach to a user's existing browser or pipe.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http')
const assert=require('node:assert/strict')
const {base,pause}=require('./harness.cjs')
const {build}=require('../build-browsers.cjs')
let chromium
try{({chromium}=require('playwright-core'))}
catch{({chromium}=require('node:module').createRequire(process.execPath)('playwright-core'))}
const [nonce,dir]=process.argv.slice(2)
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
  res.setHeader('content-type','text/html')
  res.end('<title>Report</title><p>Fixture '+req.url.slice(1)+'</p><input placeholder="City">')
})
async function launch(name,executablePath,root){
  if(executablePath&&!fs.existsSync(executablePath))return console.log(name,'binary absent')
  const dirName=path.join(dir,name)
  const ext=path.join(dirName,name==='Edge'?'Edge':'Chrome')
  if(name==='Edge')build('Edge',dirName)
  else fs.cpSync(path.join(base,'Chrome'),ext,{recursive:true})
  const file=path.join(ext,'worker.js')
  const code=fs.readFileSync(file,'utf8').replace("'local.browser_lite'","'local.browser_lite_test_"+nonce+"'")
  assert.ok(code.includes(nonce))
  fs.writeFileSync(file,code)
  const ctx=await chromium.launchPersistentContext(path.join(dirName,'profile'),{
    headless:true,channel:'chromium',executablePath,timeout:15000,
    args:['--disable-extensions-except='+ext,'--load-extension='+ext]
  })
  ctx.on('serviceworker',w=>console.log(name,'worker started'))
  const item={ctx,name,ext}
  sessions.push(item)
  const worker=ctx.serviceWorkers()[0]||await ctx.waitForEvent('serviceworker',{timeout:4500}).catch(()=>null)
  if(!worker)return console.log(name,'no extension worker')
  assert.match(worker.url(),/^chrome-extension:\/\/olalfhbhlbpenegikcdpdhgfmeicodid\//)
  const profile=await worker.evaluate(async()=>{await initialized;return adapter.identity().profile})
  let connection
  for(let i=0;i<20&&!connection;i++){
    await pause(120)
    connection=JSON.parse(await run('bg connections')).find(x=>x.profile===profile)
  }
  if(!connection)return console.log(name,'native connection unavailable')
  const page=ctx.pages()[0]
  // Match a developer's unpacked install in the temporary Chrome for Testing profile.
  if(!executablePath){
    await page.goto('chrome://extensions/')
    const dev=page.locator('#devMode')
    if((await dev.getAttribute('aria-pressed'))!=='true')await dev.click({timeout:3000})
  }
  await page.goto(root+'/'+name)
  const id=await worker.evaluate(async url=>(await chrome.tabs.query({})).find(t=>t.url===url).id,root+'/'+name)
  await worker.evaluate(url=>chrome.windows.create({url,focused:true}),root+'/second')
  Object.assign(item,{worker,id,page,profile,connection})
  console.log(name,connection.browser,connection.version,ctx.browser()?.version(),'ready')
}
async function check({name,worker,id,page,connection,ctx,ext,profile},root){
  const prefix='bg '+connection.id+' '
  const tab=step=>run(prefix+id+'\n'+step)
  assert.match(await run(prefix+'tabs Report'),new RegExp('\\b'+id+' '))
  assert.match(await tab('r'),new RegExp('Fixture '+name))
  assert.equal(JSON.parse(await tab('search Fixture')).total,1)
  assert.equal(JSON.parse(await tab('activate focus')).tab.focused,true)
  const panel=await ctx.newPage()
  await panel.goto(new URL('panel.html',worker.url()).href)
  await panel.waitForFunction(id=>document.querySelector('#profile').textContent.includes(id),profile,{timeout:5000})
  await panel.close()
  assert.equal(JSON.parse(await run(prefix+'files')).total,0)
  const input=(await tab('v City')).split(' ')[0]
  await tab('f '+input+' Test')
  assert.equal(await page.locator('input').inputValue(),'Test')
  await worker.evaluate(({id,root})=>configure({mode:'read',tabs:[{id,origin:root}],minutes:5}),{id,root})
  await run('bg connections')
  await assert.rejects(tab('activate'),/Read-only/)
  await worker.evaluate(()=>configure({mode:'normal'}))
  await run('bg connections')
  assert.equal(JSON.parse(await run(prefix+'update check')).state,'current')
  const manifest=path.join(ext,'manifest.json')
  const m=JSON.parse(fs.readFileSync(manifest))
  m.version='2.6.1'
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
  assert.equal(JSON.parse(await run('bg '+next.id+' info')).extension,'2.6.1')
  await assert.rejects(run('bg '+next.id+' '+id+'\nf '+input+' Retry'),/Refresh view/)
  console.log(name,'read, search, focus, form, panel, restrictions, update and reconnect OK')
}
async function main(){
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  const root='http://127.0.0.1:'+server.address().port
  try{
    await launch('Chrome',path.join(process.env.ProgramFiles,'Google/Chrome/Application/chrome.exe'),root)
    await launch('Edge',path.join(process.env['ProgramFiles(x86)'],'Microsoft/Edge/Application/msedge.exe'),root)
    await launch('ChromiumA',undefined,root)
    await launch('ChromiumB',undefined,root)
    const ready=sessions.filter(s=>s.connection)
    assert.ok(ready.length>=2,'Two native connections required')
    await assert.rejects(run('bg tabs'),/Select a profile/)
    for(const s of ready)await check(s,root)
    assert.equal(await run('bg stop'),'OFF')
    assert.ok(JSON.parse(await run('bg connections')).every(c=>c.status==='OFF'))
    console.log('global stop OK')
  }finally{
    await Promise.allSettled(sessions.map(s=>s.ctx.close()))
    server.close()
  }
}
if(process.argv[4]){
  build('Firefox',dir)
  const file=path.join(dir,'Firefox','worker.js')
  const code=fs.readFileSync(file,'utf8').replace("'local.browser_lite'","'local.browser_lite_test_"+nonce+"'")
  assert.ok(code.includes(nonce))
  fs.writeFileSync(file,code)
}else main().catch(e=>{console.error(e.message);process.exitCode=1})
