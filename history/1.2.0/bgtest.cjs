const fs=require('fs'),path=require('path'),assert=require('assert/strict')
process.env.PLAYWRIGHT_BROWSERS_PATH=path.resolve('work/browsers')
const {chromium}=require('module').createRequire(process.execPath)('playwright-core')
const ext=path.resolve('work/testextension')
fs.cpSync('outputs/Chrome',ext,{recursive:true})
const m=require(ext+'/manifest.json')
m.host_permissions=['http://127.0.0.1/*']
fs.writeFileSync(ext+'/manifest.json',JSON.stringify(m))
const server=require('http').createServer((req,res)=>{
 res.setHeader('content-type','text/html;charset=utf-8')
 res.end('<title>Fixture</title><input placeholder="City"><button onclick="document.querySelector(\'p\').textContent=document.querySelector(\'input\').value">OK</button><p>waiting</p><a href="https://example.org">Outside</a>')
})
const proc=require('child_process').spawn(process.execPath,[process.env.USERPROFILE+'/.codex/plugins/cache/pasha-browser/browser-lite/1.2.0/server.cjs'])
const lines=require('readline').createInterface({input:proc.stdout})[Symbol.asyncIterator]()
let i=0
async function call(steps){
 proc.stdin.write(JSON.stringify({jsonrpc:'2.0',id:++i,method:'tools/call',params:{name:'browser',arguments:{steps}}})+'\n')
 const r=JSON.parse((await lines.next()).value).result
 console.log(r.content[0].text)
 return r.content[0].text
}
server.listen(0,'127.0.0.1',async()=>{
 let ctx
 try{
 ctx=await chromium.launchPersistentContext('',{channel:'chromium',headless:true,args:['--disable-extensions-except='+ext,'--load-extension='+ext]})
 const worker=ctx.serviceWorkers()[0]||await ctx.waitForEvent('serviceworker',{timeout:8000})
 console.log(worker.url())
 worker.on('console',m=>console.log(m.text()))
 const page=ctx.pages()[0],url='http://127.0.0.1:'+server.address().port
 await page.goto(url)
 const id=await worker.evaluate(async()=>{const [t]=await chrome.tabs.query({active:true,currentWindow:true});toggle(t);return t.id})
 const cmd=s=>call('bg '+id+'\n'+s)
 await new Promise(r=>setTimeout(r,800))
 assert.match(await call('bg tabs'),/paused/)
 assert.match(await cmd('view'),/Paused/)
 const main=await ctx.newPage()
 await main.goto(url+'/front')
 await main.locator('input').fill('keep')
 await main.evaluate(()=>{window.lost=0;window.onblur=()=>lost++;document.onvisibilitychange=()=>lost++})
 await (await ctx.newCDPSession(page)).send('Emulation.setFocusEmulationEnabled',{enabled:false})
 console.log(await page.evaluate(()=>[document.visibilityState,document.hasFocus()]))
 const view=await cmd('view')
 const [a,b,c]=view.split('\n').map(l=>l.split(' ')[0])
 assert.match(await cmd('fill '+a+' Москва\nclick '+b+'\nread'),/^Москва/)
 assert.match(await cmd('click '+c),/External/)
 await cmd('view')
 assert.match(await cmd('click '+b),/Refresh/)
 assert.deepEqual(await main.evaluate(()=>[document.visibilityState,document.hasFocus(),document.activeElement.value,lost]),['visible',true,'keep',0])
 console.log('PASS foreground unchanged')
 await worker.evaluate(id=>remove(id),id)
 assert.match(await call('bg tabs'),/Connect/)
 }finally{proc.stdin.end();await ctx?.close();server.close()}
})


