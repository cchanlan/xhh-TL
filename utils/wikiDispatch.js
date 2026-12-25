// 图鉴只避让当前会话可用的 genshin 业务规则。宿主的全局注册表也包括禁用项和兜底分发器。
import fs from 'node:fs'
import YAML from 'yaml'

// Elia 的 loader.priority 只有 class/name/event，没有加载期实例（plugin）。
// 其它宿主直接给 plugin 实例；这里把两种形状归一成只读的 { name, rule, event } 视图。
// Elia 的规则在构造函数里赋值，按类缓存一次，不碰宿主实例上的 e 和运行期状态。
const apps = new WeakMap()
const generic = new WeakMap()
function entryApp(entry) {
  if (entry?.plugin) return entry.plugin
  if (entry?.object) return entry.object
  const Cls = entry?.class
  if (typeof Cls !== 'function') return null
  if (apps.has(Cls)) return apps.get(Cls)
  let app = null
  try {
    const instance = new Cls()
    app = { name: instance.name ?? entry.name, rule: instance.rule, event: instance.event ?? entry.event }
  } catch { /* 构造失败的条目由宿主自己报错 */ }
  apps.set(Cls, app)
  return app
}

// Elia 的 checkDisable(name, groupCfg, defaultCfg) 是三个参数，和 TRSS/Miao/JiuLi 的
// checkDisable({name, plugin, e}, groupCfg) 不同。Elia 没有把 cfg 挂到全局，这里按它
// lib/config/config.js 的 getGroup 规则读取 config/{default_config,config}/group.yaml；
// 带 mtime 缓存，改配置后下一条消息即生效。其它宿主不会走到这段。
let groupFiles = { stamp: '', value: null }
function readGroupFiles() {
  const root = new URL('../../../', import.meta.url)
  const files = ['config/default_config/group.yaml', 'config/config/group.yaml'].map(p => new URL(p, root))
  let stamp
  try { stamp = files.map(f => { const s = fs.statSync(f); return s.mtimeMs + ':' + s.size }).join('|') } catch { return null }
  if (groupFiles.stamp === stamp) return groupFiles.value
  try {
    const value = { def: YAML.parse(fs.readFileSync(files[0], 'utf8')) || {}, user: YAML.parse(fs.readFileSync(files[1], 'utf8')) || {} }
    groupFiles = { stamp, value }
    return value
  } catch { return null }
}

function sessionGroupConfig(e) {
  const cfg = globalThis.cfg
  if (cfg?.getGroup) {
    const groupCfg = cfg.getGroup(e?.group_id)
    const defaultCfg = cfg.getConfig?.('group')?.default ?? cfg.getdefSet?.('group')?.default
    if (groupCfg && defaultCfg) return { groupCfg, defaultCfg }
  }
  const files = readGroupFiles()
  if (!files) return null
  const id = String(e?.group_id ?? '')
  return {
    groupCfg: { ...(files.def.default || {}), ...(files.user.default || {}), ...(files.user[id] || {}) },
    defaultCfg: files.user.default ?? files.def.default,
  }
}

function catchAll(reg) {
  if (generic.has(reg)) return generic.get(reg)
  // 只识别无业务关键字的通配分发器。含具体分支、断言或权限的规则继续保留。
  let source = reg.source.replace(/^\^/, '').replace(/\$$/, '')
  source = source.replace(/^(?:#|\[#\])(?:[?*+])?/, '')
  const plain = source.replace(/^\((?:\?:)?(.*)\)$/, '$1')
  const all = /^(?:\.|\[\\s\\S\]|\[\\S\\s\]|\[\^\\r\\n\]|\[\^\\n\]|\\S)(?:[+*]|\{[01],\d*\})\??$/.test(plain)
  generic.set(reg, all)
  return all
}

export function appliesToSession(loader, e, app, rule) {
  // TRSS/Miao 的 checkDisable 取 p.name，JiuLi 取 p.plugin.name。两者均取 p.e。
  // Elia 的三参版本按加载期缓存的名字判断，群配置与宿主 loader.process 的取法一致。
  try {
    if (loader?.checkDisable?.length >= 3) {
      const config = sessionGroupConfig(e)
      if (config && loader.checkDisable(app.name, config.groupCfg, config.defaultCfg) === false) return false
    } else if (loader?.checkDisable?.({ name: app.name, plugin: app, e }) === false) return false
  } catch { /* 未公开兼容接口的宿主继续检查事件 */ }
  for (const item of [app, rule]) {
    if (!item?.event) continue
    if (loader?.filtEvent && e?.post_type) {
      try {
        if (loader.filtEvent(e, item) === false) return false
        continue
      } catch { /* 使用通用事件字段 */ }
    }
    const actual = [e?.post_type || 'message', e?.message_type, e?.sub_type]
    if (String(item.event).split('.').some((part, i) => part !== '*' && actual[i] && part !== actual[i])) return false
  }
  return true
}

export function wikiPriority(loader, e, text, original) {
  const list = loader?.priority
  if (!Array.isArray(list) || !list.length) return list
  const active = []
  for (const entry of list) {
    const key = String(entry.key || entry?.plugin?.__key || '').replace(/\\/g, '/')
    if (!/^(?:\.?\/?plugins\/)?genshin(?:\/|$)/i.test(key)) continue
    const app = entryApp(entry)
    if (!Array.isArray(app?.rule)) continue
    const rule = []
    for (const item of app.rule) {
      if (!item?.reg) continue
      try {
        const reg = item.reg instanceof RegExp ? item.reg : new RegExp(item.reg)
        // 只对本条候选做进一步检查，保证全局和粘连正则的 lastIndex 不变。
        const test = reg.global || reg.sticky ? new RegExp(reg) : reg
        if (!test.test(text) && !(original && test.test(original))) continue
        if (!appliesToSession(loader, e, app, item)) continue
        if (catchAll(reg) && !item.permission) continue
        rule.push({ reg })
      } catch { /* 无效规则不能屏蔽整本图鉴 */ }
    }
    if (rule.length) active.push({ key, plugin: { rule } })
  }
  return active
}

