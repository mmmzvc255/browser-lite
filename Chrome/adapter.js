'use strict'
// Use the native Promise API in both background environments.
const nativeAPI=globalThis.browser||globalThis.chrome
const webext=globalThis.firefoxAPI?globalThis.firefoxAPI(nativeAPI):nativeAPI
const adapter=(()=>{
  const ua=globalThis.navigator?.userAgent||''
  const agent=ua.match(/\b(Firefox|Edg|YaBrowser)\/([\d.]+)/)||ua.match(/\b(?:Headless)?(Chrome)\/([\d.]+)/)
  const detected=({Edg:'Edge',YaBrowser:'Yandex',Firefox:'Firefox'})[agent?.[1]]||'Chrome'
  const browser=detected
  const browserVersion=agent?.[2]
  // UAs may report only the major version. Do not promise compatibility for
  // other releases or products that only include a Chrome compatibility token.
  const brands=globalThis.navigator?.userAgentData?.brands||[]
  const chromeBrand=brands.some(entry=>entry.brand==='Google Chrome')
  const tested={
    Chrome:chromeBrand&&/^158\./,
    Edge:/^159\./,
    Firefox:/^153\./,
    Yandex:/^26\.11\./
  }[browser]
  const verification=tested&&tested.test(browserVersion)&&/Windows NT/.test(ua)?
    'Базовые команды проверены':'Не проверено'
  let profile
  return {
    async identify(){
      if(browser!==detected)throw Error('Browser build mismatch')
      const record=await webext.storage.local.get({profileId:''})
      profile=record.profileId
      if(!/^[a-f0-9]{8}$/.test(profile)){
        profile=crypto.randomUUID().slice(0,8)
        await webext.storage.local.set({profileId:profile})
      }
    },
    identity(){return {browser,browserVersion,profile,verification}},
    get activate(){return !!(webext.tabs.update&&webext.windows?.get)},
    get downloads(){return !!(webext.downloads?.download&&webext.downloads?.search&&webext.downloads?.onCreated)},
    get localUpdate(){return ['Chrome','Edge'].includes(browser)&&!!webext.runtime.reload},
    get panel(){return browser==='Yandex'?'options':webext.sidePanel?.open?'side':webext.sidebarAction?.open?'sidebar':'options'},
    async openPanel(tab){
      try{
        if(this.panel==='side'&&tab?.windowId!==undefined)return await webext.sidePanel.open({windowId:tab.windowId})
        if(this.panel==='sidebar')return await webext.sidebarAction.open()
      }catch{}
      return webext.runtime.openOptionsPage()
    },
    commands(all){
      const disabled=new Set()
      if(!this.downloads)for(const op of ['download','file','files'])disabled.add(op)
      if(!this.localUpdate)disabled.add('update')
      if(!webext.tabs.group)disabled.add('group')
      if(!this.activate)disabled.add('activate')
      return all.split(' ').filter(x=>!disabled.has(x)).join(' ')
    },
    require(command){
      const [head,...steps]=command.split(/\r?\n/).filter(Boolean)
      if(!this.localUpdate&&/^bg update\b/.test(head))throw Error('Use the browser extension manager for updates')
      if(!this.downloads&&(/^bg files?\b/.test(head)||steps.some(s=>/^download\b/.test(s))))
        throw Error('Downloads unavailable')
      if(!webext.tabs.group&&/^bg group\b/.test(head))throw Error('Tab groups unavailable')
      if(/^activate\b/.test(steps[0])){
        if(!this.activate)throw Error('Tab activation unavailable')
        if(/^activate focus\b/.test(steps[0])&&!webext.windows.update)throw Error('Window focus unavailable')
      }
    }
  }
})()
