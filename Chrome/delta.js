'use strict'
// Explicit bases keep concurrent readers independent. No snapshots go to storage or receipts.
const snapshots=new Map()
let snapshotTimer
function clearSnapshots(){
  clearTimeout(snapshotTimer)
  snapshots.clear()
}
function expireSnapshots(){
  clearTimeout(snapshotTimer)
  const now=Date.now()
  for(const [id,item] of snapshots){
    if(item.until>now){
      snapshotTimer=setTimeout(expireSnapshots,item.until-now)
      return
    }
    snapshots.delete(id)
  }
}
function captureLines(href,filter,offset,limit){
  if(location.href!==href||document.prerendering)return {error:'Page changed'}
  const query=filter.toLowerCase()
  const block=(document.body?.innerText||'').split('\n')
    .filter(line=>line.toLowerCase().includes(query)).join('\n')
  const fragment=block.slice(offset,offset+limit)
  return {lines:fragment?fragment.split('\n'):[],clipped:block.length>offset+limit}
}
// Each edit is [index, deleteCount, ...insertedLines] applied to the evolving array.
// Limit the longest-common-subsequence matrix even on pages full of blank lines.
function lineEdits(before,after){
  const n=before.length,m=after.length
  if(n*m>250000)return null
  const lengths=Array.from({length:n+1},()=>new Uint16Array(m+1))
  for(let i=n-1;i>=0;i--){
    for(let j=m-1;j>=0;j--){
      lengths[i][j]=before[i]===after[j]?1+lengths[i+1][j+1]:Math.max(lengths[i+1][j],lengths[i][j+1])
    }
  }
  const edits=[]
  let i=0,j=0,edit
  while(i<n||j<m){
    if(i<n&&j<m&&before[i]===after[j]){
      i++
      j++
      edit=null
      continue
    }
    if(!edit){
      edit=[j,0]
      edits.push(edit)
    }
    if(j===m||i<n&&lengths[i+1][j]>=lengths[i][j+1]){
      edit[1]++
      i++
    }else edit.push(after[j++])
  }
  return edits
}
async function readDelta(tab,scope,line,limit=4500,offset,check){
  const parsed=/^delta(?: @([a-f0-9]{16}))?(?: (.{1,200}))?$/.exec(line)
  if(!parsed||line.startsWith('delta @')&&!parsed[1]||limit>4500)
    throw Error('Use delta [@base] [filter], limit 1–4500')
  const [,base,filter='']=parsed
  const target=scope.documentId?{tabId:tab.id,documentIds:[scope.documentId]}:{tabId:tab.id}
  const [frame]=await chrome.scripting.executeScript({target,func:captureLines,args:[scope.url,filter,offset,limit]})
  check()
  if(!frame?.documentId||!frame.result||frame.result.error)throw Error('Page changed. Read again.')
  const {lines,clipped}=frame.result
  const result={source:reference(scope.url),offset,clipped,nextOffset:clipped?offset+limit:null}
  if(clipped||scope.url.length>8192)return JSON.stringify({...result,lines})
  const key=JSON.stringify([tab.id,frame.documentId,scope.url,filter,offset,limit])
  const prior=snapshots.get(base)
  const id=crypto.randomUUID().replaceAll('-','').slice(0,16)
  const edits=prior?.key===key&&prior.until>Date.now()?lineEdits(prior.lines,lines):null
  snapshots.set(id,{key,lines,until:Date.now()+120000})
  if(snapshots.size>32)snapshots.delete(snapshots.keys().next().value)
  expireSnapshots()
  const full=JSON.stringify({...result,id,lines})
  if(!edits)return full
  const patch=JSON.stringify({...result,id,base,edits})
  return patch.length<=full.length+64?patch:full
}
