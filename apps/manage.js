import plugin from '../../../lib/plugins/plugin.js'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { root } from '../utils/moduleStore.js'
import { updateInstalledModules, userFacingError } from '../utils/moduleManager.js'
import { quoteEnabled } from '../utils/replyHelper.js'
const exec = promisify(execFile)
let updating = false
/** 分支没设上游时 pull 会直接失败；按常见远端名挑一个兜底，优先三平台合一的 both。 */
async function defaultRemote() {
  try {
    const { stdout } = await exec('git', ['remote'], { cwd: root, windowsHide: true })
    const list = stdout.split(/\r?\n/).filter(Boolean)
    return ['both', 'origin', 'github', 'gitee', 'gitcode'].find(name => list.includes(name)) || list[0] || 'origin'
  } catch { return 'origin' }
}
export class manage extends plugin {
  constructor() {
    super({name:'[小火花]管理',event:'message',priority:-99,rule:[{
      reg:/^\s*#?(?:(?:体力插件|小火花(?:体力)?)(?:强制)?更新|(?:强制)?更新小火花)\s*$/, fnc:'updatePlugin',permission:'master',
    }]})
  }
  async updatePlugin(e) {
    if (!e.isMaster) return false
    if (updating) return e.reply('小火花更新正在进行中，请稍候。', quoteEnabled())
    updating = true
    const lines = []
    let coreChanged = false
    try {
      await e.reply('正在检查并更新小火花本体和已安装模块…', quoteEnabled())
      try {
        // 强制别名同样保留用户源码修改；本体暂时不能更新时仍独立检查模块。
        const dirty = await exec('git', ['status', '--porcelain', '--untracked-files=no'], { cwd: root, windowsHide: true, timeout: 15000 })
        if (dirty.stdout.trim()) {
          lines.push('本体：存在本地修改，已跳过；请备份并处理后再更新本体。')
        } else {
          const before = (await exec('git', ['rev-parse', 'HEAD'], { cwd: root, windowsHide: true, timeout: 15000 })).stdout.trim()
          let tracked = false
          try {
            tracked = !!(await exec('git', ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}'], { cwd: root, windowsHide: true, timeout: 15000 })).stdout.trim()
          } catch { /* 仅缺少上游时使用当前分支的远端兜底。 */ }
          if (tracked) {
            await exec('git', ['pull', '--ff-only'], { cwd: root, windowsHide: true, timeout: 120000 })
          } else {
            const branch = (await exec('git', ['symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd: root, windowsHide: true, timeout: 15000 })).stdout.trim()
            if (!branch || branch.startsWith('-')) throw new Error('当前本体不在可更新分支，请先检查 Git 分支。')
            const remote = await defaultRemote()
            await exec('git', ['fetch', remote, branch], { cwd: root, windowsHide: true, timeout: 120000 })
            await exec('git', ['merge', '--ff-only', 'FETCH_HEAD'], { cwd: root, windowsHide: true, timeout: 60000 })
          }
          const after = (await exec('git', ['rev-parse', 'HEAD'], { cwd: root, windowsHide: true, timeout: 15000 })).stdout.trim()
          coreChanged = before !== after
          lines.push(before === after ? '本体：已是最新版本。' : '本体：已更新，重启机器人后生效。')
        }
      } catch (error) {
        globalThis.logger?.error?.(`[xhh-TL][更新本体] ${error?.name || 'Error'}，code=${error?.code || ''}`)
        lines.push('本体：更新失败，请检查网络及本地 Git 状态后重试。')
      }
      // 即使本体没有提交变化，也要联网刷新模块目录；不能依据本体 pull 输出跳过。
      try {
        lines.push('模块：' + await updateInstalledModules())
      } catch (error) {
        globalThis.logger?.error?.(`[xhh-TL][更新模块] ${error?.name || 'Error'}`)
        const message = userFacingError(error)
        if (coreChanged && message?.includes('请先更新小火花核心')) {
          lines.push('模块：仍在使用旧版核心，模块尚未更新。请先重启机器人，再发送 #小火花更新，提示模块已准备后再次重启。')
        } else {
          lines.push('模块：' + (message || '更新失败，请稍后重试；若本体刚更新，请先重启机器人后再试。'))
        }
      }
      return await e.reply(lines.join('\n'), quoteEnabled())
    } finally {
      updating = false
    }
  }
}
