'use strict'
const {execFile}=require('node:child_process')
const {join}=require('node:path')
const {createHash}=require('node:crypto')
let serial=0,refs={},last='',shown=''
function reset(){refs={};last='';shown=''}
async function panel({steps,limit,offset=0,pipe}){
 const [head,...lines]=steps.trim().split(/\r?\n/).filter(Boolean)
 if(!/^bg popup(?: (?:[0-9]|10))?$/.test(head)||lines.length>10)throw Error('Use bg popup [0-10 seconds] and up to 10 lines')
 const wait=Number(head.split(' ')[2]||0)
 const aliases={v:'view',r:'read',c:'click',f:'fill',q:'quiet',d:'diff'}
 const cmds=lines.map((line,i)=>{
  const [op,...parts]=line.split(' '),cmd=aliases[op]||op
  if(['click','fill'].includes(cmd)){
   if(!/^\d+$/.test(parts[0])||!refs[parts[0]])throw Error('Refresh panel view')
  }else if(!['view','read','diff','quiet'].includes(cmd)||i<lines.length-1)throw Error('Panel: c ID, f ID text, then v/r/d [filter]')
  return [cmd,...parts].join(' ')
 })
 if(!cmds.length)cmds.push('view')
 const diff=/^diff( |$)/.test(cmds.at(-1))
 if(diff)cmds[cmds.length-1]=cmds.at(-1).replace(/^diff/,'read')
 const read=/^read( |$)/.test(cmds.at(-1))
 const request={pipe,wait,refs,lines:cmds,limit:Math.min(limit||(read?600:12),read?4500:35),offset:Math.min(offset,100000)}
 const result=await new Promise((resolve,reject)=>{
  const child=execFile(join(__dirname,'Panel.exe'),[],{windowsHide:true,timeout:wait*1000+8500,maxBuffer:120000},(err,out)=>{
   if(err)return reject(Error('Panel unavailable. Check before retry.'))
   try{resolve(JSON.parse(out))}catch{reject(Error('Invalid panel response'))}
  })
  child.stdin.on('error',()=>{})
  child.stdin.end(JSON.stringify(request)+'\n')
 })
 if(result.error){reset();throw Error(result.error)}
 let text=result.text
 if(result.controls){
  refs={}
  const rows=shown===result.panel?[]:[result.title+' ['+result.extension+']']
  shown=result.panel
  for(const {key,label} of result.controls){refs[++serial]=key;rows.push(serial+' '+label)}
  if(!result.controls.length)rows.push('(empty)')
  text=rows.join('\n')
 }else if(read){
  const hash=createHash('sha256').update(JSON.stringify([result.panel,cmds.at(-1),limit,offset,text])).digest('hex')
  if(diff&&last===hash)text='='
  last=hash
 }
 return [{type:'text',text}]
}
module.exports={panel,reset}
