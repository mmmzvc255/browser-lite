'use strict'
// Firefox event page. frameId alone is reusable after navigation.
globalThis.firefoxAPI=api=>{
  const scripting={
    async executeScript({target,func,args=[]}){
      let expected=null
      if(target.documentIds){
        const [frame,id]=target.documentIds[0].split(':')
        if(!/^\d+$/.test(frame)||!id)throw Error('Invalid document')
        target={tabId:target.tabId,frameIds:[Number(frame)]}
        expected=id
      }
      const found=await api.scripting.executeScript({target,func,args:[expected,...args]})
      return found.map(({frameId,result})=>{
        if(result?.changed)throw Error('Document changed. Refresh frames and view.')
        return {frameId,documentId:result?.id?frameId+':'+result.id:undefined,result:result?.value}
      })
    }
  }
  const {runtime,storage,commands,tabs,windows,action,downloads,sidebarAction}=api
  return {runtime,storage,commands,tabs,windows,action,downloads,sidebarAction,scripting}
}
