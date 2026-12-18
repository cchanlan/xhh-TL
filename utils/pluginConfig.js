/**
 * 插件配置读取 + CK/SToken 路径解析
 *
 * 配置分层：
 * - config/default_config.yaml  仓库默认（可随版本更新）
 * - config/config.yaml          用户配置（gitignore，更新不覆盖）
 * 读取时：default 与 user 浅合并，user 优先
 */

import { initializeState } from './moduleManager.js'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { pathToFileURL, fileURLToPath } from 'url'
import YAML from 'yaml'
import { migrateSolverConfig, normalizeSolverAddress, PUBLIC_SOLVER } from './solverConfig.js'

// 插件根目录按本文件位置反推（utils/ 的上一级），不跟 process.cwd() 走：
// 拿 cwd 拼的话，只要有脚本不是在 Yunzai 根目录下 import 本模块，
// ensureUserConfig() 就会在那个 cwd 底下凭空造一份 plugins/xhh-TL/config/
const pluginDir = path.resolve(fileURLToPath(import.meta.url), '../..')
const configDir = path.join(pluginDir, 'config')
const defaultConfigPath = path.join(configDir, 'default_config.yaml')
const userConfigPath = path.join(configDir, 'config.yaml')
/** @deprecated 兼容旧名 */
const configPath = userConfigPath

/** 默认 stoken/ck 搜索目录（相对 Yunzai 根，或绝对路径） */
export const DEFAULT_STOKEN_DIRS = [
  'plugins/xhh/data/Stoken',
  'plugins/xiaoyao-cvs-plugin/data/yaml',
  'plugins/xhh-TL/data/Stoken',
]

/**
 * gsuid_core 数据库的默认探测位置（按顺序取第一个存在的）。
 * 不写死 /root、/home 之类的绝对路径 —— 用 os.homedir() 拼，Windows / macOS 也能命中；
 * 再带上「跟 Yunzai 并排装」这一种（从插件目录往上推，不依赖进程 cwd）。
 * 找不到时仍可用配置项 bbs_coin_gsuid_db 指定。
 */
export const DEFAULT_GSUID_DB_CANDIDATES = [
  // gsuid_core 一键脚本 / docker 的默认位置
  '/opt/gsuid_core/data/GsData.db',
  path.join(os.homedir(), 'gsuid_core', 'data', 'GsData.db'),
  // 与 Yunzai 同级（<云崽根>/../gsuid_core）
  path.join(pluginDir, '..', '..', '..', 'gsuid_core', 'data', 'GsData.db'),
]

let _cache = null
let _cacheKey = ''

function parseYamlFile(file) {
  try {
    if (fs.existsSync(file)) {
      return YAML.parse(fs.readFileSync(file, 'utf-8')) || {}
    }
  } catch (_) {}
  return {}
}

/**
 * 解析用户配置，并把「文件坏了」与「没配过」区分开。
 *
 * 为什么要区分：parseYamlFile 把解析异常吞成 `{}`，于是「用户没配过这个键」和
 * 「整个文件读不懂」变成同一种状态。mergeMissingDefaults 会认为 56 个键全部缺失，
 * 直接覆盖写回 —— 用户手改 yaml 时缩进写错 / 用了 Tab / 打成全角冒号，
 * 下次重启配置就被静默重置为默认值，且原文件内容一并丢失，毫无线索。
 *
 * @returns {{ok: true, data: object} | {ok: false, data: object}} ok=false 表示文件存在但解析失败
 */
function parseUserConfigFile(file) {
  if (!fs.existsSync(file)) return { ok: true, data: {} }
  let raw
  try {
    raw = fs.readFileSync(file, 'utf-8')
  } catch (_) {
    return { ok: false, data: {} }
  }
  // 空文件 / 只有注释：算「没配过」，不是坏文件
  if (!raw.trim()) return { ok: true, data: {} }
  try {
    const data = YAML.parse(raw)
    if (data === null || data === undefined) return { ok: true, data: {} }
    if (typeof data !== 'object' || Array.isArray(data)) return { ok: false, data: {} }
    return { ok: true, data }
  } catch (err) {
    logger?.error?.(`[xhh-TL][配置] config.yaml 解析失败（本次跳过补键，不覆盖原文件）: ${err?.message}`)
    return { ok: false, data: {} }
  }
}

function fileMtime(file) {
  try {
    if (fs.existsSync(file)) return String(fs.statSync(file).mtimeMs)
  } catch (_) {}
  return '0'
}

/** 确保用户配置存在：缺失时从 default 复制；有用户文件则不动 */
export function ensureUserConfig() {
  try {
    if (!fs.existsSync(configDir)) fs.mkdirSync(configDir, { recursive: true })
    if (!fs.existsSync(userConfigPath)) {
      if (fs.existsSync(defaultConfigPath)) {
        fs.copyFileSync(defaultConfigPath, userConfigPath)
      } else {
        fs.writeFileSync(userConfigPath, YAML.stringify({ Tl: true }), 'utf-8')
      }
    }
  } catch (err) {
    if (typeof logger !== 'undefined') {
      logger.warn?.(`[xhh-TL] 初始化用户配置失败: ${err.message}`)
    }
  }
}

/**
 * 将 default 中用户尚未配置的键补进 config.yaml（不覆盖已有值）
 * 版本更新后出现新配置项时调用
 */
export function mergeMissingDefaults() {
  ensureUserConfig()
  const defaults = parseYamlFile(defaultConfigPath)
  // ⚠️ 解析失败时直接放弃本次补键：否则 user 是空对象 → 所有默认键都被当作「缺失」
  // → 整份文件被覆盖写回，用户原有配置连同那个坏文件一起丢失。
  const { ok, data: user } = parseUserConfigFile(userConfigPath)
  if (!ok) return user
  let changed = false

  // 一次性迁移：tl_widget_activity（布尔）→ tl_widget_activity_limit 填 0。
  // 必须在补默认键之前做，才能分辨用户有没有自己设过新键。
  // 不迁移的话，残留的 false 会永久压住新键 —— 用户在锅巴里把条数改回 4 也不生效。
  if ('tl_widget_activity' in user) {
    const oldVal = user.tl_widget_activity
    delete user.tl_widget_activity
    // ⚠️ 旧键 false 是「不要活动」的明确意图，必须强制写 0，不能因为新键已存在（
    // 老版本就带上了 limit:4 的默认值）就放过 —— 否则用户升级后活动自己又冒出来。
    // 旧键 true 时只在缺新键的情况下补默认 4。
    if (oldVal === false) user.tl_widget_activity_limit = 0
    else if (!('tl_widget_activity_limit' in user)) user.tl_widget_activity_limit = 4
    changed = true
  }

  // 升级时统一替换旧默认地址和 token，保留本地部署及用户自填服务。
  const solverDir = path.join(pluginDir, 'service', 'geetest')
  const localDeployed = ['server.py', 'w.py', 'start.sh', 'requirements.txt'].every(name => fs.existsSync(path.join(solverDir, name))) &&
    ['bin/python', 'Scripts/python.exe'].some(name => fs.existsSync(path.join(solverDir, '.venv', name)))
  if (migrateSolverConfig(user, defaults, { localDeployed })) changed = true
  // 手动过码已整体移除，旧配置项留着只会让人误会
  if ('auto_sign_verify_addr' in user) {
    delete user.auto_sign_verify_addr
    changed = true
  }

  for (const [k, v] of Object.entries(defaults)) {
    if (!(k in user)) {
      user[k] = v
      changed = true
    }
  }
  if (changed) {
    try {
      fs.writeFileSync(userConfigPath, YAML.stringify(user), 'utf-8')
      _cache = null
    } catch (_) {}
  }
  return user
}

/** 读合并后的完整配置（default + user，user 优先） */
export function readPluginConfig() {
  ensureUserConfig()
  // mtime 作缓存键：锅巴/手改 yaml 后无需 fs.watch，下次读取自动失效
  const key = `${fileMtime(defaultConfigPath)}|${fileMtime(userConfigPath)}`
  if (_cache && _cacheKey === key) return _cache

  const defaults = parseYamlFile(defaultConfigPath)
  // 解析失败时降级成「只有默认值」（不写盘，不损坏文件），并已由 parseUserConfigFile 打日志
  const { ok, data: user } = parseUserConfigFile(userConfigPath)
  _cache = { ...defaults, ...user }
  // 切回默认服务后立即恢复公共 token，无需等下一次重启。
  if (normalizeSolverAddress(_cache.auto_verify_addr) === PUBLIC_SOLVER && !String(_cache.auto_verify_token ?? '').trim()) {
    _cache.auto_verify_token = defaults.auto_verify_token || ''
  }
  // 列表读取失败不能当成主动清空白名单，否则汇总会误发至原群。
  if (!ok) {
    _cache.auto_sign_push_targets = null
    _cache.bbs_coin_push_targets = null
  }
  _cacheKey = key
  return _cache
}

/**
 * 业务侧统一入口（与 readPluginConfig 相同，语义更短）
 * 各 app 请 import { config }，勿再本地包装 / fs.watch
 */
export function config() {
  return readPluginConfig()
}

/** Resolve the global render multiplier. */
export function getRenderScale(config = {}, fallback = 1) {
  const raw = config?.render_scale
  // ⚠️ 空值走 fallback，别走下面的 clamp。锅巴的输入框清空后提交 null/''，
  // Number(null) 和 Number('') 都是 0（Number.isFinite 为真），clamp 到下限 0.8
  // ——用户以为「清空 = 恢复默认 1.0」，实际拿到的是允许范围的最小值，
  // 所有卡片突然缩小 20%，而且看不出原因。
  if (raw === null || raw === undefined || raw === '') return fallback
  const value = Number(raw)
  if (!Number.isFinite(value)) return fallback
  return Number(Math.min(1.5, Math.max(0.8, value)).toFixed(2))
}

/** Match earth-k-plugin: template base scale multiplied by a global adjustment. */
export function getRenderScaleStyle(config = {}, baseScale = 1) {
  return `style=transform:scale(${getRenderScaleValue(config, baseScale)})`
}

/**
 * 只取倍率数值（不带 style= 前缀）。
 *
 * 给「根字号 + rem」缩放用：外置渲染服务按 CSS 盒尺寸裁图，
 * transform/zoom 不计入盒尺寸会被截到左上角一块，rem 的盒尺寸本身就是缩放后的。
 */
export function getRenderScaleValue(config = {}, baseScale = 1) {
  // 上限 2.5：兼顾清晰度与体积；可通过 render_scale 全局微调
  const scale = Math.min(2.5, Math.max(1, baseScale * getRenderScale(config, 1)))
  return Number(scale.toFixed(2))
}

/** 出图格式的合法取值（跟锅巴「输出图片类型」下拉一致，也跟渲染器认的值一致） */
const IMG_TYPES = ['jpeg', 'png', 'webp']

/**
 * 读「输出图片类型」（配置项 img_type）→ 'jpeg' | 'png' | 'webp'
 *
 * 为什么不复用王者那套 imgType 名字：本插件原来把 imgType 当**渲染器参数**用
 * （renderTpl 的 opts.imgType 一直是 'png'），配置项再叫 imgType 容易看串，
 * 所以配置项叫 img_type，函数名也点明是"格式"而不是"渲染器参数"。
 *
 * 非法值 / 配置读不到一律退回 jpeg：出图链路上绝不能因为一个配置项写错就整张图发不出去。
 *
 * 另外把常见写法归一化掉：jpg / JPG / image/jpeg 都算 jpeg。
 */
export function getImageFormat() {
  try {
    const raw = String(readPluginConfig()?.img_type ?? '').trim().toLowerCase()
    if (raw === 'jpg' || raw === 'image/jpeg') return 'jpeg'
    if (raw === 'image/png') return 'png'
    if (raw === 'image/webp') return 'webp'
    return IMG_TYPES.includes(raw) ? raw : 'jpeg'
  } catch (_) {
    return 'jpeg'
  }
}

/**
 * 出图格式对应的文件扩展名（带点）——发图用不着，但要跟 content-type 对齐的场景用得上。
 */
export function getImageExt() {
  return `.${getImageFormat()}`
}

/** 强制刷新缓存 */
export function reloadPluginConfig() {
  _cache = null
  _cacheKey = ''
  return readPluginConfig()
}

/** 只读用户文件（不含 default 合并），锅巴用 */
export function readUserConfig({ strict = false } = {}) {
  ensureUserConfig()
  if (strict) {
    const result = parseUserConfigFile(userConfigPath)
    if (!result.ok) throw new Error('用户配置文件无法读取，请先修复 config.yaml。')
    return result.data
  }
  return parseYamlFile(userConfigPath)
}

/** 写入用户配置（只写 config.yaml，不碰 default） */
export function writeUserConfig(data) {
  ensureUserConfig()
  const next = data && typeof data === 'object' ? data : {}
  fs.writeFileSync(userConfigPath, YAML.stringify(next), 'utf-8')
  _cache = null
  _cacheKey = ''
}

/** 合并写入用户配置中的若干字段 */
export function patchUserConfig(partial) {
  const user = readUserConfig()
  Object.assign(user, partial || {})
  writeUserConfig(user)
  return user
}

/**
 * 规范化用户输入路径（锅巴/yaml 常带引号、混用斜杠、Windows 盘符）
 */
export function normalizeUserPath(p) {
  if (p == null) return ''
  let s = String(p).trim()
  if (!s) return ''
  // 去掉成对引号 / 反引号
  if (
    (s.startsWith('"') && s.endsWith('"')) ||
    (s.startsWith("'") && s.endsWith("'")) ||
    (s.startsWith('`') && s.endsWith('`'))
  ) {
    s = s.slice(1, -1).trim()
  }
  // 配置里统一用 /，避免 Win 反斜杠写进 yaml 后在 Linux 失效；path 模块会再按本机规范化
  s = s.replace(/\\/g, '/')
  return s
}

/**
 * 解析路径：绝对路径原样；相对路径相对 process.cwd()（Yunzai 根）
 * Windows 兼容盘符路径与混用斜杠
 */
export function resolvePluginPath(p) {
  const s = normalizeUserPath(p)
  if (!s) return ''
  if (path.isAbsolute(s)) return path.normalize(s)
  return path.normalize(path.join(process.cwd(), s))
}

/**
 * 本地文件 → Chromium 可用的 file URL
 * Windows 必须是 file:///C:/path，不能是 file://C:\path
 */
export function toFileUrl(filePath) {
  const abs = resolvePluginPath(filePath)
  if (!abs) return ''
  try {
    // Node 内置，正确处理 Windows 盘符与空格
    return pathToFileURL(abs).href
  } catch (_) {
    const normalized = abs.replace(/\\/g, '/')
    if (/^[A-Za-z]:\//.test(normalized)) return `file:///${normalized}`
    if (normalized.startsWith('/')) return `file://${normalized}`
    return `file:///${normalized}`
  }
}

/** 常见图片扩展名 → MIME */
const IMG_MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif',
}

/**
 * 本地图片 → base64 data URI（内联进 HTML）
 * 用于 CSS background-image：file:// 背景图不阻塞 puppeteer 截图，
 * 偶发会截到背景尚未解码完成的一帧；内联 data URI 后像素随 HTML 一起到位，消除该竞态。
 * 入参支持 file URL 或本地路径；失败或非本地文件时原样返回入参。
 * @param {string} input file URL / 本地路径
 * @returns {string} data URI 或原始入参
 */
export function toDataUrl(input) {
  if (!input) return ''
  const raw = String(input)
  // 已是 data URI 直接返回
  if (raw.startsWith('data:')) return raw
  let abs = raw
  if (raw.startsWith('file://')) {
    try {
      abs = fileURLToPath(raw)
    } catch (_) {
      return raw
    }
  } else if (/^https?:\/\//i.test(raw)) {
    // 远程图不内联
    return raw
  } else {
    abs = resolvePluginPath(raw)
  }
  try {
    if (!abs || !fs.existsSync(abs)) return raw
    const mime = IMG_MIME[path.extname(abs).toLowerCase()] || 'image/png'
    const b64 = fs.readFileSync(abs).toString('base64')
    return `data:${mime};base64,${b64}`
  } catch (_) {
    return raw
  }
}

/** sharp 实例缓存（动态导入，避免可选依赖缺失时报错） */
let _sharpMod
async function loadSharp() {
  if (_sharpMod !== undefined) return _sharpMod
  try {
    _sharpMod = (await import('sharp')).default
  } catch (_) {
    _sharpMod = null
  }
  return _sharpMod
}

/** 裁剪结果缓存：key = 绝对路径 + mtime + 裁剪选项，value = data URI */
const _trimCache = new Map()

// 只认整行/整列连续的近白、近黑实色边；不按角点颜色裁整幅画，避免误吃天空和人物。
async function trimSolidBorders(image, sharp) {
  const { data, info } = await image.clone().toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const { width, height, channels } = info
  const blankLine = (start, step, count) => {
    const first = start * channels
    const white = data[first] >= 247 && data[first + 1] >= 247 && data[first + 2] >= 247
    const black = data[first] <= 8 && data[first + 1] <= 8 && data[first + 2] <= 8
    if (!white && !black) return false
    for (let i = 0; i < count; i++) {
      const pos = (start + i * step) * channels
      if (data[pos + 3] < 250) return false
      for (let c = 0; c < 3; c++) {
        if (white ? data[pos + c] < 247 : data[pos + c] > 8) return false
      }
    }
    return true
  }
  let left = 0, right = width, top = 0, bottom = height
  while (left < right && blankLine(left, width, height)) left++
  while (right > left && blankLine(right - 1, width, height)) right--
  if (left === right) return image
  while (top < bottom && blankLine(top * width + left, 1, right - left)) top++
  while (bottom > top && blankLine((bottom - 1) * width + left, 1, right - left)) bottom--
  const cropWidth = right - left, cropHeight = bottom - top
  // 全空白、异常大边框或过小的剩余内容均不裁；1px 压缩噪点也保留。
  if (cropWidth < Math.max(32, width * 0.4) || cropHeight < Math.max(32, height * 0.4)) return image
  if (left < 2) left = 0
  if (width - right < 2) right = width
  if (top < 2) top = 0
  if (height - bottom < 2) bottom = height
  if (!left && !top && right === width && bottom === height) return image
  return sharp(data, { raw: { width, height, channels } })
    .extract({ left, top, width: right - left, height: bottom - top })
}

/**
 * 本地图片 → 裁掉四周透明边后的 base64 data URI（内联进 HTML）
 * 用途：部分立绘是抠图素材，左右/上下留有透明边，铺进横幅时透明处会露出底色，
 * 且角色会偏离视觉中心。先去掉留白，再由 CSS `cover` 等比铺满；抠图内部透明处仍由虚化底层兜底。
 * 默认只裁透明边；小组件可开启 trimSolid 裁掉连续的近白/近黑边。sharp 不可用或失败时回退 toDataUrl。
 * @param {string} input file URL / 本地路径
 * @param {{ trimSolid?: boolean }} opts
 * @returns {Promise<string>} data URI 或原始入参
 */
export async function toDataUrlTrim(input, opts = {}) {
  if (!input) return ''
  const raw = String(input)
  if (raw.startsWith('data:')) return raw
  if (/^https?:\/\//i.test(raw)) return raw

  let abs = raw
  if (raw.startsWith('file://')) {
    try {
      abs = fileURLToPath(raw)
    } catch (_) {
      return toDataUrl(raw)
    }
  } else {
    abs = resolvePluginPath(raw)
  }
  if (!abs || !fs.existsSync(abs)) return toDataUrl(raw)

  const sharp = await loadSharp()
  if (!sharp) return toDataUrl(abs)

  try {
    const mtime = fs.statSync(abs).mtimeMs
    const key = `${abs}:${mtime}:${opts.trimSolid ? 'solid' : 'alpha'}`
    const cached = _trimCache.get(key)
    if (cached) return cached

    let image = sharp(abs)
      .trim({ background: { r: 0, g: 0, b: 0, alpha: 0 }, threshold: 10 })
    if (opts.trimSolid) image = await trimSolidBorders(image, sharp)
    const buf = await image.webp({ quality: 90 }).toBuffer()
    const uri = `data:image/webp;base64,${buf.toString('base64')}`
    _trimCache.set(key, uri)
    return uri
  } catch (_) {
    // 裁剪失败（如整图透明导致空结果）回退原图内联
    return toDataUrl(abs)
  }
}

/** 插件内置默认背景（相对 Yunzai 根，跨平台 / 统一） */
export const DEFAULT_ROLE_COMBAT_BG = 'plugins/xhh-TL/resources/bg/bg1.png'

/** 帮助图默认背景（相对 Yunzai 根，跨平台 / 统一） */
export const DEFAULT_HELP_BG = 'plugins/xhh-TL/resources/bg/bg2.png'

/**
 * 解析帮助图背景路径 help_bg
 * - 支持单张图片文件
 * - 支持目录（随机抽一张图）
 * - 相对路径优先相对 Yunzai 根，再尝试插件目录
 * Linux / Windows 均可用正斜杠
 * @returns {{ abs: string, kind: 'file'|'dir'|'' }}
 */
export function resolveHelpBgPath(raw) {
  return resolveRoleCombatBgPath(raw)
}

/**
 * 从帮助背景配置取一张图，返回 file URL；失败回退 DEFAULT_HELP_BG
 * 支持：单张图片 / 目录随机
 */
export function pickHelpBgImage(opts = {}) {
  const cfg = readPluginConfig()
  const tag = opts.logTag || 'xhh-TL'
  const raw = (cfg.help_bg && String(cfg.help_bg).trim()) || DEFAULT_HELP_BG

  const { abs, kind } = resolveHelpBgPath(raw)
  if (!abs || !kind) {
    if (raw !== DEFAULT_HELP_BG) {
      const fallback = resolveHelpBgPath(DEFAULT_HELP_BG)
      if (fallback.kind === 'file') return toFileUrl(fallback.abs)
    }
    if (typeof logger !== 'undefined') {
      logger.warn?.(`[${tag}] 帮助背景路径不存在: ${raw} → ${abs}`)
    }
    return ''
  }

  if (kind === 'file') return toFileUrl(abs)

  // 目录：随机抽图
  try {
    const imgs = []
    for (const item of fs.readdirSync(abs)) {
      const full = path.join(abs, item)
      try {
        const st = fs.statSync(full)
        if (st.isFile() && /\.(jpe?g|png|webp|gif|bmp)$/i.test(item)) {
          imgs.push(full)
          continue
        }
        if (st.isDirectory()) {
          for (const f of fs.readdirSync(full)) {
            if (/\.(jpe?g|png|webp|gif|bmp)$/i.test(f)) imgs.push(path.join(full, f))
          }
        }
      } catch (_) {}
    }
    if (!imgs.length) {
      const fallback = resolveHelpBgPath(DEFAULT_HELP_BG)
      if (fallback.kind === 'file') return toFileUrl(fallback.abs)
      if (typeof logger !== 'undefined') {
        logger.warn?.(`[${tag}] 帮助背景目录无图片: ${abs}`)
      }
      return ''
    }
    const pick = imgs[Math.floor(Math.random() * imgs.length)]
    return toFileUrl(pick)
  } catch (err) {
    if (typeof logger !== 'undefined') {
      logger.error?.(`[${tag}] 加载帮助背景失败:`, err)
    }
    const fallback = resolveHelpBgPath(DEFAULT_HELP_BG)
    return fallback.kind === 'file' ? toFileUrl(fallback.abs) : ''
  }
}

/**
 * 解析剧诗/全部深渊背景路径 role_combat_bg_folder
 * - 支持目录（子文件夹=角色名，随机抽图）
 * - 支持单张图片文件（如插件自带 bg1.png）
 * - 相对路径优先相对 Yunzai 根，再尝试插件目录
 * Linux / Windows 均可用正斜杠
 * @returns {{ abs: string, kind: 'file'|'dir'|'' }}
 */
export function resolveRoleCombatBgPath(raw) {
  const s = normalizeUserPath(raw)
  if (!s) return { abs: '', kind: '' }

  const candidates = []
  if (path.isAbsolute(s)) {
    candidates.push(path.normalize(s))
  } else {
    candidates.push(path.normalize(path.join(process.cwd(), s)))
    candidates.push(path.normalize(path.join(pluginDir, s)))
    // 兼容写成 resources/...（相对插件）
    if (!s.startsWith('plugins/') && !s.startsWith('plugins\\')) {
      candidates.push(path.normalize(path.join(pluginDir, s)))
    }
  }

  // 内置背景目录改名、平铺后，继续兼容旧版用户配置；不改第三方图库路径。
  const oldBgRoot = path.join(pluginDir, 'resources', 'stat')
  for (const candidate of [...candidates]) {
    const relative = path.relative(oldBgRoot, candidate)
    if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) continue
    const file = /\.(jpe?g|png|webp|gif|bmp)$/i.test(relative) ? path.basename(relative) : ''
    candidates.push(path.join(pluginDir, 'resources', 'bg', file))
  }

  for (const c of candidates) {
    try {
      if (!c || !fs.existsSync(c)) continue
      const st = fs.statSync(c)
      if (st.isFile()) return { abs: c, kind: 'file' }
      if (st.isDirectory()) return { abs: c, kind: 'dir' }
    } catch (_) {}
  }
  return { abs: candidates[0] || '', kind: '' }
}

/** @deprecated 兼容旧名：只返回目录绝对路径（文件则返回空） */
export function resolveRoleCombatBgFolder(raw) {
  const { abs, kind } = resolveRoleCombatBgPath(raw)
  return kind === 'dir' ? abs : ''
}

/**
 * 从背景配置随机挑一张图，返回 file URL；失败返回 ''
 * 支持：
 * 1) 单张图片路径（默认 bg1.png）
 * 2) 目录：支持角色名、国家等多层分类子目录；也可直接在目录下放图
 * @param {object} [opts]
 * @param {(name: string) => boolean} [opts.filterDir] 过滤一级子目录名
 * @param {boolean} [opts.recursive=true] 是否扫描分类目录内的更深层图片
 * @param {string} [opts.logTag]
 */
export function pickRoleCombatBgImage(opts = {}) {
  const cfg = readPluginConfig()
  const tag = opts.logTag || 'xhh-TL'
  // 优先 opts.folder（调用方显式指定），其次用户配置，最后插件内置默认图
  const raw = (opts.folder && String(opts.folder).trim())
    || (cfg.role_combat_bg_folder && String(cfg.role_combat_bg_folder).trim())
    || DEFAULT_ROLE_COMBAT_BG

  const { abs, kind } = resolveRoleCombatBgPath(raw)
  if (!abs || !kind) {
    // 再兜底一次内置默认图
    if (raw !== DEFAULT_ROLE_COMBAT_BG) {
      const fallback = resolveRoleCombatBgPath(DEFAULT_ROLE_COMBAT_BG)
      if (fallback.kind === 'file') return toFileUrl(fallback.abs)
    }
    if (typeof logger !== 'undefined') {
      logger.warn?.(`[${tag}] 背景路径不存在: ${raw} → ${abs}`)
    }
    return ''
  }

  // 单文件：直接用
  if (kind === 'file') return toFileUrl(abs)

  // 目录：随机抽图
  try {
    const collect = (filter) => {
      const imgs = []
      const seen = new Set([fs.realpathSync(abs)])
      const walk = (dir) => {
        let files
        try {
          const real = fs.realpathSync(dir)
          if (seen.has(real)) return
          seen.add(real)
          files = fs.readdirSync(dir)
        } catch (_) {
          return
        }
        for (const file of files) {
          const full = path.join(dir, file)
          try {
            const st = fs.statSync(full)
            if (st.isDirectory()) {
              if (opts.recursive !== false) walk(full)
            } else if (st.isFile() && /\.(jpe?g|png|webp|gif|bmp)$/i.test(file)) {
              imgs.push(full)
            }
          } catch (_) {}
        }
      }
      for (const item of fs.readdirSync(abs)) {
        const full = path.join(abs, item)
        try {
          if (!fs.statSync(full).isDirectory()) continue
          if (filter && !filter(item)) continue
          walk(full)
        } catch (_) {}
      }
      return imgs
    }

    let imgs = collect(opts.filterDir || null)
    // 过滤过严时回退扫全部子目录
    if (!imgs.length && opts.filterDir) imgs = collect(null)
    // 也允许目录下直接放图片（无角色子文件夹）
    if (!imgs.length) {
      try {
        imgs = fs
          .readdirSync(abs)
          .filter((f) => /\.(jpe?g|png|webp|gif|bmp)$/i.test(f))
          .map((f) => path.join(abs, f))
      } catch (_) {}
    }
    // 内置目录随机只取风景，bg1/bg2 留给显式指定和缺图兜底。
    if (path.resolve(abs) === path.join(pluginDir, 'resources', 'bg')) {
      const scenery = imgs.filter(f => !/^bg[12]\.png$/i.test(path.basename(f)))
      if (scenery.length) imgs = scenery
    }
    if (!imgs.length) {
      // 目录空 → 回退内置默认图
      const fallback = resolveRoleCombatBgPath(DEFAULT_ROLE_COMBAT_BG)
      if (fallback.kind === 'file') return toFileUrl(fallback.abs)
      if (typeof logger !== 'undefined') {
        logger.warn?.(`[${tag}] 背景目录无图片: ${abs}`)
      }
      return ''
    }
    const pick = imgs[Math.floor(Math.random() * imgs.length)]
    return toFileUrl(pick)
  } catch (err) {
    if (typeof logger !== 'undefined') {
      logger.error?.(`[${tag}] 加载背景图失败:`, err)
    }
    const fallback = resolveRoleCombatBgPath(DEFAULT_ROLE_COMBAT_BG)
    return fallback.kind === 'file' ? toFileUrl(fallback.abs) : ''
  }
}

/** 立绘卡默认立绘目录（miao-plugin 角色面板图） */
export const DEFAULT_TL_PORTRAIT_FOLDER =
  'plugins/miao-plugin/resources/profile/normal-character'

/** 绝区零立绘卡默认角色图目录（插件内置 zzzrole，平铺 IconRole*.png） */
export const DEFAULT_TL_ZZZ_PORTRAIT_FOLDER = 'plugins/xhh-TL/resources/zzzrole'

/** 鸣潮立绘卡默认角色图目录（插件内置 ww_role_pile，子目录=角色ID） */
export const DEFAULT_TL_WW_PORTRAIT_FOLDER = 'plugins/xhh-TL/resources/ww_role_pile'

/** 原神/星铁角色名清单缓存（用于按游戏过滤立绘目录） */
const _charNameCache = { gs: null, sr: null }

/**
 * 读取 miao-plugin 某游戏的角色名清单（目录名）
 * @param {'gs'|'sr'} game
 * @returns {Set<string>|null}
 */
function getMiaoCharNames(game) {
  if (_charNameCache[game]) return _charNameCache[game]
  const metaDir = game === 'sr' ? 'meta-sr' : 'meta-gs'
  const abs = path.join(process.cwd(), 'plugins/miao-plugin/resources', metaDir, 'character')
  try {
    if (!fs.existsSync(abs)) return null
    const names = new Set()
    for (const item of fs.readdirSync(abs)) {
      try {
        if (fs.statSync(path.join(abs, item)).isDirectory()) names.add(item)
      } catch (_) {}
    }
    if (!names.size) return null
    _charNameCache[game] = names
    return names
  } catch (_) {
    return null
  }
}

/**
 * 按游戏挑一张角色立绘，返回 file URL（失败返回 ''）
 * - gs/sr：从 tl_portrait_folder 随机抽图，用 meta-gs / meta-sr 角色名过滤子目录
 * - zzz：从 tl_zzz_portrait_folder（默认 resources/zzzrole）随机抽图；支持平铺图片
 * - ww：从 tl_ww_portrait_folder（默认 resources/ww_role_pile）随机抽图；子目录名是角色ID，不过滤
 * - 清单缺失时不过滤，退化为整目录随机
 * @param {'gs'|'sr'|'zzz'|'ww'} game
 * @param {object} [opts]
 */
/**
 * 立绘目录名与 miao 角色名对不上时的归一化。
 * normal-character 里混了几套命名：同角色的另一套立绘带 Pro 后缀；
 * 个别用了别名或错字（琳尼特=琳妮特）；还有 miao 尚未收录、只能按 wiki 别名判游戏的新角色。
 * 只在名字对不上时才回退，避免把本来能匹配的目录误改。
 */
const PORTRAIT_DIR_ALIAS = {
  琳尼特: '琳妮特',
}
const PORTRAIT_GAME_OVERRIDE = {
  艾莉丝: 'gs',
  安娜丝塔夏: 'gs',
  虚照: 'sr',
}

function portraitDirMatches(name, game, names) {
  if (PORTRAIT_GAME_OVERRIDE[name] === game) return true
  if (names.has(name)) return true
  const alias = PORTRAIT_DIR_ALIAS[name]
  if (alias && names.has(alias)) return true
  const noPro = name.replace(/\s*Pro$/i, '')
  return noPro !== name && names.has(noPro)
}

export function pickCharacterPortrait(game, opts = {}) {
  const cfg = readPluginConfig()
  if (game === 'zzz') {
    const folder =
      (cfg.tl_zzz_portrait_folder && String(cfg.tl_zzz_portrait_folder).trim()) ||
      DEFAULT_TL_ZZZ_PORTRAIT_FOLDER
    return pickRoleCombatBgImage({
      folder,
      recursive: false,
      logTag: opts.logTag || 'xhh-TL:portrait-zzz',
    })
  }
  if (game === 'ww') {
    const folder =
      (cfg.tl_ww_portrait_folder && String(cfg.tl_ww_portrait_folder).trim()) ||
      DEFAULT_TL_WW_PORTRAIT_FOLDER
    return pickRoleCombatBgImage({
      folder,
      recursive: false,
      logTag: opts.logTag || 'xhh-TL:portrait-ww',
    })
  }

  const folder =
    (cfg.tl_portrait_folder && String(cfg.tl_portrait_folder).trim()) ||
    DEFAULT_TL_PORTRAIT_FOLDER

  const names = getMiaoCharNames(game === 'sr' ? 'sr' : 'gs')
  const filterDir = names ? (name) => portraitDirMatches(name, game, names) : null

  return pickRoleCombatBgImage({
    folder,
    filterDir,
    recursive: false,
    logTag: opts.logTag || 'xhh-TL:portrait',
  })
}

/**
 * 将配置值规范为字符串数组
 * 支持：数组 / 换行 / 逗号 / 分号 分隔
 */
export function parsePathList(value) {
  if (!value) return []
  if (Array.isArray(value)) {
    return value.map((v) => String(v || '').trim()).filter(Boolean)
  }
  return String(value)
    .split(/[\n,;]+/)
    .map((s) => s.trim())
    .filter(Boolean)
}

/**
 * 解析外部文件路径配置：去引号、统一分隔符、解析相对路径并去重。
 * Windows 路径应在 Windows 进程中解析；容器/WSL 请填写进程可见的路径。
 */
export function resolveConfiguredPaths(value, defaults = []) {
  const values = [...parsePathList(value), ...parsePathList(defaults)]
  const paths = []
  const seen = new Set()
  for (const item of values) {
    const resolved = resolvePluginPath(item)
    if (!resolved || seen.has(resolved)) continue
    seen.add(resolved)
    paths.push(resolved)
  }
  return paths
}

/**
 * 获取 stoken/ck 搜索目录列表（已 resolve 为绝对路径）
 * 配置项：stoken_paths
 */
export function getStokenDirs() {
  const cfg = readPluginConfig()
  let list = parsePathList(cfg.stoken_paths)
  if (!list.length) list = [...DEFAULT_STOKEN_DIRS]
  return list.map(resolvePluginPath).filter(Boolean)
}

/**
 * 某 QQ 的 stoken yaml 候选文件（按目录优先级）
 */
export function getStokenCandidateFiles(qq) {
  const id = String(qq)
  return getStokenDirs().map((dir) => path.join(dir, `${id}.yaml`))
}

/**
 * 找到第一个存在的 stoken 文件
 */
export function findStokenFile(qq) {
  for (const f of getStokenCandidateFiles(qq)) {
    if (fs.existsSync(f)) return f
  }
  return null
}

/**
 * 读取某 QQ 的 stoken yaml 对象；不存在返回 null
 */
export function loadStokenYaml(qq) {
  const file = findStokenFile(qq)
  if (!file) return null
  try {
    return YAML.parse(fs.readFileSync(file, 'utf-8')) || {}
  } catch (_) {
    return null
  }
}

// 先识别旧版安装，不能让自动创建 config.yaml 把新用户误判成老用户。
initializeState()

// 模块加载时：确保用户配置存在，并补全新默认键
try {
  mergeMissingDefaults()
} catch (_) {}

export {
  pluginDir,
  configDir,
  defaultConfigPath,
  userConfigPath,
  configPath,
}
