'use strict'
const net = require('node:net')
const { createHash, randomUUID } = require('node:crypto')
const { setTimeout: delay } = require('node:timers/promises')
const version = require('./plugin.json').version
const panel = require('./panel.cjs')
const {help,pack}=require('./guide.cjs')
const receiveFigure=require('./figures.cjs')
const {router,discover}=require('./connections.cjs')
let serial=0
module.exports=router(createClient,()=>discover(),(data,pipe)=>exchange(data,pipe))

function createClient(transport,pipe){
  const maps = new Map(), last = new Map(), submitted = new Map()
  const text = value => [{type:'text', text:value}]
  const digest = value => createHash('sha256').update(value).digest('hex')
  const aliases = {v:'view',r:'read',c:'click',f:'fill',s:'select',q:'quiet',d:'diff',dl:'download'}
  const terminal = /^(read|view|quiet|ref|download|wait|expect)( |$)/
  const idPattern = /^[a-zA-Z0-9_-]{1,64}$/
  let epoch = 0, wire = Promise.resolve()
  function invalidate(){
    epoch++
    maps.clear()
    last.clear()
    panel.reset()
  }
  // The native host handles one connection at a time. Never hold it while waiting for a page.
  function send(data){
    const ticket=epoch
    const turn = wire.then(()=>{
      if(ticket!==epoch && data.steps!=='bg stop')throw Error('OFF')
      return transport(data)
    }).catch(e=>{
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
      popup:info.browser && info.browser!=='Chrome'?false:{maxSteps:10,commands:'v r d c f q'},
      private:{maxSteps:29,commands:'open new tabs tab close back forward reload dl files hover click fill select key type scroll tap wait view read quiet shot stop'}
    }))
  }
  async function updateExtension(head,guard){
    if(!/^bg update(?: (status|check|now|on|off))?$/.test(head))
      throw Error('Use bg update [status|check|now|on|off]')
    const info=await caps()
    guard()
    if(info.features?.localUpdate===0)throw Error('Local updates unavailable. Use the browser extension manager.')
    if(info.features?.localUpdate!==1)
      throw Error(info.error||'Reload Browser Lite Background 1.9.1 or later once in chrome://extensions.')
    const result=JSON.parse(await send({steps:head}))
    if(result.state!=='scheduled'||/ (?:status|check|off)$/.test(head))return text(JSON.stringify(result))
    if(pipe)return text(JSON.stringify({...result,next:'bg connections'}))
    // Only poll diagnostics. Never retry a reload or replay an interrupted action.
    const until=Date.now()+10000
    await delay(900)
    while(Date.now()<until){
      guard()
      const live=await caps()
      guard()
      if(live.bridge==='connected'&&live.extension===result.target&&live.session!==info.session){
        invalidate()
        return text(JSON.stringify({...result,state:'updated',previous:info.extension,current:live.extension,
          automatic:live.automaticUpdates,access:live.status}))
      }
      if(live.bridge==='connected'&&live.session===info.session){
        const state=await send({steps:'bg update status'}).then(JSON.parse).catch(()=>null)
        if(state&&state.state!=='scheduled')return text(JSON.stringify(state))
      }
      await delay(350)
    }
    return text(JSON.stringify({...result,state:'unconfirmed',next:'bg caps'}))
  }
  async function dataSession(guard,feature){
    const info=await caps()
    guard()
    requireCurrent(info)
    if(info.features?.data!==1)throw Error('Reload Browser Lite Background 1.9 in Chrome. No actions sent.')
    if(feature&&info.features?.[feature]!==1)throw Error(feature==='pdf'?'PDF requires 2.8':feature==='figures'?'Figures require Browser Lite 2.7+':'Requires Browser Lite 2.3')
    return info.session
  }
  function tabIds(value){
    const ids=value.split(' ').map(Number)
    if(new Set(ids).size!==ids.length||ids.some(id=>!Number.isSafeInteger(id)||id<1))
      throw Error('Use distinct positive tab IDs')
    return ids
  }
  async function readTabs(ids,command,options,guard,unavailable){
    const rows=[]
    for(const id of ids){
      guard()
      try{
        const value=await send({steps:'bg '+id+'\n'+command,offset:0,...options})
        guard()
        rows.push(JSON.parse(value))
      }catch(error){
        guard()
        if(/^(OFF|Session changed)/.test(error.message)||!error.remote)throw error
        rows.push(unavailable(id))
      }
    }
    return rows
  }
  async function searchTabs(line,guard){
    const parsed=/^bg search ((?:\d+ ){1,9}\d+) -- (.{1,200})$/.exec(line)
    if(!parsed||!parsed[2].trim()||/^context=/.test(parsed[2].trim()))
      throw Error('Use bg search ID ID ... -- text (2–10 tabs, 1–200 characters)')
    const ids=tabIds(parsed[1])
    const info=await caps()
    guard()
    requireCurrent(info)
    if(info.features?.searchTabs!==1)throw Error('Requires Browser Lite 2.4')
    const options={overview:true,featureSession:info.session,limit:1}
    const rows=await readTabs(ids,'search '+parsed[2].trim(),options,guard,
      id=>({id,status:'unavailable',total:null}))
    return text(JSON.stringify({rows}))
  }
  async function compare(line,guard){
    const parsed=/^bg compare ((?:\d+ ){1,9}\d+) --(fields)? (.+)$/.exec(line)
    if(!parsed)throw Error('Use bg compare ID ID ... -- label or --fields label|label')
    const ids=tabIds(parsed[1]),label=parsed[3].trim()
    const labels=parsed[2]?label.split('|').map(s=>s.trim()):null
    if(labels){
      if(labels.length<2||labels.length>5||labels.some(s=>!s||s.length>120)||
         new Set(labels.map(s=>s.toLowerCase())).size!==labels.length)
        throw Error('Use 2–5 distinct fields, up to 120 characters each')
    }else if(!label||label.length>120)throw Error('Use a label of 1–120 characters')
    const featureSession=await dataSession(guard,labels?'fields':undefined)
    const command=labels?'extract fields '+labels.join('|'):'extract match '+label
    const rows=await readTabs(ids,command,{featureSession},guard,id=>{
      const missing={status:'unavailable',value:null}
      return labels?{id,source:null,title:null,fields:labels.map(()=>missing)}:
        {id,source:null,title:null,...missing}
    })
    return text(JSON.stringify(labels?{labels,rows}:{label,rows}))
  }
  function prepare(head,lines,key){
    if(!/^bg \d+$/.test(head)||lines.length>15) throw Error('Use bg ID with up to 15 explicit steps')
    const ids = maps.get(key)
    const cmds = lines.map((line,i)=>{
      const [op,...parts] = line.split(' '), cmd = Object.hasOwn(aliases,op)?aliases[op]:op
      if(!['click','fill','select','check','download','ref','view','read','diff','scroll','quiet','wait','expect'].includes(cmd))
        throw Error('Unsupported step '+(i+1))
      if(i<lines.length-1 && (cmd==='diff'||terminal.test(cmd))) throw Error('Observation, download or condition must be last')
      if(['click','fill','select','check','download','ref'].includes(cmd) && !(cmd==='ref'&&!parts.length)){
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
  async function batchReport(head,guard){
    const info=await caps()
    guard()
    requireCurrent(info)
    if(info.features?.batch!==1)throw Error('Requires Browser Lite 2.5')
    const request=async steps=>{
      guard()
      const result=await send({steps,featureSession:info.session})
      guard()
      return result
    }
    let raw=await request(head)
    if(head.startsWith('bg report '))return text(raw)
    // Poll between short bridge calls so stop can interrupt a running batch.
    const deadline=Date.now()+18000
    while(Date.now()<deadline){
      const result=JSON.parse(raw)
      if(result.state!=='pending')break
      await delay(120)
      raw=await request('bg report '+result.token)
    }
    return text(raw)
  }
  async function background({steps,limit,offset=0,requestId}){
    const [head,...lines] = steps.trim().split(/\r?\n/).filter(Boolean)
    const tab = /^bg \d+$/.test(head)
    const manage=(!tab && /^bg (open|group apply|undo|return) /.test(head)) ||
      (tab && lines.length===1 && /^(show|activate|mute|pin|reload|back|forward)\b/.test(lines[0]))
    const showing=tab&&manage&&/^show\b/.test(lines[0])
    if(showing&&!/^show [a-f0-9]{16}$/.test(lines[0]))throw Error('Use show with one match ID')
    const activation=tab&&manage&&/^activate\b/.test(lines[0])
    if(activation&&!/^activate(?: focus)?(?: remember)?$/.test(lines[0]))throw Error('Use activate [focus] [remember]')
    const returning=head.startsWith('bg return ')
    if(returning&&!/^bg return [a-f0-9-]{36}$/.test(head))throw Error('Use bg return TOKEN')
    if(requestId!==undefined && ((!tab&&!manage) || typeof requestId!=='string' || !idPattern.test(requestId)))
      throw Error('requestId requires bg ID and 1-64 letters, digits, _ or -')
    if(/^bg popup\b/.test(head)) return panel.panel({steps,limit,offset,pipe})
    if(!tab && lines.length) throw Error('Use a single control command')
    if(head==='bg stop') invalidate()
    const current = epoch
    const guard = ()=>{if(epoch!==current) throw Error('Stopped. Check state before continuing.')}
    if(/^bg help(?: |$)/.test(head))return text(help(head.slice(8)))
    if(head==='bg info'){
      const c=await caps()
      return text(JSON.stringify({plugin:version,extension:c.extension,bridge:c.bridge,status:c.status,auto:c.automaticUpdates,error:c.error}))
    }
    if(head==='bg flows'||head==='bg scope')return text(await send({steps:head}))
    if(head==='bg caps') return diagnostics(await caps())
    if(/^bg update\b/.test(head))return updateExtension(head,guard)
    if(/^bg (batch|retry|report)\b/.test(head))return batchReport(head,guard)
    if(/^bg search\b/.test(head))return searchTabs(head,guard)
    if(/^bg related\b/.test(head)){
      const info=await caps()
      guard()
      requireCurrent(info)
      if(info.features?.related!==1)throw Error('Requires Browser Lite 2.4')
      const result=await send({steps:head,featureSession:info.session})
      guard()
      return text(result)
    }
    if(/^bg compare\b/.test(head))return compare(head,guard)
    if(/^bg files\b/.test(head)){
      if(!/^bg files(?: (?:all|pending|saved|interrupted|missing|unknown))?$/.test(head))
        throw Error('Use bg files [all|pending|saved|interrupted|missing|unknown]')
      const featureSession=await dataSession(guard)
      return text(await send({steps:head,featureSession,limit,offset}))
    }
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
    let frameId
    if(tab && /^frame \d+$/.test(lines[0])){
      if(lines.length>15)throw Error('Use up to 15 explicit steps including frame')
      frameId=Number(lines.shift().slice(6))
      if(!Number.isSafeInteger(frameId)||frameId<1)throw Error('Use a positive frame ID returned by frames')
    }
    if(tab&&lines.length===1&&/^search\b/.test(lines[0])){
      if(frameId!==undefined||requestId!==undefined)throw Error('Search main document without requestId')
      const info=await caps()
      guard()
      requireCurrent(info)
      if(info.features?.search!==1)throw Error('Requires Browser Lite 2.2')
      const result=await send({steps:head+'\n'+lines[0],limit,offset,featureSession:info.session})
      guard()
      return text(result)
    }
    const key=frameId===undefined?head:head+' frame '+frameId
    if(tab && lines.length===1 && /^(frames$|delta(?: |$)|extract )/.test(lines[0])){
      if(requestId!==undefined)throw Error('Read-only command. Omit requestId.')
      if(/^extract figures?\b/.test(lines[0])){
        const list=lines[0]==='extract figures'
        if(!list&&(offset||limit!==undefined))throw Error('Use crop=x,y,w,h for one figure')
        const featureSession=await dataSession(guard,lines[0].includes(' page=')?'pdf':'figures')
        const request={steps:head+'\n'+lines[0],featureSession,frameId}
        if(!list)return receiveFigure(request,send,guard)
        const result=await send({...request,offset,limit})
        guard()
        return text(result)
      }
      if(frameId!==undefined&&lines[0]==='frames')throw Error('List frames from the top-level tab')
      const delta=/^delta(?: |$)/.test(lines[0])
      const table=/^extract table [1-9]\d{0,3}(?: rows=[1-9]\d?)?(?: cols=(.+))?$/.exec(lines[0])
      if(lines[0]!=='frames'&&!delta&&!table&&!/^extract links(?: rows=[1-9]\d?)?$/.test(lines[0]))
        throw Error('Use extract table N [rows=20] [cols=A|B] or extract links [rows=20]')
      const feature=delta?'delta':table?.[1]?'columns':undefined
      const featureSession=await dataSession(guard,feature)
      const result=await send({steps:head+'\n'+lines[0],featureSession,limit,offset,frameId})
      guard()
      return text(result)
    }
    const flow=tab&&lines.length===1&&/^flow .+/.test(lines[0])
    if(flow&&frameId!==undefined)throw Error('Use flow in the top-level document')
    const {cmds,diff} = manage||flow?{cmds:lines,diff:false}:prepare(head,lines,key)
    const final = cmds.at(-1)||head, condition = /^(wait|expect)\b/.test(final)
    const implicit = !terminal.test(final)
    const payload = {steps:[head,...cmds].join('\n'),limit:limit||(/^view\b/.test(final)?12:600),offset,frameId}
    if(flow)payload.limit=limit
    const enhanced = manage || condition || requestId!==undefined
    const writing = flow || cmds.some(c=>/^(click|fill|select|check|scroll|download)\b/.test(c))
    const needsData = frameId!==undefined||cmds.some(c=>/^check\b/.test(c))
    if(!enhanced && !writing){
      if(needsData)payload.featureSession=await dataSession(guard)
      const output=await send(payload)
      guard()
      return text(display(key,final,diff,limit,offset,output))
    }
    const info = await caps()
    guard()
    if(showing&&info.features?.search!==1)throw Error('Requires Browser Lite 2.2. No actions sent.')
    if((returning||activation&&final.endsWith(' remember'))&&info.features?.returnTab!==1)
      throw Error('Requires Browser Lite 2.4. No actions sent.')
    if(activation&&info.features?.activate===0)throw Error('Tab activation unavailable in this browser')
    if(activation&&info.features?.activate!==1)throw Error('Requires Browser Lite 2.1. No actions sent.')
    if(flow&&info.features?.flows!==1)throw Error('Requires Browser Lite 2.0')
    if(needsData){
      requireCurrent(info)
      if(info.features?.data!==1)throw Error('Reload Browser Lite Background 1.9 in Chrome. No actions sent.')
    }
    if(info.bridge==='legacy' && !enhanced && (!implicit||cmds.length<15)){
      if(info.status==='OFF') throw Error('OFF')
      if(implicit) payload.steps+='\nquiet'
      return text(display(key,final,diff,limit,offset,await send(payload)))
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
    if(returning)maps.clear()
    if(activation||manage&&tab&&/^(reload|back|forward)$/.test(final)){
      for(const entry of maps.keys())if(entry===head||entry.startsWith(head+' frame '))maps.delete(entry)
    }
    if(typeof value==='string') result.output = display(key,final,diff,limit,offset,value)
    if(!enhanced){
      if(['rejected','unknown'].includes(result.state))
        throw Error((result.reason||result.state)+'. Check bg result '+id+' before retrying.')
      return text(result.output??'ok')
    }
    return text(JSON.stringify(result))
  }
  async function browser(args){
    if(!args.steps.trim().startsWith('bg brief '))return background(args)
    const steps=args.steps.trim().replace(/^bg brief /,'bg ')
    if(!/^bg (?:(?:find|files|duplicates|compare)(?: [^\n]*)?|\d+\r?\n(?:frames|(?:frame \d+\r?\n)?extract (?:figures|table [1-9]\d*(?: rows=\d+)?(?: cols=[^\n]+)?|links(?: rows=\d+)?)))$/.test(steps))
      throw Error('brief supports find, files, duplicates, compare, frames and extract')
    const result=await background({...args,steps})
    return text(pack(result[0].text))
  }

  return {browser,invalidate}
}

function exchange(payload,pipe){
  return new Promise((resolve,reject)=>{
    const data = Buffer.from(JSON.stringify(payload))
    if(data.length>32000) return reject(Error('Shorten batch'))
    const s = pipe ? net.createConnection('\\\\.\\pipe\\'+pipe) : net.createConnection('\\\\.\\pipe\\BrowserLite_olalfhbh')
    let buf=Buffer.alloc(0),sent=false
    const fail=()=>{s.destroy();reject(Error(sent?'Connection lost. Verify before retrying.':'Bridge offline. Check bg connections. Never use foreground fallback.'))}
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
