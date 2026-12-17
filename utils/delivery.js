import {taskIsCurrent} from './taskLifecycle.js'
import crypto from 'node:crypto'
/** 主动发送只认订阅来源机器人；旧记录多账号归属不明时不猜。 */
export function protocolId(value) {
  if (typeof value === 'number') return value
  const s=String(value ?? '')
  if (/^[1-9]\d*$/.test(s) && Number.isSafeInteger(Number(s))) return Number(s)
  return s
}
const scalarId=value=>(typeof value==='string'||typeof value==='number')&&String(value)!==''?String(value):''
const idOf=bot=>scalarId(bot?.uin)||(!Array.isArray(bot?.uin)?scalarId(bot?.self_id):'')
const resolvedIdOf=bot=>{
  const id=idOf(bot)
  if(id)return id
  if(!Array.isArray(bot?.uin))return ''
  const ids=[...new Set(bot.uin.map(scalarId).filter(Boolean))]
  return ids.length===1?ids[0]:''
}
const own=(object,key)=>object&&Object.prototype.hasOwnProperty.call(object,key)
// Miao/NapCat 的账号可在 Bot[id]，TRSS/JiuLi 通常在 Bot.bots[id]；Map 也按精确键读取。
function indexedBot(root,id){
  for(const registry of [root.bots,root]){
    if(!registry)continue
    let bot,exact=false
    if(registry instanceof Map){
      for(const key of [id,protocolId(id)])if(registry.has(key)){bot=registry.get(key);exact=true;break}
    }else {bot=registry[id];exact=!!own(registry,id)}
    if(!usable(bot,id))continue
    const identity=idOf(bot)
    // Proxy 可能把不存在的属性回退到默认账号，不能把它认作指定账号。
    if(identity===id||(!identity&&exact))return bot
  }
}
function declaredIds(root){
  const values=[...(Array.isArray(root.uin)?root.uin:[idOf(root)]),...(Array.isArray(root.adapter)?root.adapter:[])]
  if(root.bots instanceof Map)values.push(...root.bots.keys())
  else if(root.bots&&typeof root.bots==='object')values.push(...Object.keys(root.bots))
  values.push(...Object.keys(root))
  return [...new Set(values.map(scalarId).filter(id=>id&&!['stdin','mock'].includes(id.toLowerCase())))]
}
function rootForId(root,id,groupId=''){
  if(!usable(root,id))return false
  const group=root.gl?.get?.(protocolId(groupId))||root.gl?.get?.(String(groupId))
  const owner=scalarId(group?.uin)||scalarId(group?.self_id)||scalarId(group?.bot_id)
  if(owner&&owner!==id)return false
  const direct=idOf(root)
  if(direct)return direct===id
  if(!Array.isArray(root.uin))return false
  const ids=[...new Set(root.uin.map(scalarId).filter(Boolean))]
  // 只兼容身份明确的单账号根对象；不能仅凭“当前只有一个在线号”接管其他账号订阅。
  if(ids.length!==1||ids[0]!==id)return false
  return !declaredIds(root).some(key=>key!==id&&indexedBot(root,key))
}
function unavailable(botId,ids){
  const error=new Error('订阅机器人不可用，请在目标机器人重新开启对应订阅')
  error.code='XHH_DELIVERY_BOT_UNAVAILABLE'
  error.botId=String(botId)
  error.availableBotIds=ids
  return error
}
const usable=(bot,key='')=>bot && !['stdin','mock'].includes(String(key||idOf(bot)).toLowerCase()) && typeof bot.pickGroup==='function'
export function subscriptionRoute(e){
  const botId=String(e?.self_id || resolvedIdOf(e?.bot) || '')
  if(!botId || ['stdin','mock'].includes(botId.toLowerCase())) throw new Error('当前机器人不支持订阅推送')
  return {revision:crypto.randomUUID(),bot:botId,group:String(e.group_id),user:String(e.user_id),account:String(e.originalUserId ?? e.user_id)}
}
export function resolveDeliveryBot(botId='',groupId=''){
  const root=globalThis.Bot
  if(!root) throw new Error('机器人尚未就绪')
  if(botId!==undefined&&botId!==null&&String(botId)!==''){
    const id=String(botId),bot=indexedBot(root,id)
    if(bot)return bot
    if(rootForId(root,id,groupId))return root
    throw unavailable(id,declaredIds(root).filter(key=>indexedBot(root,key)||rootForId(root,key,groupId)))
  }
  const ids=declaredIds(root),all=[]
  for(const id of ids){
    const bot=indexedBot(root,id)||(rootForId(root,id,groupId)?root:null)
    if(bot&&!all.some(([,b])=>b===bot))all.push([id,bot])
  }
  const matching=all.filter(([id,b])=>{
    const group=b.gl?.get?.(protocolId(groupId))||b.gl?.get?.(String(groupId))
    // 根对象聚合的群缓存可能来自另一账号，不拿它作错误归属证据。
    const owner=scalarId(group?.uin)||scalarId(group?.self_id)||scalarId(group?.bot_id)
    return (!owner||owner===id)&&(b.gl?.has?.(protocolId(groupId))||b.gl?.has?.(String(groupId)))
  })
  if(matching.length===1)return matching[0][1]
  if(!matching.length&&all.length===1)return all[0][1]
  throw new Error('旧订阅无法确定发送机器人，请重新设置订阅')
}
export function deliveryGroup(groupId,botId=''){
  if(!taskIsCurrent())throw new Error('任务所属模块已重载，停止旧任务发送')
  if(groupId===undefined||groupId===null||String(groupId)==='') throw new Error('订阅缺少群标识')
  const bot=resolveDeliveryBot(botId,groupId),group=bot.pickGroup(protocolId(groupId))
  if(typeof group?.sendMsg!=='function') throw new Error('当前协议不支持群消息发送')
  return {bot,group}
}
export function scheduledEvent(qq,groupId,route={},Runtime){
  const {bot,group}=deliveryGroup(groupId,route.bot||'')
  const event={user_id:route.user||qq,originalUserId:route.account||qq,self_id:route.bot||resolvedIdOf(bot),bot,isGroup:true,group_id:groupId,group,message:[],msg:'',reply:async()=>false,sender:{nickname:String(qq)}}
  if(Runtime)event.runtime=new Runtime(event)
  return event
}
export function mention(userId){
  const id=protocolId(userId)
  if(typeof globalThis.segment?.at==='function')return globalThis.segment.at(id)
  return '@'+String(userId)+' '
}

/** 保持旧版单目的地订阅语义，但其他机器人不能覆盖或取消已有记录。 */
export function ownsSubscription(sub,e){
  if(!sub)return true
  const id=String(e?.self_id || resolvedIdOf(e?.bot) || '')
  if(sub.bot)return String(sub.bot)===id
  try{return resolvedIdOf(resolveDeliveryBot('',sub.group))===id}catch{return false}
}
export function canChangeSubscription(sub,e){
  if(ownsSubscription(sub,e))return true
  e?.reply?.('请到原订阅机器人处关闭订阅后再设置。',false)
  return false
}
export function subscriptionMatches(current,expected){
  if(!current||!expected)return false
  const fields=['revision','bot','group','user','account','threshold']
  return fields.every(k=>String(current[k]??'')===String(expected[k]??'')) &&
    JSON.stringify(Object.keys(current.uids||{}).sort())===JSON.stringify(Object.keys(expected.uids||{}).sort())
}
