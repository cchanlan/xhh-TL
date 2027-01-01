import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import {pathToFileURL} from 'node:url'
import {createStaminaOriginalStore,bindStaminaPortraits,staminaPortraits,staminaImage} from '../utils/staminaOriginal.js'
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l1sAAAAASUVORK5CYII=','base64')
globalThis.logger??={warn(){},debug(){},error(){}}
globalThis.segment??={image:file=>({type:'image',file})}
function fixture(t) {
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'stamina-original-'))
 t.after(()=>fs.rmSync(dir,{recursive:true}))
 const input=path.join(dir,'源 图片.png');fs.writeFileSync(input,png)
 return {dir,input,store:createStaminaOriginalStore(path.join(dir,'cache')),event:{self_id:'bot',group_id:'group',user_id:'owner'}}
}
test('保存当次原图字节，原文件替换/删除后与重建store后均不串图',t=>{
 const h=fixture(t),original=h.store.capture(pathToFileURL(h.input).href),image=bindStaminaPortraits({type:'image'},[original])
 h.store.remember(h.event,image,{message_id:'old',seq:123,time:456})
 fs.writeFileSync(h.input,Buffer.concat([png,Buffer.from('new')]))
 const newer=h.store.capture(h.input);assert.notEqual(original.id,newer.id)
 h.store.remember(h.event,bindStaminaPortraits({type:'image'},[newer]),{message_id:'new',seq:124,time:456})
 fs.unlinkSync(h.input)
 const store=createStaminaOriginalStore(path.join(h.dir,'cache'))
 assert.deepEqual(fs.readFileSync(store.find(h.event,{seq:123,time:456}).files[0]),png)
 assert.notEqual(store.find(h.event,'new').files[0],store.find(h.event,'old').files[0])
 assert.equal(store.find(h.event,{seq:123,time:999}),null)
})
for(const variant of [{self_id:'other'},{group_id:'other'},{group_id:undefined,user_id:'owner'},{channel_id:'channel',guild_id:'guild'}])test('消息关联隔离机器人和会话 '+JSON.stringify(variant),t=>{
 const h=fixture(t),original=h.store.capture(h.input)
 h.store.remember(h.event,bindStaminaPortraits({},[original]),{message_id:'m'})
 assert.equal(h.store.find({...h.event,...variant},'m'),null)
})
for(const receipt of ['opaque-id',{message_id:'opaque-id'},{data:{message_id:'opaque-id'}},{ret:{message_id:'opaque-id'}},{message_id:['opaque-id']},{message_id:['opaque-id'],data:[{id:'raw-id'}]}])test('不同框架发送回执可持久化 '+JSON.stringify(receipt),t=>{
 const h=fixture(t),original=h.store.capture(h.input)
 h.store.remember(h.event,bindStaminaPortraits({},[original]),receipt)
 assert.equal(h.store.find(h.event,'opaque-id').files[0],original.file)
 if(receipt.data?.[0]?.id)assert.equal(h.store.find(h.event,'raw-id').files[0],original.file)
})
for(const kind of ['group','private','guild','direct'])test('QQBot不转换OpenID，覆盖 '+kind,t=>{
 const h=fixture(t),e={self_id:'app',user_id:'OPENID_A',...(kind==='group'?{group_id:'GROUP_OPENID'}:{}),...(['guild','direct'].includes(kind)?{guild_id:'GUILD',channel_id:'CHANNEL',isDirect:kind==='direct'}:{})},p=h.store.capture(h.input)
 h.store.remember(e,bindStaminaPortraits({},[p]),{message_id:['ROBOT1.0_x'],data:[{id:'qq_raw_id'}],error:[]})
 assert.equal(h.store.find(e,'qq_raw_id').files[0],p.file)
 if(kind==='private'||kind==='direct')assert.equal(h.store.find({...e,user_id:'OTHER_OPENID'},'qq_raw_id'),null)
})
test('一张消息多立绘按出现顺序去重，图片工厂不丢关联',t=>{
 const h=fixture(t),a=h.store.capture(h.input);fs.appendFileSync(h.input,'another');const b=h.store.capture(h.input)
 const one=staminaImage(bindStaminaPortraits(Buffer.from('rendered'),[a,b,a]))
 h.store.remember(h.event,['提示',one],{message_id:'m'})
 assert.deepEqual(h.store.find(h.event,'m').files,[a.file,b.file])
 assert.deepEqual(staminaPortraits(one),[a.id,b.id])
})
test('多图被拆成不透明多回执时不猜对应，不发错图',t=>{
 const h=fixture(t),p=h.store.capture(h.input),images=[bindStaminaPortraits({},[p]),bindStaminaPortraits({},[p])]
 h.store.remember(h.event,images,{message_id:['a','b']})
 assert.equal(h.store.find(h.event,'a'),null)
})
test('不存在记录/经典图/发送失败不记，快照缺失可识别',t=>{
 const h=fixture(t),p=h.store.capture(h.input),image=bindStaminaPortraits({},[p])
 for(const receipt of [false,{ok:false,message_id:'bad'},{success:false,message_id:'bad'},null])h.store.remember(h.event,image,receipt)
 h.store.remember(h.event,{type:'image'},{message_id:'classic'})
 assert.equal(h.store.find(h.event,'bad'),null);assert.equal(h.store.find(h.event,'classic'),null)
 h.store.remember(h.event,image,{message_id:'gone'});fs.unlinkSync(p.file)
 assert.equal(h.store.find(h.event,'gone').missing,true)
})
test('不抓外网、不接受目录或文本，快照只存可识别图片',t=>{
 const h=fixture(t)
 for(const value of ['https://example.invalid/a.png','data:image/png;base64,AAA',h.dir])assert.equal(h.store.capture(value),null)
 fs.writeFileSync(h.input,'not an image');assert.equal(h.store.capture(h.input),null)
})
// 执行真实入口方法，不发送QQ消息。
const tlSource=fs.readFileSync(new URL('../apps/staminaOriginal.js',import.meta.url),'utf8')
const a=tlSource.indexOf('  async originalPortrait(e) {'),b=tlSource.lastIndexOf('\n}')
for(const [label,found,count] of [['命中单张',{files:['a'],missing:false},1],['命中多张',{files:['a','b'],missing:false},1],['非本插件图',null,0],['原图缺失',{files:[],missing:true},1]])test('原图入口 '+label,async()=>{
 const messages=[],ctx={config:()=>({Tl:true}),findStaminaOriginal:async()=>found,replyQuote:async(e,m)=>messages.push(m),segment:globalThis.segment,logger:globalThis.logger}
 vm.createContext(ctx);vm.runInContext('class TL {'+tlSource.slice(a,b)+'};globalThis.App=TL',ctx)
 const result=await new ctx.App().originalPortrait({})
 assert.equal(messages.length,count);assert.equal(result,!!found)
 if(found?.files.length===1)assert.equal(messages[0].file,'a')
})
test('两个指令别名精确匹配，不吞尾随文字',()=>{
 const rule=tlSource.match(/reg: '([^']*原图[^']*)'/)[1]
 const re=new RegExp(JSON.parse('"'+rule+'"'))
 for(const msg of ['原图','#原图','  原图  '])assert.equal(re.test(msg),true)
 for(const msg of ['原图1','不是原图','#原图 abc'])assert.equal(re.test(msg),false)
})

// 在真实回复方法上隔离最终网络边界；图片准备使用正式QQBot适配逻辑。
import {prepareImageMessage,checkImageReceipt,isQQBot,deliveryRejected} from '../utils/qqbotImage.js'
import {appendQQBotButtons,qqbotReplyStopped,stopQQBotReply} from '../utils/qqbotButtons.js'
const replySource=fs.readFileSync(new URL('../utils/replyHelper.js',import.meta.url),'utf8').replace(/^import .*$/gm,'').replace(/^export /gm,'')
function replyHarness(store) {
 const ctx={config:()=>({reply_quote:true}),prepareImageMessage,checkImageReceipt,isQQBot,deliveryRejected,appendQQBotButtons,qqbotReplyStopped,stopQQBotReply,rememberStaminaOriginal:(...args)=>store.remember(...args),bindStaminaPortraits,staminaPortraits,Promise,setTimeout,clearTimeout}
 vm.createContext(ctx);vm.runInContext(replySource+';globalThis.h={replyQuote,replyToContact,replySegments}',ctx);return ctx.h
}
for(const mode of ['ordinary-group','ordinary-private','qqbot-group','qqbot-private','qqbot-guild','proactive'])test('真实回复出口图片准备后仍绑定原消息 '+mode,async t=>{
 const h=fixture(t),api=replyHarness(h.store),original=h.store.capture(h.input),image=staminaImage(bindStaminaPortraits(Buffer.from(png),[original])),calls=[]
 const e={self_id:'BOT',user_id:'OPENID',...(mode.includes('group')||mode==='proactive'?{group_id:'GROUP'}:{}),...(mode.includes('guild')?{channel_id:'CHANNEL',guild_id:'GUILD'}:{}),bot:{uin:'BOT',adapter:{id:mode.startsWith('qqbot')?'QQBot':'OneBotv11'},sdk:{sendGroupMessage(){}}}}
 e.reply=async(message,quote)=>{calls.push({message,quote});return {message_id:'sent',seq:12,time:34}}
 if(mode==='proactive')await api.replyToContact(e,{sendMsg:async message=>{calls.push({message});return {message_id:'sent'}}},['提醒',image])
 else await api.replyQuote(e,image)
 assert.equal(calls.length,1);assert.equal(h.store.find(e,'sent').files[0],original.file)
 const sent=Array.isArray(calls[0].message)?calls[0].message.find(m=>m.type==='image'):calls[0].message
 assert.equal(sent.type,'image');assert.notEqual(sent.type,'raw');assert.equal(e.user_id,'OPENID')
})
test('合并转发外层关联所有当次立绘，原生不支持时逐条关联',async t=>{
 const h=fixture(t),api=replyHarness(h.store),p=h.store.capture(h.input),images=[staminaImage(bindStaminaPortraits(Buffer.from(png),[p]))]
 const e={...h.event,group:{makeForwardMsg(){}},reply:async()=>({message_id:'forward'})}
 await api.replySegments(e,images,async()=>({type:'node',data:[]}))
 assert.equal(h.store.find(e,'forward').files[0],p.file)
 e.group={};e.reply=async()=>({message_id:'individual'})
 await api.replySegments(e,images,async()=>{throw Error('不可调用')})
 assert.equal(h.store.find(e,'individual').files[0],p.file)
})
test('正式出口失败回执不保存原图关联，也不补发',async t=>{
 const h=fixture(t),api=replyHarness(h.store),p=h.store.capture(h.input),image=staminaImage(bindStaminaPortraits(Buffer.from(png),[p]));let calls=0
 const e={...h.event,bot:{adapter:{id:'QQBot'},sdk:{sendGroupMessage(){}}},reply:async()=>{calls++;return false}}
 await assert.rejects(api.replyQuote(e,image),/图片发送失败/)
 assert.equal(calls,1);assert.equal(h.store.find(e,'not-sent'),null)
})

const originalSource=fs.readFileSync(new URL('../utils/staminaOriginal.js',import.meta.url),'utf8')
for(const shape of ['source','reply_id','reply-segment','qqbot-getReply','guild-reference','history'])test('实际引用查找路径 '+shape,async t=>{
 const h=fixture(t),p=h.store.capture(h.input);h.store.remember(h.event,bindStaminaPortraits({},[p]),{message_id:'sent'})
 const extras={source:{source:{message_id:'sent'}},reply_id:{reply_id:'sent'},'reply-segment':{message:[{type:'reply',data:{id:'sent'}}]},'qqbot-getReply':{message:[{type:'reply',id:'opaque-idx'}],getReply:async()=>({message_id:'sent'})},'guild-reference':{raw:{message_reference:{message_id:'sent'}}},history:{source:{seq:8},group:{getChatHistory:async(seq,count)=>{assert.equal(seq,8);assert.equal(count,1);return [{message_id:'sent'}]}}}}[shape]
 const ctx={store:h.store};vm.createContext(ctx)
 vm.runInContext(originalSource.slice(originalSource.indexOf('export async function findStaminaOriginal')).replace('export async function','async function')+';globalThis.find=findStaminaOriginal',ctx)
 const result=await ctx.find({...h.event,...extras});assert.equal(result.files[0],p.file)
})

import {safeFile} from '../utils/moduleStore.js'
test('原图处理与快照索引属于核心保护文件，业务模块不可覆盖',()=>{for(const file of ['apps/staminaOriginal.js','utils/staminaOriginal.js'])assert.throws(()=>safeFile(file),/路径不允许/)})

test('合并转发构造器返回数组时仍保留外层原图元数据',()=>{const forward=bindStaminaPortraits([{type:'node'}],['image-id']);assert.deepEqual(staminaPortraits(forward),['image-id'])})
