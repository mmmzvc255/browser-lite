'use strict'
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path')
const { createRequire }=require('node:module')
const {randomUUID}=require('node:crypto')
const {setTimeout:pause}=require('node:timers/promises')
const base=path.resolve(__dirname,'..')
const source=file=>fs.readFileSync(path.join(base,file),'utf8')
function sandbox(values={}){
  return vm.createContext({URL,crypto:{randomUUID},console,Buffer,TextEncoder,clearTimeout,setTimeout,...values})
}
async function harness(execute,session={}){
  let enabled=true,clickIcon
  const listener={addListener(){}}
  const tab={url:'https://fixture.test/page',id:42,windowId:3,status:'complete',title:'Fixture'}
  const chrome={
    runtime:{reload(){},getManifest:()=>JSON.parse(source('Chrome/manifest.json')),connectNative:()=>({onMessage:listener,onDisconnect:listener}),onStartup:listener,onInstalled:listener},
    storage:{local:{get:async()=>({enabled}),set:async obj=>{if('enabled' in obj)enabled=obj.enabled}},
      session:{get:async()=>structuredClone(session),set:async obj=>{Object.assign(session,structuredClone(obj))}}},
    downloads:{download:async()=>1,onChanged:listener,onErased:listener,onCreated:{...listener,removeListener(){}},search:async()=>[]},
    action:{onClicked:{addListener:fn=>{clickIcon=fn}},setBadgeText(){},setBadgeBackgroundColor(){},setTitle(){}},
    windows:{get:async()=>({type:"normal"})},
    tabs:{onRemoved:listener,onUpdated:listener,update:async()=>{},get:async id=>{if(id!==42)throw Error('Missing tab');return {...tab}},query:async()=>[tab]},
    scripting:{executeScript:execute},
  }
  const worker=sandbox({chrome,importScripts:(...files)=>files.forEach(file=>vm.runInContext(source('Chrome/'+file),worker))})
  vm.runInContext(source('Chrome/worker.js'),worker)
  await pause(1)
  const handle=req=>worker.handle(req).catch(e=>{e.remote=true;throw e})
  function client(transport=handle){
    const env=sandbox({module:{},require:createRequire(path.join(base,'browser-lite/background.cjs')),transport})
    vm.runInContext(source('browser-lite/background.cjs')+"\nexchange=transport;module.exports=createClient(transport).browser" ,env)
    const fn=env.module.exports
    return async (steps,requestId,options={})=>(await fn({steps,requestId,...options}))[0].text
  }
  return {handle,client,worker,chrome,tab,icon:()=>clickIcon()}
}
module.exports={base,source,harness,sandbox,pause}
