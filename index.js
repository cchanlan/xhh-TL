import { staminaOriginal } from './apps/staminaOriginal.js'
import { bootModules, loadModuleApps, prepareLegacyMigration } from './utils/moduleManager.js'
import { isModuleEnabled, isModuleVisible } from './utils/modules.js'
import { help, qqbotHelp, qqbotButtonSections } from './apps/help.js'
import { manage } from './apps/manage.js'
import { setQQBotMenuProvider } from './utils/qqbotButtons.js'
import { CORE_VERSION } from './utils/moduleStore.js'

setQQBotMenuProvider(qqbotButtonSections)

// 管理页先加载也不会提交待重启事务；只有插件入口进入启动阶段。
// 旧版升级要下载几十个包（有用户几百兆），绝不能把机器人启动卡在这里：
// 迁移放后台跑，管理入口和已有模块先可用，准备好了用户在锅巴点重启即可。
prepareLegacyMigration().catch(error => globalThis.logger?.error?.('[xhh-TL][模块迁移] 后台准备失败', error))
const running = bootModules()
export const apps = { help, qqbotHelp, manage, staminaOriginal, ...await loadModuleApps(isModuleEnabled) }
const versions = ['gs_wiki', 'sr_wiki', 'nanoka', 'ww_redeem', 'auto_sign', 'bbs_coin'].map(id => {
  const version = running[id]?.version
  return `${id}=${version ? version + (isModuleVisible(id) ? ' 已加载' : ' 未启用或加载失败') : '未安装'}`
})
globalThis.logger?.info?.(`[xhh-TL][分发] 核心 ${CORE_VERSION}，${versions.join('，')}`)
