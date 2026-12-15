'use strict'
const net = require('node:net')
const { createHash, randomUUID } = require('node:crypto')
const { setTimeout: delay } = require('node:timers/promises')
const version = require('./plugin.json').version
const maps = new Map(), last = new Map(), submitted = new Map()
const text = value => [{type:'text', text:value}]
const digest = value => createHash('sha256').update(value).digest('hex')
const aliases = {v:'view',r:'read',c:'click',f:'fill',s:'select',q:'quiet',d:'diff',dl:'download'}
const terminal = /^(read|view|quiet|ref|download|wait|expect)( |$)/
const idPattern = /^[a-zA-Z0-9_-]{1,64}$/
let serial = 0, epoch = 0, wire = Promise.resolve()
function invalidate(){
  epoch++
  maps.clear()
  last.clear()
  require('./panel.cjs').reset()
}
// The native host handles one connection at a time. Never hold it while waiting for a page.
function send(data){
  const turn = wire.then(()=>exchange(data)).catch(e=>{
    if(e.message==='OFF') invalidate()
    throw e
  })
  wire = turn.catch(()=>{})
  return turn
}
async function caps(){
  try {
    const reply = await send({steps:'bg caps'})
    const info = JSON.parse(reply)
    if(info.protocol!==2 || !info.session) return {bridge:'incompatible'}
    return {bridge:'connected', ...info}
  } catch(e) {
    if(/Use bg tabs or bg ID|^OFF$/.test(e.message))
      return {bridge:'legacy',status:e.message==='OFF'?'OFF':'ON',maxActions:14}
    return {bridge:'unavailable',error:e.message}
  }
}
function requireCurrent(info){
  if(info.status==='OFF') throw Error('OFF')
  if(info.bridge!=='connected') throw Error(info.error || 'Reload Browser Lite Background in Chrome. Legacy limit: 14 actions plus one read. No actions sent.')
}
function diagnostics(info){
  const {session,...visible} = info
  return text(JSON.stringify({plugin:version,clientProtocol:2,...visible,
    popup:{maxSteps:10,commands:'v r d c f q'},
    private:{maxSteps:29,commands:'open new tabs tab close back forward reload dl files hover click fill select key type scroll tap wait view read quiet shot stop'}
  }))
}
function prepare(head,lines){
  if(!/^bg \d+$/.test(head)||lines.length>15) throw Error('Use bg ID with up to 15 explicit steps')
  const ids = maps.get(head)
  const cmds = lines.map((line,i)=>{
    const [op,...parts] = line.split(' '), cmd = Object.hasOwn(aliases,op)?aliases[op]:op
    if(!['click','fill','select','download','ref','view','read','diff','scroll','quiet','wait','expect'].includes(cmd))
      throw Error('Unsupported step '+(i+1))
    if(i<lines.length-1 && (cmd==='diff'||terminal.test(cmd))) throw Error('Observation, download or condition must be last')
    if(['click','fill','select','download','ref'].includes(cmd) && !(cmd==='ref'&&!parts.length)){
      if(!ids?.has(parts[0])) throw Error('Refresh view')
      parts[0] = ids.get(parts[0])
    }
    if(['wait','expect'].includes(cmd) && parts[0]==='enabled'){
      if(!ids?.has(parts[2])) throw Error('Refresh view')
      parts[2] = ids.get(parts[2])
    }
    return [cmd,...parts].join(' ')
  })
  if(!cmds.length) cmds.push('view')
  const diff = /^diff( |$)/.test(cmds.at(-1))
  if(diff) cmds[cmds.length-1] = cmds.at(-1).replace(/^diff/,'read')
  return {cmds,diff}
}
function display(head,cmd,diff,limit,offset,value){
  if(/^view( |$)/.test(cmd)){
    const refs = new Map()
    value = value.replace(/^([0-9a-f]{8}-\d+) /gm,(_,key)=>{
      const id = String(++serial)
      refs.set(id,key)
      return id+' '
    })
    maps.set(head,refs)
    if(maps.size>64) maps.delete(maps.keys().next().value)
  } else if(/^read( |$)/.test(cmd)){
    const key = JSON.stringify([head,cmd,limit,offset]),hash = digest(value)
    if(diff && last.get(key)===hash) value = '='
    last.set(key,hash)
    if(last.size>64) last.delete(last.keys().next().value)
  }
  return value
}
async function background({steps,limit,offset=0,requestId}){
  const [head,...lines] = steps.trim().split(/\r?\n/).filter(Boolean)
  const tab = /^bg \d+$/.test(head)
  const manage=(!tab && /^bg (open|group apply|undo) /.test(head)) ||
    (tab && lines.length===1 && /^(mute|pin|reload|back|forward)\b/.test(lines[0]))
  if(requestId!==undefined && ((!tab&&!manage) || typeof requestId!=='string' || !idPattern.test(requestId)))
    throw Error('requestId requires bg ID and 1-64 letters, digits, _ or -')
  if(/^bg popup\b/.test(head)) return require('./panel.cjs').panel({steps,limit,offset})
  if(!tab && lines.length) throw Error('Use a single control command')
  if(head==='bg stop') invalidate()
  const current = epoch
  const guard = ()=>{if(epoch!==current) throw Error('Stopped. Check state before continuing.')}
  if(head==='bg caps') return diagnostics(await caps())
  if(/^bg (find|duplicates|group preview)( |$)/.test(head)){
    const info=await caps()
    guard()
    requireCurrent(info)
    if(!/\bfind\b/.test(info.bg)) throw Error('Update the Chrome extension to 1.8')
    return text(await send({steps:head,limit,offset}))
  }
  if(/^bg (stop|status|tabs(?: .*)?|file \d+|result [A-Za-z0-9_-]{1,64})$/.test(head)){
    const result = await send({steps:head,limit,offset})
    if(result==='OFF') invalidate()
    return text(result)
  }
  const fingerprint = digest(JSON.stringify([head,lines,limit,offset]))
  if(requestId && submitted.has(requestId)){
    if(submitted.get(requestId)!==fingerprint) throw Error('requestId belongs to a different batch')
    return text(await send({steps:'bg result '+requestId}))
  }
  const {cmds,diff} = manage?{cmds:lines,diff:false}:prepare(head,lines)
  const final = cmds.at(-1)||head, condition = /^(wait|expect)\b/.test(final)
  const implicit = !terminal.test(final)
  const payload = {steps:[head,...cmds].join('\n'),limit:limit||(/^view\b/.test(final)?12:600),offset}
  const enhanced = manage || condition || requestId!==undefined
  const writing = cmds.some(c=>/^(click|fill|select|scroll|download)\b/.test(c))
  if(!enhanced && !writing) return text(display(head,final,diff,limit,offset,await send(payload)))
  const info = await caps()
  guard()
  if(info.bridge==='legacy' && !enhanced && (!implicit||cmds.length<15)){
    if(info.status==='OFF') throw Error('OFF')
    if(implicit) payload.steps+='\nquiet'
    return text(display(head,final,diff,limit,offset,await send(payload)))
  }
  requireCurrent(info)
  if(manage && !/\bfind\b/.test(info.bg)) throw Error('Update the Chrome extension to 1.8')
  const id = requestId || randomUUID()
  const job = {...payload,protocol:2,session:info.session,requestId:id,fingerprint}
  if(Buffer.byteLength(JSON.stringify(job))>32000) throw Error('Shorten batch')
  if(requestId){
    if(submitted.size>=4096) throw Error('Client request ledger full. Start a new MCP session.')
    submitted.set(id,fingerprint)
  }
  let result
  try {
    result = JSON.parse(await send(job))
    const until = Date.now()+45000
    while(result.state==='pending' && Date.now()<until){
      await delay(80)
      guard()
      result = JSON.parse(await send({steps:'bg result '+id,consume:true}))
    }
    guard()
  } catch(e) {
    if(e.message==='OFF'||epoch!==current) throw Error('OFF. Check previously dispatched actions.')
    if(e.remote) throw e
    throw Error('unknown '+id+'. Check bg result '+id+' before retrying.')
  }
  if(result.state==='pending') throw Error('Pending. Check bg result '+id)
  const value = result.output
  if(manage && tab && /^(reload|back|forward)$/.test(final)) maps.delete(head)
  if(typeof value==='string') result.output = display(head,final,diff,limit,offset,value)
  if(!enhanced){
    if(['rejected','unknown'].includes(result.state))
      throw Error((result.reason||result.state)+'. Check bg result '+id+' before retrying.')
    return text(result.output??'ok')
  }
  return text(JSON.stringify(result))
}
module.exports = background

function exchange(payload){
  return new Promise((resolve,reject)=>{
    const data = Buffer.from(JSON.stringify(payload))
    if(data.length>32000) return reject(Error('Shorten batch'))
    const s = net.createConnection('\\\\.\\pipe\\BrowserLite_olalfhbh')
    let buf=Buffer.alloc(0),sent=false
    const fail=()=>{s.destroy();reject(Error(sent?'Connection lost. Verify before retrying.':'Chrome bridge offline. Check extension. Never use foreground fallback.'))}
    s.setTimeout(14000,fail)
    s.on('error',fail).on('close',()=>{if(buf.length<4||buf.length<4+buf.readUInt32LE())fail()})
    s.once('connect',()=>{
      sent=true
      const h=Buffer.alloc(4);h.writeUInt32LE(data.length)
      s.write(Buffer.concat([h,data]))
    })
    s.on('data',b=>{
      buf=Buffer.concat([buf,b])
      if(buf.length<4||buf.length<4+buf.readUInt32LE())return
      try{
        const r=JSON.parse(buf.subarray(4).toString())
        if(r.error)reject(Object.assign(Error(r.error),{remote:true}))
        else if(typeof r.text==='string')resolve(r.text)
        else fail()
      }catch{fail()}
      s.destroy()
    })
  })
}
