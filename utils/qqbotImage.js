import { encodeImage, extractRenderBuffer } from './renderImage.js'

// 明确的适配器标识，不根据账号/OpenID形状猜协议，也不借其它在线账号。
export function eventBot(e) {
  if (e?.bot) return e.bot
  const id = e?.self_id, root = globalThis.Bot
  if (id == null || !root) return null
  for (const table of [root.bots, root]) {
    // 注册表有时按数字机器人 ID 建 Map，用户 OpenID 始终保留原值。
    const key = String(id)
    const keys = [id, key]
    if (/^[1-9]\d*$/.test(key) && Number.isSafeInteger(Number(key))) keys.push(Number(key))
    const bot = table instanceof Map ? keys.map(k => table.get(k)).find(Boolean) : table?.[key]
    const owned = table instanceof Map || Object.prototype.hasOwnProperty.call(table ?? {},key)
    if (bot && String(bot.uin ?? bot.self_id ?? (owned ? key : '')) === key) return bot
  }
  if (!Array.isArray(root.uin) && String(root.uin ?? root.self_id ?? '') === String(id)) return root
  return null
}
export function isQQBot(e) {
  const bot = eventBot(e)
  return [bot?.adapter?.id, typeof bot?.adapter === 'string' ? bot.adapter : '', e?.adapter?.id, bot?.version?.id]
    .some(id => String(id || '').toLowerCase() === 'qqbot')
}
/** 只供指令入口使用；不改原消息、OpenID、被动回复上下文或普通QQ文本。 */
export function qqbotCommandText(e, text = e?.msg) {
  const value = String(text ?? '')
  if (!isQQBot(e)) return value
  const clean = input => input.replace(/[\u200B-\u200D\u2060\uFEFF]/g, '')
  const current = clean(value)
  // 仅恢复有原始文本佐证的重复前缀。用户自己输入的 ## 或已改写的角色指令不回退。
  if (/^##[^#]/.test(current) && current === '#' + clean(String(e.raw_message ?? '').trim())) {
    globalThis.logger?.debug?.('[xhh-TL][分发] 官机命令重复前缀已核对')
    return current.slice(1)
  }
  return current
}
export function supportsNativeImage(e) {
  if (!isQQBot(e)) return false
  const sdk = eventBot(e)?.sdk
  return ['sendGroupMessage', 'sendPrivateMessage', 'sendChannelMessage', 'sendDirectMessage', 'sendGuildMessage']
    .some(name => typeof sdk?.[name] === 'function')
}
export const imageFormatForEvent = (e, preferred) => isQQBot(e) && preferred === 'webp' ? 'jpeg' : preferred

function kind(bytes) {
  if (!Buffer.isBuffer(bytes)) return ''
  if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'jpeg'
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return 'png'
  if (/^GIF8[79]a$/.test(bytes.toString('ascii', 0, 6))) return 'gif'
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'webp'
  return ''
}
async function nativeImage(e, segment) {
  const file = segment.file ?? segment.data?.file ?? segment.url ?? segment.data?.url
  // 网络图片交给SDK处理，不由插件任意抓取URL，也不上传到其它QQ号/外部图床。
  if (typeof file === 'string' && /^https?:\/\//i.test(file)) return { type: 'image', file }
  let buffer = extractRenderBuffer(file)
  if (!buffer?.length) throw new Error('图片数据不可用，请重新生成后重试')
  const format = kind(buffer)
  if (!format) throw new Error('图片格式无法识别，请重新生成后重试')
  if (format === 'webp') {
    buffer = await encodeImage(buffer, { imgType: 'png' })
    if (!['jpeg', 'png'].includes(kind(buffer))) throw new Error('QQBot图片转换失败，请检查宿主sharp依赖')
  }
  // 交给适配器前完成格式与压缩处理，不修改适配器配置或借用其它账号。
  const bot = eventBot(e), adapter = bot?.adapter
  if (typeof adapter?.compressImage === 'function') {
    const compressed = await adapter.compressImage({ ...e, bot, self_id: e?.self_id ?? bot.uin }, buffer)
    if (Buffer.isBuffer(compressed)) buffer = compressed
  }
  if (!['jpeg', 'png', 'gif'].includes(kind(buffer))) throw new Error('QQBot图片处理失败，请检查图片转换依赖')
  return { type: 'image', file: buffer, ...(segment.summary ? { summary: segment.summary } : {}) }
}
export function containsImage(message) {
  if (Array.isArray(message)) return message.some(containsImage)
  return message?.type === 'image' || (message?.type === 'raw' && Array.isArray(message.data) && message.data.some(containsImage))
}
// QQBot-Plugin 的这组构造能力支持 raw 原生图片，避免强制走可选图床。
// Lain 等不提供这组能力的适配器使用标准 image，不能向其传入未知 raw 段。
function supportsRawImage(e) {
  const adapter = eventBot(e)?.adapter
  return ['makeRawMarkdownMsg', 'makeMsg', 'makeMarkdownImage']
    .every(name => typeof adapter?.[name] === 'function')
}
/** 只在支持的适配器上使用 raw，仍由原 e.reply/联系人维持被动回复、账号和序号。 */
export async function prepareImageMessage(e, message) {
  if (!supportsNativeImage(e)) return message
  if (Array.isArray(message)) return Promise.all(message.map(item => prepareImageMessage(e, item)))
  if (!message || typeof message !== 'object' || message.type !== 'image') return message
  const image = await nativeImage(e, message)
  return supportsRawImage(e) ? { type: 'raw', data: [image] } : image
}
function confirmed(value) {
  if (!value || typeof value !== 'object') return false
  if (Array.isArray(value)) return value.some(confirmed)
  if ([value.message_id, value.msg_id, value.id].flat().some(id => id != null && id !== '' && id !== false)) return true
  return Array.isArray(value.data) ? value.data.some(confirmed) : false
}
/** 明确的成功消息 ID 优先于中间失败记录，未知状态不重发。 */
export function deliveryRejected(receipt) {
  if (confirmed(receipt)) return false
  return receipt === false || receipt?.ok === false || receipt?.success === false ||
    [receipt?.error, receipt?.errors].flat().some(Boolean) ||
    (receipt?.retcode != null && ![0,1].includes(Number(receipt.retcode)))
}
export function checkImageReceipt(e, message, receipt) {
  if (isQQBot(e) && containsImage(message) && deliveryRejected(receipt)) {
    globalThis.logger?.warn?.('[xhh-TL][QQBot图片] 适配器明确返回发送失败（未自动重发），请检查适配器上传日志')
    throw new Error('图片发送失败，请稍后重试；管理员可查看适配器上传日志')
  }
  return receipt
}
