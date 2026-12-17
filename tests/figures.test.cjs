'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const {createHash,randomUUID}=require('node:crypto')
const receive=require('../browser-lite/figures.cjs')

const request={steps:'bg 123\nextract figure f1234abcd'}
// Synthetic transport data with a PNG header. Actual decoding is covered by the browser suite.
const bytes=Buffer.alloc(50000)
Buffer.from('89504e470d0a1a0a','hex').copy(bytes)
bytes.writeUInt32BE(200,16)
bytes.writeUInt32BE(100,20)
const data=bytes.toString('base64')
const token=randomUUID()
const meta={id:'f1234abcd',width:200,height:100,size:data.length,
  hash:createHash('sha256').update(data).digest('hex')}
function send(mutator){
  return async req=>{
    if(req.part)assert.deepEqual(req.part,{token,index:1})
    const part=req.part?{index:1,chunk:data.slice(56000)}:{index:0,chunk:data.slice(0,56000),token}
    return JSON.stringify(mutator({...meta,...part}))
  }
}
for(const [name,mutate] of Object.entries({
  'missing continuation':p=>({...p,token:undefined}),
  'reordered part':p=>({...p,index:1-p.index}),
  'different ID':p=>({...p,id:'f11111111'}),
  'corrupt final part':p=>p.index?{...p,chunk:'Z'+p.chunk.slice(1)}:p,
  'short final part':p=>p.index?{...p,chunk:p.chunk.slice(0,-4)}:p,
  'oversized part':p=>({...p,chunk:'A'.repeat(59000)}),
  'mismatched PNG dimensions':p=>({...p,width:99}),
  'oversized allocation':p=>({...p,size:9000000})
})){
  test('Reject '+name,()=>assert.rejects(receive(request,send(mutate),()=>{}),/invalid image/))
}
test('Stop during final part suppresses output',async()=>{
  let stopped=false
  await assert.rejects(receive(request,send(p=>{if(p.index)stopped=true;return p}),()=>{
    if(stopped)throw Error('OFF')
  }),/OFF/)
})
test('Refuse malformed crop without transport',async()=>{
  await assert.rejects(receive({steps:request.steps+' crop=-1,2,3,4'},assert.fail,()=>{}),/Use extract/)
})
