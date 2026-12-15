'use strict'
// Test the real stdio client and framing with a dedicated test pipe.
// Only the transport between that pipe and the isolated worker is simulated.
const fs=require('node:fs'),path=require('node:path'),net=require('node:net')
const {randomUUID}=require('node:crypto')
const {spawn}=require('node:child_process')
const {createInterface}=require('node:readline')
const {once}=require('node:events')
const {base}=require('./harness.cjs')
async function testPipe(dir,handle,source=base,observe=()=>{}){
  const plugin=path.join(dir,'browser-lite')
  const name='BrowserLite_Test_'+randomUUID()
  const address=process.platform==='win32'?'\\\\.\\pipe\\'+name:path.join(dir,'bl.sock')
  fs.cpSync(path.join(source,'browser-lite'),plugin,{recursive:true})
  const file=path.join(plugin,'background.cjs')
  const code=fs.readFileSync(file,'utf8')
  const changed=code.replace('()=>discover()', '()=>["BrowserLite_olalfhbh"]').replace(/net\.createConnection\('[^']*BrowserLite_olalfhbh'\)/,()=> 'net.createConnection('+JSON.stringify(address)+')')
  if(!changed.includes('net.createConnection('+JSON.stringify(address)+')')||
      changed.includes('()=>discover()')||
      (code.includes('router(createClient')&&!changed.includes('()=>["BrowserLite_olalfhbh"]')))
    throw Error('Test pipe not selected')
  fs.writeFileSync(file,changed)
  const server=net.createServer(socket=>{
    let buf=Buffer.alloc(0)
    socket.on('error',()=>{})
    socket.on('data',async chunk=>{
      buf=Buffer.concat([buf,chunk])
      if(buf.length<4||buf.length<4+buf.readUInt32LE())return
      let reply
      try{reply={text:await handle(JSON.parse(buf.subarray(4).toString()))}}
      catch(e){reply={error:e.message.slice(0,160)}}
      const data=Buffer.from(JSON.stringify(reply))
      if(data.length>65536)return socket.destroy()
      const frame=Buffer.alloc(4)
      frame.writeUInt32LE(data.length)
      socket.end(Buffer.concat([frame,data]))
    })
  })
  server.listen(address)
  await once(server,'listening')
  const proc=spawn(process.execPath,[path.join(plugin,'server.cjs')],{cwd:plugin,windowsHide:true,stdio:['pipe','pipe','inherit']})
  const exit=once(proc,'exit')
  let seq=0
  const requests=new Map()
  createInterface({input:proc.stdout}).on('line',line=>{
    observe('out',line)
    const {id,result}=JSON.parse(line)
    const waiter=requests.get(id)
    requests.delete(id)
    if(result.isError)waiter.reject(Error(result.content[0].text))
    else waiter.resolve(result.content[0].text)
  })
  proc.on('exit',()=>{for(const r of requests.values())r.reject(Error('MCP exited'))})
  function run(steps,requestId,options={}){
    const req={jsonrpc:'2.0',id:++seq,method:'tools/call',params:{name:'browser',arguments:{steps,requestId,...options}}}
    return new Promise((resolve,reject)=>{
      requests.set(seq,{resolve,reject})
      observe('in',JSON.stringify(req))
      proc.stdin.write(JSON.stringify(req)+'\n')
    })
  }
  async function close(){
    proc.stdin.end()
    await exit
    await new Promise(resolve=>server.close(resolve))
  }
  return {run,close}
}
module.exports={testPipe}
