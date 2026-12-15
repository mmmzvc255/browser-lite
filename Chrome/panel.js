'use strict'
const $=id=>document.getElementById(id)
const node=(tag,text,cls)=>{const el=document.createElement(tag);if(text!=null)el.textContent=text;if(cls)el.className=cls;return el}
let mode='read',section='scope',state={},tabs=[],chosen=new Set(),pending=null,logSignature=''
const actions={batch:'Сводка',retry:'Повтор чтения',report:'Результаты',related:'Связанные вкладки',return:'Возврат к вкладке',tabs:'Вкладки',find:'Поиск',duplicates:'Дубли',frames:'Фреймы',file:'Проверка загрузки',files:'Загрузки',flow:'Сценарий',flows:'Список сценариев',check:'Флажок',open:'Открытие',search:'Поиск текста',show:'Подсветка',activate:'Выбор вкладки',mute:'Звук',pin:'Закрепление',stop:'Остановка',read:'Чтение',view:'Элементы',click:'Нажатие',fill:'Ввод',extract:'Извлечение',ref:'Ссылка',scroll:'Прокрутка',select:'Выбор',undo:'Отмена',wait:'Ожидание',expect:'Проверка',reload:'Перезагрузка',back:'Назад',forward:'Вперёд',download:'Скачивание',group:'Группа'}
const outcomes={verified:'Проверено',confirmation:'Ждёт решения',matched:'Найдено',unknown:'Неизвестно',rejected:'Отклонено',pending:'Выполняется',dispatched:'Отправлено',timeout:'Время вышло',stopped:'Остановлено'}
const reasons={scope:'Ограничение задачи',failed:'Ошибка операции',changed:'Страница изменилась',busy:'Поле занято',timeout:'Время вышло',stopped:'Доступ отключён',ambiguous:'Несколько совпадений'}
function notice(text,error=false){
  $('message').hidden=!text
  $('message').className=error?'error':''
  $('message').textContent=text||''
}
function safe(fn){return async event=>{
  try{await fn(event)}catch(e){notice(e.message,true)}
}}
async function send(type,body={}){
  const res=await (globalThis.browser||chrome).runtime.sendMessage({type,...body})
  if(!res||res.error)throw Error(res?.error||'Обновите панель')
  return res.value
}
function button(text,fn,cls){
  const b=node('button',text,cls)
  b.onclick=safe(fn)
  return b
}
function choose(next){
  mode=next
  for(const name of ['read','write']){
    $(name).classList.toggle('selected',name===mode)
    $(name).setAttribute('aria-pressed',String(name===mode))
  }
  $('popRow').hidden=mode!=='write'
  if(mode==='read')$('popups').checked=false
}
function count(){
  $('count').textContent='Выбрано '+chosen.size+' из '+tabs.length
  $('apply').disabled=chosen.size<1||chosen.size>50
}
function tabList(){
  const q=$('filter').value.toLowerCase(),list=$('tabs')
  list.replaceChildren()
  for(const tab of tabs){
    if(!(tab.title+' '+tab.origin).toLowerCase().includes(q))continue
    const row=node('label',null,'tab'),box=node('input'),body=node('div')
    box.type='checkbox'
    box.checked=chosen.has(tab.id)
    box.onchange=()=>{box.checked?chosen.add(tab.id):chosen.delete(tab.id);count()}
    body.append(node('span',tab.title||tab.origin),node('small',tab.origin+' · #'+tab.id))
    row.append(box,body)
    list.append(row)
  }
  if(!list.children.length)list.append(node('p','Подходящих вкладок нет'))
  count()
}
function journal(){
  const key=JSON.stringify(state.journal)
  if(key===logSignature)return
  logSignature=key
  $('journal').replaceChildren()
  if(!state.journal.length)$('journal').append(node('p','Журнал пуст'))
  for(const row of state.journal){
    const card=node('div',null,'log'),line=node('div',null,'row')
    line.append(node('b',(actions[row.op]||row.op)+(row.id?' · #'+row.id:'')),node('span',outcomes[row.state]||row.state,'state'+(['rejected','unknown','timeout'].includes(row.state)?' warn':'')))
    card.append(line,node('small',new Date(row.time).toLocaleTimeString('ru-RU')+(row.reason?' · '+reasons[row.reason]:'')))
    if(row.undo)card.append(button('Отменить',async()=>{await send('undo',{token:row.undo});notice('Изменение отменено');await refresh()},'link'))
    $('journal').append(card)
  }
}
function render(){
  const a=state.access
  $('version').textContent=state.version
  $('profile').textContent=state.browser+' · Профиль '+state.profile+' · '+state.verification
  $('stop').disabled=!a.enabled
  $('status').classList.toggle('off',!a.enabled)
  $('current').textContent=!a.enabled?'Доступ выключен':a.mode==='read'?'Только чтение':a.mode==='write'?'Чтение и действия':'Обычный режим'
  $('detail').textContent=a.mode==='expired'?'Срок истёк. Выберите новый режим.':a.mode==='normal'?
    a.enabled?'Все доступные веб-вкладки':'Включение через значок расширения':
    'Вкладок: '+a.ids.length+' · до '+new Date(a.until).toLocaleTimeString('ru-RU')
  $('normal').hidden=a.mode==='normal'
  $('auto').textContent=!state.localUpdate?'Обновления через браузер':state.automatic?'Автообновление вкл.':'Автообновление выкл.'
  if(!a.enabled){$('review').hidden=true;$('output').hidden=true;pending=null}
  if(section==='history')journal()
  if(section==='sets')renderReports()
}
async function refresh(full=false,reset=false){
  state=await send('state',{tabs:full})
  if(full){
    tabs=state.tabs
    if(reset){
      chosen=new Set(tabs.filter(t=>t.selected).map(t=>t.id))
      choose(state.access.mode==='write'?'write':'read')
      $('popups').checked=!!state.access.popups
    }else chosen=new Set(tabs.filter(t=>chosen.has(t.id)).map(t=>t.id))
    tabList()
    const old=$('target').value
    $('target').replaceChildren()
    for(const t of tabs.filter(t=>state.access.mode==='normal'||t.selected)){
      const opt=node('option','#'+t.id+' · '+t.title+' — '+t.origin)
      opt.value=t.id
      if(String(t.id)===old)opt.selected=true
      $('target').append(opt)
    }
    recipes()
    if(section==='sets')await refreshSets()
  }
  render()
}
function recipes(){
  const container=$('recipes')
  container.replaceChildren()
  if(!state.flows.length)container.append(node('p','Нет сохранённых сценариев'))
  for(const item of state.flows){
    const el=node('div',null,'plan'),list=node('ol')
    for(const line of item.steps)list.append(node('li',line))
    const play=button('Выполнить',async()=>{
      notice('Выполняется…')
      $('review').hidden=true
      $('output').hidden=true
      pending=null
      try{
        play.disabled=true
        const data=await send('runFlow',{id:Number($('target').value),name:item.name})
        if(data.token){
          pending=data.token
          $('prompt').textContent='Нажать «'+data.label+'» на '+data.origin+' во вкладке #'+data.id+'?'
          $('review').hidden=false
          notice('Условия выполнены. Клика ещё не было.')
        }else{
          $('output').textContent=data.output
          $('output').hidden=false
          notice('Сценарий выполнен')
        }
      }finally{play.disabled=false}
    },'primary')
    play.disabled=!$('target').value||!state.access.enabled
    el.append(node('strong',item.name),list,play,button('Изменить',()=>{
      $('editor').open=true;$('steps').value=item.steps.join('\n');$('name').value=item.name
    }),button('Удалить',async()=>{
      if(!confirm('Удалить сценарий «'+item.name+'»?'))return
      await send('deleteFlow',{name:item.name});await refresh(true)
    }))
    container.append(el)
  }
}
for(const btn of document.querySelectorAll('nav button'))btn.onclick=safe(async()=>{
  if(section==='sets')closePreview()
  section=btn.dataset.show
  for(const tab of document.querySelectorAll('nav button')){
    tab.classList.toggle('selected',tab===btn)
    $(tab.dataset.show).hidden=tab!==btn
  }
  notice('')
  await refresh(section!=='history')
})
$('filter').oninput=tabList
$('read').onclick=()=>choose('read')
$('write').onclick=()=>choose('write')
$('refresh').onclick=safe(()=>refresh(true))
$('apply').onclick=safe(async()=>{
  await send('configure',{mode,minutes:Number($('minutes').value),tabs:tabs.filter(t=>chosen.has(t.id)).map(({id,origin})=>({id,origin})),popups:$('popups').checked})
  await refresh(true,true)
  notice(state.access.enabled?'Ограничения применены':'Ограничения сохранены. Доступ остаётся выключенным.')
})
$('normal').onclick=safe(async()=>{
  if(!confirm('Снять ограничения задачи и вернуть доступ ко всем обычным веб-вкладкам?'))return
  await send('configure',{mode:'normal'});await refresh(true,true);notice('Ограничения задачи сняты')
})
$('stop').onclick=safe(async()=>{state=await send('stop');render();notice('Доступ остановлен')})
$('clear').onclick=safe(async()=>{state=await send('clear');render()})
$('save').onclick=safe(async()=>{
  const name=$('name').value.trim(),steps=$('steps').value.split('\n').filter(t=>t.trim())
  if(state.flows.some(f=>f.name===name)&&!confirm('Заменить сценарий «'+name+'»?'))return
  await send('saveFlow',{name,steps})
  $('editor').open=false
  await refresh(true);notice('Сценарий сохранён')
})
$('cancel').onclick=()=>{pending=null;$('review').hidden=true;notice('Действие отменено')}
$('confirm').onclick=safe(async()=>{
  const token=pending
  pending=null;$('review').hidden=true
  await send('confirm',{token});notice('Нажатие отправлено. Проверьте результат на странице.')
})
safe(()=>refresh(true,true))()
setInterval(()=>{if(!document.hidden)safe(()=>refresh())()},1800)
