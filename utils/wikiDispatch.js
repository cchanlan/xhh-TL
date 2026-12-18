// 图鉴只避让当前会话可用的 genshin 业务规则。宿主的全局注册表也包括禁用项和兜底分发器。
const generic = new WeakMap()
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
  // 使用临时对象，不替换宿主实例上的 e，也不调用可能直接回复的 filtPermission。
  try {
    if (loader?.checkDisable?.({ name: app.name, plugin: app, e }) === false) return false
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
    const app = entry?.plugin
    if (!Array.isArray(app?.rule)) continue
    const key = String(entry.key || app.__key || '').replace(/\\/g, '/')
    if (!/^(?:\.?\/?plugins\/)?genshin(?:\/|$)/i.test(key)) continue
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
