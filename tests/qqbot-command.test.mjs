import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {qqbotCommandText} from '../utils/qqbotImage.js'
globalThis.logger ??= {warn(){},error(){}}
const source=fs.readFileSync(new URL('../apps/help.js',import.meta.url),'utf8')
const build=new Function('plugin','qqbotCommandText','isModuleVisible','filterHelpGroups','disabledModuleLabels','isQQBot',source.replace(/^import .*\n/gm,'').replace(/^export /gm,'')+';return {help,qqbotHelp,words:SUB_HELP_WORDS}')
const {help,qqbotHelp,words}=build(class{constructor(opts){Object.assign(this,opts)}},qqbotCommandText,id=>id!=='sr_wiki',x=>x,()=>[],e=>e.bot?.adapter?.id==='QQBot')
const qqbot=msg=>({msg,original_msg:msg,raw_message:msg,bot:{adapter:{id:'QQBot'}},self_id:'app',user_id:'app:OPENID',message_id:'passive',reply:async()=>true})
async function dispatch(e){const app=new help(),calls=[];app.renderHelpImage=async(_e,data)=>{calls.push(data);return true};for(const rule of app.rule)if(new RegExp(rule.reg).test(e.msg)){const result=await app[rule.fnc](e);if(result!==false)return {result,calls}}return {result:false,calls}}
test('QQBot指令清理格式字符，但不修改任何事件字段',()=>{const e=qqbot('#银\u200b昼\u2060'),copy={...e};assert.equal(qqbotCommandText(e),'#银昼');assert.deepEqual(e,copy);assert.equal(e.message_id,'passive');assert.equal(e.user_id,'app:OPENID')})
test('普通QQ不做格式字符清理，空文本安全',()=>{assert.equal(qqbotCommandText({msg:'#银\u200b昼',bot:{adapter:{id:'OneBotv11'}}}),'#银\u200b昼');assert.equal(qqbotCommandText(null),'')})
test('所有子帮助及其历史别名经真实规则和方法处理',async()=>{for(const item of words)for(const word of item.words){const out=await dispatch(qqbot('#'+word+'帮助'));assert.equal(out.calls.length,1,word);assert.equal(out.calls[0].title,'小火花帮助 · '+item.group)}})
test('子帮助的首尾及字间零宽格式字符不再造成宿主静默跳过',async()=>{for(const item of words)for(const word of item.words)for(const char of ['\u200b','\u200c','\u200d','\u2060','\ufeff']){const raw=char+'#'+[...word+'帮助'].join(char)+char,e=qqbot(raw);const out=await dispatch(e);assert.equal(out.calls.length,1,word);assert.equal(e.msg,raw);assert.equal(e.raw_message,raw)}})
test('主帮助全部原有前后缀经宿主规则命中，格式字符也能识别',async()=>{for(const prefix of ['小火花','xhhTL','xhh-TL','xhh'])for(const suffix of ['命令','帮助','菜单','help','说明','功能','指令','使用说明'])for(const extra of ['','插件']){const text='#'+prefix+extra+' '+suffix;for(const raw of [text,[...text].join('\u200b')])assert.equal((await dispatch(qqbot(raw))).calls.length,1,raw)}})
test('不依赖accept前处理，前置插件已认领accept也仍能按规则处理',async()=>{assert.equal(typeof new help().accept,'undefined');assert.equal((await dispatch(qqbot('#原神版本帮助\u200b'))).calls.length,1)})
test('普通QQ的零宽指令保持不处理，无关聊天和近似词不抢占',async()=>{for(const msg of ['#原神版本帮助\u200b','#小火花帮\u200b助']){const e=qqbot(msg);e.bot.adapter.id='OneBotv11';assert.equal((await dispatch(e)).calls.length,0)}for(const msg of ['你好👩‍💻','#银昼\u200b','#原神版本帮助更多','#xhh-TTL帮助'])assert.equal((await dispatch(qqbot(msg))).calls.length,0)})

test('官机专用帮助沿用宿主过滤名，仅接已开启的专属入口，普通帮助保持原优先级',async()=>{
  const app=new qqbotHelp(),normal=new help(),sent=[]
  assert.equal(normal.name,app.name);assert.ok(app.priority<9);assert.equal(normal.priority,500)
  for(const r of [...app.rule,...normal.rule])assert.equal(typeof r.reg,'string')
  app.renderHelpImage=async(e,data)=>{sent.push(data.title);return false}
  for(const cmd of ['#原神版本帮助','#星铁版本帮助','#原神图鉴帮助','#鸣潮兑换码帮助','#鸣潮兑换帮助']){
    const e=qqbot(cmd);assert.ok(new RegExp(app.rule[0].reg).test(e.msg));assert.equal(await app.quickHelp(e),true)
    e.bot.adapter.id='OneBotv11';assert.equal(await app.quickHelp(e),false)
  }
  assert.equal(await app.quickHelp(qqbot('#星铁图鉴帮助')),false)
  for(const msg of ['#签到帮助','#攻略帮助','#其他帮助','#下期深渊'])assert.equal(new RegExp(app.rule[0].reg).test(msg),false)
  assert.equal(sent.length,5)
})

test('只恢复能从官机原文核实的重复前缀，不还原角色或人为双井号',async()=>{
  const e=qqbot('#原神版本帮助'),app=new qqbotHelp();e.msg='##原神版本帮助'
  let count=0;app.renderHelpImage=async()=>{count++;return true}
  assert.ok(new RegExp(app.rule[0].reg).test(e.msg));assert.equal(await app.quickHelp(e),true)
  assert.equal(await app.quickHelp(qqbot('##原神版本帮助')),false);assert.equal(count,1)
  assert.equal(e.msg,'##原神版本帮助');assert.equal(e.raw_message,'#原神版本帮助')
  assert.equal(qqbotCommandText({...e,msg:'#角色详情'}),'#角色详情')
  assert.equal(qqbotCommandText({...e,msg:'##银昼'}),'##银昼')
  assert.equal(qqbotCommandText({...e,bot:{adapter:'OneBotv11'}}),'##原神版本帮助')
})
