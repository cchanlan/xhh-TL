import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import vm from 'node:vm'
import crypto from 'node:crypto'
import {fileURLToPath} from 'node:url'
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..')
const strip=s=>s.replace(/^import .*$/gm,'').replace(/export (async )?function/g,'$1function').replace(/export class /g,'class ')
const manager=strip(fs.readFileSync(path.join(root,'utils/moduleManager.js'),'utf8'))
const command=strip(fs.readFileSync(path.join(root,'apps/manage.js'),'utf8')).replace('const exec = promisify(execFile)','const exec = mockExec')
const module=(id,version='1',deps=[],internal=false)=>({id,label:id,version,dependencies:deps,internal,sha256:crypto.createHash('sha256').update(id+version).digest('hex'),package:`packages/${id}/${version}.xhmp`,bytes:10,files:[]})
const catalog=modules=>({schema:1,coreApi:2,minCoreVersion:'2.1.0',minNodeVersion:'18.17.0',modules})
function setup({installed=[module('feature','1',['shared']),module('shared','1',[],true)],remote=[module('feature','2',['shared']),module('shared','2',[],true),module('optional')],pending=null,migration='none',fail='',downloadGate,packageGate}={}){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'xhh-unified-')),store=path.join(dir,'data/module-manager'),stateFile=path.join(store,'state.json');fs.mkdirSync(store,{recursive:true});fs.mkdirSync(path.join(dir,'config'))
 const state={schema:1,installed:Object.fromEntries(installed.map(m=>[m.id,m])),explicit:installed.filter(m=>!m.internal).map(m=>m.id),pending,migration,lastError:''};fs.writeFileSync(stateFile,JSON.stringify(state));fs.writeFileSync(path.join(dir,'config/modules-catalog.json'),JSON.stringify(catalog(installed)))
 const calls={catalog:0,packages:[],cancelCheck:null};const readJson=p=>JSON.parse(fs.readFileSync(p,'utf8'));const writeJson=(p,v)=>{fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,JSON.stringify(v))}
 const ctx={console,fs,path,process,root:dir,storeDir:store,stateFile,readJson,writeJson,CORE_API:2,CORE_VERSION:'2.1.4',assertNoSymlink:()=>{},validateCatalog:c=>{if(!Array.isArray(c?.modules))throw new Error('模块目录格式错误');return c},
 atomicWrite:(p,b)=>{fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,b)},decodePackage:()=>({}),downloadThreads:()=>3,
 download:async()=>{calls.catalog++;if(downloadGate)await downloadGate;if(fail==='catalog')throw new Error('network failure');return Buffer.from(JSON.stringify(catalog(remote)))},
 downloadPackage:async m=>{calls.packages.push(m.id);if(packageGate)await packageGate;if(fail===m.id)throw new Error('download failed');return Buffer.from('test')},setDownloadCancelCheck:v=>{calls.cancelCheck=v},setInterval,clearInterval,Buffer,logger:{warn(){},error(){},debug(){}},beginTaskGeneration:()=>{},wrapModuleClass:x=>x}
 vm.createContext(ctx);vm.runInContext(manager+';globalThis.api={updateInstalledModules,startOperation,getState,operationStatus,previewOperation,moduleSnapshot};',ctx)
 return {ctx,calls,...ctx.api,state:()=>readJson(stateFile),clean:()=>fs.rmSync(dir,{recursive:true,force:true}),store}
}
async function withSetup(options,fn){const h=setup(options);try{await fn(h)}finally{h.clean()}}
// 生产环境里 getCatalog() 读的是远端目录缓存，测试按同样路径写入，模拟远端未收录本地模块。
const writeRemote=(h,list)=>fs.writeFileSync(path.join(h.store,'catalog.json'),JSON.stringify(catalog(list)))
test('模块独立发布时刷新远程目录并准备全部已装模块及共享依赖',()=>withSetup({},async h=>{const message=await h.updateInstalledModules();assert.equal(h.calls.catalog,1);assert.deepEqual(h.calls.packages.sort(),['feature','shared']);const state=h.state();assert.equal(state.installed.feature.version,'1');assert.equal(state.pending.target.feature.version,'2');assert.equal(state.pending.target.shared.version,'2');assert.equal(state.pending.target.optional,undefined);assert.deepEqual(state.pending.explicit,['feature']);assert.match(message,/2 个模块更新/);assert.equal(h.calls.cancelCheck,null)}))
test('只有内部共享模块更新也不会漏掉',()=>withSetup({installed:[module('shared','1',[],true)],remote:[module('shared','2',[],true)]},async h=>{await h.updateInstalledModules();assert.deepEqual(h.calls.packages,['shared']);assert.equal(h.state().pending.target.shared.version,'2')}))
test('未变化模块不重复下载，关闭但已安装的模块仍检查',()=>withSetup({installed:[module('feature','1'),module('disabled','1')],remote:[module('feature','1'),module('disabled','2'),module('optional')]},async h=>{await h.updateInstalledModules();assert.deepEqual(h.calls.packages,['disabled']);assert.equal(h.state().pending.target.feature.version,'1')}))
test('远程确认全部最新时没有待重启操作',()=>withSetup({installed:[module('feature')],remote:[module('feature')]},async h=>{assert.match(await h.updateInstalledModules(),/已检查远程目录.*最新/);assert.equal(h.calls.catalog,1);assert.equal(h.calls.packages.length,0);assert.equal(h.state().pending,null)}))
test('未安装业务模块不擅自安装全部可选模块',()=>withSetup({installed:[]},async h=>{assert.match(await h.updateInstalledModules(),/未安装业务模块/);assert.equal(h.state().pending,null);assert.equal(h.calls.packages.length,0)}))
for(const action of ['install','uninstall','update'])test('已有'+action+'待重启计划完整保留',()=>withSetup({pending:{action,target:{feature:module('feature')},explicit:['feature']}},async h=>{const before=h.state().pending;await assert.rejects(h.updateInstalledModules(),/待重启/);assert.deepEqual(h.state().pending,before);assert.equal(h.calls.catalog,0)}))
test('旧版待迁移不自动替用户迁移',()=>withSetup({migration:'required'},async h=>{await assert.rejects(h.updateInstalledModules(),/迁移/);assert.equal(h.calls.catalog,0)}))
for(const fail of ['catalog','feature'])test(fail+'失败不产生部分更新计划',()=>withSetup({fail},async h=>{await assert.rejects(h.updateInstalledModules());assert.equal(h.state().pending,null);assert.equal(h.state().installed.feature.version,'1');assert.equal(fs.existsSync(path.join(h.store,'operation.lock')),false);assert.equal(h.calls.cancelCheck,null)}))
test('最新目录缺已装项时保留本地模块并继续更新其余模块',()=>withSetup({remote:[module('feature','2')]},async h=>{const message=await h.updateInstalledModules();assert.deepEqual(h.calls.packages,['feature']);const state=h.state();assert.equal(state.pending.target.feature.version,'2');assert.equal(state.pending.target.shared.version,'1');assert.match(message,/不在远程目录/)}))
test('远端目录缺本地已装模块时面板仍可预览更新其他模块',()=>withSetup({installed:[module('feature','1',['shared']),module('shared','1',[],true),module('local','1')],remote:[module('feature','2',['shared']),module('shared','2',[],true)]},async h=>{writeRemote(h,[module('feature','2',['shared']),module('shared','2',[],true)]);const plan=h.previewOperation('update','feature');assert.deepEqual([...plan.changes.map(c=>c.id+':'+c.action).sort()],['feature:update','shared:update']);assert.equal(plan.downloadBytes,20);assert.throws(()=>h.previewOperation('update','local'),/已是最新版本/)}))
test('远端目录缺项的本地已装模块可在面板卸载且参与依赖保护',()=>withSetup({installed:[module('feature','1'),module('shared','1',[],true),module('local','1',['feature'])],remote:[module('feature','1'),module('shared','1',[],true)]},async h=>{writeRemote(h,[module('feature','1'),module('shared','1',[],true)]);assert.deepEqual([...h.previewOperation('uninstall','local').changes.map(c=>c.id+':'+c.action).sort()],['local:uninstall','shared:uninstall']);assert.throws(()=>h.previewOperation('uninstall','feature'),/请先卸载依赖它的模块：local/)}))
test('模块清单展示远端目录缺项的本地已装模块',()=>withSetup({installed:[module('feature','1',['shared']),module('shared','1',[],true),module('local','1')],remote:[module('feature','1',['shared']),module('shared','1',[],true)]},async h=>{writeRemote(h,[module('feature','1',['shared']),module('shared','1',[],true)]);const local=h.moduleSnapshot().modules.find(m=>m.id==='local');assert.ok(local);assert.equal(local.installed,true);assert.equal(local.status,'installed');assert.equal(local.updateAvailable,false);assert.equal(local.latestVersion,'1')}))
test('共享依赖版本不匹配时下载前报错',()=>{const f=module('feature','2',['shared']);f.dependencyVersions={shared:'wrong'};return withSetup({remote:[f,module('shared','2',[],true)]},async h=>{await assert.rejects(h.updateInstalledModules(),/依赖版本不匹配/);assert.equal(h.calls.packages.length,0)})})
test('执行期间另一个模块操作被同一把锁拒绝',async()=>{let done;const gate=new Promise(r=>done=r);await withSetup({packageGate:gate},async h=>{const first=h.updateInstalledModules();await new Promise(r=>setImmediate(r));await assert.rejects(h.updateInstalledModules(),/正在下载模块|操作进行中/);done();await first;assert.equal(h.calls.catalog,1)})})
test('面板取消统一更新后不写pending，允许重试',async()=>{let done;const gate=new Promise(r=>done=r);await withSetup({packageGate:gate},async h=>{const first=h.updateInstalledModules();await new Promise(r=>setImmediate(r));assert.match(h.startOperation('cancel'),/停止/);done();await assert.rejects(first,/停止|取消/);assert.equal(h.state().pending,null);assert.equal(h.calls.cancelCheck,null);await h.updateInstalledModules();assert.ok(h.state().pending)})})
function commandSetup({dirty=false,changed=false,upstream=true,coreFails=false,moduleFails=false,moduleGate}={}){
 const calls=[],replies=[];let heads=0,updates=0
 const ctx={console,root:'/plugin',quoteEnabled:()=>false,plugin:class{constructor(o){Object.assign(this,o)}},mockExec:async(cmd,args,opts)=>{calls.push({cmd,args,opts});if(args[0]==='status')return {stdout:dirty?' M file':''};if(args[0]==='rev-parse'&&args[1]==='HEAD')return {stdout:changed&&heads++?'new':'old'};if(args[0]==='rev-parse'){if(!upstream)throw new Error('no upstream');return {stdout:'origin/main'}};if(args[0]==='symbolic-ref')return {stdout:'main'};if(args[0]==='remote')return {stdout:'origin\ngithub\n'};if(coreFails&&['pull','fetch'].includes(args[0]))throw new Error('network');return {stdout:''}},
 updateInstalledModules:async()=>{updates++;if(moduleGate)await moduleGate;if(moduleFails)throw new Error(typeof moduleFails==='string'?moduleFails:'模块下载失败，请稍后重试。');return '模块已准备，重启机器人后生效。'},userFacingError:e=>e.message,logger:{error(){}}}
 vm.createContext(ctx);vm.runInContext(command+';globalThis.app=new manage();',ctx)
 const e={isMaster:true,reply:async text=>{replies.push(text);return true}}
 return {calls,replies,app:ctx.app,e,updates:()=>updates}
}
for(const changed of [false,true])test('本体'+(changed?'有':'无')+'更新都检查模块',async()=>{const h=commandSetup({changed});await h.app.updatePlugin(h.e);assert.equal(h.updates(),1);assert.match(h.replies.at(-1),changed?/本体：已更新/:/本体：已是最新/);assert.match(h.replies.at(-1),/模块已准备/);assert.ok(h.calls.every(x=>x.opts.windowsHide===true))})
test('无upstream按当前分支快进，不硬切master',async()=>{const h=commandSetup({upstream:false});await h.app.updatePlugin(h.e);assert.ok(h.calls.some(x=>JSON.stringify(x.args)===JSON.stringify(['fetch','origin','main'])));assert.ok(h.calls.some(x=>JSON.stringify(x.args)===JSON.stringify(['merge','--ff-only','FETCH_HEAD'])));assert.equal(h.updates(),1)})
test('已配置upstream网络失败不错误合并其他远端',async()=>{const h=commandSetup({coreFails:true});await h.app.updatePlugin(h.e);assert.equal(h.calls.some(x=>x.args[0]==='fetch'),false);assert.equal(h.updates(),1);assert.match(h.replies.at(-1),/本体：更新失败/);assert.match(h.replies.at(-1),/模块已准备/)})
test('本体本地修改保留且模块仍可独立更新',async()=>{const h=commandSetup({dirty:true});await h.app.updatePlugin(h.e);assert.equal(h.calls.some(x=>['pull','fetch','merge','reset','checkout'].includes(x.args[0])),false);assert.equal(h.updates(),1);assert.match(h.replies.at(-1),/存在本地修改/)})
test('模块失败不把成功的本体快进误报为整轮成功',async()=>{const h=commandSetup({changed:true,moduleFails:true});await h.app.updatePlugin(h.e);assert.match(h.replies.at(-1),/本体：已更新/);assert.match(h.replies.at(-1),/模块：模块下载失败/)})
test('非主人不执行网络或Git操作',async()=>{const h=commandSetup();assert.equal(await h.app.updatePlugin({...h.e,isMaster:false}),false);assert.equal(h.calls.length,0);assert.equal(h.updates(),0)})
test('并发重复指令只执行一轮，完成后允许再次更新',async()=>{let done;const gate=new Promise(r=>done=r),h=commandSetup({moduleGate:gate});const first=h.app.updatePlugin(h.e);await new Promise(r=>setImmediate(r));await h.app.updatePlugin(h.e);assert.match(h.replies.at(-1),/正在进行/);done();await first;assert.equal(h.updates(),1);await h.app.updatePlugin(h.e);assert.equal(h.updates(),2)})
test('已有普通与强制更新别名全部保留',()=>{const h=commandSetup(),reg=h.app.rule[0].reg;for(const cmd of ['小火花更新','小火花体力更新','体力插件更新','更新小火花','小火花强制更新','小火花体力强制更新','体力插件强制更新','强制更新小火花'])assert.ok(reg.test('#'+cmd),cmd);assert.equal(h.app.rule[0].permission,'master')})

test('刷新目录期间取消，即使没有新包也不会误报完成',async()=>{let done;const gate=new Promise(r=>done=r);await withSetup({installed:[module('feature')],remote:[module('feature')],downloadGate:gate},async h=>{const first=h.updateInstalledModules();await new Promise(r=>setImmediate(r));h.startOperation('cancel');done();await assert.rejects(first,/停止|取消/);assert.equal(h.state().pending,null)})})

test('本体快进后当前进程拒绝新模块时明确提示两次重启顺序',async()=>{
 const h=commandSetup({changed:true,moduleFails:'请先更新小火花核心或 Node.js'})
 await h.app.updatePlugin(h.e)
 assert.match(h.replies.at(-1),/模块尚未更新.*重启机器人.*#小火花更新.*再次重启/)
})
