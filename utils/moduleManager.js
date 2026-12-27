import {beginTaskGeneration,wrapModuleClass} from './taskLifecycle.js'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { CORE_API, CORE_VERSION, root, storeDir, stateFile, readJson, writeJson, atomicWrite, sha256, managedPath, assertNoSymlink, validateCatalog, decodePackage, download, downloadPackage, setDownloadCancelCheck, downloadThreads } from './moduleStore.js'
/** 模块中心按游戏归类；未列出的新模块默认放入「其它」，不影响模块安装逻辑。 */
const MODULE_CATEGORY_META = Object.freeze({
  genshin: { label: '原神', description: '深渊、图鉴、配队与养成' },
  starrail: { label: '星铁', description: '深渊、图鉴与抽卡记录' },
  zzz: { label: '绝区零', description: '电量卡片与角色素材' },
  wuwa: { label: '鸣潮', description: '体力、兑换码与角色素材' },
  other: { label: '其它', description: '多游戏通用、账号与辅助功能' },
})
const MODULE_CATEGORY_BY_ID = Object.freeze({
  abyss_team: 'genshin', assets_bg: 'other', assets_gacha_hero: 'starrail', assets_waves: 'wuwa', assets_zzz: 'zzz',
  auto_sign: 'other', bbs_coin: 'other', captcha: 'other', coin_shop: 'other', del_ck: 'other',
  expedition_push: 'genshin', gs_all_abyss: 'genshin', gs_wiki: 'genshin', hard_team: 'genshin', hold_rate: 'genshin',
  nanoka: 'other', redeem: 'other', resin_push: 'other', resin_timer: 'genshin', role_combat: 'genshin', solver: 'other',
  sr_all_abyss: 'starrail', sr_gacha: 'starrail', sr_wiki: 'starrail', strategy: 'other', team_damage: 'genshin',
  tl: 'other', tmp_clean: 'other', waves: 'wuwa', ww_redeem: 'wuwa',
})
const moduleCategory = id => MODULE_CATEGORY_BY_ID[id] || 'other'
const moduleCategoryMeta = id => { const category = moduleCategory(id); return { category, ...MODULE_CATEGORY_META[category] } }
const key = Symbol.for('xhh-TL.module-manager.v1')
const runtimes = globalThis[key] || (globalThis[key] = new Map())
const runtime = runtimes.get(root) || { booted:false, running:{}, errors:{}, busy:false, progress:null, abort:false, abortReason:'' }
runtimes.set(root,runtime)
const catalogFile = path.join(root,'config','modules-catalog.json')
const cacheCatalogFile = path.join(storeDir,'catalog.json')
const journalFile = path.join(storeDir,'transaction.json')
const packageFile = m => path.join(storeDir,'packages',`${m.id}-${m.sha256}.xhmp`)
const legacyIds = ['tl','waves','resin_push','resin_timer','auto_sign','redeem','solver','captcha','bbs_coin','gs_all_abyss','abyss_team','hard_team','hold_rate','team_damage','role_combat','sr_all_abyss','sr_gacha','nanoka','tmp_clean','del_ck']
export function getCatalog() {
  if (runtime.catalog) return runtime.catalog
  try {runtime.catalog=validateCatalog(readJson(fs.existsSync(cacheCatalogFile)?cacheCatalogFile:catalogFile))}
  catch(error){if(!fs.existsSync(cacheCatalogFile))throw error;globalThis.logger?.warn?.('[xhh-TL] 缓存目录不兼容，使用内置目录');runtime.catalog=validateCatalog(readJson(catalogFile))}
  return runtime.catalog
}
function validateState(s) {
  const object=v=>v&&typeof v==='object'&&!Array.isArray(v)
  if(s?.schema!==1||!object(s.installed)||!Array.isArray(s.explicit))throw new Error('模块安装记录损坏，请从备份恢复')
  const validateSet=(items,explicit)=>{
    if(!object(items)||!Array.isArray(explicit)||Object.entries(items).some(([id,m])=>id!==m?.id))throw new Error('模块安装记录键值不匹配')
    validateCatalog({schema:1,coreApi:CORE_API,minCoreVersion:CORE_VERSION,minNodeVersion:'18.17.0',modules:Object.values(items)})
    if(explicit.some(id=>!Object.prototype.hasOwnProperty.call(items,id)))throw new Error('显式模块未在安装集内')
  }
  validateSet(s.installed,s.explicit)
  if(s.pending)validateSet(s.pending.target,s.pending.explicit)
  return s
}
/** 旧版安装痕迹：保存过锅巴配置、旧版业务文件还在，或 data 下有旧版用户数据。
 * 只认 config.yaml 会把「从没在锅巴保存过配置」的老用户当成全新安装，他们更新后会永远显示无需迁移、功能全丢。 */
const LEGACY_DATA = ['auto_sign.json','bbs_coin.json','deleted_ck.yaml','resin_push.json','resin_timer.json','sr_gacha_pools.json','MysCookie','tmp']
function hasLegacyInstall(){
  if(fs.existsSync(path.join(root,'config','config.yaml'))) return true
  try{
    const files=readJson(path.join(root,'config','legacy-files.json')).files||{}
    if(Object.keys(files).some(name=>{try{return fs.existsSync(path.join(root,...name.split('/')))}catch{return false}})) return true
  }catch{}
  const dataDir=path.join(root,'data')
  try{
    if(LEGACY_DATA.some(name=>fs.existsSync(path.join(dataDir,name)))) return true
    if(fs.readdirSync(dataDir).some(name=>name!=='module-manager'&&/\.ya?ml$/i.test(name))) return true
  }catch{}
  return false
}
export function getState(){
  const state=validateState(readJson(stateFile))
  // 已经误判成「无需迁移」且一个业务模块都没装的老用户，按数据痕迹纠正回待迁移。
  if(state.migration==='none'&&!legacyIds.some(id=>state.installed[id])&&hasLegacyInstall()){
    state.migration='required'
    writeJson(stateFile,state)
    globalThis.logger?.warn?.('[xhh-TL][模块迁移] 检测到旧版安装痕迹，已重新标记为待迁移')
  }
  return state
}
/** 在 config.yaml 自动创建之前调用；入口与锅巴共用。 */
export function initializeState(){
  if(fs.existsSync(stateFile)) return getState()
  const legacy=hasLegacyInstall()
  const state={schema:1,installed:{},explicit:[],pending:null,migration:legacy?'required':'none',lastError:''}
  assertNoSymlink(stateFile);fs.mkdirSync(storeDir,{recursive:true})
  let fd
  try{fd=fs.openSync(stateFile,'wx',0o600);fs.writeFileSync(fd,JSON.stringify(state,null,2));fs.fsyncSync(fd)}
  catch(error){if(error.code==='EEXIST')return getState();throw error}
  finally{if(fd!==undefined)fs.closeSync(fd)}
  return state
}
function dependencyClosure(ids,catalog=getCatalog()){
  const byId=new Map(catalog.modules.map(m=>[m.id,m])), result={}
  const visiting=new Set()
  function visit(id){
    if(result[id]) return
    if(visiting.has(id)) throw new Error('模块依赖成环')
    const m=byId.get(id)
    if(!m) throw new Error('未找到模块：'+id)
    visiting.add(id)
    for(const dep of m.dependencies) {
      visit(dep)
      if(m.dependencyVersions?.[dep] && result[dep].version!==m.dependencyVersions[dep]) throw new Error('模块依赖版本不匹配：'+id)
    }
    visiting.delete(id);result[id]=m
  }
  for(const id of ids) visit(id)
  return result
}
/** 远端目录没收录、但本地已安装的模块（自用/私有模块）：沿用安装记录，不因目录缺项被隐式卸载。 */
function localOnlyModules(installed,catalog){
  const known=new Set(catalog.modules.map(m=>m.id))
  return Object.values(installed||{}).filter(m=>m&&!known.has(m.id))
}
const LOCK_TTL = 10 * 60 * 1000
const STALL_LIMIT = 90 * 1000
const OPERATION_LIMIT = 20 * 60 * 1000
const STALL_TEXT = '模块下载长时间没有进展，已停止。请检查网络或配置下载代理后重试。'
const TIMEOUT_TEXT = '模块准备超过 20 分钟仍未完成，已停止。已下载的包会保留，下次操作继续用；请检查网络或配置下载代理后重试。'
async function exclusive(action){
  if(runtime.busy) throw new Error('模块操作进行中，请稍后再试')
  runtime.busy=true
  const lock=path.join(storeDir,'operation.lock')
  let descriptor, token
  try {
    assertNoSymlink(lock);fs.mkdirSync(storeDir,{recursive:true})
    try { descriptor=fs.openSync(lock,'wx',0o600) }
    catch(error) {
      if(error.code!=='EEXIST') throw error
      // 进程崩溃/被重启后锁文件会留在盘上，pid 还可能被别的进程复用 —— 超时或读不出来就直接接管。
      let owner
      try { owner=readJson(lock) } catch { owner=null }
      const stale=!Number.isFinite(owner?.at)||Date.now()-owner.at>LOCK_TTL
      let alive=!stale
      if(alive){ try {process.kill(owner.pid,0)} catch(e) {if(e.code==='ESRCH') alive=false} }
      if(alive) throw new Error('模块操作进行中，请稍后再试')
      fs.unlinkSync(lock);descriptor=fs.openSync(lock,'wx',0o600)
    }
    token=`${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2,8)}`
    fs.writeFileSync(descriptor,JSON.stringify({pid:process.pid,at:Date.now(),token}))
    return await action()
  } finally {
    if(descriptor!==undefined){
      fs.closeSync(descriptor)
      // 只删自己的锁：卡住的操作如果已被后来者接管，这里不能把新锁删掉。
      try { if(readJson(lock)?.token===token) fs.unlinkSync(lock) } catch {}
    }
    runtime.busy=false
  }
}
async function cachePackage(m){
  const file=packageFile(m)
  assertNoSymlink(file)
  if(fs.existsSync(file)){
    const cached=fs.readFileSync(file)
    // 缓存字节损坏才重新下载，下载并完整解包成功后才原子替换。
    if(cached.length===m.bytes && sha256(cached)===m.sha256){decodePackage(cached,m);return}
  }
  const bytes=await downloadPackage(m)
  decodePackage(bytes,m);atomicWrite(file,bytes)
}
/** 迁移要拉几十个包，串行时慢源会把整轮拖到几十分钟；三路并发只压在下载这一步。
 * 每完成一个包刷新进度，锅巴和模块中心都能看到；abort 由停滞检测/取消按钮置位。 */
async function cachePackages(mods){
  if(!mods.length)return
  const total=mods.length, totalBytes=mods.reduce((n,m)=>n+(m.bytes||0),0)
  let done=0, bytes=0
  const report=()=>{
    runtime.progress={done,total,bytes,totalBytes,updatedAt:Date.now()}
    runtime.operation=`正在下载模块 ${done}/${total}（${mb(bytes)} / ${mb(totalBytes)}）…`
  }
  report()
  let failure
  const queue=[...mods]
  const worker=async()=>{
    while(!failure&&!runtime.abort){
      const m=queue.shift()
      if(!m)return
      try{
        await cachePackage(m)
        done++;bytes+=m.bytes||0;report()
      }catch(error){failure=failure||error}
    }
  }
  const parallel=downloadThreads()
  await Promise.all(Array.from({length:Math.min(parallel,queue.length)},worker))
  runtime.progress=null
  if(runtime.abort)throw new Error(runtime.abortReason==='cancel'?'操作已取消':runtime.abortReason==='timeout'?TIMEOUT_TEXT:STALL_TEXT)
  if(failure)throw failure
}
const mb=bytes=>(bytes/1048576).toFixed(1)+' MB'
export async function refreshCatalog(){return exclusive(async()=>{
  const c=validateCatalog(JSON.parse((await download('catalog.json',4*1024*1024)).toString('utf8')))
  writeJson(cacheCatalogFile,c);runtime.catalog=c
  return '模块目录已刷新，请重新读取配置查看。'
})}
// 只重试本次启动确实失败的计划，不把未重启的正常计划或其它操作的错误当成失败。
function canRetry(state){
  return !!(state.pending && runtime.errors.boot && !fs.existsSync(journalFile))
}
function checkRecovery(){
  if(fs.existsSync(journalFile)) throw new Error('上次模块事务未恢复，请保留备份，检查磁盘空间和写入权限后重启。')
}
async function retryPending(state){
  checkRecovery()
  if(!canRetry(state)) throw new Error('没有需要重试的模块变更。')
  const {target}=state.pending
  await cachePackages(Object.values(target).filter(m=>state.installed[m.id]?.sha256!==m.sha256))
  planFiles(state,target)
  state.lastError=''
  writeJson(stateFile,state)
  delete runtime.errors.boot
  return '原计划已重新校验，请重启机器人使变更生效。'
}
/** 指令统一更新：同一把锁内刷新目录并准备全部已安装模块，包含共享依赖。 */
async function prepareInstalledUpdates(){return exclusive(async()=>{
  const state=initializeState()
  checkRecovery()
  if(canRetry(state))return retryPending(state)
  if(state.pending)throw new Error('已有待重启的模块变更，请先重启机器人，再发送 #小火花更新。')
  if(state.migration==='required')throw new Error('请先在锅巴完成旧版模块迁移，再发送 #小火花更新。')
  const catalog=validateCatalog(JSON.parse((await download('catalog.json',4*1024*1024)).toString('utf8')))
  if(runtime.abort)throw new Error(runtime.abortReason==='cancel'?'操作已取消':runtime.abortReason==='timeout'?TIMEOUT_TEXT:STALL_TEXT)
  const ids=Object.keys(state.installed)
  // 远端目录没有的本地模块原样保留：不隐式卸载，也不阻塞其余模块更新。
  const local=localOnlyModules(state.installed,catalog)
  const effective=local.length?{...catalog,modules:[...catalog.modules,...local]}:catalog
  // 以全部已安装项为根，保留被关闭的模块与孤立共享依赖，不安装无关可选模块。
  const target=dependencyClosure(ids,effective)
  const changed=Object.values(target).filter(m=>state.installed[m.id]?.sha256!==m.sha256)
  writeJson(cacheCatalogFile,catalog);runtime.catalog=catalog
  if(!ids.length)return '当前未安装业务模块，无需更新模块。'
  const localNote=local.length?`（${local.map(m=>m.label).join('、')} 不在远程目录，已保持本地安装）`:''
  if(!changed.length)return `已检查远程目录，所有已安装模块均为最新版本。${localNote}`
  await cachePackages(changed)
  planFiles(state,target)
  // 下载全部成功后才写 pending；失败仍保留原安装状态和已下载缓存。
  state.pending={target,explicit:[...state.explicit],action:'update',requestedAt:new Date().toISOString()};state.lastError=''
  writeJson(stateFile,state)
  return `已准备 ${changed.length} 个模块更新：${changed.map(m=>m.label).join('、')}。重启机器人后生效。${localNote}`
})}

/** 复用面板的进度、取消、超时与跨进程锁；等到实际准备结束再回复指令。 */
export async function updateInstalledModules(){
  startOperation('updateAll')
  await runtime.operationPromise
  if(runtime.operationState!=='success')throw new Error(runtime.operation||'模块更新失败，请稍后重试。')
  return runtime.operation
}
function operationIds(id){
  // 锅巴按钮会把多选数组插值成逗号串（模块 id 只含小写字母、数字和下划线），两种形态都要吃。
  const list=Array.isArray(id)?id:[id]
  return [...new Set(list.flatMap(v=>String(v==null?'':v).split(',')).map(v=>v.trim()).filter(Boolean))]
}
function calculateOperation(state,action,id){
  if(!['install','uninstall','update','migrate'].includes(action)) throw new Error('未知模块操作')
  const ids=operationIds(id)
  const catalog=getCatalog()
  const previous=state.pending?.target||state.installed
  const installedList=Object.values(previous)
  // 远端目录缺项时沿用本地安装记录里的定义，已装的本地模块仍可查看、卸载。
  const find=item=>catalog.modules.find(m=>m.id===item)||previous[item]
  const labelOf=item=>find(item)?.label||item
  if(action!=='migrate'){
    if(!ids.length) throw new Error('请选择可管理的模块')
    for(const item of ids) if(!find(item)||find(item).internal) throw new Error('请选择可管理的模块')
  }
  if(state.migration==='required' && action!=='migrate') throw new Error('请先完成旧版功能迁移')
  let explicit=[...(state.pending?.explicit||state.explicit)]
  if(action==='migrate'){
    if(state.migration!=='required') throw new Error('无需迁移旧版功能。')
    explicit=[...legacyIds,...catalog.modules.filter(m=>m.legacyResource).map(m=>m.id)]
  }else if(action==='install'){
    for(const item of ids){
      if(previous[item]){
        const pendingInstall=state.pending&&!state.installed[item]
        throw new Error(pendingInstall?`${labelOf(item)} 已安排安装，重启机器人后生效。`:`${labelOf(item)} 已安装，无需重复安装。`)
      }
      if(!explicit.includes(item)) explicit.push(item)
    }
  }else if(action==='uninstall'){
    for(const item of ids){
      if(!previous[item]){
        const pendingRemoval=!!(state.pending&&state.installed[item])
        throw new Error(pendingRemoval?`${labelOf(item)} 已安排卸载，重启机器人后生效。`:`${labelOf(item)} 未安装，无需卸载。`)
      }
    }
    explicit=explicit.filter(v=>!ids.includes(v))
    // 依赖检查要用「已安装版本」的定义：catalog 更新过而旧模块还没更新时，按新定义放行卸载会把它的依赖抽走。
    const retained=dependencyClosure(explicit,{modules:installedList})
    for(const item of ids) if(retained[item]) throw new Error('请先卸载依赖它的模块：'+explicit.filter(v=>dependencyClosure([v],{modules:installedList})[item]).map(labelOf).join('、'))
  }else{
    for(const item of ids){
      if(!previous[item]) throw new Error(`请先安装 ${labelOf(item)}`)
      if(previous[item].sha256===find(item).sha256){
        const pendingUpdate=!!(state.pending&&state.installed[item]&&state.installed[item].sha256!==previous[item].sha256)
        throw new Error(pendingUpdate?`${labelOf(item)} 已安排更新，重启机器人后生效。`:`${labelOf(item)} 已是最新版本。`)
      }
    }
  }
  const refreshIds=action==='update'?new Set(ids.flatMap(item=>Object.keys(dependencyClosure([item])))):new Set()
  // 更新共享依赖时同步准备依赖它的已安装模块，避免跨版本调用断裂。
  const available=catalog.modules
  // 远端目录没有的已装模块（自用/私有）沿用安装记录里的版本，只保留、不更新。
  const local=localOnlyModules(previous,catalog)
  let candidates
  for(let round=0;round<=available.length;round++) {
    candidates=[...available.map(m=>previous[m.id]&&!refreshIds.has(m.id)?previous[m.id]:m),...local]
    const selected=new Map(candidates.map(m=>[m.id,m]))
    let expanded=false
    for(const m of candidates) if(previous[m.id]||explicit.includes(m.id)) for(const dep of m.dependencies) {
      if(m.dependencyVersions?.[dep] && selected.get(dep)?.version!==m.dependencyVersions[dep]) {
        for(const related of Object.keys(dependencyClosure([m.id],{modules:candidates}))) if(!refreshIds.has(related)){refreshIds.add(related);expanded=true}
      }
    }
    if(!expanded) break
  }
  const target=dependencyClosure(explicit,{modules:candidates})
  return {target,explicit}
}
export async function queueOperation(action,id){return exclusive(async()=>{
  const state=initializeState()
  checkRecovery()
  if(action==='retry')return retryPending(state)
  if(action==='cancel'){
    state.pending=null;state.lastError='';writeJson(stateFile,state)
    delete runtime.errors.boot
    return '待重启变更已取消。'
  }
  if(canRetry(state))throw new Error('请先重试或取消上次失败的模块变更。')
  const {target,explicit}=calculateOperation(state,action,id)
  await cachePackages(Object.values(target).filter(m=>state.installed[m.id]?.sha256!==m.sha256))
  planFiles(state,target)
  state.pending={target,explicit,action,requestedAt:new Date().toISOString()};state.lastError=''
  writeJson(stateFile,state)
  const labels=Object.values(target).filter(m=>state.installed[m.id]?.sha256!==m.sha256).map(m=>m.label)
  return action==='uninstall'?'已安排卸载，重启机器人后生效；配置和用户数据保留。'+(operationIds(id).some(item=>getCatalog().modules.find(m=>m.id===item)?.legacyResource)?'素材包卸载后，相关卡片会缺少对应背景或立绘。':''):`已准备${labels.length?'：'+labels.join('、'):''}。重启机器人后生效。`
})}

function fileMap(installed){
  const map=new Map()
  for(const m of Object.values(installed)) for(const f of m.files){
    if(map.has(f.path)) throw new Error('安装文件归属冲突：'+f.path)
    map.set(f.path,{...f,module:m})
  }
  return map
}
function restoreJournal(j){
  if(j.schema!==1 || !Array.isArray(j.files) || !/^[a-zA-Z0-9_-]+$/.test(j.id)) throw new Error('模块事务日志损坏')
  for(const item of j.files){
    const target=managedPath(item.path)
    if(item.existed){
      const file=path.join(storeDir,'rollback',j.id,sha256(item.path)+'.bin')
      assertNoSymlink(file)
      const bytes=fs.readFileSync(file)
      if(sha256(bytes)!==item.sha256) throw new Error('模块恢复备份损坏')
      atomicWrite(target,bytes)
    }else if(fs.existsSync(target)) fs.unlinkSync(target)
  }
  writeJson(stateFile,j.previous)
}
function finishJournal(j){
  if(!/^[a-zA-Z0-9_-]+$/.test(j.id)) throw new Error('事务标识无效')
  if(fs.existsSync(journalFile)) fs.unlinkSync(journalFile)
  const dir=path.join(storeDir,'rollback',j.id)
  assertNoSymlink(dir);fs.rmSync(dir,{recursive:true,force:true})
}
function recoverTransaction(){
  if(!fs.existsSync(journalFile)) return
  const j=readJson(journalFile),s=getState()
  if(s.transactionId!==j.id) restoreJournal(j)
  finishJournal(j)
}
// 仅更新已有文本文件时兼容 LF / CRLF。必须能还原成清单的精确字节，不忽略空白、BOM 或内容差异。
function matchesLineEndings(name,bytes,old,next){
  if(!old || !next || bytes.length>8*1024*1024 || !/\.(?:html|css|js|json|mjs|svg)$/i.test(name) || bytes.includes(0))return false
  const text=bytes.toString('utf8')
  if(!bytes.equals(Buffer.from(text)))return false
  const lf=text.replace(/\r\n/g,'\n')
  if(lf.includes('\r'))return false
  return [lf,lf.replace(/\n/g,'\r\n')].some(value=>{
    if(value===text)return false
    const digest=sha256(value)
    return digest===old.sha256 || digest===next.sha256
  })
}
// 排队前检查一次，启动时再检查。所有冲突排查完再创建回滚文件。
function planFiles(state,target){
  const old=fileMap(state.installed),next=fileMap(target),files=[]
  for(const name of new Set([...old.keys(),...next.keys()])){
    const before=old.get(name),after=next.get(name)
    if(before?.sha256===after?.sha256)continue
    const file=managedPath(name),existed=fs.existsSync(file)
    let hash=''
    if(existed){
      const bytes=fs.readFileSync(file);hash=sha256(bytes)
      if(hash===after?.sha256)continue
      if(before){
        if(hash!==before.sha256 && !matchesLineEndings(name,bytes,before,after)){
          throw new Error('模块文件有本地修改：'+name+'。请先备份，再移出插件目录或恢复原版后重试。')
        }
      }else{
        const baseline=state.migration==='required'?readJson(path.join(root,'config','legacy-files.json')).files:{}
        if(hash!==baseline[name])throw new Error('安装目标存在自定义文件：'+name+'。请先备份并移出插件目录后重试。')
      }
    }
    files.push({path:name,existed,sha256:hash})
  }
  return files
}
function applyPending(){
  recoverTransaction()
  const state=getState()
  if(!state.pending) return state
  const {target}=state.pending
  // 即使磁盘已经是目标内容，也要验证整包。
  for(const m of Object.values(target)) if(state.installed[m.id]?.sha256!==m.sha256){
    const file=packageFile(m)
    assertNoSymlink(file)
    if(!fs.existsSync(file)) throw new Error(`模块包缓存缺失（${m.label}），请重试以重新下载。`)
    decodePackage(fs.readFileSync(file),m)
  }
  const files=planFiles(state,target),next=fileMap(target),touched=files.map(f=>f.path)
  const journal={schema:1,id:Date.now().toString(36),previous:state,files}
  for(const item of files) if(item.existed){
    const bytes=fs.readFileSync(managedPath(item.path))
    if(sha256(bytes)!==item.sha256)throw new Error('模块文件在更新期间发生变化，请重试。')
    atomicWrite(path.join(storeDir,'rollback',journal.id,sha256(item.path)+'.bin'),bytes)
  }
  writeJson(journalFile,journal)
  try{
    const changed=new Set(touched)
    for(const m of Object.values(state.pending.target)){
      if(state.installed[m.id]?.sha256===m.sha256) continue
      for(const [name,data] of decodePackage(fs.readFileSync(packageFile(m)),m)) if(changed.has(name)) atomicWrite(managedPath(name),data)
    }
    for(const name of touched) if(!next.has(name)&&fs.existsSync(managedPath(name))) fs.unlinkSync(managedPath(name))
    const result={...state,installed:state.pending.target,explicit:state.pending.explicit,pending:null,migration:'complete',lastError:'',transactionId:journal.id}
    writeJson(stateFile,result)
    // 状态已提交且不再需要回滚后，回收所有未引用版本（包括历史升级残留）。
    // 清理失败只记日志，不能把已经提交的事务回滚。
    try {
      const retained=new Set(Object.values(result.installed).map(m=>path.basename(packageFile(m))))
      const cacheDir=path.join(storeDir,'packages');assertNoSymlink(cacheDir)
      if(fs.existsSync(cacheDir)) for(const name of fs.readdirSync(cacheDir)) {
        if(!/^[a-z][a-z0-9_]{0,63}-[a-f0-9]{64}\.xhmp$/.test(name)||retained.has(name)) continue
        try {const file=path.join(cacheDir,name);assertNoSymlink(file);fs.unlinkSync(file)}
        catch(error) {if(error.code!=='ENOENT') globalThis.logger?.warn?.('[xhh-TL] 模块缓存清理失败',error)}
      }
    } catch(error) {globalThis.logger?.warn?.('[xhh-TL] 模块缓存清理失败',error)}
    try { finishJournal(journal) } catch(error) { globalThis.logger?.warn?.('[xhh-TL] 模块事务清理待下次启动完成',error) }
    return result
  }catch(e){restoreJournal(journal);finishJournal(journal);throw e}
}
export async function prepareLegacyMigration(){
  if(runtime.booted||runtime.migrationAttempted) return
  runtime.migrationAttempted=true
  const state=initializeState()
  if(state.migration==='required'&&!state.pending){
    try { await queueOperation('migrate') }
    catch(error){ globalThis.logger?.error?.('[xhh-TL] 旧版迁移待重试',error);state.lastError=String(error.message);writeJson(stateFile,state) }
  }
}
export function bootModules(){
  if(runtime.booted) return runtime.running
  initializeState()
  try{runtime.running=applyPending().installed}
  catch(e){
    const reason={
      ENOSPC:'磁盘空间不足，请腾出空间后重试。',
      EACCES:'请检查插件目录的读写权限后重试。',
      EPERM:'请检查文件占用和插件目录的写入权限后重试。',
      EBUSY:'文件正被占用，请解除占用后重试。',
      EROFS:'插件目录为只读，请恢复写入权限后重试。',
    }[e.code]||e.message
    runtime.errors.boot=reason
    globalThis.logger?.error?.('[xhh-TL][模块启动]',e)
    const state=getState();state.lastError=reason
    try{writeJson(stateFile,state)}catch(error){globalThis.logger?.error?.('[xhh-TL] 无法保存启动错误',error)}
    // 未能恢复的事务可能留下混合版本，不能继续注册业务；核心管理入口仍可用。
    runtime.running=fs.existsSync(journalFile)?{}:state.installed
  }
  runtime.booted=true
  return runtime.running
}
export function isInstalled(id){return !!(runtime.booted?runtime.running:initializeState().installed)[id]}
export function moduleError(id){return runtime.errors[id]||''}
export function recordModuleError(id,error){
  runtime.errors[id]=String(error?.message||error)
  globalThis.logger?.error?.(`[xhh-TL][${id}] 模块未加载`,error)
}
/** 帮助仅列出本进程实际注册的功能；修改开关不能凭空创建类或任务。 */
export function isModuleLoaded(id){
  if(!runtime.appsLoaded) return isInstalled(id)
  const visited=new Set()
  const ready=key=>{
    if(visited.has(key)) return true
    visited.add(key)
    const m=runtime.running[key]
    if(!m||runtime.errors[key]) return false
    if(m.entries.length&&!runtime.loaded?.[key]) return false
    return m.dependencies.every(ready)
  }
  return ready(id)
}
export async function loadModuleApps(isEnabled){
  const installed=bootModules(),apps={}
  runtime.appsLoaded=false;runtime.loaded={}
  const generation=beginTaskGeneration()
  for(const m of Object.values(installed)){
    if(!m.entries.length||(!m.internal&&!isEnabled(m.id))) continue
    try{
      const deps=dependencyClosure([m.id],{modules:Object.values(installed)})
      for(const dep of Object.values(deps)){
        if(dep.requiresMiao&&!fs.existsSync(path.join(root,'..','miao-plugin','models','index.js'))) throw new Error('请先安装 miao-plugin')
        for(const f of dep.files) if(!fs.existsSync(managedPath(f.path))) throw new Error('模块文件缺失：'+f.path)
      }
      if(deps.shared_account) await import(pathToFileURL(managedPath('utils/ckAutoRefresh.js')).href)
      const moduleApps={}
      for(const entry of m.entries){
        const mod=await import(pathToFileURL(managedPath(entry.path)).href)
        if(typeof mod[entry.export]!=='function') throw new Error('模块入口导出无效')
        moduleApps[m.id+'_'+entry.export]=wrapModuleClass(mod[entry.export],m.id,generation,isEnabled)
      }
      Object.assign(apps,moduleApps);runtime.loaded[m.id]=true
      delete runtime.errors[m.id]
    }catch(e){recordModuleError(m.id,e)}
  }
  runtime.appsLoaded=true
  return apps
}
export function moduleSnapshot(enabled=()=>true){
  const state=initializeState(), catalog=getCatalog()
  // 已安装但不在远端目录的本地模块也列出来，可正常查看与卸载。
  const all=[...catalog.modules,...localOnlyModules(state.installed,catalog)]
  const modules=all.filter(m=>!m.internal).map(m=>{
    const active=state.installed[m.id],target=state.pending?.target[m.id]
    let status=active?(enabled(m.id)?'installed':'disabled'):'available'
    if(runtime.errors[m.id]) status='failed'
    if(state.pending){
      if(!active&&target) status='pending-install'
      else if(active&&!target) status='pending-uninstall'
      else if(active&&target&&active.sha256!==target.sha256) status='pending-update'
    }
    const closure=Object.values(dependencyClosure([m.id],{modules:all}))
    const category = moduleCategoryMeta(m.id)
    return {id:m.id,label:m.label,description:m.description,category:category.category,categoryLabel:category.label,
      categoryDescription:category.description,isAsset:!!m.legacyResource,
      installed:!!active,status,version:active?.version||'',latestVersion:m.version,
      updateAvailable:!!active&&active.sha256!==m.sha256,
      error:runtime.errors[m.id]||'',
      dependencies:[...new Set(m.dependencies.map(id=>all.find(x=>x.id===id)?.label||id))],
      bytes:closure.reduce((sum,x)=>sum+x.bytes,0),
      requiresMiao:closure.some(x=>x.requiresMiao),
    }
  })
  return {modules,categories:MODULE_CATEGORY_META,busy:runtime.busy,operation:{status:runtime.operationState||'idle',message:operationStatus(),action:runtime.action||'',moduleId:runtime.moduleId||''},
    pending:!!state.pending,migrationRequired:state.migration==='required',canRetry:canRetry(state),
    hasError:!!(runtime.errors.boot||state.lastError),bootError:userFacingError(runtime.errors.boot),
    lastErrorMessage:userFacingError(runtime.errors.boot||state.lastError)}
}
const STATE_LABELS={installed:'已安装',disabled:'已关闭',available:'未安装',failed:'加载失败','pending-install':'待重启安装','pending-uninstall':'待重启卸载','pending-update':'待重启更新'}
export function moduleOverview(enabled=()=>true){
  const snapshot=moduleSnapshot(enabled)
  const head=[]
  // 启动事务失败时所有模块都会「已安装但不工作」，必须把原因直接摆出来，不能只留在日志里。
  if(snapshot.hasError) head.push('模块操作失败：'+(snapshot.lastErrorMessage||'请查看启动日志。'))
  if(snapshot.operation.message) head.push(snapshot.operation.message)
  const rows=snapshot.modules.map(m=>{
    // 兼容入口也要一眼看出模块有新版：已安装但哈希对不上时标「可更新」，别只靠版本号差异
    const label=snapshot.canRetry&&m.status.startsWith('pending-')?'等待重试':m.status==='installed'&&m.updateAvailable?'可更新':STATE_LABELS[m.status]
    return {m,label}
  })
  // textarea 是纯文本：按显示宽度用全角空格补齐（中文 2、英文数字 1），让状态列和版本列竖向对齐。
  // 不用普通空格是因为比例字体下空格和汉字宽度不等，补了也对不齐。
  const width=s=>[...String(s)].reduce((n,ch)=>n+(ch.charCodeAt(0)>0x2e7f?2:1),0)
  const pad=(s,target)=>{let out=String(s),w=width(out);for(;w+2<=target;w+=2)out+='\u3000';if(w<target)out+=' ';return out}
  const nameW=Math.max(0,...rows.map(r=>width(r.m.label)))+2
  const stateW=Math.max(0,...rows.map(r=>width(r.label)))+2
  const indent='\u3000'.repeat(Math.ceil(nameW/2))
  return (head.length?head.join('\n\n')+'\n\n':'')+rows.map(({m,label})=>
    `${pad(m.label,nameW)}｜${pad(label,stateW)}｜${m.version||'—'} → ${m.latestVersion}${m.dependencies.length?'\n'+indent+'依赖：'+m.dependencies.join('、'):''}`).join('\n')
}
export function previewOperation(action,id){
  // 取消是唯一在忙碌时也要放行的动作：下载卡住时用户总得有条退路。
  if(runtime.busy&&action!=='cancel') throw new Error(runtime.progress?runtime.operation:'模块操作进行中，请稍后再试')
  const state=initializeState()
  if(action==='refresh')return {action,changes:[],downloadBytes:0}
  checkRecovery()
  if(action==='retry'){
    if(!canRetry(state))throw new Error('没有需要重试的模块变更。')
    const changes=Object.values(state.pending.target).filter(m=>state.installed[m.id]?.sha256!==m.sha256)
      .map(m=>({id:m.id,label:m.label,action:state.installed[m.id]?'update':'install'}))
    for(const m of Object.values(state.installed))if(!state.pending.target[m.id])changes.push({id:m.id,label:m.label,action:'uninstall'})
    return {action,changes}
  }
  if(action==='updateAll'){
    if(state.pending&&!canRetry(state))throw new Error('已有待重启的模块变更，请先重启机器人，再发送 #小火花更新。')
    if(state.migration==='required'&&!canRetry(state))throw new Error('请先在锅巴完成旧版模块迁移，再发送 #小火花更新。')
    return {action,changes:[],downloadBytes:0}
  }
  if(action==='cancel')return {action,changes:[],downloadBytes:0}
  if(canRetry(state))throw new Error('请先重试或取消上次失败的模块变更。')
  const {target}=calculateOperation(state,action,id)
  const changes=[],previous=state.pending?.target||state.installed
  let downloadBytes=0
  for(const m of Object.values(target)){
    if(previous[m.id]?.sha256!==m.sha256)changes.push({id:m.id,label:m.label,action:previous[m.id]?'update':'install'})
    if(state.installed[m.id]?.sha256!==m.sha256&&!fs.existsSync(packageFile(m)))downloadBytes+=m.bytes
  }
  for(const m of Object.values(previous))if(!target[m.id])changes.push({id:m.id,label:m.label,action:'uninstall'})
  return {action,changes,downloadBytes}
}

/** 锅巴请求只提交后台操作，避免大包下载超过面板 HTTP 超时。 */
export function startOperation(action,id){
  if(!['install','uninstall','update','updateAll','migrate','cancel','refresh','retry'].includes(action)) throw new Error('未知模块操作')
  if(runtime.busy){
    if(action!=='cancel') throw new Error(runtime.progress?runtime.operation:'模块操作进行中，请稍后再试')
    // 正在下载时点取消：先让后台停下，等它退出后再取消待重启变更。
    runtime.abort=true;runtime.abortReason='cancel'
    runtime.operation='正在停止当前模块操作，请稍候…'
    return runtime.operation
  }
  const ids=operationIds(id)
  if(['install','uninstall','update'].includes(action)){
    const state=getState(), previous=state.pending?.target||state.installed
    const manageable=item=>{const m=getCatalog().modules.find(x=>x.id===item)||previous[item];return !!m&&!m.internal}
    if(!ids.length||ids.some(item=>!manageable(item))) throw new Error('请选择可管理的模块')
  }
  previewOperation(action,ids)
  runtime.operationState='running';runtime.action=action;runtime.moduleId=ids.join(',')
  runtime.operation='正在准备模块变更…'
  runtime.abort=false;runtime.abortReason='';runtime.progress=null
  setDownloadCancelCheck(()=>runtime.abort)
  const task=action==='refresh'?refreshCatalog():action==='updateAll'?prepareInstalledUpdates():queueOperation(action,id)
  const startedAt=Date.now()
  const watchdog=setInterval(()=>{
    if(runtime.operationState!=='running'||runtime.abort){clearInterval(watchdog);return}
    const last=runtime.progress?.updatedAt||startedAt
    if(Date.now()-startedAt>OPERATION_LIMIT){
      runtime.abort=true;runtime.abortReason='timeout';runtime.operationState='failed';runtime.operation=TIMEOUT_TEXT
      globalThis.logger?.error?.('[xhh-TL][模块后台操作] 超过总时限，已请求停止')
    }else if(Date.now()-last>STALL_LIMIT){
      runtime.abort=true;runtime.abortReason='stall';runtime.operationState='failed';runtime.operation=STALL_TEXT
      globalThis.logger?.error?.('[xhh-TL][模块后台操作] 下载长时间无进展，已请求停止')
    }
  },10_000)
  runtime.operationPromise=task.then(message=>{runtime.operation=message;runtime.operationState='success'}).catch(error=>{
    const stopped={cancel:'当前模块操作已停止，请稍候再试。',timeout:TIMEOUT_TEXT,stall:STALL_TEXT}[runtime.abortReason]
    runtime.operationState='failed'
    runtime.operation=stopped||userFacingError(error)||'模块操作失败，请查看日志后重试。'
    globalThis.logger?.error?.('[xhh-TL][模块后台操作]',error)
    // 用户主动取消不是故障，不写进「上次操作失败」。
    if(runtime.abortReason!=='cancel'){
      try{const s=getState();s.lastError=stopped||String(error.message);writeJson(stateFile,s)}catch{}
    }
  }).finally(()=>{
    clearInterval(watchdog)
    setDownloadCancelCheck(null)
    runtime.abort=false
    runtime.abortReason=''
    runtime.progress=null
  })
  return runtime.operation
}
export function operationStatus(){return runtime.operation||''}
/** 能直接展示给用户的错误；其余技术错误只写日志。两个锅巴入口共用这一份判据，避免再出现一边认得一边不认得。 */
const USER_ERROR = [
  /^(请选择|请先|模块操作进行中|未知模块操作|无需迁移)/,
  /^(所有下载源都失败了|模块下载被平台拦截|模块包校验失败)/,
  /^(模块文件有本地修改|安装目标存在自定义文件)/,
]
// 插件主动抛的都是中文提示，英文堆栈、文件路径、超长内容才该留在日志里。
const TECH_ERROR = /[\r\n]|\bat\s+\S+\s+\(|\.js:\d|ENOENT|EPERM|EACCES|ECONN|Cannot read|is not a function|undefined is not/
export function userFacingError(error) {
  const text = String(typeof error === 'string' ? error : error?.message || '').trim()
  if (!text || TECH_ERROR.test(text) || text.length>320) return ''
  if (USER_ERROR.some(pattern => pattern.test(text))) return text
  if (text.length <= 160 && /^[\u4e00-\u9fa5]/.test(text) && !TECH_ERROR.test(text)) return text
  return ''
}
