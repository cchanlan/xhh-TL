import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import vm from 'node:vm'
import zlib from 'node:zlib'
import {fileURLToPath} from 'node:url'
import {CORE_API,CORE_VERSION,decodePackage,sha256,validateCatalog} from '../utils/moduleStore.js'

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..')
const source=fs.readFileSync(path.join(root,'utils/moduleManager.js'),'utf8')
  .replace(/^import .*$/gm,'').replace(/export (async )?function/g,'$1function')
const template='resources/fixture.html',code='utils/fixture.js'
const contents={old:{[template]:'old-template\nline',[code]:'old-code'},next:{[template]:'new-template\nline',[code]:'new-code'}}
function bundle(version,files){
  const payload={schema:1,id:'fixture',version,files:Object.entries(files).map(([path,text])=>({path,content:Buffer.from(text).toString('base64')}))}
  const bytes=zlib.gzipSync(JSON.stringify(payload))
  return {bytes,meta:{id:'fixture',label:'fixture',version,coreApi:CORE_API,minCoreVersion:CORE_VERSION,minNodeVersion:'18.17.0',internal:false,dependencies:[],entries:[],files:Object.entries(files).map(([path,text])=>({path,size:Buffer.byteLength(text),sha256:sha256(Buffer.from(text))})),package:`packages/fixture/${version}.xhmp`,bytes:bytes.length,sha256:sha256(bytes)}}
}
function setup({current=contents.old[template],uninstall=false,corrupt=false,failWrite=false,missing=false}={}){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'xhh-apply-'))
  // 生产文件辅助函数绑定真实插件根；夹具只替换该边界，包校验和完整更新事务使用原实现。
  const assertNoSymlink=name=>{assert.ok(path.resolve(name).startsWith(dir+path.sep));let current=dir;for(const part of path.relative(dir,name).split(path.sep)){current=path.join(current,part);if(fs.existsSync(current))assert.equal(fs.lstatSync(current).isSymbolicLink(),false)}}
  const atomicWrite=(name,bytes)=>{assertNoSymlink(name);fs.mkdirSync(path.dirname(name),{recursive:true});const temp=name+'.fixture.tmp';fs.writeFileSync(temp,bytes);fs.renameSync(temp,name)}
  const readJson=name=>{assertNoSymlink(name);return JSON.parse(fs.readFileSync(name,'utf8'))}
  const writeJson=(name,data)=>atomicWrite(name,JSON.stringify(data))
  const storeDir=path.join(dir,'data/module-manager'),stateFile=path.join(storeDir,'state.json')
  const old=bundle('2.1.0',contents.old),next=bundle('2.1.1',contents.next)
  const initial={schema:1,installed:{fixture:old.meta},explicit:['fixture'],pending:{action:uninstall?'uninstall':'update',target:uninstall?{}:{fixture:next.meta},explicit:uninstall?[]:['fixture'],requestedAt:'2026-12-11T12:00:00.000Z'},migration:'complete',lastError:''}
  writeJson(stateFile,initial)
  writeJson(path.join(dir,'config/modules-catalog.json'),{schema:1,coreApi:CORE_API,minCoreVersion:CORE_VERSION,minNodeVersion:'18.17.0',modules:[next.meta]})
  for(const [name,text] of Object.entries(contents.old))atomicWrite(path.join(dir,name),text)
  atomicWrite(path.join(dir,template),current)
  if(!uninstall&&!missing){const bytes=Buffer.from(next.bytes);if(corrupt)bytes[0]^=1;atomicWrite(path.join(storeDir,'packages',`fixture-${next.meta.sha256}.xhmp`),bytes)}
  let failed=false
  const downloads=[]
  const context={fs,path,process,Buffer,setInterval,clearInterval,downloadThreads:()=>1,setDownloadCancelCheck(){},downloadPackage:async m=>{downloads.push(m.id);return next.bytes},root:dir,storeDir,stateFile,readJson,writeJson,sha256,decodePackage,validateCatalog,CORE_API,CORE_VERSION,assertNoSymlink,
    atomicWrite:(name,bytes)=>{if(failWrite&&!failed&&name===path.join(dir,code)&&String(bytes)===contents.next[code]){failed=true;throw new Error('fixture write failed')}atomicWrite(name,bytes)},
    managedPath:name=>{const target=path.resolve(dir,name);assert.ok(target.startsWith(dir+path.sep));return target},beginTaskGeneration:()=>{},wrapModuleClass:x=>x,logger:{warn(){},error(){}}}
  vm.createContext(context)
  vm.runInContext(source+';globalThis.api={bootModules,getState,moduleSnapshot,queueOperation,previewOperation,updateInstalledModules};',context)
  return {initial,dir,storeDir,old,next,downloads,...context.api,state:()=>readJson(stateFile),read:name=>fs.readFileSync(path.join(dir,name),'utf8'),clean:()=>{assert.ok(dir.startsWith(path.join(os.tmpdir(),'xhh-apply-')));fs.rmSync(dir,{recursive:true,force:true})}}
}
async function fixture(options,fn){const h=setup(options);try{await fn(h)}finally{h.clean()}}

test('旧版原件仍可通过完整包校验正常更新',()=>fixture({},h=>{
  h.bootModules();assert.equal(h.state().installed.fixture.version,'2.1.1');assert.equal(h.state().pending,null);assert.equal(h.state().lastError,'')
  assert.equal(h.read(template),contents.next[template]);assert.equal(h.read(code),contents.next[code])
}))
test('已与目标包一致的模板不误报自定义，剩余文件与安装状态正常更新',()=>fixture({current:contents.next[template]},h=>{
  h.bootModules();assert.equal(h.state().installed.fixture.version,'2.1.1');assert.equal(h.state().pending,null);assert.equal(h.state().lastError,'')
  assert.equal(h.read(template),contents.next[template]);assert.equal(h.read(code),'new-code');assert.deepEqual(h.state().explicit,['fixture'])
  assert.equal(fs.existsSync(path.join(h.storeDir,'transaction.json')),false)
}))
test('与旧版和目标都不同的自定义模板仍阻止整批更新',()=>fixture({current:'custom-template'},h=>{
  h.bootModules();assert.match(h.state().lastError,/模块文件有本地修改/);assert.equal(h.state().installed.fixture.version,'2.1.0');assert.deepEqual(h.state().pending,h.initial.pending)
  assert.equal(h.read(template),'custom-template');assert.equal(h.read(code),'old-code');assert.equal(fs.existsSync(path.join(h.storeDir,'transaction.json')),false)
}))
test('卸载不会放行与已装原件不同的模板',()=>fixture({current:contents.next[template],uninstall:true},h=>{
  h.bootModules();assert.match(h.state().lastError,/模块文件有本地修改/);assert.equal(h.state().installed.fixture.version,'2.1.0');assert.deepEqual(h.state().pending,h.initial.pending)
  assert.equal(h.read(template),contents.next[template]);assert.equal(h.read(code),'old-code')
}))
test('模板已是目标内容也不能跳过目标包完整性校验',()=>fixture({current:contents.next[template],corrupt:true},h=>{
  h.bootModules();assert.match(h.state().lastError,/模块包校验失败/);assert.equal(h.state().installed.fixture.version,'2.1.0');assert.deepEqual(h.state().pending,h.initial.pending)
  assert.equal(h.read(template),contents.next[template]);assert.equal(h.read(code),'old-code')
}))
test('模板已是目标内容但缓存缺失时仍保留待更新状态',()=>fixture({current:contents.next[template],missing:true},h=>{
  h.bootModules();assert.match(h.state().lastError,/模块包缓存缺失/);assert.equal(h.state().installed.fixture.version,'2.1.0');assert.deepEqual(h.state().pending,h.initial.pending)
  assert.equal(h.read(template),contents.next[template]);assert.equal(h.read(code),'old-code')
}))
test('中途写入失败回滚至更新前字节，保留已提前写入的目标模板',()=>fixture({current:contents.next[template],failWrite:true},h=>{
  h.bootModules();assert.equal(h.state().lastError,'fixture write failed');assert.equal(h.state().installed.fixture.version,'2.1.0');assert.deepEqual(h.state().pending,h.initial.pending)
  assert.equal(h.read(template),contents.next[template]);assert.equal(h.read(code),'old-code');assert.equal(fs.existsSync(path.join(h.storeDir,'transaction.json')),false)
}))


test('模块核心版本门槛随发布package版本更新，不残留旧常量',()=>{
 const published=JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8')).version
 assert.equal(CORE_VERSION,published)
 const meta=bundle('2.1.0',contents.old).meta
 meta.minCoreVersion=published
 assert.doesNotThrow(()=>validateCatalog({schema:1,coreApi:CORE_API,minCoreVersion:published,minNodeVersion:'18.17.0',modules:[meta]}))
})

for(const origin of ['old','next'])test('只改变换行的已知文本允许更新：'+origin,()=>fixture({current:contents[origin][template].replace('\n','\r\n')},h=>{
  h.bootModules();assert.equal(h.state().pending,null);assert.equal(h.read(template),contents.next[template])
}))
test('卸载仍保护仅换行不同的文件',()=>fixture({uninstall:true,current:'old-template\r\nline'},h=>{
  h.bootModules();assert.ok(h.state().pending);assert.equal(h.read(template),'old-template\r\nline')
}))
test('真实修改明确展示冲突，取消后可重新选择，排队前也保护修改',()=>fixture({current:'old-template\r\nline '},async h=>{
  h.bootModules();const s=h.moduleSnapshot()
  assert.equal(s.canRetry,true);assert.match(s.lastErrorMessage,/resources\/fixture\.html/)
  await assert.rejects(h.queueOperation('retry'),/模块文件有本地修改/)
  assert.deepEqual(h.state().pending,h.initial.pending)
  await h.queueOperation('cancel');assert.equal(h.moduleSnapshot().hasError,false);assert.equal(h.moduleSnapshot().canRetry,false)
  await assert.rejects(h.queueOperation('update','fixture'),/模块文件有本地修改/)
  assert.equal(h.state().pending,null);assert.equal(h.read(template),'old-template\r\nline ')
}))
for(const issue of ['missing','corrupt'])test('重试只修复原计划的无效包：'+issue,()=>fixture({[issue]:true},async h=>{
  h.bootModules();assert.equal(h.previewOperation('retry').changes[0].id,'fixture')
  const result=issue==='missing'?await h.updateInstalledModules():await h.queueOperation('retry')
  assert.match(result,/重新校验/);assert.deepEqual(h.downloads,['fixture']);assert.deepEqual(h.state().pending,h.initial.pending)
  assert.equal(h.state().installed.fixture.version,'2.1.0');assert.equal(h.moduleSnapshot().canRetry,false)
  assert.equal(h.moduleSnapshot().hasError,false);assert.throws(()=>h.previewOperation('retry'),/没有需要重试/)
  const cached=fs.readFileSync(path.join(h.storeDir,'packages',`fixture-${h.next.meta.sha256}.xhmp`))
  assert.deepEqual(cached,h.next.bytes)
}))
test('技术错误不泄露到面板，重试不重复下载有效包',()=>fixture({failWrite:true},async h=>{
  h.bootModules();const snapshot=h.moduleSnapshot()
  assert.equal(snapshot.hasError,true);assert.doesNotMatch(JSON.stringify(snapshot),/fixture write failed/)
  await h.queueOperation('retry');assert.deepEqual(h.downloads,[])
}))
test('事务待恢复时禁止取消或替换计划',()=>fixture({missing:true},async h=>{
  h.bootModules();fs.writeFileSync(path.join(h.storeDir,'transaction.json'),'{}')
  assert.equal(h.moduleSnapshot().canRetry,false);await assert.rejects(h.queueOperation('cancel'),/未恢复/)
  assert.deepEqual(h.state().pending,h.initial.pending)
}))
