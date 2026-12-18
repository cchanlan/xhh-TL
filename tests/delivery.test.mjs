import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import crypto from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
const source=fs.readFileSync(new URL('../utils/delivery.js',import.meta.url),'utf8')
function fixture(root,raw=source){
 let current=true
 const context={crypto,Map,Set,Number,globalThis:null,taskIsCurrent:()=>current,Bot:root};context.globalThis=context
 vm.createContext(context)
 const code=raw.replace(/^import .*$/gm,'').replace(/export (async )?function/g,'$1function')
 vm.runInContext(code+';globalThis.api={protocolId,subscriptionRoute,resolveDeliveryBot,deliveryGroup,scheduledEvent,ownsSubscription,canChangeSubscription,subscriptionMatches}',context)
 return {...context.api,ctx:context,stop:()=>{current=false}}
}
const group='992623094',id='3047980395',old='2557497911'
function bot(uin=id){const calls=[];return {uin,gl:new Map([[Number(group),{group_id:Number(group)}]]),calls,pickGroup(g){calls.push({pick:g});return {sendMsg:async m=>{calls.push({message:m});return {message_id:'captured'}}}}}}
test('原生Miao标量uin根机器人继续可用，群号按协议转换',async()=>{const b=bot(),h=fixture(b),out=h.deliveryGroup(group,id);assert.equal(out.bot,b);await out.group.sendMsg('capture');assert.equal(b.calls[0].pick,992623094)})
test('单账号数组uin但没有Bot[id]的根对象可按相同ID恢复',()=>{const b=bot();b.uin=[Number(id)];const h=fixture(b);assert.equal(h.resolveDeliveryBot(id,group),b)})
test('数组自定义toString不能把第一个多账号视作单账号',()=>{const b=bot();b.uin=Object.assign([Number(id),999],{toString(){return id}});assert.throws(()=>fixture(b).resolveDeliveryBot(id,group),/订阅机器人不可用/)})
test('self_id型单账号支持明确的对应身份',()=>{const b=bot();delete b.uin;b.self_id=id;assert.equal(fixture(b).resolveDeliveryBot(id),b)})
test('同ID已注册适配器子对象优先根门面，防止门面按群或默认号转发',()=>{const child=bot(),root=bot();root[id]=child;const h=fixture(root);assert.equal(h.resolveDeliveryBot(id,group),child);assert.equal(root.calls.length,0)})
test('TRSS/JiuLi bots字典精确取指定机器人',()=>{const a=bot(),b=bot('999'),root={uin:[Number(id),999],bots:{[id]:a,999:b},pickGroup:()=>assert.fail('不能走全局分发')};assert.equal(fixture(root).resolveDeliveryBot(id,group),a)})
test('Miao+NapCat的Bot[id]精确解析，根uin不同也不串',()=>{const a=bot(),root={uin:88888,adapter:[Number(id)],[id]:a,pickGroup:()=>assert.fail()};assert.equal(fixture(root).resolveDeliveryBot(id,group),a)})
test('root.uin为数组且Bot[id]不可枚举时仍能读取明确子对象',()=>{const a=bot(),root={uin:[Number(id)]};Object.defineProperty(root,id,{value:a});assert.equal(fixture(root).resolveDeliveryBot(id),a)})
test('bots为Map的数字和字符串键均按账号识别',()=>{for(const key of [id,Number(id)]){const a=bot(),root={uin:[Number(id)],bots:new Map([[key,a]])};assert.equal(fixture(root).resolveDeliveryBot(id),a)}})
test('子对象无uin但有精确注册键时保留旧适配器兼容',()=>{const a=bot();delete a.uin;assert.equal(fixture({bots:{[id]:a},uin:[Number(id)]}).resolveDeliveryBot(id),a)})
test('Proxy未知ID回落到另一个机器人时拒绝误认',()=>{const a=bot(),root=new Proxy({uin:[Number(id)],bots:{[id]:a}},{get(t,p){return p in t?t[p]:a}});assert.throws(()=>fixture(root).resolveDeliveryBot(old,group),/重新开启/)})
test('存储账号与当前唯一在线账号不同，不能用“唯一在线”接管',()=>{for(const root of [bot(),{uin:[Number(id)],bots:{[id]:bot()}}]){const h=fixture(root);assert.throws(()=>h.resolveDeliveryBot(old,group),e=>{assert.equal(e.code,'XHH_DELIVERY_BOT_UNAVAILABLE');assert.equal(e.botId,old);assert.ok(e.availableBotIds.includes(id));return true})}})
test('单账号根数组即使目标群存在，也不能接管另一个账号',()=>{const b=bot();b.uin=[Number(id)];assert.throws(()=>fixture(b).resolveDeliveryBot(old,group),/订阅机器人不可用/)})
test('注册键身份不一致时拒绝，不根据错误槽位发送',()=>{const wrong=bot('999');assert.throws(()=>fixture({uin:[Number(id)],bots:{[id]:wrong}}).resolveDeliveryBot(id),/订阅机器人不可用/)})
test('数组根门面另外注册了一个账号时不能作为单账号兜底',()=>{const root=bot();root.uin=[Number(id)];root.bots={999:bot('999')};assert.throws(()=>fixture(root).resolveDeliveryBot(id),/订阅机器人不可用/)})
test('根门面群缓存指向其他账号时拒绝根投递',()=>{const root=bot();root.gl.set(Number(group),{uin:'999'});assert.throws(()=>fixture(root).resolveDeliveryBot(id,group),/订阅机器人不可用/)})
test('旧无bot订阅在纯单账号根对象可恢复',()=>{assert.equal(fixture(bot()).resolveDeliveryBot('',group).uin,id)})
test('旧无bot订阅只按唯一群归属识别，不随意选默认号',()=>{const a=bot(),b=bot('999');b.gl.clear();const root={uin:[Number(id),999],bots:{[id]:a,999:b}};assert.equal(fixture(root).resolveDeliveryBot('',group),a)})
test('旧订阅多个机器人同群必须重新订阅',()=>{const root={uin:[Number(id),999],bots:{[id]:bot(),999:bot('999')}};assert.throws(()=>fixture(root).resolveDeliveryBot('',group),/无法确定/)})
test('旧订阅单账号数组没有群缓存时仍可按唯一身份处理',()=>{const a=bot();a.uin=[Number(id)];a.gl.clear();assert.equal(fixture(a).resolveDeliveryBot('',group),a)})
test('显式mock/stdin和无机器人都不允许发送',()=>{for(const name of ['mock','stdin'])assert.throws(()=>fixture({uin:[name],bots:{[name]:bot(name)}}).resolveDeliveryBot(name),/不可用/);assert.throws(()=>fixture(null).resolveDeliveryBot(id),/尚未就绪/)})
test('缺群号、不支持sendMsg、过代任务在发送前停止',()=>{const a=bot(),h=fixture(a);assert.throws(()=>h.deliveryGroup('',id),/群标识/);a.pickGroup=()=>({});assert.throws(()=>h.deliveryGroup(group,id),/不支持/);h.stop();assert.throws(()=>h.deliveryGroup(group,id),/已重载/)})
test('订阅self_id空值时从事件bot读取，不保存空机器人',()=>{for(const value of [undefined,null,'']){const route=fixture(bot()).subscriptionRoute({self_id:value,bot:{self_id:id},group_id:group,user_id:'owner'});assert.equal(route.bot,id)}})
test('scheduledEvent按订阅身份/属主生成，不将任务主人当CK属主',()=>{const a=bot(),h=fixture(a);let wrapped;class Runtime{constructor(e){wrapped=e}}const e=h.scheduledEvent('qq',group,{bot:id,user:'user',account:'account'},Runtime);assert.equal(e.bot,a);assert.equal(e.self_id,id);assert.equal(e.user_id,'user');assert.equal(e.originalUserId,'account');assert.equal(wrapped,e)})
test('对话入口订阅持久化后恢复为同ID数组根，定时上下文不需要原e.bot',()=>{const h=fixture(bot()),sub=JSON.parse(JSON.stringify(h.subscriptionRoute({self_id:id,group_id:group,user_id:'owner'})));h.ctx.Bot={uin:[Number(id)],pickGroup:g=>({group_id:g,sendMsg:async()=>true})};const event=h.scheduledEvent('owner',group,sub);assert.equal(event.self_id,id);assert.equal(event.group.group_id,Number(group))})
test('同群另一个机器人不能覆盖订阅，旧号不允许迁移',()=>{const h=fixture(bot());assert.equal(h.ownsSubscription({bot:old,group},{self_id:id}),false);let reply;assert.equal(h.canChangeSubscription({bot:old,group},{self_id:id,reply:m=>{reply=m}}),false);assert.match(reply,/原订阅机器人/)})
test('订阅revision改变仍使旧任务失效',()=>{const h=fixture(bot()),r={revision:'r1',bot:id,group,user:'owner'};assert.equal(h.subscriptionMatches(r,{...r}),true);assert.equal(h.subscriptionMatches(r,{...r,revision:'r2'}),false)})
test('日志中的旧号2557497911与上线3047980395不能自动替换，重开当前号后可生成定时事件',()=>{const h=fixture(bot());assert.throws(()=>h.scheduledEvent('owner',group,{bot:old}),/重新开启/);const route=h.subscriptionRoute({self_id:id,group_id:group,user_id:'owner'});assert.equal(h.scheduledEvent('owner',group,route).self_id,id)})

test('多账号聚合根的self_id默认回退不能冒充明确单账号',()=>{const root=bot();root.uin=[Number(id),999];root.self_id=id;assert.throws(()=>fixture(root).resolveDeliveryBot(id,group),/不可用/)})
for(const [file,klass,on] of [['autoSign.js','autoSign','onAll'],['autoBbsCoin.js','autoBbsCoin','on']])test(file+'真实开启→持久化→重建→定时空账号汇总，使用修复后的共享投递',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'delivery-integration-'));t.after(()=>fs.rmSync(dir,{recursive:true}))
 const a=bot(),h=fixture(a),messages=[],seenUsers=[]
 const ctx={...h,fs,path,process,pluginDir:dir,config:()=>({}),logger:{debug(){},warn(){},error(...v){throw Error(v.join(' '))}},plugin:class{constructor(o){Object.assign(this,o)}},Runtime:class{},guardModule(){},quoteEnabled:()=>false,taskIsCurrent:()=>true,FORUMS:{gs:{name:'原神'}},GAME_LABEL:{gs:'原神',sr:'星铁',zzz:'绝区零',hyg:'星布谷地',bh3:'崩坏3'},getAllSignOwners:async()=>['owner'],listBbsOwners:async()=>['owner'],createUser:async qq=>{seenUsers.push(qq);return {mysUsers:{}}},discoverSignAccounts:async()=>({games:{gs:[],sr:[],zzz:[],hyg:[],bh3:[]},errors:[]}),listBbsAccounts:async()=>[]}
 vm.createContext(ctx)
 const pushSource=fs.readFileSync(new URL('../utils/signPush.js',import.meta.url),'utf8')
   .replace(/^import .*$/gm,'').replace(/^export /gm,'')
 Object.assign(ctx,{isQQBot:()=>false,deliveryRejected:receipt=>!receipt?.message_id})
 vm.runInContext(pushSource,ctx)
 const appSource=fs.readFileSync(new URL('../apps/'+file,import.meta.url),'utf8').replace(/^import [\s\S]*?from '[^']+'[ \t]*;?$/gm,'').replace(/^export default .*$/gm,'').replace('export class','class')
 vm.runInContext(appSource+';globalThis.App='+klass,ctx)
 let app=new ctx.App();app.buildReport=async()=>null
 await app[on]({self_id:id,user_id:'owner',group_id:group,isGroup:true,isMaster:true,reply:async m=>{messages.push(m);return true}})
 // 重启后没有原消息e.bot，只有宿主同ID数组形式的根机器人。
 const root=bot();root.uin=[Number(id)];h.ctx.Bot=root
 app=new ctx.App();app.buildReport=async()=>null
 await app.runAll()
 assert.ok(seenUsers.includes('owner'));assert.equal(root.calls.filter(x=>x.message).length,1);assert.equal(root.calls[0].pick,Number(group));assert.equal(a.calls.length,0)
})

test('身份明确的数组单账号根可继续管理旧无bot订阅并补定时self_id',()=>{const a=bot();a.uin=[Number(id)];const h=fixture(a);assert.equal(h.ownsSubscription({group},{self_id:id}),true);assert.equal(h.scheduledEvent('owner',group).self_id,id);assert.equal(h.subscriptionRoute({bot:a,group_id:group,user_id:'owner'}).bot,id)})
test('事件bot若有多账号数组且无self_id，不能猜主账号保存订阅',()=>{const h=fixture(bot());assert.throws(()=>h.subscriptionRoute({bot:{uin:[id,'999']},group_id:group,user_id:'owner'}),/不支持订阅/)})
