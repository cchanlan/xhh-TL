import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { BUTTON_ACTIONS, setQQBotMenuProvider, buildQQBotMenu, menuForQQBotEvent, appendQQBotButtons, supportsQQBotButtons, qqbotReplyStopped, parseQQBotMenu, menuFallbackText } from '../utils/qqbotButtons.js'
import { isQQBot, qqbotCommandText } from '../utils/qqbotImage.js'
import { replyPrepared, replyToContact } from '../utils/replyHelper.js'
const source=fs.readFileSync(new URL('../apps/help.js',import.meta.url),'utf8')
const createHelp=new Function('plugin','isQQBot','qqbotCommandText','buildQQBotMenu','menuForQQBotEvent','menuFallbackText','quoteEnabled','replyPrepared','filterHelpGroups','disabledModuleLabels','isModuleVisible',source.replace(/^import .*\n/gm,'').replace(/^export /gm,'')+';return {qqbotHelp,qqbotButtonSections}')
function fixture(enabled){const visible=id=>!enabled||enabled.includes(id);const filter=groups=>groups.map(g=>({...g,list:g.list.filter(i=>!i.module||(Array.isArray(i.module)?i.module:[i.module]).every(visible))})).filter(g=>g.list.length);return createHelp(class{constructor(o){Object.assign(this,o)}},isQQBot,qqbotCommandText,buildQQBotMenu,menuForQQBotEvent,menuFallbackText,()=>false,replyPrepared,filter,()=>[],visible)}
const catalog=fixture().qqbotButtonSections()
setQQBotMenuProvider(()=>catalog)
globalThis.logger ??= {warn(){},error(){},debug(){}}
globalThis.segment={button:(...data)=>({type:'button',data}),image:file=>({type:'image',file})}
const event=(msg='#小火花帮助',extra={})=>({msg,raw_message:msg,bot:{adapter:{id:'QQBot'}},self_id:'app',user_id:'app:LONG_OPENID_ABC',message_id:'passive-id',isGroup:true,group_openid:'GROUP_OPENID',reply:async()=>({message_id:'reply-id'}),...extra})
const business=menu=>menu.rows.flat().filter(b=>b.module)
test('目录同源过滤卸载、关闭模块并保留独立鸣潮开关',()=>{assert.equal(fixture(['tl']).qqbotButtonSections().length,1);const c=fixture(['tl','waves']).qqbotButtonSections();assert.ok(c[0].modules.includes('waves'));assert.ok(business(buildQQBotMenu(c,'tl')).some(b=>b.input==='#鸣潮体力'));assert.equal(business(buildQQBotMenu(fixture(['tl']).qqbotButtonSections(),'tl')).some(b=>b.input==='#鸣潮体力'),false);assert.deepEqual(fixture([]).qqbotButtonSections(),[])})
test('全分类全部页及边界不超过五行三列，长标签单行完整显示',()=>{for(const key of ['',...catalog.map(c=>c.key)]){const last=buildQQBotMenu(catalog,key,99);for(let page=1;page<=last.pages;page++){const m=buildQQBotMenu(catalog,key,page);assert.ok(m.rows.length<=5);for(const row of m.rows){assert.ok(row.length>=1&&row.length<=3);for(const b of row)if([...b.text].reduce((n,c)=>n+(c.charCodeAt(0)<128?.5:1),0)>4)assert.equal(row.length,1)}}assert.equal(buildQQBotMenu(catalog,key,-1).page,1);assert.equal(last.page,last.pages)}})
test('根菜单全部入口可到达且翻页不丢分类',()=>{const seen=[];const last=buildQQBotMenu(catalog,'',99);for(let p=1;p<=last.pages;p++)for(const b of buildQQBotMenu(catalog,'',p).rows.flat())if(!['总帮助','上一页','下一页'].includes(b.text))seen.push(b.input);assert.deepEqual(seen,catalog.map(c=>`#${c.word}帮助`))})
test('菜单宿主规则、零宽、分类别名、页码与普通QQ让行',async()=>{const {qqbotHelp}=fixture();const app=new qqbotHelp(),rule=app.rule.find(r=>r.fnc==='buttonMenu');for(const c of catalog)for(const word of c.words)for(const msg of [`#小火花菜单${word}1`,[...`#小火花菜单${word}1`].join('\u200b')]){assert.ok(new RegExp(rule.reg).test(msg),msg);assert.ok(menuForQQBotEvent(event(msg),catalog)?.rows?.length)}assert.ok(new RegExp(rule.reg).test('#小火花菜单1'));assert.equal(new RegExp(rule.reg).test('#小火花菜单1abc'),false);assert.equal(await app.buttonMenu(event('#小火花菜单1',{bot:{adapter:{id:'OneBotv11'}}})),false);assert.deepEqual(parseQQBotMenu('#小火花菜单2'),{word:'',page:2});assert.equal(menuForQQBotEvent(event('#小火花菜单未知1')).hint,'该功能当前未启用')})
test('分页实际方法只回复一次文字和键盘，不渲染帮助图',async()=>{const app=new (fixture().qqbotHelp)(),sent=[];app.renderHelpImage=()=>{throw Error('分页不应出图')};await app.buttonMenu(event('#小火花菜单1',{reply:async msg=>{sent.push(msg);return {id:'sent'}}}));assert.equal(sent.length,1);assert.equal(sent[0].at(-1).type,'button');assert.match(sent[0][0],/第 1\//)})
test('群按钮保留完整OpenID、普通样式、原事件；同事件仅附一次',()=>{const e=event(),copy={...e},out=appendQQBotButtons(e,'图片说明');assert.equal(out.at(-1).type,'button');for(const b of out.at(-1).data.flat()){assert.deepEqual(b.permission,['app:LONG_OPENID_ABC']);assert.equal(b.QQBot.render_data.style,0);assert.equal(b.clicked_text,b.text)}assert.deepEqual(e,copy);assert.equal(appendQQBotButtons(e,'第二条'),'第二条')})
test('私聊不附群权限，频道、legacy、主动推送与非官机不附按钮',()=>{const e=event(undefined,{isGroup:false,group_openid:undefined}),out=appendQQBotButtons(e,'私聊');assert.ok(out.at(-1).data.flat().every(b=>!b.permission));for(const extra of [{guild_id:'guild'},{channel_id:'channel'},{legacy:true},{message_id:undefined},{msg:''},{bot:{adapter:{id:'OneBotv11'}}}]){const x=event(undefined,extra);assert.equal(supportsQQBotButtons(x),false);assert.equal(appendQQBotButtons(x,'原消息'),'原消息')}})
test('已有键盘不重复添加，普通QQ保持原消息对象',()=>{const msg=['文字',{type:'button',data:[]}];assert.equal(appendQQBotButtons(event(),msg),msg);const plain=event(undefined,{bot:{adapter:{id:'OneBotv11'}}});assert.equal(appendQQBotButtons(plain,msg),msg)})
test('所有操作类按钮只填输入框；星铁抽卡使用明确前缀',()=>{for(const k of ['redeem','ww_redeem','sign','bbs_coin','sr_gacha'])for(const b of BUTTON_ACTIONS[k])if(!/列表$/.test(b.input)&&/签到|使用兑换码|自动兑换码|验证码|导入|更新/.test(b.input))assert.equal(b.send,false,b.input);assert.ok(BUTTON_ACTIONS.sr_gacha.every(b=>b.input.startsWith('#星铁')))})
test('失败回执或40034128异常停止同事件后续回复；不盲目补发',async()=>{for(const failure of [false,{ok:false}]){let calls=0;const e=event(undefined,{reply:async()=>{calls++;return failure}});await replyPrepared(e,'失败');assert.equal(qqbotReplyStopped(e),true);assert.equal(await replyPrepared(e,'不要补发'),false);assert.equal(calls,1)}let calls=0;const e=event(undefined,{reply:async()=>{calls++;throw Error('40034128')}});await assert.rejects(replyPrepared(e,'失败'),/40034128/);await replyPrepared(e,'不要补发');assert.equal(calls,1)})
test('联系人主动推送不加被动键盘',async()=>{const sent=[];await replyToContact(event(),{sendMsg:async m=>{sent.push(m);return true}},'主动推送');assert.deepEqual(sent,['主动推送'])})

test('新图与缓存图始终调用segment.image，图片与按钮同次回复且不包装raw',async()=>{
 const previous=globalThis.segment,calls=[],png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aF9sAAAAASUVORK5CYII=','base64')
 globalThis.segment={...previous,image:file=>{calls.push(file);return {type:'image',file}}}
 try{
  for(const msg of ['#小火花帮助','#体力查询帮助']){
   const sent=[],e=event(msg,{bot:{adapter:{id:'QQBot',makeRawMarkdownMsg(){},makeMsg(){},makeMarkdownImage(){}},sdk:{sendGroupMessage(){}}},reply:async outgoing=>{sent.push(outgoing);return {message_id:'sent'}}})
   await replyPrepared(e,globalThis.segment.image(png))
   assert.equal(sent.length,1);assert.deepEqual(sent[0].map(x=>x.type),['image','button']);assert.equal(sent[0][0].file,png);assert.equal(sent[0].some(x=>x.type==='raw'),false)
  }
  assert.equal(calls.length,4)
 }finally{globalThis.segment=previous}
})


test('所有分类分页的执行按钮走回调，填写与确认按钮不自动执行', () => {
 for(const key of ['',...catalog.map(c=>c.key)]){
  const last=buildQQBotMenu(catalog,key,99)
  for(let page=1;page<=last.pages;page++)for(const isGroup of [true,false]){
   const menu=buildQQBotMenu(catalog,key,page)
   const e=event('#小火花帮助',{isGroup,group_openid:isGroup?'GROUP_OPENID':undefined})
   const buttons=appendQQBotButtons(e,'结果',menu).at(-1).data.flat()
   assert.equal(buttons.length,menu.rows.flat().length)
   menu.rows.flat().forEach((action,i)=>{
    const b=buttons[i]
    if(action.send){
     assert.equal(b.callback,action.input);assert.equal(b.toCallback,true)
     assert.equal('input' in b,false);assert.equal('send' in b,false)
    }else{
     assert.equal(b.input,action.input);assert.equal(b.send,false)
     assert.equal('callback' in b,false);assert.equal('toCallback' in b,false)
    }
   })
  }
 }
})

test('回调事件可连续打开帮助、分类与翻页，保留原上下文', () => {
 for(const msg of ['#小火花帮助','#小火花菜单1','#小火花菜单2','#体力查询帮助','#体力']){
  const e=event(msg,{sub_type:'callback',event_id:'INTERACTION_CREATE_test',message_id:'event_INTERACTION_CREATE_test'})
  const out=appendQQBotButtons(e,{type:'image',file:'fixture'})
  assert.equal(out.at(-1).type,'button')
  assert.ok(out.at(-1).data.flat().some(b=>b.callback))
  assert.equal(e.event_id,'INTERACTION_CREATE_test');assert.equal(e.user_id,'app:LONG_OPENID_ABC')
 }
})
