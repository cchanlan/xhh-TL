/** 自动过码地址、鉴权与升级迁移；保持纯函数，避免配置读取形成循环依赖。 */
export const PUBLIC_SOLVER = 'https://mys.zvmiy.top/solve'
export const LEGACY_PUBLIC_SOLVER = 'https://geetest.lyln114514.com/solve'

export function normalizeSolverAddress(value) {
  try {
    const url = new URL(String(value || '').trim())
    if (!['http:', 'https:'].includes(url.protocol)) return ''
    if (!url.pathname || url.pathname === '/') url.pathname = '/solve'
    url.hash = ''
    return url.href
  } catch { return '' }
}

export function isPublicSolverAddr(value) {
  try {
    const url = new URL(normalizeSolverAddress(value))
    if (url.username || url.password || url.search) return false
    const address = `${url.origin}${url.pathname.replace(/\/+$/, '')}`
    return [PUBLIC_SOLVER, LEGACY_PUBLIC_SOLVER].includes(address)
  } catch { return false }
}

/** 仅迁移空地址/旧默认；自建本地和自填服务保留，并防止继承公共 token。 */
export function migrateSolverConfig(user, defaults, { localDeployed = false } = {}) {
  const before = JSON.stringify(user)
  const current = String(user.auto_verify_addr ?? '').trim()
  const legacy = isPublicSolverAddr(current) && normalizeSolverAddress(current).startsWith(new URL(LEGACY_PUBLIC_SOLVER).origin + '/')
  if (localDeployed && (!current || legacy)) {
    // 已完整部署过本机服务时保留原选择，也不把新公共 token 补给旧服务。
    if (!Object.hasOwn(user, 'auto_verify_addr')) user.auto_verify_addr = ''
    if (!Object.hasOwn(user, 'auto_verify_token')) user.auto_verify_token = ''
  } else if (!current || legacy) {
    user.auto_verify_addr = defaults.auto_verify_addr || PUBLIC_SOLVER
    user.auto_verify_token = defaults.auto_verify_token || ''
    user.auto_verify_token_type = defaults.auto_verify_token_type || 'bearer'
    user.auto_verify_mode = defaults.auto_verify_mode || 'auto'
  } else if (isPublicSolverAddr(current)) {
    if (!String(user.auto_verify_token ?? '').trim()) user.auto_verify_token = defaults.auto_verify_token || ''
  } else if (!Object.hasOwn(user, 'auto_verify_token')) {
    user.auto_verify_token = ''
  }
  return before !== JSON.stringify(user)
}

export function solverSettings(settings = {}, address = settings.auto_verify_addr, overrides = {}) {
  const addr = normalizeSolverAddress(address)
  const same = addr && addr === normalizeSolverAddress(settings.auto_verify_addr)
  return {
    address: addr,
    token: String(overrides.token ?? (same ? settings.auto_verify_token : '') ?? '').trim(),
    tokenType: overrides.tokenType || (same ? settings.auto_verify_token_type : '') || 'bearer',
    mode: overrides.mode || (same ? settings.auto_verify_mode : '') || 'auto',
  }
}

/** token 仅发给选中的过码服务，官方米游社请求使用另一套 headers。 */
export function solverRequest(settings, payload, method = 'POST', address = settings.address) {
  const url = new URL(address)
  const headers = { Accept: 'application/json' }
  const body = payload ? { ...payload } : {}
  if (settings.token) {
    if (/[\r\n]/.test(settings.token)) throw new Error('过码 token 格式错误')
    switch (settings.tokenType) {
      case 'x-api-key': headers['X-API-Key'] = settings.token; break
      case 'x-token': headers['X-Token'] = settings.token; break
      case 'token': headers.token = settings.token; break
      case 'query': url.searchParams.set('token', settings.token); break
      case 'body':
        if (method === 'GET') headers.Authorization = `Bearer ${settings.token}`
        else body.token = settings.token
        break
      default: headers.Authorization = /^Bearer\s+/i.test(settings.token) ? settings.token : `Bearer ${settings.token}`
    }
  }
  const options = { method, headers, redirect: 'error' }
  if (method === 'GET') {
    for (const [key, value] of Object.entries(body)) if (value != null) url.searchParams.set(key, String(value))
  } else {
    headers['Content-Type'] = 'application/json'
    options.body = JSON.stringify(body)
  }
  return { url: url.href, options }
}

export function isGeetestSolver(settings) {
  if (settings.mode !== 'auto') return settings.mode === 'geetest'
  try {
    const url = new URL(settings.address)
    return url.hostname === new URL(PUBLIC_SOLVER).hostname || /\/geetest\/?$/.test(url.pathname)
  } catch { return false }
}
