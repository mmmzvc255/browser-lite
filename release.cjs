'use strict'
// Finalize a local unpacked build. Run only after all Chrome files are in place.
const fs=require('node:fs')
const path=require('node:path')
const {createHash}=require('node:crypto')
const {Script}=require('node:vm')
function publish(dir=path.join(__dirname,'Chrome')){
  const files={}
  const read=file=>{
    const location=path.join(dir,file)
    if(!fs.lstatSync(location).isFile())throw Error('Not a regular file: '+file)
    const bytes=fs.readFileSync(location)
    files[file]=createHash('sha256').update(bytes).digest('hex')
    return bytes.toString('utf8')
  }
  const manifest=JSON.parse(read('manifest.json'))
  const version=manifest.version
  if(typeof version!=='string'||!/^(?:0|[1-9]\d{0,4})(?:\.(?:0|[1-9]\d{0,4})){0,3}$/.test(version)||
     version.split('.').some(p=>+p>65535)||!version.split('.').some(Number))
    throw Error('Invalid Chrome version')
  if(manifest.name!=='Browser Lite Background'||manifest.background?.service_worker!=='worker.js'||manifest.manifest_version!==3)
    throw Error('Expected Browser Lite Background MV3')
  read('panel.html');read('panel.css')
  const scripts=fs.readdirSync(dir).filter(name=>name.endsWith('.js')).sort()
  if(!scripts.includes('worker.js')||!scripts.includes('updates.js')||scripts.length>32)throw Error('Incomplete extension')
  for(const name of scripts){
    if(!/^[a-zA-Z0-9_-]+\.js$/.test(name))throw Error('Unexpected filename '+name)
    const source=read(name)
    new Script(source,{filename:name})
    for(const entry of source.matchAll(/\bimportScripts\s*\(([^)]*)\)/g)){
      for(const token of entry[1].split(',')){
        const dependency=token.trim().match(/^['"]([a-zA-Z0-9_-]+\.js)['"]$/)?.[1]
        if(!scripts.includes(dependency))throw Error('Missing local dependency '+token)
      }
    }
  }
  const release={format:1,version,files}
  const output=path.join(dir,'release.json')
  const temp=output+'.'+process.pid+'.tmp'
  fs.writeFileSync(temp,JSON.stringify(release,null,2)+'\n',{flag:'wx'})
  fs.renameSync(temp,output)
  return release
}
if(require.main===module)console.log('Browser Lite local release '+publish().version)
module.exports=publish
