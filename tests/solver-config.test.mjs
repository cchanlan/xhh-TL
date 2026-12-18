import test from 'node:test'
import assert from 'node:assert/strict'
import { PUBLIC_SOLVER, LEGACY_PUBLIC_SOLVER, normalizeSolverAddress, isPublicSolverAddr, migrateSolverConfig, solverSettings, solverRequest, isGeetestSolver } from '../utils/solverConfig.js'
const defaults = { auto_verify_addr: PUBLIC_SOLVER, auto_verify_token: 'public-test-token', auto_verify_token_type: 'bearer', auto_verify_mode: 'auto' }
for (const value of [undefined, '', '  ', null, LEGACY_PUBLIC_SOLVER, LEGACY_PUBLIC_SOLVER+'/', 'https://GEETEST.lyln114514.com/']) test('空地址和旧默认自动迁移 '+String(value),()=>{
 const user={other:{keep:true},auto_verify_addr:value,auto_verify_token:'old',auto_verify_mode:'cookie'}
 assert.equal(migrateSolverConfig(user,defaults),true)
 assert.equal(user.auto_verify_addr,PUBLIC_SOLVER);assert.equal(user.auto_verify_token,defaults.auto_verify_token);assert.equal(user.auto_verify_mode,'auto');assert.deepEqual(user.other,{keep:true})
 assert.equal(migrateSolverConfig(user,defaults),false)
})
for (const address of ['http://127.0.0.1:8766/solve','http://localhost:8766/solve','http://[::1]:8766/solve','http://192.168.1.3:8766/solve','https://other.invalid/custom?key=abc',LEGACY_PUBLIC_SOLVER+'?token=personal','https://geetest.lyln114514.com/custom']) test('保留本地及自填服务 '+address,()=>{
 const user={auto_verify_addr:address,auto_verify_token:'personal',auto_verify_token_type:'query',auto_verify_mode:'cookie'}
 const before=structuredClone(user);assert.equal(migrateSolverConfig(user,defaults),false);assert.deepEqual(user,before)
 const noToken={auto_verify_addr:address};migrateSolverConfig(noToken,defaults);assert.equal(noToken.auto_verify_token,'')
})
test('默认服务补齐token，已有个人token不覆盖',()=>{const user={auto_verify_addr:PUBLIC_SOLVER};migrateSolverConfig(user,defaults);assert.equal(user.auto_verify_token,defaults.auto_verify_token);user.auto_verify_token='personal';assert.equal(migrateSolverConfig(user,defaults),false);assert.equal(user.auto_verify_token,'personal')})
test('URL只补根地址，保留自定义路径和查询',()=>{assert.equal(normalizeSolverAddress(' https://other.invalid '),'https://other.invalid/solve');assert.equal(normalizeSolverAddress('https://other.invalid/api/solve?x=1'),'https://other.invalid/api/solve?x=1');assert.equal(normalizeSolverAddress('file:///tmp/file'),'');assert.equal(normalizeSolverAddress('bad'),'')})
test('默认地址识别不会吞掉自填路径和鉴权参数',()=>{assert.equal(isPublicSolverAddr(PUBLIC_SOLVER),true);assert.equal(isPublicSolverAddr(PUBLIC_SOLVER+'?token=x'),false);assert.equal(isPublicSolverAddr('https://other.invalid/solve'),false)})
for (const type of ['bearer','x-api-key','x-token','token','query','body']) test('token传递方式 '+type,()=>{
 const request=solverRequest({address:'https://other.invalid/solve?keep=1',token:'my-secret',tokenType:type},{cookie:'test-cookie'})
 const body=JSON.parse(request.options.body),headers=request.options.headers,url=new URL(request.url)
 assert.equal(body.cookie,'test-cookie');assert.equal(url.searchParams.get('keep'),'1')
 if(type==='bearer')assert.equal(headers.Authorization,'Bearer my-secret')
 else if(type==='x-api-key')assert.equal(headers['X-API-Key'],'my-secret')
 else if(type==='x-token')assert.equal(headers['X-Token'],'my-secret')
 else if(type==='token')assert.equal(headers.token,'my-secret')
 else if(type==='query')assert.equal(url.searchParams.get('token'),'my-secret')
 else assert.equal(body.token,'my-secret')
 assert.equal(request.options.redirect,'error')
})
test('无token服务不发送鉴权，Bearer前缀不重复',()=>{const request=solverRequest({address:PUBLIC_SOLVER,token:''},{gt:'g'});assert.equal(request.options.headers.Authorization,undefined);assert.equal(JSON.parse(request.options.body).token,undefined);assert.equal(solverRequest({address:PUBLIC_SOLVER,token:'Bearer value'},{gt:'g'}).options.headers.Authorization,'Bearer value')})
test('显式不同地址不会继承其他服务的token',()=>{assert.equal(solverSettings(defaults,'https://other.invalid/solve').token,'');assert.equal(solverSettings(defaults,undefined).token,defaults.auto_verify_token);assert.equal(solverSettings(defaults,'https://other.invalid/solve',{token:'own'}).token,'own')})
test('GET和健康检测有鉴权且没有body',()=>{for(const tokenType of ['bearer','body']){const r=solverRequest({address:PUBLIC_SOLVER,token:'secret',tokenType},null,'GET','https://mys.zvmiy.top/health');assert.equal(r.options.headers.Authorization,'Bearer secret');assert.equal(r.options.body,undefined)}})
test('拒绝换行token',()=>assert.throws(()=>solverRequest({address:PUBLIC_SOLVER,token:'bad\r\nHeader: value'},{})))
test('自动识别新默认和geetest地址，其他服务保持旧协议',()=>{assert.equal(isGeetestSolver({address:PUBLIC_SOLVER,mode:'auto'}),true);assert.equal(isGeetestSolver({address:'https://other.invalid/geetest',mode:'auto'}),true);assert.equal(isGeetestSolver({address:'http://localhost:8766/solve',mode:'auto'}),false);assert.equal(isGeetestSolver({address:PUBLIC_SOLVER,mode:'cookie'}),false);assert.equal(isGeetestSolver({address:'https://other.invalid/solve',mode:'geetest'}),true)})

for (const address of ['', LEGACY_PUBLIC_SOLVER, 'http://127.0.0.1:8766/solve', 'https://other.invalid/solve']) test('已有完整本地部署时保留原配置 '+address,()=>{
 const user={auto_verify_addr:address,auto_verify_token:'personal',auto_verify_mode:'cookie'}
 const before=structuredClone(user);assert.equal(migrateSolverConfig(user,defaults,{localDeployed:true}),false);assert.deepEqual(user,before)
 const noToken={auto_verify_addr:address};migrateSolverConfig(noToken,defaults,{localDeployed:true});assert.equal(noToken.auto_verify_token,'')
})
