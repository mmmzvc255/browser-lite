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
const proc=require('child_process').spawn(process.execPath,[process.env.USERPROFILE+'/.codex/plugins/cache/pasha-browser/browser-lite/1.3.0/server.cjs'])
const lines=require('readline').createInterface({input:proc.stdout})[Symbol.asyncIterator]()
let i=0
async function call(steps){
 proc.stdin.write(JSON.stringify({jsonrpc:'2.0',id:++i,method:'tools/call',params:{name:'browser',arguments:{steps}}})+'\n')
 const r=JSON.parse((await lines.next()).value).result
 console.log(r.content[0].text)
 return r.content[0].text
}
server.listen(0,'127.0.0.1',async()=>{

 const url='http://127.0.0.1:'+server.address().port
 const profile=fs.mkdtempSync(path.resolve('work/profile-'))
 fs.appendFileSync(ext+'/worker.js',`
 chrome.runtime.onInstalled.addListener(async()=>{
 const t=await chrome.tabs.create({url:'${url}/test'})
 setTimeout(async()=>{
 toggle(await chrome.tabs.get(t.id))
 setTimeout(async()=>{
 const front=await chrome.tabs.create({url:'${url}/front'})
 setTimeout(async()=>{
 await chrome.scripting.executeScript({target:{tabId:front.id},func:()=>{window.loss=0;document.onvisibilitychange=()=>loss++;window.onblur=()=>loss++;const f=document.querySelector('input');f.focus();f.value='keep';setTimeout(()=>fetch('/check/'+[document.visibilityState,document.hasFocus(),document.activeElement.value,loss].join('-')),2400)}})
 },450)
 },2000)
 },600)
 })
 `)
 let check;server.on('request',req=>{if(req.url.startsWith('/check'))check=req.url})
 const child=require('child_process').spawn(chromium.executablePath(),['--headless=new','--no-first-run','--no-default-browser-check','--user-data-dir='+profile,'--disable-extensions-except='+ext,'--load-extension='+ext,'about:blank'],{windowsHide:true,stdio:'ignore'})
 const pause=n=>new Promise(r=>setTimeout(r,n))
 try{
 let row
 for(let k=0;k<25;k++){await pause(300);row=await call('bg tabs');if(row.includes('paused'))break}
 assert.match(row,/paused/)
 const id=row.split(' ')[0],cmd=s=>call('bg '+id+'\n'+s)
 assert.match(await cmd('view'),/Paused/)
 await pause(3100)
 const view=await cmd('view')
 const [a,b,c]=view.split('\n').map(l=>l.split(' ')[0])
 assert.match(await cmd('fill '+a+' Москва\nclick '+b+'\nread'),/Москва/)
 assert.equal(await cmd('d'),'=');assert.match(await cmd('click '+c),/External/)
 await cmd('view')
 assert.match(await cmd('click '+b),/Refresh/)
 await pause(2400);console.log(check);assert.equal(check,'/check/visible-true-keep-0');console.log('PASS')
 }finally{proc.stdin.end();child.kill();server.close()}
})


