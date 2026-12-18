import { createHash } from 'node:crypto'
import { eventBot, isQQBot } from './qqbotImage.js'

const scalar = v => ['string','number','bigint'].includes(typeof v) ? String(v).trim() : ''
const flag = v => v === true || v === 'true' || v === 1 || v === '1'
const qqNumber = /^[1-9]\d{4,10}$/
const localAvatar = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="#dceafa"/><circle cx="50" cy="37" r="19" fill="#759ac6"/><circle cx="50" cy="93" r="32" fill="#759ac6"/></svg>')
// 腾讯对无效 OpenID 也返回 HTTP 200，只过滤实测的默认企鹅，不按尺寸误伤真实头像。
const defaultPenguin = 'd3b86c828178ce7a598e86eb74c8dc1b1c3948f9cbd01aece8eeb3915a7dcc06'
const avatarCache = new WeakMap()

function appIdOf(bot) {
  return [bot?.info?.appid, bot?.appid, bot?.appId, bot?.info?.appId,
    bot?.config?.appid, bot?.config?.appId, bot?.sdk?.config?.appid, bot?.sdk?.config?.appId,
    bot?.sdk?.options?.appid].map(scalar).find(v => /^\d+$/.test(v)) || ''
}

function context(e) {
  const root = globalThis.Bot
  const self = scalar(e.self_id) || scalar(e.bot?.uin) || scalar(e.bot?.self_id)
  // 多账号根代理的 appid 可能来自任意在线账号。先按本次事件查实例。
  const indexed = self ? eventBot({ self_id: e.self_id ?? self }) : null
  const rootId = scalar(root?.uin) || scalar(root?.self_id)
  const single = root && !root.bots && !Array.isArray(root.uin) &&
    (!indexed || indexed === root) && (!rootId || !self || rootId === self) &&
    (rootId || !e.bot || e.bot === root || Object.hasOwn(root, 'appid')) ? root : null
  const exact = indexed === root ? single : indexed
  const candidate = e.bot === root ? single : e.bot
  // 有些适配器用 AppID 或机器人频道 ID 作为 self_id，uin 仍是机器人 QQ 号。
  const currentId = scalar(candidate?.uin) || scalar(candidate?.self_id)
  const matches = !currentId || [currentId,scalar(candidate?.self_id),scalar(candidate?.info?.id)].includes(self) || appIdOf(candidate) === self
  const bot = (matches && candidate) || exact || single
  const app = appIdOf(bot) || appIdOf(exact) || appIdOf(single)
  const official = isQQBot({ bot, adapter: e.adapter }) || [bot?.adapter?.name,bot?.adapter?.id,exact?.adapter?.id,e.adapter?.name,e.adapter]
    .some(name => /^(?:qqbot(?:adapter)?|qq-group-bot)$/i.test(scalar(name)))
  const ids = new Set([e.self_id,bot?.uin,bot?.self_id,bot?.info?.id,bot?.info?.user_id,
    bot?.info?.uin,bot?.bot_id,bot?.sdk?.me?.id,bot?.id,exact?.info?.id,app].map(scalar).filter(Boolean))
  const separators = [bot?.adapter?.config?.sep,bot?.adapter?.sep,exact?.adapter?.sep,':','\uf03a'].filter(Boolean)
  function bare(value) {
    const id = scalar(value)
    if (id.startsWith('qg_')) return id.slice(3)
    for (const prefix of ids) for (const sep of separators) {
      if (id.startsWith(prefix + sep)) return id.slice(prefix.length + sep.length)
    }
    return id
  }
  return { bot, app, official, ids, bare }
}

// 只规范化比较值。查绑定、查成员始终使用适配器传入的原标识。
export function queryMention(e) {
  const { ids, bare } = context(e)
  const segments = Array.isArray(e.message) ? e.message.filter(m => m?.type === 'at') : []
  const mentions = Array.isArray(e.raw?.mentions) ? e.raw.mentions : []
  const ignored = new Set([...ids].map(bare))
  for (const m of mentions) if (flag(m.bot) || flag(m.is_you)) ignored.add(bare(m.id))
  const candidates = []
  for (const m of segments) {
    const data = m.data || {}
    const id = scalar(m.qq ?? data.qq ?? m.user_id ?? data.user_id ?? m.id ?? data.id)
    if ([m.is_you,data.is_you,m.is_self,data.is_self,m.bot,data.bot].some(flag)) {
      for (const v of [id,m.user_id,data.user_id]) if (v) ignored.add(bare(v))
    } else candidates.push(id)
  }
  // 优先保留消息段中的完整复合标识，e.at 可能只剩去前缀后的值。
  for (const id of [...candidates,scalar(e.at)]) {
    const key = bare(id)
    if (!key || /^(?:0|all|everyone|undefined|null)$/i.test(key) || ignored.has(key) || key === bare(e.user_id)) continue
    return id
  }
  return ''
}

async function attempt(fn, ms = 600) {
  let timer
  try { return await Promise.race([Promise.resolve().then(fn), new Promise(resolve => { timer = setTimeout(resolve, ms) })]) }
  catch { return undefined } finally { clearTimeout(timer) }
}

async function picture(src, bot, id, app, allowQQ, bare) {
  if (typeof src !== 'string' || !src || src === bot?.info?.avatar || src === await attempt(() => bot?.avatar)) return
  let bytes
  if (/^data:image\/(?:jpeg|png|webp|gif);base64,/i.test(src) && src.length < 2800000) {
    bytes = Buffer.from(src.slice(src.indexOf(',')+1),'base64')
  } else {
    const url = new URL(src)
    if (!/^https?:$/.test(url.protocol) || url.port || url.username || url.password ||
        !/(^|\.)(qlogo\.cn|qq\.com|qpic\.cn|qqcdn\.com)$/i.test(url.hostname)) return
    url.protocol = 'https:'
    const nk = url.searchParams.get('nk')
    if (nk != null && (!allowQQ || nk.replace(/\.jpg$/i,'') !== id)) return
    if (url.pathname.startsWith('/qqapp/')) {
      const [, , owner, user] = url.pathname.split('/')
      if (!/^\d+$/.test(owner) || (app && owner !== app) || decodeURIComponent(user) !== bare(id)) return
    }
    const res = await fetch(url,{redirect:'error',signal:AbortSignal.timeout(1500)})
    if (!res.ok || !res.body) return
    const chunks = []
    let size = 0
    for await (const chunk of res.body) {
      size += chunk.length
      if (size > 2 * 1024 * 1024) return
      chunks.push(chunk)
    }
    bytes = Buffer.concat(chunks)
  }
  if (createHash('sha256').update(bytes).digest('hex') === defaultPenguin) return
  const mime = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 ? 'jpeg'
    : bytes.subarray(0,8).toString('hex') === '89504e470d0a1a0a' ? 'png'
    : bytes.toString('ascii',0,4) === 'RIFF' && bytes.toString('ascii',8,12) === 'WEBP' ? 'webp'
    : bytes.toString('ascii',0,4) === 'GIF8' ? 'gif' : ''
  if (!mime) return
  const sharp = await import('sharp').then(m => m.default).catch(() => null)
  if (sharp) {
    const thumb = await sharp(bytes,{limitInputPixels:16777216}).resize(320,320,{fit:'inside',withoutEnlargement:true}).png().toBuffer()
    return `data:image/png;base64,${thumb.toString('base64')}`
  }
  return `data:image/${mime};base64,${bytes.toString('base64')}`
}

async function resolveAvatar(e, id) {
  const { bot, app, official, ids, bare } = context(e)
  const user = bare(id)
  if (!user || ids.has(user)) return localAvatar
  const self = id === scalar(e.user_id)
  const guild = id.startsWith('qg_') || e.sub_type === 'guild' || !!(e.guild_id || e.raw?.guild_id)
  const group = !!(e.isGroup || e.group_id || e.group)
  const allowQQ = !guild && qqNumber.test(id)
  const seen = new Set()
  async function load(src) {
    if (!src || seen.has(src)) return
    seen.add(src)
    return attempt(() => picture(src,bot,id,app,allowQQ,bare),1600)
  }
  // 普通数字 QQ 先问成员/好友。非数字标识及明确的官机 OpenID 先走当前应用的 /640。
  // 只在头像地址中剥离已确认的机器人前缀，频道 ID 继续使用频道成员资料。
  const numeric = /^\d+$/.test(id)
  const openId = !numeric || (official && !qqNumber.test(id))
  if (!guild && app && openId && /^[a-zA-Z0-9_-]+$/.test(user)) {
    const image = await load(`https://q.qlogo.cn/qqapp/${app}/${user}/640`)
    if (image) return image
  }
  const pickers = group ? [() => bot?.pickMember?.(e.group_id,id), () => e.group?.pickMember?.(id), () => self && e.member]
    : [() => bot?.pickFriend?.(id), () => self && e.friend]
  if (!guild && group) pickers.push(() => bot?.pickFriend?.(id))
  const contacts = new Set()
  for (const pick of pickers) {
    const contact = await attempt(pick)
    if (!contact || contacts.has(contact)) continue
    contacts.add(contact)
    const owner = await attempt(() => contact.user_id)
    if (owner && bare(owner) !== user) continue
    const image = await load(await attempt(() => contact.getAvatarUrl?.())) ||
      await load(await attempt(() => contact.avatar || contact.avatar_url))
    if (image) return image
  }
  const sender = self ? [e.sender,e.raw?.author,e.author] : [e.raw?.mentions?.find?.(m => bare(m.id) === user)]
  for (const item of sender) {
    if (!item || (item.user_id && bare(item.user_id) !== user) || flag(item.bot) || ids.has(scalar(item.id))) continue
    const image = await load(await attempt(() => item.avatar || item.avatar_url))
    if (image) return image
  }
  if (allowQQ) {
    const image = await load(`https://q1.qlogo.cn/g?b=qq&s=0&nk=${id}`)
    if (image) return image
  }
  return localAvatar
}

/** 同一次查询的多 UID、分图、分页复用同一份已验证图片，不跨事件缓存。 */
export function userAvatar(e, qq) {
  let cache = avatarCache.get(e)
  if (!cache) avatarCache.set(e,cache = new Map())
  const id = scalar(qq)
  if (!cache.has(id)) cache.set(id, attempt(() => resolveAvatar(e,id),4500).then(image => image || localAvatar))
  return cache.get(id)
}
