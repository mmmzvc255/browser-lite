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

const form='<title>Embedded</title><span id="who">Shipping</span> <span id="addr">Address</span>'+
 '<input aria-labelledby="who addr"><input type=password aria-label="Secret">'+
 '<input type=checkbox aria-label="Invoice"><button aria-expanded="false" aria-disabled="true">Menu</button>'+
 '<div contenteditable="true" aria-label="Notes"></div><div contenteditable="true" aria-label="Rich"><b>Keep me</b></div>'+
 '<div id="host"></div><script>document.getElementById("host").attachShadow({mode:"open"}).innerHTML='+
 "'<span id=lbl>Shadow name</span><input aria-labelledby=lbl>'</script>"
const markup='<title>Store</title><p>Цена: 1 250 ₽</p><table><caption>List</caption><thead><tr><th>ID</th><th>Name</th></tr></thead>'+
 '<tbody><tr hidden><td>private</td></tr>'+Array.from({length:55},(_,n)=>'<tr><td>'+n+'</td><td>Row '+n+'</td></tr>').join('')+
 '</tbody></table><table aria-rowcount="70"><tr><th>One</th><th>Two</th></tr><tr><td colspan=2>Combined</td></tr></table>'+
 '<a href="/path?session=hidden#value">Read</a><a href="javascript:void(0)">No</a><a href="mailto:user@example.org">Mail</a>'+
 '<a href="https://drive.google.com/open?id=abc_123&secret=hide">Drive</a>'+
 '<a href="/file" download="test.csv">Get CSV</a><input aria-label="Main field"><iframe src="/frame"></iframe><iframe srcdoc="unavailable"></iframe>'
const pages={'/store':markup,'/frame':form,'/zero':'<title>Zero</title><p>Цена: 0</p>',
 '/ambiguous':'<title>Variants</title><p>Цена: 12</p><p>Цена: 34</p>','/missing':'<title>Absent</title><p>Нет в наличии</p>'}
test('Chrome 1.9 • data, forms and session downloads',{timeout:90000},async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'browser-lite-data-'))
  const ext=path.join(dir,'Chrome'),downloads=path.join(dir,'downloads'),profile=path.join(dir,'profile')
  fs.mkdirSync(downloads)
  fs.mkdirSync(path.join(profile,'Default'),{recursive:true})
  fs.writeFileSync(path.join(profile,'Default','Preferences'),JSON.stringify({download:{default_directory:downloads,prompt_for_download:false}}))
  fs.cpSync(path.join(base,'Chrome'),ext,{recursive:true})
  const file=path.join(ext,'worker.js')
  fs.writeFileSync(file,fs.readFileSync(file,'utf8').replace("chrome.runtime.connectNative('local.browser_lite')","({onMessage:{addListener(){}},onDisconnect:{addListener(){}}})"))
  const ctx=await chromium.launchPersistentContext(profile,{
    downloadsPath:downloads,headless:true,channel:'chromium',args:['--disable-extensions-except='+ext,'--load-extension='+ext]
  })
  let pipe
  t.after(async()=>{await pipe?.close();await ctx.close();fs.rmSync(dir,{recursive:true,force:true,maxRetries:3})})
  const worker=ctx.serviceWorkers()[0]||await ctx.waitForEvent('serviceworker',{timeout:10000})
  let fieldReads=0
  const backend=async req=>{
    if(req.steps.includes('extract fields '))fieldReads++
    const value=await worker.evaluate(async data=>{try{return {text:await handle(data)}}catch(e){return {error:e.message}}},req)
    if(value.error)throw Object.assign(Error(value.error),{remote:true})
    return value.text
  }
  pipe=await testPipe(dir,backend)
  const {run}=pipe
  const json=async(steps,options={})=>JSON.parse(await run(steps,undefined,options))
  const caps=await json('bg caps')
  assert.equal(caps.extension,JSON.parse(fs.readFileSync(path.join(ext,'manifest.json'),'utf8')).version)
  assert.equal(caps.plugin,caps.extension)
  const server=require('node:http').createServer((req,res)=>{
    const key=req.url.split('?')[0]
    if(key==='/file'){
      res.writeHead(200,{'Content-Type':'text/csv','Content-Disposition':'attachment; filename=test.csv'})
      res.end('id,name\n1,Browser\n')
    }else{
      res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'})
      res.end(pages[key]||'')
    }
  })
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  t.after(()=>server.close())
  const root='http://127.0.0.1:'+server.address().port
  const p=ctx.pages()[0]
  await p.goto(root+'/store?session=private#section')
  const ids={}
  for(const key of ['/zero','/missing','/ambiguous']){
    const other=await ctx.newPage()
    await other.goto(root+key)
  }
  for(const tab of await worker.evaluate(async()=>chrome.tabs.query({})))ids[new URL(tab.url).pathname]=tab.id
  const id=ids['/store'],bg='bg '+id+'\n'
  await t.test('55 rows, 20/20/15, no hidden row, links, virtual and merged cells',async()=>{
    let offset=0
    const entries=[],counts=[]
    do{
      const data=await json(bg+'extract table 1 rows=20',{offset})
      assert.deepEqual(data.columns,['ID','Name'])
      assert.equal(data.source,root+'/store')
      assert.equal(data.caption,'List')
      assert.equal(data.total,55)
      assert.equal(data.truncated,data.nextOffset!==null)
      counts.push(data.rows.length)
      entries.push(...data.rows.map(row=>Number(row[0])))
      offset=data.nextOffset
    }while(offset!==null)
    assert.deepEqual(counts,[20,20,15])
    assert.deepEqual(entries,Array.from({length:55},(_,i)=>i))
    const partial=await json(bg+'extract table 2')
    assert.equal(partial.coverage,'partial')
    assert.equal(partial.merged,true)
    assert.equal(partial.truncated,true)
    const links=await json(bg+'extract links rows=2')
    assert.deepEqual(links.links,[{label:'Read',ref:root+'/path'},{label:'Drive',ref:'Drive abc_123 https://drive.google.com/open?id=abc_123'}])
    assert.equal(links.nextOffset,2)
    assert.equal((await json(bg+'extract links',{offset:2})).links.length,1)
    await assert.rejects(run(bg+'extract table 3'),/No such/)
    await assert.rejects(run(bg+'extract table 1 rows=51'),/50/)
  })
  await t.test('explicit comparison preserves zero, missing, ambiguous and unavailable',async()=>{
    const tabs=[id,999999999,ids['/zero'],ids['/missing'],ids['/ambiguous']]
    const out=await json('bg compare '+tabs.join(' ')+' -- Цена')
    assert.deepEqual(out.rows.map(r=>r.id),tabs)
    assert.deepEqual(out.rows.map(r=>r.status),['matched','unavailable','matched','missing','ambiguous'])
    assert.deepEqual(out.rows.map(r=>r.value),['1 250 ₽',null,'0',null,null])
    assert.equal(out.rows[0].source,root+'/store')
    assert.equal(out.rows[4].matches.length,2)
    assert.equal(out.rows[0].title,'Store')
    await assert.rejects(run('bg compare '+id+' '+id+' -- Цена'),/distinct/)
    const zero=ctx.pages().find(tab=>tab.url()===root+'/zero')
    await zero.evaluate(()=>{document.body.innerHTML='<table><tr><th>Товар</th><th>Цена</th></tr><tr><td>USB</td><td>500 ₽</td></tr></table>'})
    const col=await json('bg compare '+id+' '+ids['/zero']+' -- Цена')
    assert.equal(col.rows[1].value,'500 ₽')
  })
  await t.test('field batches equal individual reads and keep one source per tab',async()=>{
    const zero=ctx.pages().find(tab=>tab.url()===root+'/zero')
    await zero.evaluate(()=>{document.body.innerHTML='<p>Цена: 0 €</p><p>Остаток: 0</p><p>Срок: завтра</p>'})
    const tabs=[id,ids['/zero'],ids['/ambiguous'],ids['/missing'],999999999]
    const labels=['Цена','Остаток','Срок']
    const head='bg compare '+tabs.join(' ')
    const multi=await json(head+' --fields '+labels.join('|'))
    assert.equal(fieldReads,tabs.length)
    assert.deepEqual(multi.labels,labels)
    assert.deepEqual(multi.rows.map(r=>r.id),tabs)
    for(const [index,label] of labels.entries()){
      const single=await json(head+' -- '+label)
      for(const [i,{source,id,title,...field}] of single.rows.entries()){
        assert.deepEqual(multi.rows[i],{source,id,title,fields:multi.rows[i].fields})
        assert.deepEqual(multi.rows[i].fields[index],field)
      }
    }
    assert.deepEqual(multi.rows[1].fields.map(f=>f.value),['0 €','0','завтра'])
    assert.equal(multi.rows[2].fields[0].matches.length,2)
    assert.equal(multi.rows[4].fields[0].status,'unavailable')
    await assert.rejects(run(head+' --fields Price|price'),/distinct/)
  })
  await t.test('project in header order across pages, preserve units and missing cells',async()=>{
    const cmd=bg+'extract table 1 rows=19'
    let offset=0
    do{
      const full=await json(cmd,{offset})
      const part=await json(cmd+' cols=Name|ID',{offset})
      assert.deepEqual(part.columns,['Name','ID'])
      assert.deepEqual(part.rows,full.rows.map(([id,name])=>[name,id]))
      assert.deepEqual(part.rowNumbers,full.rows.map((_,i)=>offset+i+1))
      assert.equal(part.source,full.source)
      assert.equal(part.nextOffset,full.nextOffset)
      offset=part.nextOffset
    }while(offset!==null)
    await p.evaluate(()=>document.body.insertAdjacentHTML('beforeend',
      '<table><tr><th>SKU</th><th>Цена ₽</th><th>Цена ₽</th></tr>'+
      '<tr><td rowspan=2>A</td><td>0</td><td></td></tr><tr><td>5</td></tr>'+
      '<tr><td hidden>private</td><td colspan=2>7</td></tr></table>'))
    const extra=bg+'extract table 3'
    await assert.rejects(run(extra+' cols=Цена ₽'),/#2 or #3/)
    await assert.rejects(run(extra+' cols=Missing'),/Missing column/)
    const part=await json(extra+' cols=#3|#2|SKU')
    assert.deepEqual(part.columns,['Цена ₽','Цена ₽','SKU'])
    assert.deepEqual(part.rows,[['','0',null],[null,'5',null],[null,null,null]])
    assert.equal(part.merged,true)
    assert.deepEqual((await json(extra+' rows=1 cols=#2',{offset:1})).rows,[['5']])
    await p.evaluate(()=>document.querySelector('table:last-of-type').remove())
  })
  await t.test('delta handles duplicate lines, reorder, zero, deletion, clipped input and reload',async()=>{
    const page=ctx.pages().find(tab=>tab.url()===root+'/missing')
    const cmd='bg '+ids['/missing']+'\ndelta'
    const set=lines=>page.evaluate(lines=>{document.body.innerText=lines.join('\n')},lines)
    await set(['A 8','B','B','C','D','E','F'])
    const first=await json(cmd)
    assert.deepEqual(first.lines,['A 8','B','B','C','D','E','F'])
    const expected=['B','A 0','C','X','D','E','F']
    await set(expected)
    const next=await json(cmd+' @'+first.id)
    assert.equal(next.base,first.id)
    const rebuilt=first.lines.slice()
    for(const edit of next.edits)rebuilt.splice(...edit)
    assert.deepEqual(rebuilt,expected)
    assert.deepEqual((await json(cmd+' @'+next.id)).edits,[])
    assert.deepEqual((await json(cmd+' @'+first.id+' A')).lines,['A 0'])
    const slice=await json(cmd+' @'+first.id,{limit:2})
    assert.equal(slice.clipped,true)
    assert.equal(slice.nextOffset,2)
    assert.equal(slice.id,undefined)
    assert.deepEqual((await json(cmd+' @0000000000000000')).lines,expected)
    await page.reload()
    await set(expected)
    assert.deepEqual((await json(cmd+' @'+next.id)).lines,expected)
  })
  await t.test('wide Unicode rows respect native message size and resume at the next row',async()=>{
    const wide=ctx.pages().find(tab=>tab.url()===root+'/missing')
    await wide.evaluate(()=>{document.body.innerHTML='<table>'+('<tr>'+('<td>'+'аб'.repeat(160)+'</td>').repeat(30)+'</tr>').repeat(10)+'</table>'})
    const cmd='bg '+ids['/missing']+'\nextract table 1'
    const first=await json(cmd)
    assert.equal(first.clipped,true)
    assert.ok(first.rows.length>=1&&first.rows.length<10)
    assert.equal(first.nextOffset,first.rows.length)
    const next=await json(cmd,{offset:first.nextOffset})
    assert.equal(next.offset,first.rows.length)
  })
  await t.test('protected fields, open shadow root, selected frame, idempotent checkbox, no implicit retarget',async()=>{
    const list=await json(bg+'frames')
    assert.ok(list.unavailable>=1,JSON.stringify(list))
    const fid=list.frames.find(f=>f.title==='Embedded').id
    const scope=bg+'frame '+fid+'\n'
    const view=await run(scope+'v')
    const pick=name=>view.split('\n').find(line=>line.includes(name))?.split(' ')[0]
    assert.match(view,/expanded=false disabled/)
    assert.match(view,/checked=false/)
    assert.match(view,/Secret protected/)
    const addr=pick('Shipping Address'),check=pick('Invoice'),note=pick('Notes'),shadow=pick('Shadow name')
    assert.ok(addr&&check&&note&&shadow,view)
    await assert.rejects(run(bg+'f '+addr+' Wrong'),/Refresh view/)
    await run(scope+'f '+addr+' Main Street\nf '+note+' Text only\nf '+shadow+' Test')
    const frame=p.frames().find(f=>f.url()===root+'/frame')
    assert.equal(await frame.locator('input[aria-labelledby="who addr"]').inputValue(),'Main Street')
    assert.equal(await frame.locator('input[aria-labelledby=lbl]').inputValue(),'Test')
    assert.equal(await frame.locator('[aria-label=Notes]').textContent(),'Text only')
    await frame.evaluate(()=>{window.n=0;document.querySelector('[type=checkbox]').onchange=()=>window.n++})
    await run(scope+'check '+check+' on')
    await run(scope+'check '+check+' on')
    assert.equal(await frame.evaluate(()=>window.n),1)
    await run(scope+'check '+check+' off')
    assert.equal(await frame.evaluate(()=>window.n),2)
    await assert.rejects(run(scope+'f '+pick('Secret')+' nope'),/Protected password/)
    await assert.rejects(run(scope+'f '+pick('Rich')+' nope'),/simple contenteditable/)
    await p.bringToFront()
    await frame.locator('input[aria-labelledby=lbl]').focus()
    await assert.rejects(run(scope+'f '+shadow+' nope'),/Field in use/)
    const main=await run(bg+'v Main field')
    await p.locator('[aria-label="Main field"]').fill('user')
    await assert.rejects(run(bg+'f '+main.split(' ')[0]+' Nope'),/Field in use/)
    assert.equal(await p.locator('[aria-label="Main field"]').inputValue(),'user')
    await frame.goto(root+'/frame?new=1')
    await assert.rejects(run(scope+'f '+addr+' Wrong'),/Frame changed|Refresh frames/)
    assert.equal(await frame.locator('input[aria-labelledby="who addr"]').inputValue(),'')
    await json(bg+'frames')
    await assert.rejects(run(scope+'f '+addr+' Wrong'),/Refresh view|Frame changed|not listed/)
    await assert.rejects(run(bg+'frame 999999\nv'),/frames first/)
  })
  await t.test('Chrome download is tracked in session, public list omits path, OFF clears session',async()=>{
    const dl=(await run(bg+'v Get CSV')).split(' ')[0]
    const result=await run(bg+'dl '+dl)
    assert.match(result,/^(Pending|Saved) /)
    const job=Number(result.split(' ')[1])
    let files
    for(let i=0;i<30;i++){
      files=await json('bg files')
      if(files.files[0]?.state==='saved')break
      await pause(120)
    }
    assert.equal(files.total,1)
    assert.equal(files.files[0].id,job)
    assert.equal(files.files[0].state,'saved',JSON.stringify(files))
    assert.ok(!files.files[0].name.includes('\\'))
    assert.match(await run('bg file '+job),/^Saved /)
    assert.equal((await json('bg files pending')).total,0)
    const stored=await worker.evaluate(async()=>chrome.storage.session.get('browserLiteDownloads'))
    assert.deepEqual(stored.browserLiteDownloads,[[job,'saved']])
    await json(bg+'delta')
    assert.ok(await worker.evaluate(()=>snapshots.size>0))
    await run('bg stop')
    assert.equal(await worker.evaluate(()=>snapshots.size),0)
    assert.deepEqual(await worker.evaluate(async()=>(await chrome.storage.session.get('browserLiteDownloads')).browserLiteDownloads),[])
  })
})
