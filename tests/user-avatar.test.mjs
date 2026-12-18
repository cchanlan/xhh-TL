import test from 'node:test'
import assert from 'node:assert/strict'
import { queryMention, userAvatar } from '../utils/userAvatar.js'
import { safeFile } from '../utils/moduleStore.js'
import { renderTpl } from '../utils/render.js'
const fixture = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
const src = 'data:image/png;base64,'+fixture.toString('base64')
// 以下账号均为测试夹具，fetch 已拦截，实际 AppID 由当前事件提供。
const bot = {uin:'2850000011', info:{appid:'102077123',id:'MY_BOT'},adapter:{id:'QQBot'}}
const event = () => ({bot:{...bot},user_id:'2850000011:OWNER',self_id:'2850000011',group_id:'group-id',isGroup:true})
const success = x => assert.match(x,/^data:image\/png;base64,/)
const fallback = x => assert.match(x,/^data:image\/svg\+xml,/)
function network(t,cb = () => new Response(fixture)) {
  const calls=[]
  t.mock.method(globalThis,'fetch',async url=>{calls.push(String(url));return cb(String(url))})
  return calls
}
for (const id of ['2850000011','102077123','MY_BOT','qg_MY_BOT','2850000011:MY_BOT','2850000011\uf03aMY_BOT','all','2850000011:undefined']) {
  test('忽略机器人或无效目标 '+id,()=>assert.equal(queryMention({...event(),at:id,message:[{type:'at',qq:id}]}),''))
}
test('is_you 与 e.at 都指向机器人，另一个 at 仍保留原始 OpenID',()=>{
  const e={...event(),at:'BOT_ALIAS',message:[{type:'at',qq:'2850000011:BOT_ALIAS',is_you:'true'},{type:'at',data:{qq:'2850000011:00000012345678901234567890',is_you:'false'}}]}
  assert.equal(queryMention(e),'2850000011:00000012345678901234567890')
  assert.equal(e.at,'BOT_ALIAS')
})
test('频道机器人标志和私聊无 at',()=>{
  assert.equal(queryMention({...event(),at:'qg_GUILD_ID',raw:{mentions:[{id:'GUILD_ID',bot:true}]}}),'')
  assert.equal(queryMention({user_id:123456,at:true}),'')
})
test('数字 QQ 群成员优先，多页只读取一次且不复用到第二人', async t=>{
  const calls=network(t),e={...event(),user_id:'12345678',bot:{adapter:{id:'OneBotv11'}}},seen=[]
  e.bot.pickMember=(g,id)=>({getAvatarUrl:async()=>{seen.push([g,id]);return src}})
  const images=await Promise.all([userAvatar(e,e.user_id),userAvatar(e,e.user_id),userAvatar(e,'22345678')]);images.forEach(success)
  assert.deepEqual(seen,[['group-id',e.user_id],['group-id','22345678']]);assert.equal(calls.length,0)
})
test('两个机器人并发查询同一 OpenID 时分别使用自己的 AppID，优先 /640',async t=>{
  const calls=network(t),previous=globalThis.Bot
  t.after(()=>{globalThis.Bot=previous})
  const accountA={uin:101,info:{appid:200001},adapter:{id:'QQBot'}}
  const accountB={uin:102,appid:200002,adapter:{id:'QQBot'}}
  globalThis.Bot={bots:new Map([[101,accountA],[102,accountB]]),get appid(){throw Error('禁止读取全局随机账号')}}
  const events=[{self_id:'101',bot:{adapter:{id:'QQBot'}},isGroup:true},{self_id:102,bot:accountB,isPrivate:true}]
  const output=await Promise.all(events.map(e=>userAvatar(e,'SAME_OPEN_ID')))
  output.forEach(success)
  assert.deepEqual(calls.sort(),[accountA.info.appid,accountB.appid].map(id=>`https://q.qlogo.cn/qqapp/${id}/SAME_OPEN_ID/640`))
})
test('账号实例冲突时只接受与 self_id 匹配的机器人',async t=>{
  const prev=globalThis.Bot;t.after(()=>{globalThis.Bot=prev})
  const calls=network(t);globalThis.Bot={bots:{102:{uin:102,info:{appid:200002}}}}
  success(await userAvatar({self_id:'102',bot:{uin:'101',appid:200001}},'OPEN_ID'))
  assert.deepEqual(calls,['https://q.qlogo.cn/qqapp/200002/OPEN_ID/640'])
})
test('非数字 OpenID 优先 /640，失败才使用适配器的 /0',async t=>{
  const calls=network(t,url=>url.endsWith('/640')?new Response(null,{status:404}):new Response(fixture)),e=event()
  const prefix=`https://q.qlogo.cn/qqapp/${e.bot.info.appid}/OWNER/`
  e.bot.pickMember=()=>({getAvatarUrl:()=>prefix+'0'})
  success(await userAvatar(e,e.user_id));assert.deepEqual(calls,[prefix+'640',prefix+'0'])
})
test('原生 OpenID 即使适配器能提供图像也先请求当前应用 /640',async t=>{
  const calls=network(t),e=event();e.bot.pickMember=()=>({getAvatarUrl:()=>src})
  success(await userAvatar(e,e.user_id));assert.deepEqual(calls,[`https://q.qlogo.cn/qqapp/${e.bot.info.appid}/OWNER/640`])
})
test('私聊同步好友头像',async t=>{
  const calls=network(t),e={bot:{pickFriend:id=>({user_id:id,getAvatarUrl:()=>src})},user_id:123456}
  success(await userAvatar(e,e.user_id));assert.equal(calls.length,0)
})
for (const sep of [':','\uf03a','!']) test('当前账号 AppID + 原 OpenID /640，前缀分隔符 '+sep,async t=>{
  const calls=network(t),e=event();e.bot.adapter={id:'QQBot',sep};e.bot.pickMember=()=>{throw Error('absent')}
  success(await userAvatar(e,'2850000011'+sep+'00000000000000000000000000001234'))
  assert.deepEqual(calls,[`https://q.qlogo.cn/qqapp/${e.bot.info.appid}/00000000000000000000000000001234/640`])
})
test('单账号 Bot.appid 兼容',async t=>{
  const prev=globalThis.Bot;t.after(()=>{globalThis.Bot=prev});globalThis.Bot={appid:123456}
  const calls=network(t);success(await userAvatar({user_id:'a_B-c'},'a_B-c'))
  assert.deepEqual(calls,['https://q.qlogo.cn/qqapp/123456/a_B-c/640'])
})
test('多账号不从全局 AppID 或其它前缀拼头像',async t=>{
  const prev=globalThis.Bot;t.after(()=>{globalThis.Bot=prev});globalThis.Bot={bots:{},appid:999999}
  const calls=network(t);fallback(await userAvatar({...event(),bot:{adapter:{id:'QQBot'}}},'OPENID'))
  fallback(await userAvatar(event(),'other:OPENID'));assert.equal(calls.length,0)
})
test('拒绝普通 QQ 地址中的机器人号和 OpenID，拒绝其他账号 qqapp 地址',async t=>{
  const calls=network(t,()=>new Response(null,{status:404})),e=event();e.bot.pickMember=()=>({getAvatarUrl:()=>`https://q1.qlogo.cn/g?nk=${e.self_id}`})
  e.bot.pickFriend=()=>({getAvatarUrl:()=>`https://q.qlogo.cn/qqapp/999999/OWNER/0`})
  fallback(await userAvatar(e,e.user_id));assert.deepEqual(calls,[`https://q.qlogo.cn/qqapp/${e.bot.info.appid}/OWNER/640`])
})
test('频道群与私聊使用频道资料，不发 qqapp 请求',async t=>{
  const calls=network(t),e={...event(),user_id:'qg_123456789',sender:{avatar:src}}
  success(await userAvatar(e,e.user_id));success(await userAvatar({...e,isGroup:false,group_id:null},e.user_id))
  fallback(await userAvatar(e,'qg_22222222'));assert.equal(calls.length,0)
})
test('不拿发送者头像替代被查询者，不请求不可信地址',async t=>{
  const calls=network(t,()=>new Response('missing',{status:404})),e=event();e.sender={avatar:src};e.bot.pickMember=()=>({getAvatarUrl:()=> 'file:///tmp/not-an-avatar'})
  fallback(await userAvatar(e,'2850000011:TARGET'));assert.deepEqual(calls,[`https://q.qlogo.cn/qqapp/${e.bot.info.appid}/TARGET/640`])
})
test('普通 QQ 号码兜底保持原图地址',async t=>{
  const calls=network(t);success(await userAvatar({user_id:123456,bot:{adapter:{id:'OneBotv11'}}},123456))
  assert.deepEqual(calls,['https://q1.qlogo.cn/g?b=qq&s=0&nk=123456'])
})
test('只接受图片，空响应/HTML/异常不会让整张卡失败',async t=>{
  network(t,()=>new Response('<html>error</html>'));fallback(await userAvatar(event(),'2850000011:OWNER'))
})
test('renderTpl 选择模板传入的实际查询用户',async t=>{
  const e=event(),calls=network(t);let data
  e.runtime={render:async (_p,_t,d)=>{data=d;return fixture}}
  await renderTpl(e,{tpl:'Tl/Tl',data:{qq:'2850000011:OTHER',qqname:'访客'},format:'png',reply:false})
  success(data.userAvatar);assert.deepEqual(calls,[`https://q.qlogo.cn/qqapp/${e.bot.info.appid}/OTHER/640`])
})
test('新文件受核心路径保护',()=>assert.throws(()=>safeFile('utils/userAvatar.js'),/路径不允许/))

test('有 AppID 时普通数字 QQ 仍先取成员，取不到则按 QQ 原图回退',async t=>{
  const calls=network(t),e=event(),picked=[]
  e.bot.pickMember=(group,id)=>{picked.push(id);return {getAvatarUrl:async()=>''}}
  success(await userAvatar(e,'12345678'))
  assert.deepEqual(picked,['12345678']);assert.deepEqual(calls,['https://q1.qlogo.cn/g?b=qq&s=0&nk=12345678'])
})
test('机器人 uin 和 self_id 不同但 self_id 是 AppID 时仍按当前应用取图',async t=>{
  const calls=network(t),e=event();e.self_id=e.bot.info.appid
  success(await userAvatar(e,e.user_id));assert.deepEqual(calls,[`https://q.qlogo.cn/qqapp/${e.bot.info.appid}/OWNER/640`])
})
test('纯数字长 OpenID 仍保持完整，不转 QQ',async t=>{
  const calls=network(t),e=event(),id='00000000000000000000000001234567'
  success(await userAvatar(e,id));assert.deepEqual(calls,[`https://q.qlogo.cn/qqapp/${e.bot.info.appid}/${id}/640`])
})

test('单账号只有 Bot.appid 且有 self_id 时兼容事件中的机器人实例',async t=>{
  const prev=globalThis.Bot;t.after(()=>{globalThis.Bot=prev});globalThis.Bot={appid:200003}
  const calls=network(t)
  for(const bot of [globalThis.Bot,{adapter:{id:'QQBot'}}]) {
    success(await userAvatar({self_id:'103',bot},'FOO'))
  }
  assert.deepEqual(calls,Array(2).fill('https://q.qlogo.cn/qqapp/200003/FOO/640'))
})
test('多个账号直接挂在 Bot 上时不使用根的 AppID',async t=>{
  const prev=globalThis.Bot;t.after(()=>{globalThis.Bot=prev})
  globalThis.Bot={appid:200003,103:{uin:103,appid:200004},104:{uin:104}}
  const calls=network(t)
  success(await userAvatar({self_id:'103'},'FOO'))
  fallback(await userAvatar({self_id:'104'},'FOO'))
  assert.deepEqual(calls,['https://q.qlogo.cn/qqapp/200004/FOO/640'])
})
