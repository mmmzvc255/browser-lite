'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const {harness}=require('./harness.cjs')
const {pack}=require('../browser-lite/guide.cjs')
function restore(raw){
  const obj=JSON.parse(raw)
  for(const key of ['tabs','files','duplicates','rows','links','frames']){
    if(obj[key]?.fields){
      const {fields,values,common}=obj[key]
      obj[key]=values.map(row=>({...common,...Object.fromEntries(fields.map((f,i)=>[f,row[i]]))}))
    }
  }
  return obj
}
const ids=Array.from({length:10},(_,i)=>12345000+i)
const fixtures={
  'bg find':{total:10,tabs:ids.map((id,i)=>({id,window:12341001,flags:i===0?['active']:[],group:-1,host:'sample.test',title:'Товар '+i+' β'}))},
  'bg files':{total:10,files:ids.map((id,i)=>({id,state:'saved',bytes:i*42,total:i*42,name:'Отчёт '+i+'.csv'})),nextOffset:null},
  'bg duplicates':{total:10,duplicates:ids.map((id,i)=>({host:'store'+i+'.test',count:2,ids:[id,id+100]}))},
  'bg 42\nframes':{frames:ids.map((id,i)=>({id,title:'Форма '+i,ref:'https://shop.test/cart/'+i})),unavailable:2,reason:'Inaccessible frames'},
  'bg 42\nextract links':{links:Array.from({length:20},(_,i)=>({label:'Страница '+i,ref:'https://shop.test/item/'+i})),total:40,source:'https://shop.test',nextOffset:20,truncated:true},
  ['bg compare '+ids.join(' ')+' -- Цена']:{label:'Цена',rows:ids.map((id,i)=>({id,source:'https://shop.test/'+i,title:'Товар '+i,status:'matched',value:String(i),matches:[{text:'Цена: '+i,value:String(i)}],truncated:false}))}
}
async function bench(root){
  const path=require('node:path')
  const rows=[]
  for(const [cmd,data] of Object.entries(fixtures)){
    const runFor=async(base,steps)=>{
      const h=await require(path.resolve(base,'tests/harness.cjs')).harness()
      const run=h.client(async req=>{
        if(req.steps==='bg caps')return h.handle(req)
        if(cmd.startsWith('bg compare'))return JSON.stringify(data.rows.find(row=>req.steps.startsWith('bg '+row.id+'\n')))
        assert.equal(req.steps,cmd)
        return JSON.stringify(data)
      })
      return run(steps)
    }
    const before=await runFor(root,cmd)
    const normal=await runFor(path.resolve(__dirname,'..'),cmd)
    const brief=await runFor(path.resolve(__dirname,'..'),cmd.replace(/^bg /,'bg brief '))
    assert.equal(before,normal)
    assert.deepEqual(restore(brief),JSON.parse(before))
    rows.push({cmd,before,brief})
  }
  return rows
}
if(process.argv[2]==='--bench'){
  bench(process.argv[3]).then(rows=>console.log(JSON.stringify(rows)))
}else{
  test('brief preserves all fields, nested values, continuation and ordering',async()=>{
    for(const entry of await bench(require('node:path').resolve(__dirname,'..')))assert.ok(entry.brief.length<entry.before.length)
  })
  test('sparse data, missing, ambiguous, empty, zero, Unicode and tabular data are lossless',()=>{
    for(const data of [
      {rows:[{id:1,status:'missing',value:null},{id:2,status:'ambiguous',matches:['—','&']},{id:3,status:'matched',value:'0'}]},
      {rows:[[1,2],[null,false],['🪶','x\ny']],nextOffset:3,clipped:true},
      {links:[]},{tabs:[{id:4}]},{files:[{id:1,reason:'error'},{id:2},{id:3,bytes:0}]}
    ])assert.deepEqual(restore(pack(JSON.stringify(data))),data)
  })
  test('brief cannot trigger writes or rewrite untrusted page text',async()=>{
    const h=await harness()
    let sent=0
    const run=h.client(async()=>{sent++;return '{}'})
    for(const cmd of ['bg brief 42\nr','bg brief 42\nc 1','bg brief files\nbg stop','bg brief 42\nv'])
      await assert.rejects(run(cmd),/brief supports/)
    assert.equal(sent,0)
  })
}
