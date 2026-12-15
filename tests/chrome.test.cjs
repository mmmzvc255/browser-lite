'use strict'
// Use an isolated unpacked extension and a fresh Chromium profile.
// Stub the external native endpoint so tests never attach to the user's Chrome.
const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const {base,harness,pause}=require('./harness.cjs')
const {createRequire}=require('node:module')
let chromium
try { ({chromium}=require('playwright-core')) }
catch { ({chromium}=createRequire(process.execPath)('playwright-core')) }
const fixture='<title>Fixture</title><input id="typing"><button id="submit">Save</button><button disabled id="next">Next</button><div id="msg">Pending</div><script>window.count=0;document.querySelector("#submit").onclick=()=>{window.count++;setTimeout(()=>{document.querySelector("#next").disabled=false; document.querySelector("#msg").textContent="Saved"},800)}</script>'
test('Chrome MV3: real injection, form, background waits, document binding and OFF', {timeout:60000},async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'browser-lite-test-'))
  const ext=path.join(dir,'Chrome')
  fs.cpSync(path.join(base,'Chrome'),ext,{recursive:true})
  const file=path.join(ext,'worker.js')
  fs.writeFileSync(file,fs.readFileSync(file,'utf8').replace("chrome.runtime.connectNative('local.browser_lite')","({onMessage:{addListener(){}},onDisconnect:{addListener(){}}})"))
  const ctx=await chromium.launchPersistentContext(path.join(dir,'profile'),{
    headless:true,channel:'chromium',args:['--disable-extensions-except='+ext,'--load-extension='+ext]
  })
  t.after(async()=>{await ctx.close();fs.rmSync(dir,{recursive:true,force:true,maxRetries:3})})
  const worker=ctx.serviceWorkers()[0]||await ctx.waitForEvent('serviceworker',{timeout:10000})
  const backend=req=>worker.evaluate(data=>handle(data),req)
  const {client}=await harness()
  const run=client(backend)
  const caps=JSON.parse(await run('bg caps'))
  assert.equal(caps.bridge,'connected',JSON.stringify(caps))
  assert.equal(caps.status,'ON')
  const server=require('node:http').createServer((req,res)=>{
    if(req.url==='/redirect'){
      res.writeHead(302,{Location:root+'/final'})
      return res.end()
    }
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'})
    res.end(fixture)
  })
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  t.after(()=>server.close())
  const root='http://127.0.0.1:'+server.address().port
  const page=ctx.pages()[0]
  await page.goto(root+'/form')
  const foreground=await ctx.newPage()
  await foreground.goto(root+'/typing')
  await foreground.bringToFront()
  await foreground.locator('#typing').fill('keep typing')
  const id=await worker.evaluate(async url=> (await chrome.tabs.query({})).find(t=>t.url===url).id,root+'/form')
  const bg='bg '+id+'\n'
  assert.equal(await run(bg+'scroll 1\n'.repeat(15)),'ok')
  await assert.rejects(run(bg+'scroll 1\n'.repeat(16)),/15/)
  const list=await run(bg+'v')
  const save=list.match(/^(\d+) .*Save/m)[1],next=list.match(/^(\d+) .*Next/m)[1]
  const command=bg+'c '+save+'\nexpect text 5000 Saved'
  const result=JSON.parse(await run(command,'save-1'))
  assert.equal(result.state,'verified',JSON.stringify(result))
  assert.equal(JSON.parse(await run(command,'save-1')).state,'verified')
  assert.equal(JSON.parse(await run(command,'save-2')).state,'rejected')
  assert.equal(await page.evaluate(()=>window.count),1)
  assert.equal(JSON.parse(await run(bg+'wait enabled 500 '+next)).state,'matched')
  assert.equal(JSON.parse(await run(bg+'wait gone 500 Pending')).state,'matched')
  assert.equal(JSON.parse(await run(bg+'wait text 250 absent')).state,'timeout')
  assert.equal(await foreground.evaluate(()=>document.hasFocus()&&document.activeElement.id==='typing'),true)
  assert.equal(await foreground.locator('#typing').inputValue(),'keep typing')
  assert.equal(JSON.parse(await run('bg result save-1')).state,'verified')
  const parsed=async(...args)=>JSON.parse(await run(...args))
  await t.test('fresh opener evidence, simultaneous tabs, redirects and missing opener',async()=>{
    const create=async (path,openerTabId)=>worker.evaluate(async options=>{
      const created=await chrome.tabs.create(options)
      for(let i=0;i<100;i++){
        const tab=await chrome.tabs.get(created.id)
        if(tab.status==='complete'&&tab.url?.startsWith('http')&&!tab.pendingUrl)return tab.id
        await sleep(20)
      }
      throw Error('Fixture did not load')
    },{url:root+path,active:false,openerTabId})
    const first=await create('/redirect',id)
    const request='bg related '+id+' '+root+' within=120'
    const initial=await parsed(request)
    assert.equal(initial.candidates.find(row=>row.id===first)?.status,'linked',JSON.stringify(initial))
    const [second,manual]=await Promise.all([create('/invoice',id),create('/manual')])
    const multiple=await parsed(request)
    assert.equal(multiple.status,'review')
    assert.equal(multiple.candidates.find(row=>row.id===second)?.status,'linked')
    assert.equal(multiple.candidates.find(row=>row.id===manual)?.status,'unconfirmed')
    const mismatch=await parsed('bg related '+id+' https://other.test')
    assert.equal(mismatch.candidates.find(row=>row.id===first)?.status,'different-site')
    assert.ok(!mismatch.candidates.some(row=>row.id===manual))
    await worker.evaluate(child=>{recentTabs.get(child).time-=121000},first)
    assert.ok(!(await parsed(request)).candidates.some(row=>row.id===first))
    await worker.evaluate(ids=>chrome.tabs.remove(ids),[first,second,manual])
    assert.equal(await foreground.evaluate(()=>document.hasFocus()),true)
  })
  const windowId=(await parsed('bg find -- fixture')).tabs.find(t=>t.id===id).window
  const otherWindow=await worker.evaluate(async url=>(await chrome.windows.create({url,focused:false})).id,root+'/second-window')
  await foreground.bringToFront()
  await foreground.locator('#typing').focus()
  await foreground.locator('#typing').evaluate(el=>el.setSelectionRange(2,5))
  const other=await parsed('bg open '+root+'/reference window='+otherWindow)
  assert.equal(other.tab.window,otherWindow)
  assert.equal(other.tab.active,false)
  const secondId=other.tab.id
  for(let n=0;n<30;n++){
    const target=n%2?secondId:id
    assert.match(await run('bg '+target+'\nr Save'),/Save/)
    assert.deepEqual(await foreground.evaluate(()=>[document.hasFocus(),document.activeElement.id,
      document.activeElement.selectionStart,document.activeElement.selectionEnd]),[true,'typing',2,5])
  }
  const open=async key=>parsed('bg open '+root+'/form?x='+key+' window='+windowId)
  const first=await open(1),second=await open(1),third=await open(2)
  for(const entry of [first,second,third]){
    assert.equal(entry.state,'verified',JSON.stringify(entry))
    assert.equal(entry.tab.active,false)
  }
  const dup=await parsed('bg duplicates window='+windowId)
  assert.equal(dup.total,1)
  assert.deepEqual(dup.duplicates[0].ids,[first.tab.id,second.tab.id])
  const op='bg '+first.tab.id+'\n'
  const mute=await parsed(op+'mute on')
  assert.equal(mute.tab.changed,true)
  assert.equal((await parsed(op+'mute on')).tab.changed,false)
  assert.equal((await parsed('bg find muted window='+windowId)).tabs[0].id,first.tab.id)
  assert.equal((await parsed('bg undo '+mute.tab.undo)).tab.value,false)
  assert.equal((await parsed('bg undo '+mute.tab.undo)).state,'rejected')
  const preview='bg group preview '+first.tab.id+' '+second.tab.id
  const stale=await parsed(preview)
  const pin=await parsed(op+'pin on')
  assert.equal(pin.tab.value,true)
  assert.equal((await parsed('bg group apply '+stale.preview)).state,'rejected')
  assert.equal((await parsed('bg undo '+pin.tab.undo)).tab.value,false)
  const grouping='bg group apply '+(await parsed(preview)).preview
  const grouped=await parsed(grouping)
  assert.equal(grouped.state,'verified',JSON.stringify(grouped))
  assert.equal((await parsed(grouping)).state,'rejected')
  const badOpen=await parsed('bg open file:///no window='+windowId)
  assert.equal(badOpen.state,'rejected')
  const nav='bg '+third.tab.id+'\n'
  const thirdPage=ctx.pages().find(p=>p.url()===root+'/form?x=2')
  await thirdPage.goto(root+'/second')
  for(const [cmd,path] of [['back','/form?x=2'],['forward','/second'],['reload','/second']]){
    const ready=thirdPage.waitForEvent('load',{timeout:5000})
    const response=await parsed(nav+cmd)
    assert.equal(response.state,'dispatched',JSON.stringify(response))
    await ready
    assert.equal(thirdPage.url(),root+path)
  }
  assert.equal(await foreground.evaluate(()=>document.hasFocus()&&document.activeElement.id==='typing'),true)
  assert.equal(await foreground.locator('#typing').inputValue(),'keep typing')
  await t.test('one-use return across windows preserves input',async()=>{
    const original=await worker.evaluate(async win=>(await chrome.tabs.query({windowId:win,active:true}))[0].id,windowId)
    // A separate window keeps this test independent of the activation tests below.
    const extra=await worker.evaluate(async url=>{
      const win=await chrome.windows.create({url,focused:false})
      return {id:win.id,tab:win.tabs[0].id}
    },root+'/return-test')
    try{
      await worker.evaluate(async id=>{
        for(let i=0;i<100;i++){
          const tab=await chrome.tabs.get(id)
          if(tab.url?.startsWith('http')&&tab.status==='complete')return
          await sleep(20)
        }
        throw Error('Return destination unavailable')
      },extra.tab)
      const shown=await parsed('bg '+extra.tab+'\nactivate focus remember','focus-and-save')
      assert.equal(shown.state,'verified',JSON.stringify(shown))
      assert.ok(shown.tab.returnToken,JSON.stringify(shown))
      const back='bg return '+shown.tab.returnToken
      const receipt=await parsed(back,'back-to-letter')
      assert.equal(receipt.state,'verified',JSON.stringify(receipt))
      assert.equal(receipt.tab.id,original)
      assert.equal(receipt.tab.focused,true)
      assert.equal(await foreground.locator('#typing').inputValue(),'keep typing')
      assert.deepEqual(await parsed(back,'back-to-letter'),receipt)
      assert.equal((await parsed(back)).state,'rejected')
    }finally{
      await worker.evaluate(id=>chrome.windows.remove(id),extra.id)
    }
  })
  await t.test('activate in another window, keep focus by default, request it separately',async()=>{
    assert.equal(caps.features.activate,1)
    const cmd='bg '+secondId+'\nactivate'
    const a=await parsed(cmd,'select-tab')
    assert.equal(a.state,'verified',JSON.stringify(a))
    assert.equal(a.tab.id,secondId)
    assert.equal(a.tab.active,true)
    assert.equal(a.tab.changed,true)
    assert.equal(a.tab.focused,false)
    assert.equal(await foreground.evaluate(()=>document.hasFocus()),true)
    assert.equal((await parsed(cmd)).tab.changed,false)
    const shown=await parsed(cmd+' focus','show-tab')
    assert.equal(shown.state,'verified',JSON.stringify(shown))
    assert.equal(shown.tab.focused,true)
    assert.equal((await parsed('bg find active window='+otherWindow)).tabs[0].id,secondId)
    assert.equal((await parsed(bg+'activate focus')).tab.focused,true)
    await parsed(cmd+' focus','show-tab')
    assert.equal((await parsed('bg find active window='+windowId)).tabs[0].id,id)
    assert.equal(await worker.evaluate(async id=>(await chrome.windows.get(id)).focused,windowId),true)
    assert.equal(await foreground.locator('#typing').inputValue(),'keep typing')
  })
  await t.test('same-window return respects manual switches',async()=>{
    await foreground.bringToFront()
    const original=await worker.evaluate(async win=>(await chrome.tabs.query({windowId:win,active:true}))[0].id,windowId)
    const local=await parsed(bg+'activate remember')
    assert.equal((await parsed('bg return '+local.tab.returnToken)).tab.id,original)
    const manual=await parsed(bg+'activate remember')
    await foreground.bringToFront()
    await page.bringToFront()
    assert.equal((await parsed('bg return '+manual.tab.returnToken)).state,'rejected')
    assert.equal(await page.evaluate(()=>document.hasFocus()),true)
  })
  await t.test('return expires, refuses closed or navigated tabs and clears on stop',async()=>{
    const pick=async()=>{
      await thirdPage.bringToFront()
      const result=await parsed(bg+'activate remember')
      assert.ok(result.tab?.returnToken,JSON.stringify(result))
      return result.tab.returnToken
    }
    const expired=await pick()
    await worker.evaluate(key=>{plans.get(key).until=Date.now()-1},expired)
    assert.equal((await parsed('bg return '+expired)).state,'rejected')
    const stale=await pick()
    await thirdPage.goto(root+'/changed')
    assert.equal((await parsed('bg return '+stale)).state,'rejected')
    const closed=await pick()
    await thirdPage.close()
    assert.equal((await parsed('bg return '+closed)).state,'rejected')
    assert.equal(await page.evaluate(()=>document.hasFocus()),true)
  })
  const changing=run(bg+'wait text 1800 Other')
  await pause(180)
  await page.reload()
  await page.locator('#msg').evaluate(el=>el.textContent='Other')
  assert.notEqual(JSON.parse(await changing).state,'matched')
  await foreground.bringToFront()
  const pendingReturn=(await parsed(bg+'activate remember')).tab.returnToken
  assert.ok(pendingReturn)
  const waiting=assert.rejects(run(bg+'wait text 30000 absent'),/OFF/)
  await pause(180)
  assert.equal(await run('bg stop'),'OFF')
  await waiting
  assert.equal(JSON.parse(await run('bg caps')).status,'OFF')
  await assert.rejects(run(bg+'r'),/OFF/)
  await assert.rejects(run(bg+'activate focus'),/OFF/)
  assert.equal(await worker.evaluate(()=>plans.size+recentTabs.size),0)
  await assert.rejects(run('bg return '+pendingReturn),/OFF/)
})
