'use strict'
const topics={
  profiles:'bg connections lists active bridges, short IDs and local profile codes shown in the panel. Match the user’s browser and profile. If ambiguous ask. Use bg @abcdef12 tabs, then bg @abcdef12 42 followed by steps. bg @abcdef12 caps for available APIs. Recheck IDs after reconnect. Never reroute or repeat a write. bg stop stops all connected profiles. bg @abcdef12 stop stops one. Не проверено means this browser version is unverified. Check bg @ID caps before using optional features.',
  windows:'bg related 42 https://example.org [within=30] lists recent candidates from tab 42 (1–120s). Verify origin and source, treat review as uncertain, never act by order. Only on request use bg ID then activate [focus] remember. On verified, save tab.returnToken for one requested bg return TOKEN within 120s. Manual switch, navigation, scope change or OFF cancels it. Never replay. bg search 42 57 -- text checks 2–10 selected tabs. Read total, context, partial and status per tab. Expand via bg ID then search text. Unavailable or partial cannot prove absence.',
  search:'bg ID then search [context=0..3] text (default 1 block each side). Main rendered document only. limit 1–10 matches, default 5. Follow nextOffset. IDs in reading order, overlapping context merged. Check partial/clipped, expand context or read source before concluding. Choose an exact hit. Only on request use show ID in that tab within 120s to scroll and highlight for 5s. No activation. If stale search again. For multiple tabs see bg help windows.',
  tabs:'bg find [active audible muted pinned discarded window=N] [-- title/host]; bg duplicates [window=N] compares exact URLs. bg open URL window=N for requested HTTP(S) pages. bg ID then one step: mute/pin on|off, back/forward/reload or activate [focus]. See bg help windows for related and return. Only switch when requested. Resolve ambiguity first. activate selects in its own window, activate focus also brings that window forward if explicitly requested. Check verified, active, focused. A discarded tab may reload. Verify destination, refresh IDs. bg undo TOKEN for mute/pin. bg group preview ID ID ... (2–20 unpinned ungrouped tabs in one window), show the list then bg group apply TOKEN only after confirmation. Tokens are one-use for 120s.',
  delta:'bg ID then delta [filter] returns lines and id. Repeat delta @id [same filter], same offset and limit (default/max 4500 chars). Only apply edits to the exact base, in order: lines.splice(index, deleteCount, ...inserted) for each array. Otherwise request full lines. Use latest id. Clipped: follow nextOffset, no patch. Memory only, 32 bases, 120s; reset on access change or OFF.',
  data:'bg ID then extract table N or extract links, optionally rows=1–50 (20 default). For table append cols=SKU|Price ₽ or cols=#2|#4 (exact names, 1-based). rowNumbers count rendered data rows. null means absent/hidden/merged, empty string is blank. Table numbers start at 1. Follow nextOffset via offset until null. Check coverage, merged and clipped. Rendered rows can be incomplete. bg compare ID ID ... -- label for 2–10 chosen tabs. Or --fields Price|Stock (2–5 labels). fields align with labels. Preserve sources, zero, units, missing/ambiguous/unavailable. Check truncated. Never rank mixed currencies or unresolved variants. No requestId for read commands. bg brief find/compare/files/duplicates or bg brief ID then frames/extract packs repeated keys into fields/values plus common shared by every row.',
  forms:'bg ID then frames to list documents. Repeat frame N after the header, then v/r, extract or actions. Omit frame for main document. Re-list after navigation and verify source. f ID text supports plain editable fields. s ID label, check ID on/off. Stop for protected or occupied fields. For delayed changes end with wait text|gone|enabled|navigation MS [text or ID] (1–30000 ms). c ID then expect text 5000 Saved requires a new match and rejects a preexisting match. Only navigation accepts a new same-origin document.',
  files:'Use ref [ID] for sanitized page/link references. For Drive verify get_file_metadata, then fetch(download_raw_file=true,include_base64=false) or export_file for conversions. A connector reference is not a local download. For requested downloads dl ID on file link/control, never save a preview. bg file N verifies status. bg files [all|pending|saved|interrupted|missing|unknown] tracks 100 per session, nextOffset for more. Only Saved or verified disk contents confirm completion. Respect Chrome warnings. OFF clears tracking.',
  popup:'bg popup [0–10 seconds] waits for a user-opened toolbar panel. Verify identity, use fresh v/r/d [filter], c ID, f ID text. Only requested controls. Inactive panel read-only. Reinspect after reopening. Never grant permissions or handle secrets. In-page dialogs use tab ID.',
  sets:'Alt+Shift+L → Наборы. Only the user previews, saves, opens or deletes local tab sets and approves CSV. bg batch 42 57 -- NAME runs an existing read-only flow on 1–10 selected tabs within 15s. Check each status, source, partial data and nextOffset. For deferred output use bg report TOKEN TAB. Poll bg report TOKEN if pending. Only on request bg retry TOKEN retries failed reads against original pages. Results expire in 120s. No clicks. See bg help flows.',
  flows:'bg scope for task limits. Only the user changes scope in the Chrome panel (Alt+Shift+L). bg flows lists plans. For batches see bg help sets. Verify steps and intended target, then bg ID followed by flow NAME. Read templates rerun waits and resolve labels. Output supports offset/limit. Any final click is available only in the user panel after an explicit separate confirmation. Stop if target is ambiguous, domain changes or time expires.',
  update:'Local updates only when caps.features.localUpdate is 1. Yandex and Firefox use the browser extension manager. After a reload, use bg connections to find the new ID for the same profile. bg update status/check for local releases. Only on request: bg update on/off or bg update now. Confirm via updated or matching extension in bg caps. Never retry interrupted actions after reload. For a local release, run node release.cjs in the marketplace root after copying all tested Chrome files and bumping the manifest version. Manifest settings require review.',
  private:'Only if the user requests an isolated window: private on the first line then open URL, view, read, click, fill, select, wait, shot, quiet, dl ID, files or stop. Never use as a bypass for restricted access.'
}
function help(topic){
  return Object.hasOwn(topics,topic)?topics[topic]:'bg help '+Object.keys(topics).join('|')
}
// Only pack known JSON responses. Never rewrite a text fragment, error or action receipt.
function pack(raw){
  const obj=JSON.parse(raw)
  for(const key of ['tabs','files','duplicates','rows','links','frames']){
    const rows=obj[key]
    if(!Array.isArray(rows)||rows.length<3||rows.some(row=>!row||Array.isArray(row)||typeof row!=='object'))continue
    const fields=Object.keys(rows[0])
    if(!rows.every(row=>Object.keys(row).length===fields.length&&fields.every(f=>Object.hasOwn(row,f))))continue
    const shared=fields.filter(f=>rows.every(r=>JSON.stringify(r[f])===JSON.stringify(rows[0][f])))
    const remaining=fields.filter(f=>!shared.includes(f))
    let packed={fields,values:rows.map(row=>fields.map(f=>row[f]))}
    if(shared.length&&remaining.length){
      const variant={common:Object.fromEntries(shared.map(f=>[f,rows[0][f]])),
        fields:remaining,values:rows.map(row=>remaining.map(f=>row[f]))}
      if(JSON.stringify(variant).length+12<JSON.stringify(packed).length)packed=variant
    }
    if(JSON.stringify(packed).length+12<JSON.stringify(rows).length)obj[key]=packed
  }
  return JSON.stringify(obj)
}
module.exports={help,pack}
