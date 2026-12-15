'use strict'
// A local Playwright pipe in a disposable developer profile. No listening port.
const assert=require('node:assert/strict')
const path=require('node:path')
const extensionId='olalfhbhlbpenegikcdpdhgfmeicodid'
async function launchUnpacked(chromium,profile,executablePath,ext,downloadsPath){
  const ctx=await chromium.launchPersistentContext(profile,{
    downloadsPath,executablePath,headless:true,channel:'chromium',timeout:20000,
    ignoreDefaultArgs:['--disable-extensions'],args:['--enable-unsafe-extension-debugging']
  })
  try{
    const page=await ctx.newPage()
    await page.goto('chrome://extensions/')
    const dev=page.locator('#devMode')
    if(await dev.getAttribute('aria-pressed')!=='true')await dev.click({timeout:4000})
    const session=await ctx.browser().newBrowserCDPSession()
    try{
      const {id}=await session.send('Extensions.loadUnpacked',{path:path.resolve(ext)})
      assert.equal(id,extensionId)
    }finally{await session.detach()}
    await page.close()
    return ctx
  }catch(error){
    await ctx.close()
    throw error
  }
}
module.exports={launchUnpacked,extensionId}
