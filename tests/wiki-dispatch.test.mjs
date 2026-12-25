import test from 'node:test'
import assert from 'node:assert/strict'
import {wikiPriority} from '../utils/wikiDispatch.js'
import {safeFile} from '../utils/moduleStore.js'
const event={post_type:'message',message_type:'private',sub_type:'friend'}
function host(reg,rule={},app={}) {
  return {priority:[{key:'plugins\\genshin\\apps\\role.js',plugin:{name:'角色查询',event:'message',rule:[{reg,...rule}],...app}}]}
}
const active=(loader,e=event,text='#银昼',original)=>wikiPriority(loader,e,text,original).length

test('通配分发器不独占图鉴，具体业务与权限规则仍避让',()=>{
  for(const reg of ['.*','^#.+$',/^#?[\s\S]*$/,/^#[^\r\n]{1,120}$/])assert.equal(active(host(reg)),0)
  for(const reg of ['^#银昼$',/^#(?:银昼|女皇专武)$/, /银昼/, /^#银昼$|^#.*$/])assert.equal(active(host(reg)),1)
  assert.equal(active(host(/^#.*$/,{permission:'master'})),1)
  assert.equal(active(host(/^#银昼$/,{event:'notice'})),0)
  assert.equal(active(host(/^#银昼$/,{},{event:'message.group'})),0)
  assert.equal(active(host(/^#银昼$/,{event:'message.group'})),0)
  assert.equal(active(host(/^#银昼$/,{event:'message.group'}),{...event,message_type:'group'}),1)
  assert.equal(active(host(/^#银昼$/,{event:'message.*.friend'})),1)
})
test('按宿主开关判断，不改共享插件实例，不执行权限检查或业务方法',()=>{
  const loader=host(/^#银昼$/),app=loader.priority[0].plugin
  let checks=0
  loader.checkDisable=p=>{checks++;return !(p.e===event&&p.name===app.name&&p.plugin===app)}
  loader.filtPermission=()=>assert.fail('可能发送权限提示')
  assert.equal(active(loader),0);assert.equal(checks,1);assert.equal(app.e,undefined)
  loader.checkDisable=()=>true;loader.filtEvent=()=>false;assert.equal(active(loader),0)
  loader.filtEvent=()=>true;assert.equal(active(loader),1)
})
test('逐条保留有效规则，星轨原文参与判定，全局正则游标不变',()=>{
  const reg=/^\*星轨专票$/g; reg.lastIndex=3
  const loader=host(/^#.*$/);loader.priority[0].plugin.rule.push({reg},{reg:'['},null)
  assert.equal(active(loader,event,'#星铁专票','*星轨专票'),1)
  assert.equal(reg.lastIndex,3)
  loader.priority[0].key='genshin-other';assert.equal(active(loader,event,'#星铁专票','*星轨专票'),0)
  assert.equal(wikiPriority({},event,'#银昼'),undefined)
  assert.throws(()=>safeFile('utils/wikiDispatch.js'))
})

test('Elia 形状：priority 条目没有 plugin 时从 class 取规则，并只构造一次',()=>{
  let built=0
  class GenshinApp { constructor(){built++;this.name='角色查询';this.event='message';this.rule=[{reg:'^#原神帮助$',fnc:'help'}]} }
  const loader={priority:[{class:GenshinApp,key:'genshin',name:'角色查询',priority:1,event:'message'}]}
  const e={post_type:'message',message_type:'group',sub_type:'normal',group_id:123456789}
  assert.equal(wikiPriority(loader,e,'#原神帮助').length,1)
  assert.equal(wikiPriority(loader,e,'#原神帮助').length,1)
  assert.equal(built,1)
  assert.equal(wikiPriority(loader,e,'#别的').length,0)
})

test('Elia 三参 checkDisable 按群配置判断让行',()=>{
  class GenshinApp { constructor(){this.name='角色查询';this.event='message';this.rule=[{reg:'^#原神帮助$',fnc:'help'}]} }
  const loader={priority:[{class:GenshinApp,key:'genshin',name:'角色查询',priority:1,event:'message'}],checkDisable(name,groupCfg,defaultCfg){return !groupCfg.disable?.includes(name)}}
  const e={post_type:'message',message_type:'group',sub_type:'normal',group_id:123456789}
  const prev=globalThis.cfg
  try {
    globalThis.cfg={getGroup:()=>({disable:['角色查询']}),getConfig:()=>({default:{disable:[]}})}
    assert.equal(wikiPriority(loader,e,'#原神帮助').length,0)
    globalThis.cfg={getGroup:()=>({disable:[]}),getConfig:()=>({default:{disable:[]}})}
    assert.equal(wikiPriority(loader,e,'#原神帮助').length,1)
  } finally { if(prev===undefined) delete globalThis.cfg; else globalThis.cfg=prev }
})
