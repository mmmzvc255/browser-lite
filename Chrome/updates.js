'use strict'
// Updates use the already installed unpacked directory. No remote URLs or code execution.
const updater=(()=>{
  const period=60000, quietTime=15000
  let automatic=false,timer,scheduled,active=0,lastActivity=0,revision=0
  let lastCheck=null,attempted='',chain=Promise.resolve()
  const current=()=>webext.runtime.getManifest().version
  function versionParts(value){
    if(typeof value!=='string'||!/^(0|[1-9]\d{0,4})(\.(0|[1-9]\d{0,4})){0,3}$/.test(value))throw Error('invalid-version')
    const parts=value.split('.').map(Number)
    if(parts.some(n=>n>65535)||!parts.some(Boolean))throw Error('invalid-version')
    while(parts.length<4)parts.push(0)
    return parts
  }
  function compare(a,b){
    const x=versionParts(a),y=versionParts(b)
    for(let i=0;i<4;i++)if(x[i]!==y[i])return x[i]-y[i]
    return 0
  }
  function canonical(obj){
    if(Array.isArray(obj))return obj.map(canonical)
    if(obj&&typeof obj==='object')return Object.fromEntries(Object.keys(obj).sort().map(k=>[k,canonical(obj[k])]))
    return obj
  }
  function policy(manifest){
    const {version,version_name,description,...settings}=manifest
    return JSON.stringify(canonical(settings))
  }
  async function localFile(name){
    if(!/^(?:manifest\.json|release\.json|[A-Za-z0-9_-]+\.(?:js|html|css))$/.test(name))throw Error('unexpected-file')
    const response=await fetch(webext.runtime.getURL(name),{cache:'no-store',redirect:'error',signal:AbortSignal.timeout(2500)})
    if(!response.ok)throw Error('missing-file')
    return response.arrayBuffer()
  }
  const parse=bytes=>JSON.parse(new TextDecoder().decode(bytes))
  async function hash(bytes){
    const raw=await crypto.subtle.digest('SHA-256',bytes)
    return Array.from(new Uint8Array(raw),b=>b.toString(16).padStart(2,'0')).join('')
  }
  async function inspect(){
    const bytes=await localFile('manifest.json')
    const manifest=parse(bytes)
    const target=manifest.version
    const order=compare(target,current())
    if(order===0)return {state:'current',target}
    if(order<0)return {state:'blocked',target,reason:'downgrade'}
    if(policy(manifest)!==policy(webext.runtime.getManifest()))
      return {state:'blocked',target,reason:'manifest-review-required'}
    const release=parse(await localFile('release.json'))
    const files=release.files
    if(release.version!==target||release.format!==1||!files||Object.keys(files).length>33||
       !files['panel.html']||!files['panel.css']||!files['panel.js']||!files['worker.js']||!files['updates.js']||files['manifest.json']!==await hash(bytes))
      return {state:'blocked',target,reason:'incomplete-release'}
    for(const [name,expected] of Object.entries(files)){
      if(name==='manifest.json')continue
      if(!/^[a-zA-Z0-9_-]+\.(?:js|html|css)$/.test(name)||await hash(await localFile(name))!==expected)
        return {state:'blocked',target,reason:'checksum-mismatch'}
    }
    return {state:'available',target}
  }
  function busy(auto){
    if(restricted())return 'task-scope'
    if(active>0)return 'active-request'
    if(auto&&Date.now()-lastActivity<quietTime)return 'recent-activity'
    for(const job of receipts.values())if(job.public.state==='pending'||job.output!==undefined)return 'active-task'
    for(const plan of plans.values())if(plan.until>Date.now())return 'unexpired-plan'
    if(reportList().length)return 'active-report'
    return null
  }
  async function checkBusy(auto){
    const reason=busy(auto)
    if(reason)return reason
    for(const [id,state] of jobs){
      if(state!=='pending')continue
      const [item]=await webext.downloads.search({id})
      if(item?.state==='in_progress')return 'active-download'
    }
    return busy(auto)
  }
  function summary(){
    return {current:current(),automatic,intervalSeconds:period/1000,access:enabled?'ON':'OFF',
      source:'local',...(lastCheck||{state:'unchecked'})}
  }
  function note(info){
    lastCheck={...info,checkedAt:new Date().toISOString()}
    return summary()
  }
  function serialize(fn){
    const result=chain.then(fn)
    chain=result.catch(()=>{})
    return result
  }
  function cancel(){
    revision++
    clearTimeout(scheduled)
    scheduled=undefined
    if(lastCheck?.state==='scheduled')note({state:'cancelled'})
  }
  function arm(){
    clearTimeout(timer)
    if(automatic&&enabled){
      timer=setTimeout(async()=>{
        try{await serialize(()=>scan(true,true))}finally{arm()}
      },period)
    }
  }
  async function boot(){
    const preferences=await webext.storage.local.get({autoUpdate:false,updateAttempt:''})
    automatic=adapter.localUpdate&&preferences.autoUpdate===true
    attempted=preferences.updateAttempt||''
    arm()
  }
  function accessChanged(){
    cancel()
    arm()
  }
  async function apply(target,auto,rev){
    scheduled=undefined
    const valid=()=>revision===rev&&enabled&&(!auto||automatic)
    if(!valid())return
    try{
      // Re-read the complete publication after the acknowledgement has left the bridge.
      const candidate=await inspect()
      if(!valid())return
      if(candidate.state!=='available'||candidate.target!==target)return note(candidate)
      const reason=await checkBusy(auto)
      if(!valid())return
      if(reason)return note({state:'deferred',target,reason})
      await webext.storage.local.set({updateAttempt:target})
      if(!valid()||busy(auto)){
        await webext.storage.local.set({updateAttempt:''})
        if(valid())note({state:'deferred',target,reason:'active-request'})
        return
      }
      attempted=target
      webext.runtime.reload()
    }catch{if(valid())note({state:'blocked',target,reason:'reload-failed'})}
  }
  async function scan(install,auto){
    if(install&&restricted())return note({state:'deferred',reason:'task-scope'})
    if(!enabled||(auto&&!automatic))return summary()
    if(scheduled!==undefined)return summary()
    const rev=revision
    try{
      const info=await inspect()
      if(rev!==revision||!enabled)return summary()
      if(!install||info.state!=='available')return note(info)
      const target=info.target
      if(auto&&attempted===target)return note({state:'blocked',target,reason:'previous-attempt-failed'})
      const reason=await checkBusy(auto)
      if(rev!==revision||!enabled)return summary()
      if(reason)return note({state:'deferred',target,reason})
      scheduled=setTimeout(()=>serialize(()=>apply(target,auto,rev)),600)
      return note({state:'scheduled',target})
    }catch{
      return note({state:'blocked',reason:'local-release-unreadable'})
    }
  }
  async function command(mode){
    if(mode==='status')return summary()
    if(mode==='off'){
      cancel()
      automatic=false
      arm()
      await webext.storage.local.set({autoUpdate:false})
      return summary()
    }
    if(!enabled)throw Error('OFF')
    if(mode==='on'){
      await webext.storage.local.set({autoUpdate:true})
      automatic=true
      arm()
    }
    return scan(mode!=='check',mode==='on')
  }
  async function run(mode){return JSON.stringify(await serialize(()=>command(mode)))}
  async function activity(fn){
    active++
    try{return await fn()}finally{lastActivity=Date.now();active--}
  }
  return {boot,accessChanged,run,activity,summary}
})()
