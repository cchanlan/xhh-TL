import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { eventBot, isQQBot, supportsNativeImage, imageFormatForEvent, prepareImageMessage, checkImageReceipt } from '../utils/qqbotImage.js'
import { replyImage, replyQuote, replyToContact, replySegments, quoteEnabled } from '../utils/replyHelper.js'
import { renderTpl } from '../utils/render.js'
import { extractRenderBuffer } from '../utils/renderImage.js'
globalThis.logger ??= {debug(){},error(){},warn(){}}
globalThis.segment ??= {image:file=>({type:'image',file})}
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l1sAAAAASUVORK5CYII=','base64')
const image={type:'image',file:png}
const qbot=()=>({uin:'app-id',adapter:{id:'QQBot'},sdk:{sendGroupMessage(){},sendPrivateMessage(){}}})
const event=(over={})=>({self_id:'app-id',bot:qbot(),...over})
test('只认明确QQBot标识，不用OpenID或账号形状猜协议',()=>{assert.equal(isQQBot(event()),true);assert.equal(isQQBot({self_id:'app:openid',bot:{adapter:{id:'OneBotv11'}}}),false);assert.equal(isQQBot({bot:{adapter:'qqbot'}}),true)})
test('使用事件机器人，不访问全局其它在线账号上传',async()=>{const old=globalThis.Bot;try{globalThis.Bot=new Proxy({},{get(){throw Error('不能查其它号')}});const msg=await prepareImageMessage(event(),image);assert.equal(msg.type,'image')}finally{globalThis.Bot=old}})
test('同账号注册表与单账号根对象可识别，错账号不接管',()=>{const old=globalThis.Bot;try{const bot=qbot();globalThis.Bot={bots:new Map([['app-id',bot]])};assert.equal(eventBot({self_id:'app-id'}),bot);assert.equal(eventBot({self_id:'other'}),null);globalThis.Bot=bot;assert.equal(eventBot({self_id:'app-id'}),bot)}finally{globalThis.Bot=old}})
test('QQBot但缺SDK能力时不提前转换，其他适配器原样返回',async()=>{for(const e of [{bot:{adapter:{id:'QQBot'}}},{bot:{adapter:{id:'OneBotv11'}}}]){assert.equal(supportsNativeImage(e),false);assert.equal(await prepareImageMessage(e,image),image)}})
test('QQBot默认WebP使用JPEG，显式PNG/JPEG及非QQBot配置保留',()=>{assert.equal(imageFormatForEvent(event(),'webp'),'jpeg');assert.equal(imageFormatForEvent(event(),'png'),'png');assert.equal(imageFormatForEvent(event(),'jpeg'),'jpeg');assert.equal(imageFormatForEvent({bot:{adapter:'OneBotv11'}},'webp'),'webp')})
test('PNG保留为普通image段且不修改源消息',async()=>{const out=await prepareImageMessage(event(),image);assert.equal(out.type,'image');assert.equal(out.file,png);assert.equal(image.type,'image');assert.equal(image.file,png)})
test('嵌套OneBot图片字段及base64输入可转换',async()=>{const out=await prepareImageMessage(event(),{type:'image',data:{file:'base64://'+png.toString('base64')}});assert.deepEqual(out.file,png)})
test('文件URL正确解码中文与空格，且保留原文件',async()=>{const dir=fs.mkdtempSync(path.join(os.tmpdir(),'xhh-image-'));const file=path.join(dir,'图 鉴.png');try{fs.writeFileSync(file,png);assert.deepEqual(extractRenderBuffer(pathToFileURL(file).href),png);const out=await prepareImageMessage(event(),{type:'image',file:pathToFileURL(file).href});assert.deepEqual(out.file,png);assert.ok(fs.existsSync(file))}finally{fs.unlinkSync(file);fs.rmdirSync(dir)}})
test('坏文件数据明确失败，不伪装成jpeg发送',async()=>{await assert.rejects(prepareImageMessage(event(),{type:'image',file:Buffer.from('not an image')}),/图片格式/);await assert.rejects(prepareImageMessage(event(),{type:'image',file:Buffer.alloc(0)}),/图片数据/)})
test('旧WebP真正转码为PNG并保留透明边角，不只是改后缀',async t=>{let sharp;try{sharp=(await import('sharp')).default}catch{return t.skip('宿主没有sharp，单独缺依赖分支由集成夹具验证')};const webp=await sharp({create:{width:8,height:8,channels:4,background:{r:255,g:255,b:255,alpha:0.5}}}).webp().toBuffer();const out=await prepareImageMessage(event(),{type:'image',file:webp});assert.ok(out.file.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])));assert.equal((await sharp(out.file).metadata()).hasAlpha,true);assert.ok(webp.subarray(8,12).equals(Buffer.from('WEBP')))})
test('远程图片交由SDK，不在准备阶段自行下载',async()=>{const out=await prepareImageMessage(event(),{type:'image',file:'https://example.invalid/image.png'});assert.equal(out.file,'https://example.invalid/image.png')})
test('混合文本/图片保持输入顺序、文字及mention不变',async()=>{const at={type:'at',qq:'user-openid'},msg=[at,'标题',image,'结尾'];const out=await prepareImageMessage(event(),msg);assert.equal(out[0],at);assert.equal(out[1],'标题');assert.equal(out[2].type,'image');assert.equal(out[3],'结尾');assert.equal(msg[2],image)})
test('图片再次处理保持为image段且数据不变',async()=>{const out=await prepareImageMessage(event(),image),again=await prepareImageMessage(event(),out);assert.equal(again.type,'image');assert.deepEqual(again.file,out.file)})
test('缓存和新图共用replyImage且只发送一次，保持原事件和quote',async()=>{const calls=[];const e=event({reply:async(msg,quote)=>{calls.push({msg,quote});return {message_id:['id']}}});await replyImage(e,png);await replyQuote(e,image);assert.equal(calls.length,2);assert.ok(calls.every(c=>c.msg.type==='image'));assert.equal(calls[0].quote,false);assert.equal(calls[1].quote,quoteEnabled())})
test('主动推送只使用传入联系人，不解析或改变OpenID',async()=>{const sent=[];const group={group_id:'group-openid',sendMsg:async m=>{sent.push(m);return {message_id:['ok']}}};await replyToContact(event(),group,image);assert.equal(sent.length,1);assert.equal(sent[0].type,'image');assert.equal(group.group_id,'group-openid')})
test('QQBot多图不用合并转发，逐条沿原事件发送',async()=>{const sent=[];const e=event({group:{makeForwardMsg(){throw Error('不该调用转发')}},reply:async m=>{sent.push(m);return true}});await replySegments(e,[[image,'图一'],[image,'图二']],()=>{throw Error('不该调用转发')});assert.equal(sent.length,2);assert.equal(sent[0][0].type,'image');assert.equal(sent[1][1],'图二')})
test('明确失败回执不冒充成功，兼容适配器先失败后成功ID',()=>{assert.throws(()=>checkImageReceipt(event(),image,{message_id:[],error:[{message:'upload failed'}]}),/图片发送失败/);const ret={message_id:['sent'],error:[new Error('first failure')]};assert.equal(checkImageReceipt(event(),image,ret),ret);assert.equal(checkImageReceipt(event(),image,undefined),undefined)})
test('超时或明确失败均不盲目重发图片',async()=>{for(const mode of ['timeout','failed']){let calls=0;const e=event({reply:async()=>{calls++;if(mode==='timeout')throw Error('timeout');return false}});await assert.rejects(replyImage(e,png));assert.equal(calls,1)}})
test('统一渲染器能捕获异步发送失败并只退一次文字',async()=>{const sent=[];const e=event({runtime:{render:async(_p,_t,data,opts)=>{opts.beforeRender({data});return png}},reply:async m=>{sent.push(m);return typeof m==='string'?true:{message_id:[],error:[{message:'failed'}]}}});const result=await renderTpl(e,{tpl:'help',data:{},format:'png'});assert.equal(result,false);assert.equal(sent.filter(m=>typeof m==='object').length,1);assert.equal(sent.filter(m=>typeof m==='string').length,1);assert.match(sent[1],/图片发送失败/)})


test('原生图片保留当前适配器的压缩能力及账号上下文',async()=>{
 const e=event(),calls=[];e.bot.adapter.compressImage=async(context,bytes)=>{calls.push({context,bytes});return bytes}
 const result=await prepareImageMessage(e,image);assert.equal(result.type,'image');assert.equal(calls.length,1);assert.equal(calls[0].context.self_id,e.self_id);assert.equal(calls[0].context.bot,e.bot);assert.equal(calls[0].bytes,png)
})


test('具备原生raw构造能力的QQBot保留无图床通路，不支持或能力不完整时用标准图片',async()=>{
 for (const methods of [[],['makeMsg'],['makeRawMarkdownMsg','makeMsg'],['makeRawMarkdownMsg','makeMsg','makeMarkdownImage']]) {
  const e=event();for(const method of methods)e.bot.adapter[method]=()=>{throw Error('探测能力不能执行构造方法')}
  const out=await prepareImageMessage(e,image)
  assert.equal(out.type,methods.length===3?'raw':'image')
  assert.equal(methods.length===3?out.data[0].file:out.file,png)
  if(methods.length===3)assert.equal(await prepareImageMessage(e,out),out)
 }
})
test('支持raw的适配器在群、私聊、频道回复及联系人推送保持OpenID与原回复上下文',async()=>{
 for(const platform of ['QQGroup','QQFriend','Guild','Direct']) {
  const sent=[],e=event({platform,group_id:'group-openid',user_id:'user-openid',message_id:'source-id'})
  for(const method of ['makeRawMarkdownMsg','makeMsg','makeMarkdownImage'])e.bot.adapter[method]=()=>{}
  e.reply=async function(msg,quote){assert.equal(this,e);sent.push({msg,quote});return {message_id:['sent']}}
  await replyImage(e,png);await replyQuote(e,image)
  await replyToContact(e,{sendMsg:async msg=>{sent.push({msg});return {message_id:['push']}}},image)
  assert.equal(sent.length,3);assert.ok(sent.every(x=>x.msg.type==='raw' && x.msg.data[0].file===png))
  assert.equal(e.group_id,'group-openid');assert.equal(e.user_id,'user-openid');assert.equal(e.message_id,'source-id')
 }
})
