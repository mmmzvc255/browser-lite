'use strict'
// A short-lived report belongs to one access generation. Only the panel may request CSV.
const reports=new Map()
function clearReports(){
  for(const report of reports.values())clearTimeout(report.timer)
  reports.clear()
}
function reportCheck(report){
  sessionCheck(report.session)
  if(reports.get(report.token)!==report||Date.now()>=report.expires)throw Error('Report expired')
}
function getReport(token){
  const report=reports.get(token)
  if(!report)throw Error('Report expired')
  reportCheck(report)
  return report
}
function reportList(){
  if(!enabled||expired())return []
  return [...reports.values()].filter(r=>r.session===generation&&r.expires>Date.now())
    .map(r=>({name:r.plan.name,token:r.token,state:r.state,revision:r.revision})).reverse()
}
function reportData(report,tabId){
  reportCheck(report)
  const {token,state}=report
  if(state==='pending')return JSON.stringify({token,state})
  if(tabId){
    const row=report.rows.find(row=>row.id===tabId)
    if(row?.output===undefined)throw Error('No result for this tab')
    return JSON.stringify({id:row.id,source:row.source,output:row.output})
  }
  const rows=report.rows.map(({id,status,source,output})=>({id,status,source,output}))
  const result={token,state,rows}
  const encoder=new TextEncoder()
  if(encoder.encode(JSON.stringify({text:JSON.stringify(result)})).length>60000){
    for(const row of rows)if(row.output!==undefined){
      delete row.output
      row.deferred=true
    }
  }
  return JSON.stringify(result)
}
async function reportRequest(head,session){
  const batch=/^bg batch ((?:[1-9]\d* ){0,9}[1-9]\d*) -- (.+)$/.exec(head)
  const retry=/^bg retry ([a-f0-9-]{36})$/.exec(head)
  const read=/^bg report ([a-f0-9-]{36})(?: ([1-9]\d*))?$/.exec(head)
  if(read)return reportData(getReport(read[1]),Number(read[2]))
  if(!batch&&!retry)throw Error('Use bg batch ID ... -- NAME, bg report TOKEN [ID] or bg retry TOKEN')
  const input=batch?{ids:batch[1].split(' ').map(Number),name:batch[2]}:{token:retry[1]}
  return JSON.stringify(await startReport(input,session))
}
async function startReport({ids,name,token},session){
  sessionCheck(session)
  let report
  if(token){
    report=getReport(token)
    if(report.state!=='partial'||report.exporting)throw Error('No failed reads available')
    const current=(await flowList()).find(plan=>plan.name===report.plan.name)
    reportCheck(report)
    if(report.state!=='partial'||report.exporting||JSON.stringify(current)!==JSON.stringify(report.plan))
      throw Error('Scenario changed or busy')
    for(const row of report.rows)if(row.status!=='ok')row.status='pending'
  }else{
    if(!Array.isArray(ids)||!ids.length||ids.length>10||new Set(ids).size!==ids.length||
      ids.some(id=>!Number.isSafeInteger(id)||id<1))throw Error('Select 1–10 distinct tabs')
    const plan=(await flowList()).find(item=>item.name===name)
    sessionCheck(session)
    if(!plan||plan.steps.some(line=>line.startsWith('confirm ')))throw Error('Select a read-only scenario')
    if(reports.size>=5){
      const oldest=[...reports.values()].find(r=>r.state!=='pending'&&!r.exporting)
      if(!oldest)throw Error('Reports busy')
      clearTimeout(oldest.timer)
      reports.delete(oldest.token)
    }
    const rows=ids.map(id=>({id,status:'pending',source:null}))
    report={token:crypto.randomUUID(),session,plan,rows,revision:0}
    reports.set(report.token,report)
  }
  report.revision++
  report.state='pending'
  report.expires=Date.now()+135000
  clearTimeout(report.timer)
  const finish=()=>{
    if(!reports.has(report.token))return
    report.state=report.rows.every(row=>row.status==='ok')?'complete':'partial'
    report.expires=Date.now()+120000
    report.timer=setTimeout(()=>reports.delete(report.token),120000)
  }
  void updater.activity(()=>collectRows(report)).catch(()=>{
    for(const row of report.rows)if(row.status==='pending')row.status='unavailable'
  }).finally(finish)
  return {token:report.token,state:'pending'}
}
async function collectRows(report){
  const until=Date.now()+15000
  const check=()=>reportCheck(report)
  const pending=report.rows.filter(row=>row.status==='pending')
  // Pin all URLs before waiting on a slow first tab. A retry never follows a redirect.
  await Promise.all(pending.map(async row=>{
    try{
      const tab=await webTab(row.id,check)
      if(row.href&&row.href!==tab.url)throw Error('Page changed')
      row.href=tab.url
      row.source=reference(tab.url)
    }catch(error){row.status=/changed/.test(error.message)?'changed':'unavailable'}
  }))
  for(const row of pending){
    check()
    if(row.status!=='pending')continue
    if(Date.now()>=until){row.status='timeout';continue}
    const binding={plan:report.plan,href:row.href,documentId:row.documentId,until}
    try{
      const value=await runRecipe(row.id,report.plan.name,{},check,report.session,false,[],binding)
      check()
      const op=report.plan.steps.at(-1).split(' ')[0]
      row.output=op==='read'?value.output:JSON.parse(value.output)
      row.status='ok'
    }catch(error){
      check()
      row.status=/Timeout/.test(error.message)?'timeout':/changed/i.test(error.message)?'changed':'unavailable'
    }finally{row.documentId=binding.documentId}
  }
}
function reportTable(report){
  const fields=[],rows=[],sources=[]
  let incomplete=false
  for(const item of report.rows){
    const {id,status,source,output}=item
    sources.push({id,status,source})
    if(status!=='ok')continue
    let columns,values
    if(typeof output==='string'){
      columns=['Текст']
      values=[[output]]
      incomplete||=output.endsWith('…')
    }else if(output.links){
      columns=['Подпись','Ссылка']
      values=output.links.map(link=>[link.label,link.ref])
      incomplete||=output.truncated
    }else{
      columns=output.columns
      values=output.rows
      if(output.merged||new Set(columns).size!==columns.length||columns.some(name=>!name)||
         values.some(row=>row.length>columns.length))throw Error('Проверьте заголовки и объединённые ячейки')
      incomplete||=output.truncated
    }
    for(const column of columns)if(!fields.includes(column))fields.push(column)
    for(const valuesRow of values){
      const record=new Map(columns.map((name,i)=>[name,valuesRow[i]]))
      rows.push({id,source,record})
    }
  }
  return {fields,rows,sources,incomplete}
}
function reportPreview(token){
  const report=getReport(token)
  if(report.state==='pending')throw Error('Дождитесь окончания чтения')
  const {fields,rows,sources,incomplete}=reportTable(report)
  const columns=fields.map(name=>({name,missing:rows.filter(row=>{
    const value=row.record.get(name)
    return value==null||value===''
  }).length}))
  return {token,revision:report.revision,columns,count:rows.length,sources,incomplete,
    sample:rows.slice(0,3).map(row=>fields.map(field=>String(row.record.get(field)??'').slice(0,100)))}
}
function csvCell(value){
  let text=String(value??'')
  if(/^[\s\u0000-\u001f]*[=+\-@＝＋－＠]|^[\t\r\n]/u.test(text))text="'"+text
  return '"'+text.replaceAll('"','""')+'"'
}
async function exportReport({token,revision,columns}){
  const report=getReport(token)
  const check=()=>{
    reportCheck(report)
    if(grant?.mode==='read')throw Error('В режиме чтения экспорт недоступен')
    if(report.revision!==revision||report.state==='pending')throw Error('Обновите выборку')
  }
  check()
  if(report.exporting)throw Error('Экспорт уже выполняется')
  const {fields,rows}=reportTable(report)
  if(!rows.length||!Array.isArray(columns)||!columns.length||new Set(columns).size!==columns.length||
     columns.some(name=>!fields.includes(name)))throw Error('Выберите столбцы')
  report.exporting=true
  try{
    const until=Date.now()+15000
    await Promise.all(report.rows.filter(item=>item.status==='ok').map(async item=>{
      const binding={plan:report.plan,href:item.href,documentId:item.documentId,until}
      const result=await runRecipe(item.id,report.plan.name,{},check,report.session,false,[],binding)
      check()
      const expected=typeof item.output==='string'?item.output:JSON.stringify(item.output)
      if(result.output!==expected)throw Error('Данные изменились. Соберите сводку заново.')
    }))
    check()
    const lines=[['Вкладка','Источник',...columns]]
    for(const row of rows)lines.push([row.id,row.source,...columns.map(name=>row.record.get(name))])
    return '\uFEFF'+lines.map(line=>line.map(csvCell).join(',')).join('\r\n')+'\r\n'
  }finally{report.exporting=false}
}
