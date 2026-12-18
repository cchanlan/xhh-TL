import { config } from './pluginConfig.js'
import { protocolId, resolveDeliveryBot } from './delivery.js'
import { deliveryRejected, isQQBot } from './qqbotImage.js'
import { replyToContact } from './replyHelper.js'
import { taskIsCurrent } from './taskLifecycle.js'

function identifier(value) {
  if (typeof value !== 'string' && !Number.isSafeInteger(value)) throw new Error('请填写完整的账号或会话标识，长号码请使用文本。')
  const id = String(value).trim()
  if (!id || id.length > 256 || /[\s,，;；\x00-\x1f]/.test(id) || /^(?:0|all|null|undefined)$/i.test(id)) {
    throw new Error('请逐个选择或输入有效的机器人、群或好友标识。')
  }
  return id
}

/** 每项任务独立配置。一台机器人一行，空表才沿用订阅群。 */
export function normalizeSignTargets(rows = []) {
  if (!Array.isArray(rows)) throw new Error('请使用白名单的新增按钮配置接收对象。')
  const bots = new Set()
  return rows.map(row => {
    const bot = identifier(row?.bot)
    if (bots.has(bot)) throw new Error('同一机器人请在一行内选择多个群或好友。')
    bots.add(bot)
    const list = (items = []) => {
      if (!Array.isArray(items)) throw new Error('请从列表选择群和好友，或逐个输入后按回车。')
      return [...new Set(items.map(identifier))]
    }
    const groups = list(row.groups), friends = list(row.friends)
    if (!groups.length && !friends.length) throw new Error('请至少选择一个群或好友。要恢复默认推送，请删除白名单记录。')
    return { bot, groups, friends }
  })
}

export function signTargets(settings, key, route) {
  const rows = normalizeSignTargets(settings[key])
  if (!rows.length) return { groups: [identifier(route.group)], friends: [], original: true }
  return rows.find(row => row.bot === String(route.bot)) || { groups: [], friends: [] }
}

export function signTargetLabel(settings, key, route) {
  try {
    const { groups, friends, original } = signTargets(settings, key, route)
    if (original) return '开启计划的群'
    if (!groups.length && !friends.length) return '当前机器人未列入白名单，不推送'
    return [groups.length && `${groups.length} 个群`, friends.length && `${friends.length} 位好友`].filter(Boolean).join('、')
  } catch { return '白名单配置有误，暂停推送' }
}

/** 一轮一次渲染。发送前复核名单和计划，不能把失败通知转回名单外的群。 */
export async function pushSignSummary({key, route, current, image, text, supplement = false}) {
  if (!route.bot || !taskIsCurrent() || !current()) return
  const targets = signTargets(config(), key, route)
  if (!targets.groups.length && !targets.friends.length) return
  const bot = resolveDeliveryBot(route.bot, route.group)
  const event = {bot, self_id:route.bot}
  const official = isQQBot(event)
  let sent = 0, failed = 0
  for (const type of ['groups','friends']) for (const id of targets[type]) {
    const active = () => taskIsCurrent() && current() && signTargets(config(),key,route)[type].includes(id)
    if (!active()) continue
    try {
      const group = type === 'groups'
      const target = official ? id : protocolId(id)
      const contact = group ? await bot.pickGroup(target) : await bot.pickFriend?.(target)
      if (typeof contact?.sendMsg !== 'function') throw new Error('不支持当前接收对象')
      const context = group ? {...event,isGroup:true,group_id:id,group:contact} : {...event,isPrivate:true,user_id:id,friend:contact}
      let sending = false
      const send = async message => {
        if (!active()) return
        sending = true
        const receipt = await contact.sendMsg(message)
        sending = false
        if (deliveryRejected(receipt)) throw new Error('消息发送失败')
        return receipt
      }
      let delivered = false
      if (image) {
        try {
          await replyToContact(context, {sendMsg:send}, segment.image(image))
          delivered = true
        } catch (error) {
          // 已调用适配器却没有明确失败回执时，结果未知，不重复发送。
          if (sending) throw error
          globalThis.logger?.warn?.(`[xhh-TL][${key}] ${group?'群':'好友'}汇总图发送失败，改发文字（${error?.name || 'Error'}）`)
        }
      }
      if (!active()) continue
      if (!delivered || supplement) await send(text)
      sent++
    } catch (error) {
      failed++
      globalThis.logger?.error?.(`[xhh-TL][${key}] ${type==='groups'?'群':'好友'}推送失败（${error?.name || 'Error'}）`)
    }
  }
  globalThis.logger?.mark?.(`[xhh-TL][${key}] 汇总推送完成，已发送 ${sent}，失败 ${failed}`)
}
