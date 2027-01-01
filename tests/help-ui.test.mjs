import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const html=fs.readFileSync(path.join(root,'resources/help/help.html'),'utf8');
const css=fs.readFileSync(path.join(root,'resources/help/help.css'),'utf8');
const app=fs.readFileSync(path.join(root,'apps/help.js'),'utf8');

test('帮助图内联与外部CSS保持一致，避免缓存路径产生两套视觉',()=>{
  const inline=html.match(/<style id="help-inline">([\s\S]*?)<\/style>/);
  assert.ok(inline);assert.equal(inline[1].trim(),css.trim());
  assert.ok(html.includes('href="{{ppath}}help/help.css"'));
});
test('帮助图采用二次元手账配色、看板娘立绘与原神/星铁游戏元素主题',()=>{
  for(const value of ['--page: #fff6f8','--ink: #231836','--accent: #e83270','--paper: rgba(255, 251, 253, .95)'])assert.ok(css.includes(value),value);
  assert.match(css,/\.hp-paper\s*\{[^}]*background:\s*var\(--paper\)/);
  assert.match(css,/\.hp-group\s*\{[^}]*background:\s*var\(--g-panel\)/);
  for(const value of ['{{ppath}}icon.png','{{ppath}}help/icons/spark.webp','{{ppath}}help/icons/gs-logo.webp','{{ppath}}help/icons/gs-resin.webp','{{ppath}}help/icons/sr-logo.webp','{{ppath}}help/icons/sr-trailblaze.webp','hp-gs-elements','hp-sr-ticket','hp-game-pill'])assert.ok(html.includes(value),value);
  for(const theme of ['theme-blue','theme-cyan','theme-purple','theme-orange','theme-pink','theme-gold','theme-gray'])assert.ok(css.includes(`.hp-page.${theme}`),theme);
  for(const game of ['game-gs','game-sr'])assert.ok(css.includes(`.hp-page.${game}`),game);
});
test('总览与子帮助都按两列呈现，列内容可以自然缩放换行',()=>{
  assert.match(css,/\.hp-list\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
  assert.match(css,/\.hp-module-index \.hp-list\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
  assert.ok(html.includes("g.group === '功能模块'"));
});
test('完整遍历原始帮助分组与条目，不在模板截断或重新筛选业务',()=>{
  for(const value of ['{{each groups g}}','{{each g.list item}}','{{g.group}}','{{g.desc}}','{{item.title}}','{{item.desc}}'])assert.ok(html.includes(value),value);
  assert.doesNotMatch(html,/\b(?:groups|g\.list)\.(?:slice|filter|splice)\s*\(/);
});
test('保留单双图标及无图标兜底，资源路径不绑定特定机器',()=>{
  for(const value of ['{{if item.icon2Src}}','{{else if item.iconSrc}}','{{ppath}}{{item.iconSrc}}','{{ppath}}{{item.icon2Src}}','<span class="hp-icon"></span>'])assert.ok(html.includes(value),value);
  assert.doesNotMatch(css+html,/(?:file:\/\/\/root\/|C:\\Users\\|192\.168\.)/);
});
test('保留当前背景素材入口，未安装背景时使用内置二次元浅色底',()=>{
  assert.ok(html.includes('{{if bgImage}}style="--hp-bg:'));
  assert.ok(html.includes('{{if bgImage}} has-bg{{/if}}'));
  assert.ok(css.includes('var(--hp-bg, none) center/cover no-repeat'));
  assert.ok(css.includes('background: var(--page)'));
});
test('完整保留富文本提示、返回总览及帮助失败文字兜底',()=>{
  assert.ok(html.includes('{{if note}}'));assert.ok(html.includes('{{@note}}'));
  assert.ok(html.includes('Xhh-TL · 小火花多功能小插件'));
  assert.ok(app.includes('返回总览'));assert.match(app,/groupsToText\(groups(?:,\s*isQQBot\(e\))?\)/);
});
test('字体通过资源前缀加载并沿用rem倍率，不缩小指令和说明字号',()=>{
  assert.ok(html.includes("url('{{ppath}}font/NotoSansCJKsc-Regular.ttf')"));
  assert.ok(html.includes('font-size: {{scalePx}}px'));
  assert.match(css,/\.hp-cmd\s*\{[^}]*font-size:\s*15rem/);
  assert.match(css,/\.hp-desc\s*\{[^}]*font-size:\s*13rem/);
  assert.match(css,/\.hp-title\s*\{[^}]*line-height:\s*1\.4/);
});
test('不截断文本且禁止文本省略，长指令完整换行',()=>{
  assert.doesNotMatch(css,/text-overflow|line-clamp|white-space:\s*nowrap/);
  for(const selector of ['hp-title','hp-cmd','hp-desc','hp-note'])assert.match(css,new RegExp('\\.'+selector+'\\s*\\{[^}]*overflow-wrap:\\s*anywhere'));
});
test('攻略帮助说明喵喵别名、无游戏前缀回退及独立兜底',()=>{
 assert.match(app,/兼容喵喵内置\/自定义角色别名/);
 assert.match(app,/无喵喵时用内置常用名/);
 assert.match(app,/未指定游戏先查原神再查星铁/);
});
test('业务安装/启用/加载过滤仍由同一帮助入口处理，主子图共用模板',()=>{
  assert.ok(app.includes('buildHelpIndex(filtered)'));
  assert.ok(app.includes('filterHelpGroups(buildHelpGroups())'));
  assert.ok(app.includes("path.join(pluginDir, 'resources/help/help.html')"));
  assert.ok(app.includes('未启用或未加载'));assert.ok(app.includes('重新开启后需重启'));
  assert.ok(html.includes("subTitle ? 'hp-detail' : 'hp-index'"));
});


test('鸣潮兑换码帮助与历史别名在注册、内部识别及主帮助中一致',()=>{
 const code=app.slice(app.indexOf('const SUB_HELP_WORDS = ['),app.indexOf('export class help extends'))
 const {words,reg,index}=new Function(code.replace(/^export /gm,"")+';return {words:SUB_HELP_WORDS,reg:SUB_HELP_REG,index:buildHelpIndex}')()
 const entry=words.find(row=>row.key==='ww_redeem')
 for(const message of ['#鸣潮兑换码帮助','#鸣潮兑换帮助','鸣潮兑换码帮助']){assert.ok(reg.test(message),message);assert.ok(entry.reg.test(message),message)}
 assert.ok(reg.test('#原神版本帮助'));assert.ok(words.find(row=>row.key==='gs_version').reg.test('#原神版本帮助'))
 const out=index([{group:'鸣潮兑换码',list:[]}]);assert.match(out[0].list[0].title,/#鸣潮兑换码帮助/);assert.match(out[0].list[0].title,/#鸣潮兑换帮助/)
})
