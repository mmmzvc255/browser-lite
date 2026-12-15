const html=Array.from({length:500},(_,i)=>'<button>Item '+i+'</button>').join('')
const server=require('http').createServer((req,res)=>res.end(html)).listen(0,'127.0.0.1',async()=>{
const proc=require('child_process').spawn(process.execPath,[process.env.USERPROFILE+'/.codex/plugins/cache/pasha-browser/browser-lite/1.0.0/server.cjs'])
const lines=require('readline').createInterface({input:proc.stdout})[Symbol.asyncIterator]()
const assert=require('assert')
let id=0
async function call(steps,options={}){
proc.stdin.write(JSON.stringify({jsonrpc:'2.0',id:++id,method:'tools/call',params:{name:'browser',arguments:{steps,...options}}})+'\n')
const r=JSON.parse((await lines.next()).value).result
return r.content[0].text||r.content[0].mimeType}
try{
const url='http://127.0.0.1:'+server.address().port
const v=await call('open '+url)
console.log(html.length,v.length,v.slice(-40))
assert(v.includes('… more'))
assert((await call('view Item 499')).includes('Item 499'))
assert((await call('click 1')).includes('Unknown ID'))
assert((await call('new '+url+'\ntabs')).includes('*2'))
assert((await call('close\nview',{offset:499})).includes('Item 499'))
assert((await call('read')).length<=901)
assert.equal(await call('shot'),'image/jpeg')
console.log('OK',await call('stop'))
}finally{proc.stdin.end();server.close()}
})
