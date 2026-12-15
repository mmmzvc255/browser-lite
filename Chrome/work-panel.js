'use strict'
let savedPreview=null,preview=null,reportSignature='',exporting=false
const selectedTabs=()=>Array.from($('setTabs').querySelectorAll('input:checked'),box=>Number(box.value))
function closePreview(){
  preview=null
  $('csv').hidden=true
  for(const id of ['sample','columns','reportInfo'])$(id).replaceChildren()
}
function updateButtons(){
  const count=selectedTabs().length
  $('pickCount').textContent='Выбрано вкладок · '+count
  $('previewSet').disabled=!count||count>20||!state.access.enabled||state.access.mode!=='normal'
  $('runBatch').disabled=!count||count>10||!state.access.enabled||!$('batchFlow').value
  $('downloadCSV').disabled=exporting||!preview?.count||!state.access.enabled||state.access.mode==='read'||
    !$('columns').querySelector('input:checked')
}
function resetSet(){
  savedPreview=null
  $('setReview').hidden=true
  $('setURLs').replaceChildren()
  updateButtons()
}
function addresses(urls){
  const list=node('ul')
  for(const url of urls)list.append(node('li',url))
  return list
}
function showSets(sets){
  const container=$('savedSets')
  container.replaceChildren()
  if(!state.access.enabled||state.access.mode!=='normal'){
    container.append(node('p','Для сохранения и открытия набора нужен обычный режим.'))
    return
  }
  for(const item of sets){
    const card=node('div',null,'plan')
    const open=button('Открыть недостающие',async()=>{
      open.disabled=true
      try{
        const result=await send('openSet',{id:item.id})
        notice('Открыто '+result.opened+' · Уже открыто '+result.existing+' · Пропущено '+result.skipped)
        await refresh(true)
      }finally{open.disabled=false}
    },'primary')
    card.append(node('strong',item.name),addresses(item.urls),open,button('Удалить',async()=>{
      if(!confirm('Удалить набор «'+item.name+'» с устройства?'))return
      showSets(await send('deleteSet',{id:item.id}))
      notice('Набор удалён')
    }))
    container.append(card)
  }
}
async function refreshSets(){
  const selected=new Set(selectedTabs())
  const old=$('batchFlow').value
  $('setTabs').replaceChildren()
  for(const tab of tabs.filter(t=>state.access.mode==='normal'||t.selected)){
    const row=node('label',null,'tab'),box=node('input'),body=node('div')
    box.type='checkbox'
    box.value=tab.id
    box.checked=selected.has(tab.id)
    box.onchange=resetSet
    body.append(node('span',tab.title||tab.origin),node('small',tab.origin+' · #'+tab.id))
    row.append(box,body)
    $('setTabs').append(row)
  }
  $('batchFlow').replaceChildren()
  for(const flow of state.flows.filter(f=>!f.steps.at(-1).startsWith('confirm '))){
    const option=node('option',flow.name+' · '+flow.steps.at(-1))
    option.value=flow.name
    option.selected=flow.name===old
    $('batchFlow').append(option)
  }
  if(!$('batchFlow').options.length){
    const empty=node('option','Добавьте сценарий в разделе «Сценарии»')
    empty.value=''
    $('batchFlow').append(empty)
  }
  resetSet()
  showSets(await send('worksets'))
}
$('refreshSets').onclick=safe(()=>refresh(true))
$('setName').oninput=resetSet
$('previewSet').onclick=safe(async()=>{
  const ids=selectedTabs()
  const result=await send('previewSet',{tabs:ids})
  if(ids.join()!==selectedTabs().join())return
  savedPreview=result.token
  $('setURLs').replaceChildren(addresses(result.urls))
  if(result.excluded.length)$('setURLs').append(node('p','Пропущены адреса с параметрами или возможными личными данными · #'+result.excluded.join(', #')))
  $('setReview').hidden=false
  $('saveSet').disabled=!savedPreview
})
$('saveSet').onclick=safe(async()=>{
  const sets=await send('saveSet',{token:savedPreview,name:$('setName').value.trim()})
  $('setName').value=''
  $('setEditor').open=false
  resetSet()
  showSets(sets)
  notice('Набор сохранён на устройстве')
})
async function runReport(input){
  closePreview()
  await send('batch',input)
  await refresh()
}
$('runBatch').onclick=safe(()=>runReport({ids:selectedTabs(),name:$('batchFlow').value}))
const reportStates={complete:'Готово',partial:'Есть пропуски',pending:'Чтение…'}
function renderReports(){
  const {reports,access}=state
  if(!access.enabled||access.mode!=='normal'){
    $('savedSets').replaceChildren(node('p','Для сохранения и открытия набора нужен обычный режим.'))
    if(savedPreview)resetSet()
  }
  if(preview&&!reports.some(r=>r.token===preview.token&&r.revision===preview.revision))closePreview()
  updateButtons()
  const signature=JSON.stringify(reports)
  if(reportSignature===signature)return
  reportSignature=signature
  $('reports').replaceChildren()
  for(const item of reports){
    const card=node('div',null,'plan')
    card.append(node('strong',item.name),node('small',reportStates[item.state]+' · '+item.token.slice(0,8)))
    if(item.state!=='pending')card.append(button('Просмотр',async()=>{
      const data=await send('previewReport',{token:item.token})
      showPreview(data)
    }))
    if(item.state==='partial')card.append(button('Повторить пропуски',()=>runReport({token:item.token})))
    $('reports').append(card)
  }
}
function showPreview(data){
  closePreview()
  preview=data
  const info=$('reportInfo')
  info.append(node('p','Строк в выборке · '+data.count+(data.incomplete?' · Показана часть данных':'')))
  const labels={ok:'Готово',unavailable:'Недоступно',timeout:'Время вышло',changed:'Страница изменилась'}
  for(const source of data.sources){
    info.append(node('small','#'+source.id+' · '+labels[source.status]+(source.source?' · '+source.source:'')))
  }
  for(const field of data.columns){
    const row=node('label',null,'tab'),box=node('input')
    box.type='checkbox'
    box.checked=true
    box.value=field.name
    box.onchange=showSample
    row.append(box,node('b',field.name),node('small','Пропуски · '+field.missing))
    $('columns').append(row)
  }
  if(state.access.mode==='read')info.append(node('p','В режиме чтения экспорт недоступен.'))
  $('csv').hidden=false
  showSample()
  $('csv').scrollIntoView({block:'nearest'})
}
function showSample(){
  const table=node('table')
  const boxes=[...$('columns').querySelectorAll('input')]
  for(const [index,row] of [preview.columns.map(c=>c.name),...preview.sample].entries()){
    const tr=node('tr')
    row.forEach((value,i)=>{if(boxes[i].checked)tr.append(node(index?'td':'th',value))})
    table.append(tr)
  }
  $('sample').replaceChildren(table)
  updateButtons()
}
$('closeCSV').onclick=closePreview
$('downloadCSV').onclick=safe(async()=>{
  const selected=preview
  const columns=Array.from($('columns').querySelectorAll('input:checked'),box=>box.value)
  if(exporting||!selected)return
  exporting=true
  updateButtons()
  try{
    const csv=await send('exportCSV',{token:selected.token,revision:selected.revision,columns})
    const current=Array.from($('columns').querySelectorAll('input:checked'),box=>box.value)
    if(preview!==selected||!state.access.enabled||state.access.mode==='read')return
    if(JSON.stringify(columns)!==JSON.stringify(current))throw Error('Выбор столбцов изменился. Проверьте его ещё раз.')
    const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}))
    const link=node('a')
    link.href=url
    link.download='Browser-Lite.csv'
    link.click()
    setTimeout(()=>URL.revokeObjectURL(url),30000)
    notice('Файл передан браузеру. Проверьте загрузки.')
  }finally{exporting=false;updateButtons()}
})
