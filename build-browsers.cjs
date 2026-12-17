'use strict'
const fs=require('node:fs'),path=require('node:path')
const {Script}=require('node:vm')
const {createHash}=require('node:crypto')
const publish=require('./release.cjs')
const gecko='browser-lite@local.browser-lite'
const origin='chrome-extension://olalfhbhlbpenegikcdpdhgfmeicodid/'

// Pin Firefox injections to the isolated document, even on builds without documentIds.
// Wrap standalone injected functions at build time. No runtime source evaluation.
function guard(code){
  return code.replace(/^(async )?function (inspectFrame|extractPage|captureLines|checkCondition|step|searchDocument|findFlowControl|figurePage)(\([^\n]*\{[\s\S]*?^\})/gm,
    (_,prefix='',name,body)=>prefix+'function '+name+'(expected,...parameters){\n'+
    '  const id=globalThis.browserLiteDocument??=Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-")\n'+
    '  if(expected&&expected!==id)return {changed:true}\n'+
    '  return {id,value:'+(prefix?'await ':'')+'run(...parameters)}\n  '+prefix+'function run'+body+'\n}')
}
function build(family,root=path.join(__dirname,'dist')){
  if(!['Edge','Yandex','Firefox'].includes(family))throw Error('Unknown browser')
  const dir=path.join(root,family),source=path.join(__dirname,'Chrome')
  const read=name=>fs.readFileSync(path.join(source,name),'utf8')
  const write=(name,data)=>fs.writeFileSync(path.join(dir,name),data)
  const manifest=JSON.parse(read('manifest.json'))
  const id=createHash('sha256').update(Buffer.from(manifest.key,'base64')).digest('hex').slice(0,32)
    .replace(/./g,x=>String.fromCharCode(97+parseInt(x,16)))
  if(origin!=='chrome-extension://'+id+'/')throw Error('Unexpected public key')
  const firefox=family==='Firefox'
  if(family!=='Edge'){
    delete manifest.side_panel
    manifest.permissions=manifest.permissions.filter(x=>x!=='sidePanel')
  }
  fs.mkdirSync(dir,{recursive:true})
  const imports=read('worker.js').match(/^importScripts\((.*)\)/)[1].split(',').map(s=>s.trim().slice(1,-1))
  if(firefox){
    delete manifest.key
    delete manifest.options_page
    manifest.options_ui={page:'panel.html',open_in_tab:true}
    manifest.sidebar_action={default_panel:'panel.html',default_title:'Browser Lite',open_at_install:false}
    manifest.background={scripts:['firefox.js',...imports,'worker.js']}
    manifest.browser_specific_settings={gecko:{id:gecko,strict_min_version:'140.0'}}
    const adapter=fs.readFileSync(path.join(__dirname,'bridge','firefox.js'),'utf8')
    write('firefox.js',adapter)
  }
  for(const name of [...imports,'worker.js','panel.html','panel.css','panel.js','work-panel.js']){
    let code=read(name)
    if(firefox&&name==='worker.js')code=code.replace(/^importScripts\(.*\)/,'')
    if(firefox&&name.endsWith('.js'))code=guard(code)
    if(name==='adapter.js')code=code.replace("const browser=detected","const browser='"+family+"'")
    if(name.endsWith('.js'))new Script(code,{filename:name})
    write(name,code)
  }
  write('manifest.json',JSON.stringify(manifest,null,2)+'\n')
  if(!firefox)publish(dir)
  return manifest
}
if(require.main===module)for(const family of ['Edge','Yandex','Firefox'])console.log(family,build(family).version)
module.exports={build,gecko,origin}
