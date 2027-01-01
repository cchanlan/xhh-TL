import { rememberStaminaOriginal } from '../utils/staminaOriginal.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import {fileURLToPath, pathToFileURL} from 'node:url'
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..')
async function harness({official=false, nativeRaw=false, send, settings={}, botId='bot', otherBot=false}={}) {
 const deliveries=[], picks=[], logs=[];let live=true, subscribed=true, writes=0, saved={sentinel:'keep'}
 const context=vm.createContext({console,Buffer,URL,process,setTimeout,clearTimeout,globalThis:null})
 context.globalThis=context
 context.segment={image:file=>({type:'image',file})}
 context.logger=Object.fromEntries(['debug','warn','error','mark'].map(k=>[k,m=>logs.push(m)]))
 const bot={uin:botId,adapter:{id:official?'QQBot':'icqq'},sdk:official?{sendGroupMessage(){}}:null}
 if(nativeRaw)for(const method of ['makeRawMarkdownMsg','makeMsg','makeMarkdownImage'])bot.adapter[method]=()=>{}
 for(const [method,type] of [['pickGroup','groups'],['pickFriend','friends']])bot[method]=id=>{
  picks.push([type,id]);return {sendMsg:async message=>{deliveries.push({type,id,message});return send?send({type,id,message,deliveries,settings,stop:()=>{subscribed=false}}):{message_id:'sent'}}}
 }
 context.Bot={bots:{[botId]:bot,...(otherBot?{other:{uin:'other',pickGroup(){assert.fail('不能借用其他机器人')}}}:{})}}
 const configApi={config:()=>settings,readPluginConfig:()=>settings,readUserConfig:()=>({...saved}),mergeMissingDefaults(){},writeUserConfig:data=>{saved=data;writes++}}
 const read=file=>fs.readFileSync(path.join(root,file),'utf8')
 const evaluate=(file,names,bindings={})=>{
  const code=read(file).replace(/^import [\s\S]*?from [^\n]+$/gm,'').replace(/^export /gm,'').replaceAll('import.meta.url',JSON.stringify(pathToFileURL(path.join(root,file)).href))
  return vm.runInNewContext(`(function(){${code}\nreturn {${names}}})()`,{...context,...bindings})
 }
 const taskIsCurrent=()=>live
 const delivery=evaluate('utils/delivery.js','resolveDeliveryBot,protocolId',{taskIsCurrent})
 const images=evaluate('utils/qqbotImage.js','isQQBot,prepareImageMessage,checkImageReceipt,deliveryRejected',{extractRenderBuffer:b=>Buffer.isBuffer(b)?b:null})
 const reply=evaluate('utils/replyHelper.js','replyToContact',{...images,rememberStaminaOriginal})
 const api=evaluate('utils/signPush.js','normalizeSignTargets,signTargetLabel,pushSignSummary',{...configApi,...delivery,...images,...reply,taskIsCurrent})
 return {...api,settings,deliveries,picks,logs,route:{bot:botId,group:'original'},current:()=>subscribed,stop:()=>{subscribed=false},reload:()=>{live=false},
  async schema(){return evaluate('guoba.support.js','supportGuoba',{...api,...configApi,fs,path,fileURLToPath,getCatalog:()=>({modules:[]})}).supportGuoba()},
  get writes(){return writes},get saved(){return saved}}
}
const key='auto_sign_push_targets'
const run=(h,opts={})=>h.pushSignSummary({key,route:h.route,current:h.current,image:Buffer.from([255,216,255,1]),text:'summary',...opts})
test('白名单归一化、去重，并拒绝不完整或重复机器人配置',async()=>{
 const h=await harness(),normalize=rows=>JSON.parse(JSON.stringify(h.normalizeSignTargets(rows)))
 assert.deepEqual(normalize([{bot:123,groups:[456,'456'],friends:['OPEN_ID']}]),[{bot:'123',groups:['456'],friends:['OPEN_ID']}])
 for(const rows of [null,{},[{}],[{bot:'b'}],[{bot:'b',groups:'1'}],[{bot:'b',groups:[9007199254740992]}],[{bot:'b',groups:['a,b']}],[{bot:'b',friends:['all']}],[{bot:'b',groups:['g']},{bot:'b',friends:['f']}]] )assert.throws(()=>normalize(rows))
})
test('空表保留原群；两种任务名单独立',async()=>{
 const h=await harness({settings:{bbs_coin_push_targets:[{bot:'bot',friends:['coin']}]}})
 await run(h,{image:null});await run(h,{key:'bbs_coin_push_targets',image:null})
 assert.deepEqual(h.deliveries.map(x=>[x.type,x.id]),[['groups','original'],['friends','coin']])
})
test('普通QQ同一机器人可推送多个群和好友，移除原群隐式发送',async()=>{
 const h=await harness({settings:{[key]:[{bot:'bot',groups:['123','456'],friends:['789']}]}})
 await run(h);assert.deepEqual(h.picks,[['groups',123],['groups',456],['friends',789]])
 assert.equal(h.deliveries.length,3);assert.ok(h.deliveries.every(x=>x.message.file))
})
test('官机群与好友OpenID原样保留，使用原生图片且不借号',async()=>{
 const h=await harness({official:true,otherBot:true,settings:{[key]:[{bot:'bot',groups:['000123'],friends:['12345678901234567890123456789012']}]}})
 await run(h)
 assert.equal(h.picks[0][1],'000123');assert.equal(h.picks[1][1],'12345678901234567890123456789012')
 assert.ok(h.deliveries.every(x=>x.message.type==='image' && Buffer.isBuffer(x.message.file)))
})
test('未列入白名单的机器人不推送，另一在线机器人不能接管',async()=>{
 const h=await harness({otherBot:true,settings:{[key]:[{bot:'other',groups:['elsewhere']}]}})
 await run(h);assert.equal(h.deliveries.length,0)
 h.settings[key]=[{bot:'missing',groups:['g']}]
 await assert.rejects(run(h,{route:{bot:'missing',group:'original'}}),/不可用/)
})
test('明确失败只向同一目标补文字，后续目标继续',async()=>{
 const h=await harness({settings:{[key]:[{bot:'bot',groups:['broken','next'],friends:['friend']}]},send:({id,message})=>id==='broken'&&typeof message!=='string'?{success:false}:{message_id:'sent'}})
 await run(h)
 assert.deepEqual(h.deliveries.map(x=>[x.id,typeof x.message]),[['broken','object'],['broken','string'],['next','object'],['friend','object']])
})
test('未知发送状态不重发或补文字，后续目标继续',async()=>{
 const h=await harness({settings:{[key]:[{bot:'bot',groups:['timeout','next']}]},send:({id})=>{if(id==='timeout')throw Error('timeout');return {message_id:'sent'}}})
 await run(h);assert.deepEqual(h.deliveries.map(x=>x.id),['timeout','next'])
})
test('图片准备失败和渲染失败均在指定目标文字降级',async()=>{
 const h=await harness({official:true,settings:{[key]:[{bot:'bot',friends:['friend']}]}})
 await run(h,{image:Buffer.from('invalid')});await run(h,{image:null})
 assert.deepEqual(h.deliveries.map(x=>[x.id,x.message]),[['friend','summary'],['friend','summary']])
})
test('名单撤销或任务停止后不再发送余下对象',async()=>{
 for(const reason of ['remove','stop']){
  const h=await harness({settings:{[key]:[{bot:'bot',groups:['first','next'],friends:['friend']}]},send:({settings,stop})=>{if(reason==='remove')settings[key]=[{bot:'bot',groups:['first']}];else stop();return {message_id:'sent'}}})
  await run(h);assert.deepEqual(h.deliveries.map(x=>x.id),['first'])
 }
 const h=await harness();h.reload();await run(h);assert.equal(h.deliveries.length,0)
})
test('名单非法时拒绝发送，不回退原群',async()=>{
 const h=await harness({settings:{[key]:[{bot:'bot',groups:[]}]}})
 await assert.rejects(run(h));assert.equal(h.deliveries.length,0)
 assert.match(h.signTargetLabel(h.settings,key,h.route),/配置有误/)
})
test('锅巴使用真实子表及群好友选择器，保存错误不写盘，保存保留旧配置',async()=>{
 const h=await harness(),guoba=(await h.schema()).configInfo
 for(const field of [key,'bbs_coin_push_targets']){
  const s=guoba.schemas.find(x=>x.field===field)
  assert.equal(s.component,'GSubForm');assert.equal(s.componentProps.multiple,true)
  assert.equal(s.componentProps.schemas.find(x=>x.field==='groups').component,'GSelectGroup')
  assert.equal(s.componentProps.schemas.find(x=>x.field==='friends').component,'GSelectFriend')
 }
 const ctx={Result:{ok:()=>({ok:true}),error:message=>({ok:false,message})}}
 let result=await guoba.setConfigData({[key]:[{bot:'b',groups:[]}]},ctx)
 assert.equal(result.ok,false);assert.equal(h.writes,0)
 result=await guoba.setConfigData({[key]:[{bot:'b',groups:['g','g'],friends:['f']}],bbs_coin_push_targets:[]},ctx)
 assert.equal(result.ok,true);assert.equal(h.writes,1);assert.equal(h.saved.sentinel,'keep');assert.equal(h.saved[key][0].groups.length,1)
})

test('官机先报错但最后已有消息 ID 时不补发文字',async()=>{
 const h=await harness({official:true,send:()=>({errors:['intermediate'],message_id:'sent'})})
 await run(h);assert.equal(h.deliveries.length,1);assert.equal(h.deliveries[0].message.type,'image')
})


test('具备raw能力的官机签到群与私聊推送仍使用标准图片段',async()=>{
 const h=await harness({official:true,nativeRaw:true,settings:{[key]:[{bot:'bot',groups:['group-openid'],friends:['friend-openid']}]}})
 await run(h)
 assert.equal(h.deliveries.length,2)
 assert.ok(h.deliveries.every(x=>x.message.type==='image' && Buffer.isBuffer(x.message.file)))
 assert.deepEqual(h.picks,[['groups','group-openid'],['friends','friend-openid']])
})
