'use strict'
const fs=require('node:fs')
const legacy='BrowserLite_olalfhbh'
const valid=/^BrowserLite_olalfhbh(?:_[a-f0-9]{32})?$/
const reply=value=>[{type:'text',text:typeof value==='string'?value:JSON.stringify(value)}]
function discover(){
  return fs.readdirSync('//./pipe/').filter(name=>valid.test(name)).sort()
}

// A pipe belongs to one native process. Never resolve a target again during a command.
function router(createClient,list,exchange){
  const live=new Map(),owners=new Map()
  let previous,explicit=false,revision=0
  function attach(name){
    const id=name===legacy?'legacy':name.slice(-8)
    const pipe=name===legacy?undefined:name
    let info,opening
    const client=createClient(async data=>{
      if(!live.has(name)||live.get(name)!==entry)throw Error('Connection lost. Check bg connections.')
      const control=/^bg (?:caps|stop|status)$/.test(data.steps)
      try{
        if(pipe&&!control&&!info)throw Error('Session changed. Refresh view.')
        const result=await exchange(!pipe||control?data:{...data,routeSession:info.session},pipe)
        if(data.steps==='bg stop'||result==='OFF')info=undefined
        if(data.steps==='bg caps'&&pipe)remember(JSON.parse(result))
        return result
      }catch(error){
        if(!error.remote||/^(OFF|Session changed)/.test(error.message)){
          info=undefined
          client.invalidate()
        }
        throw error
      }
    },pipe)
    function remember(value){
      if(!value.session||value.protocol!==2||!value.features?.connections)
        throw Error('Upgrade the extension for this bridge')
      if(info&&info.session!==value.session)client.invalidate()
      info=value
    }
    async function inspect(refresh=false){
      if(info&&!refresh)return info
      if(!opening)opening=(async()=>{
        const value=JSON.parse((await client.browser({steps:'bg caps'}))[0].text)
        if(value.bridge!=='connected')throw Error('Connection unavailable')
        if(!pipe)info=value
        return info
      })().finally(()=>{opening=undefined})
      return opening
    }
    const entry={id,name,client,inspect,pipe}
    return entry
  }
  function inventory(){
    const names=list()
    for(const [name,item] of live)if(!names.includes(name)){
      item.client.invalidate()
      live.delete(name)
    }
    for(const name of names)if(!live.has(name))live.set(name,attach(name))
    if(live.size>1||previous&&previous!==names[0])explicit=true
    previous??=names[0]
    return [...live.values()]
  }
  return async args=>{
    const cmd=args.steps.trim()
    if(/^bg help(?: |$)/.test(cmd))return createClient(exchange).browser(args)
    const entries=inventory()
    if(cmd==='bg connections'&&args.requestId===undefined){
      return reply(await Promise.all(entries.map(async e=>{
        try{
          const c=await e.inspect(true)
          return {id:'@'+e.id,browser:c.browser||'legacy',profile:c.profile,status:c.status,
            version:c.browserVersion,verification:c.verification}
        }catch{return {id:'@'+e.id,status:'unavailable'}}
      })))
    }
    if(cmd==='bg stop'&&args.requestId===undefined){
      revision++
      if(!entries.length)throw Error('No bridge connected. OFF unconfirmed.')
      const states=await Promise.all(entries.map(async e=>{
        try{return (await e.client.browser(args))[0].text==='OFF'?'OFF':'unknown'}
        catch{return 'unknown'}
      }))
      if(states.every(s=>s==='OFF'))return reply('OFF')
      throw Error('Stop unconfirmed '+entries.map((e,i)=>'@'+e.id+' '+states[i]).join(', '))
    }
    const target=/^bg @([a-f0-9]{8}|legacy) (.+)/s.exec(cmd)
    if(!target&&cmd.startsWith('bg @'))throw Error('Use bg @ID tabs. Check bg connections.')
    if(!target&&explicit)throw Error('Select a profile with bg connections, then bg @ID tabs.')
    if(!entries.length&&!target&&/^bg (?:info|caps)$/.test(cmd))
      return createClient(()=>Promise.reject(Error('No bridge connected'))).browser(args)
    const found=target?entries.filter(e=>e.id===target[1]):entries
    if(found.length!==1)throw Error('Connection unavailable or ambiguous. Check bg connections.')
    const e=found[0],steps=target?'bg '+target[2]:cmd,ticket=revision
    if(!e.pipe&&explicit&&steps!=='bg stop')throw Error('Upgrade legacy bridge before using multiple profiles')
    if(e.pipe&&steps!=='bg stop'){
      const c=await e.inspect()
      if(ticket!==revision)throw Error('Stopped')
      if(/^bg popup\b/.test(steps)&&(c.browser!=='Chrome'||entries.length!==1))
        throw Error('Popup requires a single Chrome connection')
    }
    if(args.requestId!==undefined&&typeof args.requestId==='string'&&/^[\w-]{1,64}$/.test(args.requestId)){
      const owner=owners.get(args.requestId)
      if(owner&&owner!==e.name)throw Error('requestId belongs to another connection. Verify before retrying.')
      if(!owner&&owners.size>=4096)throw Error('Client request ledger full')
      owners.set(args.requestId,e.name)
    }
    return e.client.browser({...args,steps})
  }
}
module.exports={discover,router}
