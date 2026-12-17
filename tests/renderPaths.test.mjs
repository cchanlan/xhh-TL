import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {pathToFileURL} from 'node:url'
import vm from 'node:vm'
import {imageFormatForEvent} from '../utils/qqbotImage.js'
import {resolveRenderPaths} from '../utils/renderPaths.js'
function fixture(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),'小火花 改名-'));t.after(()=>fs.rmSync(root,{recursive:true}));for(const file of ['help/help.html','Tl/Tl.html','Tl/Portrait.html']){const f=path.join(root,file);fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,'<html></html>')}return root}
for(const tpl of ['help','Tl/Tl','Tl/Portrait'])test(tpl+'按真实目录查模板和资源',t=>{const root=fixture(t),out=resolveRenderPaths({tpl},root);assert.ok(fs.existsSync(out.tplFile));assert.equal(out.ppath,pathToFileURL(root+path.sep).href)})
for(const depth of [4,5,7])test(depth+'层历史资源前缀由实际安装目录取代',t=>{const root=fixture(t),out=resolveRenderPaths({tpl:'help',ppath:'../'.repeat(depth)+'plugins/xhh-TL/resources/'},root);assert.equal(out.ppath,pathToFileURL(root+path.sep).href)})
test('保留用户显式资源网址',t=>{const root=fixture(t);assert.equal(resolveRenderPaths({tpl:'help',ppath:'https://example.invalid/assets/'},root).ppath,'https://example.invalid/assets/')})
test('显式模板允许与渲染缓存目录不同名',t=>{const root=fixture(t);assert.equal(resolveRenderPaths({tpl:'display/alias',tplFile:path.join(root,'Tl/Portrait.html')},root).tplFile,path.join(root,'Tl/Portrait.html'))})
test('缺少模板明确失败',t=>{const root=fixture(t);assert.throws(()=>resolveRenderPaths({tpl:'missing'},root),/未找到出图模板/)})
test('真实renderTpl封装保留图片格式和缩放，忽略宿主错误模板路径',async t=>{
 const root=fixture(t),raw=fs.readFileSync(new URL('../utils/render.js',import.meta.url),'utf8').replace(/^import .*$/gm,'').replace(/^export \{.*\} from .*$/gm,'').replace('export async function renderTpl','async function renderTpl').replace('export default renderTpl','globalThis.renderTpl = renderTpl')
 const image=Buffer.from('fixture'),context={imageFormatForEvent,config:()=>({}),getRenderScaleValue:()=>2,getRenderScaleStyle:()=>'',getImageFormat:()=> 'png',hasSharp:async()=>true,extractRenderBuffer:x=>x,encodeImage:x=>x,resolveRenderPaths:opts=>resolveRenderPaths(opts,root),logger:{error:console.error}}
 vm.createContext(context);vm.runInContext(raw,context);let out
 const e={runtime:{render(plugin,tpl,data,cfg){assert.equal(plugin,'小火花');out=cfg.beforeRender({data:{...data,tplFile:'wrong',sys:{scale:3}}});return image}}}
 assert.equal(await context.renderTpl(e,{plugin:'小火花',tpl:'Tl/Portrait',data:{ppath:'../../../../../plugins/xhh-TL/resources/'},rem:true,reply:false}),image);assert.equal(out.tplFile,path.join(root,'Tl/Portrait.html'));assert.equal(out.ppath,pathToFileURL(root+path.sep).href);assert.equal(out.scalePx,2);assert.equal(out.sys.scale,'');assert.equal(out.imgType,'png')
})

test('模块安装不能覆盖核心路径解析器',async()=>{const {safeFile}=await import('../utils/moduleStore.js');assert.throws(()=>safeFile('utils/renderPaths.js'),/路径不允许/)})
