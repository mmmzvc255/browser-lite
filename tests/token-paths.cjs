'use strict'
// Test only the text returned to the caller. No Chrome profile, website or personal data.
const {harness}=require('./harness.cjs')
const assert=require('node:assert/strict')
async function measure(){
  const h=await harness(({func,args})=>[{result:func(...args)}])
  h.worker.location=new URL(h.tab.url)
  const lines=Array.from({length:10},(_,i)=>'Заказ '+(3000+i)+' · доставка в Москву · '+(i+1)+' шт.')
  h.worker.document={body:{innerText:lines.join('\n')}}
  h.chrome.tabs.query=async()=>lines.map((title,i)=>({...h.tab,id:42+i,title}))
  const run=h.client()
  const all=await run('bg tabs'), one=await run('bg tabs 3007')
  assert.deepEqual(all.split('\n').filter(l=>l.includes('3007')),[one])
  assert.match(one,/^49 /)
  const read=await run('bg 42\nr'),diff=await run('bg 42\nd')
  assert.equal(read,lines.join('\n'))
  assert.equal(diff,'=')
  h.worker.document.body.innerText=read.replace('8 шт.','0 шт.')
  assert.equal(await run('bg 42\nd'),h.worker.document.body.innerText)
  console.log(JSON.stringify({all,one,read,diff}))
}
measure().catch(e=>{console.error(e);process.exitCode=1})
