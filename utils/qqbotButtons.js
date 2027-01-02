import { eventBot, isQQBot, qqbotCommandText } from './qqbotImage.js'

// 所有业务按钮的指令只在这里维护；直接执行走回调，需确认的操作保留输入框。
const open = (text, input, module) => ({ text, input, module, send: true })
const fill = (text, input, module) => ({ text, input, module, send: false })
export const BUTTON_ACTIONS = {
  tl: [open('体力总览', '#体力', 'tl'), open('原神体力', '#原神体力', 'tl'), open('星铁体力', '#星铁体力', 'tl'), open('绝区体力', '#绝区零体力', 'tl'), open('鸣潮体力', '#鸣潮体力', 'waves'), open('推送列表', '#体力推送列表', 'resin_push'), open('屏蔽列表', '#体力屏蔽列表', 'tl'), open('推送用法', '#原神体力推送', 'resin_push')],
  strategy: [fill('原神攻略', '#攻略 ', 'strategy'), fill('星铁攻略', '#星铁攻略 ', 'strategy'), open('攻略来源', '#小火花攻略来源', 'strategy')],
  gs_wiki: [open('图鉴目录', '#原神图鉴目录', 'gs_wiki'), fill('填写名称', '#原神图鉴 ', 'gs_wiki')],
  gs_score: [open('全部深渊', '#全部深渊', 'gs_all_abyss'), open('深渊配队', '#深渊配队', 'abyss_team'), open('危战配队', '#危战配队', 'hard_team'), open('角色持有', '#角色持有率', 'hold_rate'), open('小剧诗', '#小剧诗', 'role_combat'), open('幻想角色', '#幻想角色', 'role_combat')],
  gs_damage: [open('用法说明', '#队伍伤害帮助', 'team_damage'), fill('填写队伍', '#队伍伤害 ', 'team_damage')],
  sr_wiki: [open('图鉴目录', '*图鉴目录', 'sr_wiki'), fill('填写名称', '#星铁图鉴 ', 'sr_wiki')],
  sr_abyss: [open('深渊总览', '*全部深渊', 'sr_all_abyss'), open('混沌回忆', '*混沌', 'sr_abyss_modes'), open('虚构叙事', '*虚构', 'sr_abyss_modes'), open('末日幻影', '*末日', 'sr_abyss_modes'), open('异相仲裁', '*异相', 'sr_abyss_modes'), open('上期总览', '*上期全部深渊', 'sr_all_abyss')],
  sr_gacha: [open('全部记录', '#星铁全部记录', 'sr_gacha'), open('角色记录', '#星铁抽卡记录', 'sr_gacha'), open('光锥记录', '#星铁武器记录', 'sr_gacha'), open('常驻记录', '#星铁常驻记录', 'sr_gacha'), fill('更新记录', '#星铁更新抽卡记录', 'sr_gacha'), fill('导入记录', '#星铁导入记录 ', 'sr_gacha'), fill('工坊导入', '#星铁导入星穹工坊记录', 'sr_gacha')],
  ww_redeem: [open('兑换记录', 'ww兑换记录', 'ww_redeem'), fill('填写兑换', 'ww使用兑换码 ', 'ww_redeem'), fill('短信验证', 'ww验证码 ', 'ww_redeem')],
  redeem: [fill('原神兑换', '#使用兑换码 ', 'redeem'), fill('星铁兑换', '*使用兑换码 ', 'redeem'), fill('绝区兑换', '%使用兑换码 ', 'redeem'), fill('兑换订阅', '#自动兑换码', 'redeem')],
  sign: [open('签到列表', '#签到列表', 'auto_sign'), fill('全部签到', '#全部游戏签到', 'auto_sign'), fill('原神签到', '#原神签到', 'auto_sign'), fill('星铁签到', '#星铁签到', 'auto_sign'), fill('绝区签到', '#绝区零签到', 'auto_sign'), fill('崩三签到', '#崩坏3签到', 'auto_sign'), fill('星布签到', '#星布谷地签到', 'auto_sign')],
  bbs_coin: [open('米币余额', '#米游币余额', 'bbs_coin'), open('任务状态', '#自动米游币列表', 'bbs_coin'), fill('社区任务', '#米游币签到', 'bbs_coin'), open('米币商城', '#米游币商城', 'coin_shop')],
  gs_version: [open('深渊配置', '#版本深渊', 'nanoka'), open('下期深渊', '#下期深渊', 'nanoka'), open('剧诗配置', '#版本剧诗', 'nanoka'), open('危战配置', '#版本危战', 'nanoka'), open('历史期数', '#版本深渊列表', 'nanoka')],
  sr_version: [open('混沌配置', '*版本混沌', 'nanoka'), open('虚构配置', '*版本虚构', 'nanoka'), open('末日配置', '*版本末日', 'nanoka'), open('异相配置', '*版本异相', 'nanoka')],
}

let catalogProvider = () => []
const used = new WeakSet()
const stopped = new WeakSet()
export function setQQBotMenuProvider(provider) {
  catalogProvider = typeof provider === 'function' ? provider : () => []
}
export function qqbotReplyStopped(e) { return Boolean(e && stopped.has(e)) }
export function stopQQBotReply(e) { if (e && typeof e === 'object') stopped.add(e) }

export function supportsQQBotButtons(e) {
  if (!isQQBot(e) || typeof globalThis.segment?.button !== 'function' || !String(e?.msg || '').trim()) return false
  // 只附在原始被动事件，不给定时推送或其它账号拼接键盘。
  if (!(e.message_id || e.msg_id || e.raw_event?.d?.id)) return false
  const bot = eventBot(e), raw = e.raw_event?.d
  if (e.legacy || bot?.adapter?.config?.markdown?.[e.self_id ?? bot.uin] === 'legacy') return false
  if (e.guild_id || e.guildId || e.channel_id || e.channelId || raw?.guild_id || raw?.channel_id ||
      e.message_type === 'guild' || e.platform?.startsWith?.('guild-') ||
      String(e.user_id || e.sender?.user_id || '').startsWith('qg_') || String(e.group_id || '').startsWith('qg_')) return false
  return true
}
function groupEvent(e) {
  const raw = e?.raw_event?.d
  return Boolean(e?.isGroup || e?.message_type === 'group' || e?.group_openid || e?.group?.group_openid || raw?.group_openid ||
    (e?.isGroup == null && e?.group_id != null && String(e.group_id) !== '0' && String(e.group_id)))
}
const labelWidth = text => [...String(text)].reduce((n, c) => n + (c.charCodeAt(0) < 128 ? 0.5 : 1), 0)
function rowsFor(items) {
  const rows = []
  let row = []
  for (const item of items) {
    if (labelWidth(item.text) > 4) {
      if (row.length) rows.push(row)
      rows.push([item]); row = []
    } else {
      row.push(item)
      if (row.length === 3) { rows.push(row); row = [] }
    }
  }
  if (row.length) rows.push(row)
  return rows
}
const home = () => open('总帮助', '#小火花帮助')
const rootMenu = () => open('功能菜单', '#小火花菜单1')
const sectionWord = entry => entry.word
const command = (entry, page) => `#小火花菜单${entry ? sectionWord(entry) : ''}${page}`
function paged(items, entry, wanted = 1) {
  const rows = rowsFor(items)
  const size = entry ? 3 : 4
  const pages = Math.max(1, Math.ceil(rows.length / size))
  const page = Math.min(pages, Math.max(1, Math.floor(Number(wanted) || 1)))
  const nav = []
  if (page > 1) nav.push(open('上一页', command(entry, page - 1)))
  nav.push(entry ? rootMenu() : home())
  if (page < pages) nav.push(open('下一页', command(entry, page + 1)))
  const visible = rows.slice((page - 1) * size, page * size)
  if (entry) visible.push([open('本页帮助', `#${entry.word}帮助`), home()])
  visible.push(nav)
  return { page, pages, title: entry ? entry.group : '小火花功能菜单', hint: `${entry ? entry.group : '小火花功能菜单'} · 第 ${page}/${pages} 页`, rows: visible }
}
export function buildQQBotMenu(catalog, word = '', page = 1) {
  const entries = Array.isArray(catalog) ? catalog.filter(e => e?.word && Array.isArray(e.modules) && e.modules.length) : []
  if (!word) {
    const items = entries.map(entry => open(entry.word === '鸣潮兑换码' ? '鸣潮兑换' : entry.word === '队伍' ? '队伍伤害' : entry.word, `#${entry.word}帮助`))
    return paged(items, null, page)
  }
  const entry = entries.find(e => e.key === word || e.word === word || e.words?.includes(word))
  if (!entry) return null
  const actions = (BUTTON_ACTIONS[entry.key] || []).filter(b => entry.modules.includes(b.module))
  return paged(actions, entry, page)
}
export function parseQQBotMenu(text) {
  const match = String(text || '').match(/^\s*#?小火花菜单\s*([^\d\s]*)\s*(\d{1,2})\s*$/)
  return match ? { word: match[1], page: Number(match[2]) } : null
}
const normalize = value => String(value).trim().replace(/^#?\*/, '星铁').replace(/^#?%/, '绝区零').replace(/^#/, '')
export function menuForQQBotEvent(e, catalog) {
  if (!isQQBot(e)) return null
  try { catalog ??= catalogProvider() } catch { return null }
  if (!Array.isArray(catalog)) return null
  const text = qqbotCommandText(e).trim(), request = parseQQBotMenu(text)
  if (request) {
    const menu = buildQQBotMenu(catalog, request.word, request.page)
    return menu || { page: 1, pages: 1, title: '小火花', hint: '该功能当前未启用', rows: [[rootMenu(), home()]] }
  }
  if (/^#?(?:小火花|xhh-?TL|xhh)(?:插件)?\s*(?:命令|帮助|菜单|help|说明|功能|指令|使用说明)\s*$/i.test(text)) return buildQQBotMenu(catalog)
  for (const entry of catalog) {
    if ((entry.words || [entry.word]).some(word => text === `#${word}帮助` || text === `${word}帮助`)) return buildQQBotMenu(catalog, entry.key)
  }
  const incoming = normalize(text)
  for (const entry of catalog) for (const action of BUTTON_ACTIONS[entry.key] || []) {
    if (!entry.modules?.includes(action.module)) continue
    const target = normalize(action.input)
    if (incoming === target || (!action.send && /\s$/.test(action.input) && target.length > 2 && incoming.startsWith(target))) return buildQQBotMenu(catalog, entry.key)
  }
  return { page: 1, pages: 1, title: '小火花', hint: '小火花 · 功能与帮助', rows: [[rootMenu(), home()]] }
}
export function menuFallbackText(menu) {
  return [menu.hint, ...menu.rows.map(row => row.map(b => `${b.text}：${b.input}`).join(' / '))].join('\n')
}
function containsButton(message) {
  return Array.isArray(message) ? message.some(containsButton) : message?.type === 'button' || (message?.type === 'raw' && Array.isArray(message.data) && message.data.some(containsButton))
}
/** 同一事件只在第一条结果附键盘；保留图片段、raw 原生上传及被动回复，不自动重试。 */
export function appendQQBotButtons(e, message, menu) {
  if (!supportsQQBotButtons(e) || used.has(e) || stopped.has(e) || containsButton(message)) return message
  menu ??= menuForQQBotEvent(e)
  if (!menu?.rows?.length) return message
  const owner = String(e.user_id || e.sender?.user_id || '')
  if (groupEvent(e) && !owner) return message
  try {
    const rows = menu.rows.map(row => row.map(button => ({
      text: button.text, clicked_text: button.text,
      // input 优先于 callback；直接执行按钮不能同时保留 input。
      ...(button.send
        ? { callback: button.input, toCallback: true }
        : { input: button.input, send: false }),
      ...(groupEvent(e) ? { permission: [owner] } : {}),
      QQBot: { render_data: { style: 0 }, action: { unsupport_tips: `请发送 ${button.input}` } },
    })))
    if (rows.length > 5 || rows.some(row => !row.length || row.length > 3)) return message
    const keyboard = globalThis.segment.button(...rows)
    if (keyboard?.type !== 'button') return message
    used.add(e)
    return [...(Array.isArray(message) ? message : [message]), keyboard]
  } catch {
    globalThis.logger?.warn?.('[xhh-TL][QQBot按钮] 构建失败，保留原图文回复')
    return message
  }
}
