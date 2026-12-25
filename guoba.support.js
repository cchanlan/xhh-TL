import { normalizeSignTargets } from './utils/signPush.js'
import { isPublicSolverAddr, normalizeSolverAddress } from './utils/solverConfig.js'
import { getCatalog, getState, initializeState, moduleOverview, queueOperation, refreshCatalog, startOperation, previewOperation, userFacingError } from './utils/moduleManager.js'
import { isModuleEnabled, MODULES } from './utils/modules.js'
import fs from 'node:fs'
import path from 'path'
import { fileURLToPath } from 'url'
import {
  readUserConfig,
  writeUserConfig,
  mergeMissingDefaults,
  readPluginConfig,
} from './utils/pluginConfig.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

// 两版锅巴 GButtons 的 confirm 形状不同：原版需要 Modal 配置对象，Next 使用字符串。
// 按实际插件目录能力探测；缺少 Next 扩展服务时保守使用原版协议。
function confirmation(content) {
  const plugins=path.dirname(__dirname)
  let next=false
  try {next=fs.readdirSync(plugins).some(name=>/guoba/i.test(name)&&fs.existsSync(path.join(plugins,name,'server/service/both/CustomPageService.js')))} catch {}
  return next?content:{title:'请确认',content}
}

// 加载时补全新默认键到用户 config.yaml（不覆盖已有）
try { mergeMissingDefaults() } catch (_) {}

async function clearWikiFiles(game, { Result }) {
  const sr = game === 'sr'
  const title = sr ? '星铁图鉴' : '原神图鉴'
  const dir = sr ? 'xttj' : 'ystj'
  try {
    if (!fs.existsSync(path.join(__dirname, `utils/${game}WikiCache.js`))) {
      return Result.error(`请先安装或更新${title}模块并重启机器人。`)
    }
    const { clearWikiCache } = sr ? await import('./utils/srWikiCache.js') : await import('./utils/gsWikiCache.js')
    const result = await clearWikiCache()
    if (result.busy) return Result.error(`${title}正在查询或清理中，请稍后再试。`)
    if (result.failed) return Result.error(`已清理 ${result.removed} 个文件，还有 ${result.failed} 个文件无法删除，请检查文件占用和权限。`)
    return Result.ok({}, result.removed
      ? `已清理 ${result.removed} 个${title}缓存文件，释放 ${(result.bytes / 1048576).toFixed(2)} MB。`
      : `暂无需要清理的${title}缓存。`)
  } catch (error) {
    globalThis.logger?.error?.(`[小火花${title}] 清理失败`, error)
    return Result.error(`清理失败，请检查 temp/${dir} 目录和文件权限。`)
  }
}

function signPushSchema(task, title) {
  const field = task + '_push_targets'
  let subscriptions = []
  try {
    const data = JSON.parse(fs.readFileSync(path.join(__dirname,'data',task+'.json'),'utf8'))
    subscriptions = Object.keys(data.all || {})
  } catch { /* 未开启计划时也允许先填写机器人号。 */ }
  const saved = readPluginConfig()[field]
  const ids = new Set([...subscriptions, ...(Array.isArray(saved) ? saved.map(row => row?.bot).filter(Boolean).map(String) : [])])
  const bot = { field:'bot', label:'发送机器人', component: ids.size ? 'Select' : 'Input',
    componentProps:ids.size ? {showSearch:true,options:[...ids].map(value=>({value,label:value})),placeholder:'选择开启计划的机器人'} : {placeholder:'输入机器人账号'},
    bottomHelpMessage:'请使用开启该计划的机器人。每台机器人只需添加一行。' }
  if (subscriptions.length === 1) bot.defaultValue = subscriptions[0]
  return {
    field, label:title + '推送白名单', component:'GSubForm', block:false, defaultValue:[],
    bottomHelpMessage:'留空时发到开启计划的群。添加后只推送到所选群和好友，未列出的机器人仍签到但不推送。手动签到不受影响。',
    componentProps:{ multiple:true, style:{contain:'inline-size',maxWidth:'100%'}, modalProps:{title:title+'推送对象'}, columnWidth:{ bot:200, groups:340, friends:300, __action__:100 }, schemas:[bot,
      {field:'groups',label:'接收群',component:'GSelectGroup',defaultValue:[],componentProps:{placeholder:'搜索群名或输入群号，按回车添加'}},
      {field:'friends',label:'接收好友',component:'GSelectFriend',defaultValue:[],componentProps:{placeholder:'搜索昵称或输入好友号，按回车添加'},
        bottomHelpMessage:'群和好友至少选一项。官方机器人请使用该机器人的完整会话标识。'},
    ]},
  }
}

export function supportGuoba() {
  return {
    pluginInfo: {
      name: 'xhh-TL',
      title: '小火花模块中心',
      author: '@cchanlan',
      authorLink: 'https://github.com/cchanlan',
      link: 'https://github.com/cchanlan/xhh-TL',
      isV3: true,
      isV2: false,
      description: '按需安装、更新与卸载功能模块',
      // 锅巴的插件卡片与侧边栏图标都读这里；不配的话会回退成默认图标
      iconPath: path.join(__dirname, 'resources', 'icon.png')
    },
    configInfo: {
      // 使用锅巴原生分组，共用表单模型，切换页签不会丢失未保存的值。
      // 以使用场景分为六组；Next 导航自动换行，旧版锅巴沿用原生分组。
      // 这里只在 Linux / JiuLi 上实测，Yunzai 生态沿用同一 schema 协议。
      schemas: [
        { component: 'SOFT_GROUP_BEGIN', ifShow: false, label: '体力查询' },
        {
          field: 'Tl',
          label: '启用体力查询',
          bottomHelpMessage: '是否启用体力查询功能',
          component: 'Switch'
        },
        {
          field: 'tl_card_style',
          label: '体力卡片样式',
          bottomHelpMessage:
            '经典=多合一卡片；立绘卡=七成宽角色立绘；桌面小组件=顶部立绘竖卡。后两种随立绘自动搭配渐变色，小组件自动裁边铺满',
          component: 'Select',
          componentProps: {
            options: [
              { label: '经典（默认）', value: 'classic' },
              { label: '立绘卡', value: 'portrait' },
              { label: '桌面小组件', value: 'widget' }
            ]
          }
        },
        {
          field: 'tl_portrait_folder',
          label: '立绘卡角色图目录',
          bottomHelpMessage:
            '原神/星铁立绘来源。默认 miao-plugin 角色面板图，按游戏自动过滤。结构：子文件夹=角色名，内含图片随机抽取。也可填自己的图库或绝对路径',
          component: 'Input',
          componentProps: {
            placeholder: 'plugins/miao-plugin/resources/profile/normal-character'
          }
        },
        {
          field: 'tl_zzz_portrait_folder',
          label: '绝区零立绘目录',
          bottomHelpMessage:
            '绝区零立绘卡角色图来源。默认插件内置 resources/zzzrole（平铺 IconRole 图片）。支持目录随机抽图，也可填绝对路径',
          component: 'Input',
          componentProps: {
            placeholder: 'plugins/xhh-TL/resources/zzzrole'
          }
        },
        {
          field: 'tl_ww_portrait_folder',
          label: '鸣潮立绘目录',
          bottomHelpMessage:
            '鸣潮立绘卡角色图来源。默认插件内置 resources/ww_role_pile（子文件夹=角色ID，内含立绘随机抽取）。也可填自己的图库或绝对路径',
          component: 'Input',
          componentProps: {
            placeholder: 'plugins/xhh-TL/resources/ww_role_pile'
          }
        },
        {
          // 原「小组件卡·限时活动」开关已合并到这里：填 0 = 不显示该区块。
          // 锅巴不支持按另一个字段条件显示，两个开关挨着只会让人分不清谁管谁。
          // 旧键 tl_widget_activity 仍兼容读取（填 false 等同填 0）
          field: 'tl_widget_activity_limit',
          label: '小组件卡·活动条数',
          bottomHelpMessage:
            '仅桌面小组件卡生效。卡片底部展示当前限时活动（活动名 + 进度 + 倒计时），这里填最多显示几条；填 0 则不显示该区块。星铁/绝区零取自体力 widget 接口自带字段，零额外请求；原神 widget 不返回活动，需完整 CK 额外拉取 act_calendar，失败静默隐藏。默认 4',
          component: 'InputNumber',
          componentProps: {
            min: 0,
            max: 10,
            placeholder: '默认 4，填 0 不显示'
          }
        },
        {
          field: 'tl_priority',
          label: '体力查询优先级',
          bottomHelpMessage: '插件优先级，数字越小越优先',
          component: 'InputNumber',
          componentProps: {
            min: -9999,
            max: 9999,
            placeholder: '默认 -999'
          }
        },
        {
          field: 'show_all_bindings',
          label: '多账号模式',
          bottomHelpMessage: '同一 QQ 绑定的多个 UID 渲染进同一张图，多游戏合并转发',
          component: 'Switch'
        },
        {
          field: 'tl_render_mode',
          label: '体力渲染模式',
          bottomHelpMessage: '合并：同游戏多UID出成一张图；独立：按配置分组渲染。经典/立绘/桌面小组件三种卡片均生效（立绘与小组件由模板并排直接出图）',
          component: 'Select',
          componentProps: {
            options: [
              { label: '合并（默认）', value: 'merge' },
              { label: '独立', value: 'single' }
            ]
          }
        },
        {
          field: 'tl_merge_uids_per_image',
          label: '合并模式每图UID数',
          bottomHelpMessage: '合并模式下，一个游戏每张图最多渲染几个UID（默认全部）。立绘/桌面小组件卡按此数量并排出图',
          component: 'InputNumber',
          componentProps: {
            min: 1,
            max: 10,
            placeholder: '默认全部'
          }
        },
        {
          field: 'tl_uids_per_image',
          label: '独立模式每图UID数',
          bottomHelpMessage: '独立模式下，一个游戏每张图渲染几个UID（默认2）。立绘/桌面小组件卡按此数量并排出图',
          component: 'InputNumber',
          componentProps: {
            min: 1,
            max: 10,
            placeholder: '默认 2'
          }
        },
        {
          field: 'tl_cards_per_msg',
          label: '每条消息卡片数',
          bottomHelpMessage: '独立模式下，一条消息发几张卡片，超过则合并转发（默认3）',
          component: 'InputNumber',
          componentProps: {
            min: 1,
            max: 20,
            placeholder: '默认 3'
          }
        },
        { component: 'Divider' },
        {
          field: 'waves_tl_enable',
          label: '启用鸣潮体力',
          bottomHelpMessage:
            '鸣潮体力由本插件自己请求库街区并出图（与三游戏同款模板），只从 gsuid_core 的鸣潮插件数据库里只读借用该 QQ 的登录凭证，不写库、不影响 core。开了之后用户还要自己发 #开启鸣潮体力（默认关），#体力 总览才会附带鸣潮；单独 #鸣潮体力 只看本开关。前提：该 QQ 已在鸣潮插件那边登录过',
          component: 'Switch'
        },
        {
          field: 'waves_tl_gsuid_db',
            block: false,
          label: 'gsuid_core 数据库路径',
          bottomHelpMessage:
            'core 的 GsData.db 文件路径（只读打开，取鸣潮绑定与凭证）。Windows 推荐填写 D:/QingShuiBot/gsuid_core/data/GsData.db（反斜杠也会自动归一化）；留空自动探测 Linux 默认路径。多个路径用换行、逗号或分号分隔，按顺序尝试存在的路径；Docker/WSL 请填写 Yunzai 进程可见的路径。',
          component: 'InputTextArea',
          componentProps: {
            rows: 2,
            placeholder: '/root/gsuid_core/data/GsData.db',
          },
        },
        {
          field: 'waves_redeem_enable',
          label: '启用鸣潮兑换码',
          bottomHelpMessage: '需单独安装「鸣潮兑换码」模块，并通过早柚 XutheringWavesUID（xwuid）发送 xw登录 登录本人鸣潮官服账号。只发 ww使用兑换码 自动兑换 w兑换码 同源当前码；也可手动带码，同次登录间隔5秒；首次短信验证支持五分钟内私聊 ww验证123456 续接。',
          component: 'Switch'
        },
        {
          field: 'waves_redeem_gsuid_db',
          block: false,
          label: '鸣潮兑换码数据库路径',
          bottomHelpMessage: '只读访问早柚 xwuid 的 GsData.db，按发指令者当前绑定UID读取Token。留空直接复用上方「gsuid_core 数据库路径」（waves_tl_gsuid_db）；两项都空才自动探测；跨主机需提供机器人能直接读取的共享/挂载路径。',
          component: 'InputTextArea',
          componentProps: { rows: 2, placeholder: '/root/gsuid_core/data/GsData.db' }
        },
        {
          field: 'waves_tl_timeout',
          label: '库街区超时（秒）',
          bottomHelpMessage: '请求库街区接口的等待上限，超时该 UID 不出图。默认 15 秒',
          component: 'InputNumber',
          componentProps: {
            min: 5,
            max: 120,
            placeholder: '15'
          }
        },
        { component: 'Divider' },
        {
          field: 'resin_push_enable',
          label: '启用体力阈值推送',
          bottomHelpMessage:
            '用户在群里各自设定阈值：原神看原粹树脂、星铁看开拓力、绝区零看电量、鸣潮看结晶波片，达到即在该群@用户并发体力图。达到后只提醒一次，回落到阈值以下自动重新监控。指令：#原神体力推送 130 / #星铁体力推送 200 / #开启鸣潮体力推送 200 / #原神体力推送关闭 / #体力推送列表（鸣潮另需在本页打开「启用鸣潮体力」）',
          component: 'Switch'
        },
        {
          field: 'resin_push_cron',
          label: '检查频率 cron',
          bottomHelpMessage:
            '标准 5 段 cron（分 时 日 月 周）。默认每 10 分钟检查一次：*/10 * * * *。不建议太频繁以免触发米游社风控',
          component: 'Input',
          componentProps: {
            placeholder: '*/10 * * * *'
          }
        },
        { component: 'Divider' },
        {
          field: 'expedition_push_enable',
          label: '启用原神派遣到期提醒',
          bottomHelpMessage: '需先在模块中心安装同名模块。用户发送 #派遣提醒（可附 UID）订阅，派遣完成后在当前群 @用户或当前私聊提醒；每轮只提醒一次。#关闭派遣提醒 取消，#派遣提醒列表 查看。',
          component: 'Switch'
        },
        {
          field: 'expedition_push_poll_minutes',
          label: '派遣状态同步间隔（分钟）',
          bottomHelpMessage: '未到期时默认每 10 分钟同步接口，以发现新派遣；已知完成时间到点后每分钟检查，确认完成才提醒。接口失败不按倒计时猜完成。范围 3～60 分钟。',
          component: 'InputNumber',
          componentProps: { min: 3, max: 60, placeholder: '10' }
        },
        { component: 'Divider' },
        {
          field: 'resin_timer_enable',
          label: '启用质变仪 / 洞天宝钱到期提醒',
          bottomHelpMessage:
            '向已开启体力推送的人，在「参量质变仪可再次使用」「洞天宝钱已满」时于其订阅群 @ 提醒一次（配一张提醒卡）。数据来自用户查询体力时的快照，需至少查询过一次；到点时刻会落盘，重启后自动恢复定时',
          component: 'Switch'
        },
        { component: 'SOFT_GROUP_BEGIN', ifShow: false, label: '原神设置' },
        {
          field: 'role_combat_bg_folder',
          label: '原神查询共用背景',
          bottomHelpMessage:
            '#幻想角色、#小剧诗、#全部深渊、#深渊配队、#危战配队、#角色持有率 的背景来源。可填单张图片、角色面板目录或多层分类目录。填写 plugins/xhh-TL/resources/bg 可随机使用内置50张观景点风景。支持 Win/Linux 相对或绝对路径；留空使用 bg1.png',
          component: 'Input',
          componentProps: {
            placeholder: 'plugins/xhh-TL/resources/bg/bg1.png'
          }
        },
        { component: 'Divider' },
        {
          field: 'gs_all_abyss',
          label: '启用原神全部深渊',
          bottomHelpMessage: '是否启用 #全部深渊（深境螺旋 + 幽境危战 + 小剧诗关键关）',
          component: 'Switch'
        },
        {
          field: 'gs_all_abyss_theme',
          label: '全部深渊主题',
          bottomHelpMessage: '原神图鉴配色，可选暖色浅底或深色背景',
          component: 'Select',
          componentProps: {
            options: [
              { label: '浅色', value: 'light' },
              { label: '深色', value: 'dark' }
            ]
          }
        },
        {
          field: 'gs_all_abyss_priority',
          label: '全部深渊优先级',
          bottomHelpMessage:
            '插件优先级，数字越小越优先。留空默认 -99：压在 genshin / xiaoyao-cvs 等同样接管「全部深渊」的插件之前，避免指令被抢',
          component: 'InputNumber',
          componentProps: {
            min: -9999,
            max: 9999,
            placeholder: '默认 -99'
          }
        },
        { component: 'Divider' },
        {
          field: 'abyss_team',
          label: '启用深渊配队',
          bottomHelpMessage:
            '是否启用 #深渊配队 / #深渊组队 / #深渊配对。数据来自提瓦特小助手，绑定 CK 后按本人练度排序并灰显未持有角色',
          component: 'Switch'
        },
        {
          field: 'abyss_team_theme',
          label: '深渊配队主题',
          bottomHelpMessage: '原神图鉴配色，可选暖色浅底或深色背景。留空则跟随「全部深渊主题」',
          component: 'Select',
          componentProps: {
            options: [
              { label: '跟随全部深渊', value: '' },
              { label: '浅色', value: 'light' },
              { label: '深色', value: 'dark' }
            ]
          }
        },
        {
          field: 'abyss_team_priority',
          label: '深渊配队优先级',
          bottomHelpMessage: '插件优先级，数字越小越优先。默认 -98',
          component: 'InputNumber',
          componentProps: {
            min: -9999,
            max: 9999,
            placeholder: '默认 -98'
          }
        },
        { component: 'Divider' },
        {
          field: 'hard_team',
          label: '启用危战配队',
          bottomHelpMessage:
            '是否启用 #危战配队 / #危战组队 / #危战配对。数据来自提瓦特小助手幽境危战统计，绑定 CK 后按本人练度排序并灰显未持有角色',
          component: 'Switch'
        },
        {
          field: 'hard_team_theme',
          label: '危战配队主题',
          bottomHelpMessage: '原神图鉴配色，可选暖色浅底或深色背景。留空则跟随「全部深渊主题」',
          component: 'Select',
          componentProps: {
            options: [
              { label: '跟随全部深渊', value: '' },
              { label: '浅色', value: 'light' },
              { label: '深色', value: 'dark' }
            ]
          }
        },
        {
          field: 'hard_team_priority',
          label: '危战配队优先级',
          bottomHelpMessage: '插件优先级，数字越小越优先。默认 -98',
          component: 'InputNumber',
          componentProps: {
            min: -9999,
            max: 9999,
            placeholder: '默认 -98'
          }
        },
        { component: 'Divider' },
        {
          field: 'gs_wiki_enable',
          label: '启用原神图鉴',
          bottomHelpMessage: '发送 #苍耀、#火神专武、#绝缘套 或 #原神图鉴 名称 查询',
          component: 'Switch'
        },
        {
          field: 'gs_wiki_priority',
          label: '原神图鉴优先级',
          bottomHelpMessage: '数字越小越优先；默认60，排在喵喵角色资料（50）之后。调整后重启机器人',
          component: 'InputNumber',
          componentProps: { min: -10000, max: 10000, precision: 0 }
        },
        {
          field: 'hold_rate',
          label: '启用角色持有率',
          bottomHelpMessage:
            '是否启用 #角色持有率 / #持有率。数据来自提瓦特小助手，为参与深渊统计玩家的角色持有比例。绑定 CK 后高亮你已持有的角色',
          component: 'Switch'
        },
        {
          field: 'hold_rate_theme',
          label: '角色持有率主题',
          bottomHelpMessage: '原神图鉴配色，可选暖色浅底或深色背景。留空则跟随「全部深渊主题」',
          component: 'Select',
          componentProps: {
            options: [
              { label: '跟随全部深渊', value: '' },
              { label: '浅色', value: 'light' },
              { label: '深色', value: 'dark' }
            ]
          }
        },
        {
          field: 'hold_rate_priority',
          label: '角色持有率优先级',
          bottomHelpMessage: '插件优先级，数字越小越优先。默认 -98',
          component: 'InputNumber',
          componentProps: {
            min: -9999,
            max: 9999,
            placeholder: '默认 -98'
          }
        },
        { component: 'Divider' },
        {
          field: 'role_combat',
          label: '启用幻想真境剧诗 / 小剧诗',
          bottomHelpMessage: '是否启用 #幻想角色、#幻想剧诗、#小剧诗 等原神幻想真境剧诗相关查询。关掉后这些指令不再响应，帮助图里对应条目一并隐藏',
          component: 'Switch'
        },
        {
          field: 'role_combat_theme',
          label: '幻想角色 / 小剧诗主题',
          bottomHelpMessage: '#幻想角色、#小剧诗 共用。可选浅色、深色半透明主题；留空跟随「全部深渊主题」',
          component: 'Select',
          componentProps: {
            options: [
              { label: '跟随全部深渊', value: '' },
              { label: '浅色', value: 'light' },
              { label: '深色', value: 'dark' }
            ]
          }
        },
        { component: 'Divider' },
        {
          field: 'team_damage',
          label: '启用队伍伤害',
          bottomHelpMessage:
            '是否启用 #队伍伤害。用提瓦特小助手算队伍 DPS，面板取 miao-plugin 的角色面板缓存（需先 #更新面板）。支持自定义手法（队伍后接 钟离e,班尼特q,a1…）与换装模拟（角色名后接 换护摩之杖 / 换4千岩 / 换六命 / 换精5 / 换天赋101313）',
          component: 'Switch'
        },
        {
          field: 'team_damage_priority',
          label: '队伍伤害优先级',
          bottomHelpMessage:
            '插件优先级，数字越小越优先。默认 -98：同时装了 FanSky_Qs（它的同名指令优先级 3141）时由本插件出图',
          component: 'InputNumber',
          componentProps: {
            min: -9999,
            max: 9999,
            placeholder: '默认 -98'
          }
        },
        {
          field: 'team_damage_timeout',
          label: '队伍伤害接口超时(秒)',
          bottomHelpMessage: '手法写长、队伍复杂时小助手算得慢，别调太小。默认 20 秒',
          component: 'InputNumber',
          componentProps: {
            min: 5,
            max: 120,
            placeholder: '默认 20'
          }
        },
        { component: 'SOFT_GROUP_BEGIN', ifShow: false, label: '星铁设置' },
        {
          field: 'sr_wiki_enable',
          label: '启用星铁图鉴',
          bottomHelpMessage: '发送 *于夜色中、*黄泉专武、*量子套 或 #星铁图鉴 名称 查询',
          component: 'Switch'
        },
        {
          field: 'sr_wiki_priority',
          label: '星铁图鉴优先级',
          bottomHelpMessage: '数字越小越优先；默认60，排在喵喵角色资料（50）之后。调整后重启机器人',
          component: 'InputNumber',
          componentProps: { min: -10000, max: 10000, precision: 0 }
        },
        {
          field: 'all_abyss',
          label: '启用星铁全部深渊查询',
          bottomHelpMessage: '是否启用星铁全部深渊四模式查询（混沌回忆、末日幻影、虚构叙事、异相仲裁）。关掉后 *全部深渊 / *深渊总览 / #星铁全部深渊 不再响应，帮助图里该板块一并隐藏',
          component: 'Switch'
        },
        {
          field: 'sr_abyss_modes',
          label: '启用星铁单模式战绩',
          bottomHelpMessage: '是否启用 *混沌 / *虚构 / *末日 / 异相 单模式战绩；与 *全部深渊 分开控制。采用星铁图鉴风排版，混沌/虚构/末日的星启模式单独角标。关掉后这四个指令不再响应，帮助图里对应条目一并隐藏',
          component: 'Switch'
        },
        {
          field: 'all_abyss_render_mode',
          label: '深渊渲染模式',
          bottomHelpMessage: '桌面端渲染(1200px宽)或手机端渲染(480px宽)',
          component: 'Select',
          componentProps: {
            options: [
              { label: '桌面端', value: 'desktop' },
              { label: '手机端', value: 'mobile' }
            ]
          }
        },
        {
          field: 'abyss_priority',
          label: '深渊 / 版本配置优先级',
          bottomHelpMessage:
            '插件优先级，数字越小越优先。留空默认 -98：压在其它接管同名深渊指令的插件之前。版本配置在此基础上 +1',
          component: 'InputNumber',
          componentProps: {
            min: -9999,
            max: 9999,
            placeholder: '默认 -98'
          }
        },
        { component: 'Divider' },
        {
          field: 'sr_gacha_enable',
          label: '启用星铁抽卡记录',
          bottomHelpMessage:
            '启用抽卡查询、更新、强制重建、小助手文件导入和星穹工坊云端导入。关闭后隐藏帮助板块，抽卡链接交给其它插件处理',
          component: 'Switch'
        },
        { component: 'SOFT_GROUP_BEGIN', ifShow: false, label: '角色攻略' },
        { field: 'strategy_enable', label: '启用角色攻略', component: 'Switch',
          bottomHelpMessage: '原神与星铁角色攻略，发送现有作者的原攻略图；不用安装喵喵，保留作者和原帖链接。' },
        { field: 'strategy_priority', label: '攻略指令优先级', component: 'InputNumber',
          bottomHelpMessage: '数字越小越优先，默认 -110；发送 #胡桃攻略、*流萤攻略 查询。', componentProps: { min: -9999, max: 9999 } },
        { field: 'strategy_gs_authors', label: '原神攻略来源', component: 'Input',
          bottomHelpMessage: '留空全部；填写当前来源名称或序号，多个用逗号分隔。群内 #原神攻略来源 查看名单；主人也可 #设置原神攻略来源 1,2。' },
        { field: 'strategy_update_pages', label: '攻略作者检查页数', component: 'InputNumber', componentProps: { min: 1, max: 5 },
          bottomHelpMessage: '主人发送 #攻略更新 时自动拉取资源仓并检查现有作者的公开新帖。每作者每页20条，默认3页；不需要CK，不定时扫描，无法确认的图片和失败来源保留旧数据。' },
        { field: 'strategy_sr_authors', label: '星铁攻略来源', component: 'Input',
          bottomHelpMessage: '留空全部；填写当前来源名称或序号，多个用逗号分隔。#星铁攻略来源 查看名单；主人也可 #设置星铁攻略来源 全部。' },
        { component: 'SOFT_GROUP_BEGIN', ifShow: false, label: '签到与兑换' },
        {
          field: 'auto_sign_enable',
          label: '启用米游社签到',
          bottomHelpMessage: '支持原神、星铁、绝区零、星布谷地、崩坏3。崩坏3会按区服读取全部角色，无需单独绑定 UID。群内发送 #全部游戏签到：群友签到本人全部角色，主人签到 bot 全部 CK 角色；主人 #开启全部游戏签到 / #关闭全部游戏签到 管理全量计划。个人仍可发送 #原神签到 等手动指令，旧个人自动订阅已取消。',
          component: 'Switch'
        },
        {
          field: 'auto_sign_cron',
          label: '全部账号自动签到 cron',
          bottomHelpMessage: '主人 #开启全部游戏签到 后生效。默认每天 02:00：0 2 * * *，按机器人服务器时区执行。',
          component: 'Input',
          componentProps: { placeholder: '0 2 * * *' }
        },
        signPushSchema('auto_sign', '游戏签到'),
        {
          field: 'auto_sign_theme',
          label: '自动签到汇总图主题',
          bottomHelpMessage:
            '每日签到完成后的汇总图配色。采用主帮助同款卡片，浅色为白底，深色为深紫底。留空则跟随「角色持有率主题 / 全部深渊主题」',
          component: 'Select',
          componentProps: {
            options: [
              { label: '跟随全部深渊', value: '' },
              { label: '浅色', value: 'light' },
              { label: '深色', value: 'dark' }
            ]
          }
        },
        { component: 'Divider' },
        {
          field: 'redeem_enable',
          label: '启用三游戏兑换码',
          bottomHelpMessage: '#使用兑换码 / *使用兑换码 / %使用兑换码。自动兑换需用户发送对应前缀的自动兑换码开启，每10分钟检查；可加关闭或状态。',
          component: 'Switch'
        },
        { component: 'Divider' },
        {
          field: 'bbs_coin_enable',
          label: '启用米游币任务',
          bottomHelpMessage:
            '与本页的「自动签到」是两回事：签到领原石走游戏 UID+cookie_token；米游币是社区任务（版块签到即拿满）赚币，走米游社账号+stoken。主人 #开启全部米游币签到 / #关闭全部米游币签到 统一管理 bot 有 CK 的账号，旧个人订阅已移除。#米游币签到 群友只签本人账号、机器人主人签 bot 全部账号，#米游币余额 查本人余额，#自动米游币列表 查全量计划。没有 CK 的账号跳过，CK 失效先尝试刷新，确认仍失效后清除；网络、风控及社区权限不足保留凭据。已有 CK 但缺少社区 stoken 时提示本人扫码登录',
          component: 'Switch'
        },
        {
          field: 'bbs_coin_cron',
          label: '米游币任务 cron',
          bottomHelpMessage:
            '标准 5 段 cron（分 时 日 月 周）。默认每天 02:00：0 2 * * *，按服务器时区执行；与游戏签到共用队列依次处理。',
          component: 'Input',
          componentProps: {
            placeholder: '0 2 * * *'
          }
        },
        signPushSchema('bbs_coin', '米游币'),
        {
          field: 'bbs_coin_games',
          label: '签到版块',
          bottomHelpMessage:
            '默认 gs（原神），只签到并展示这一个版块。如需更换可单填 sr（星铁）或 zzz（绝区零）；多项配置只取第一个有效版块，留空或填错仍用原神',
          component: 'Input',
          componentProps: {
            placeholder: 'gs'
          }
        },
        {
          field: 'bbs_coin_theme',
          label: '米游币汇总图主题',
          bottomHelpMessage:
            '每日任务完成后的汇总图配色。采用主帮助同款卡片，浅色为白底，深色为深紫底。留空则跟随「自动签到主题 / 全部深渊主题」',
          component: 'Select',
          componentProps: {
            options: [
              { label: '跟随自动签到', value: '' },
              { label: '浅色', value: 'light' },
              { label: '深色', value: 'dark' }
            ]
          }
        },
        {
          field: 'bbs_coin_gsuid_db',
            block: false,
          label: 'gsuid 数据库路径',
          bottomHelpMessage:
            '米游币任务需要 stoken。若你同时在跑 gsuid_core（早柚core），它#扫码登录的 stoken 存在 GsData.db 里，且带该账号注册过的真实 device_id/fp，比插件现派生的更不容易被风控，因此优先读取。留空自动探测 /opt/gsuid_core/data/GsData.db 与 /root/gsuid_core/data/GsData.db；Windows 需手填如 D:/QingShuiBot/gsuid_core/data/GsData.db（反斜杠会自动归一化）；多个路径用换行分隔。只读打开，不写入、不锁库，不影响 gsuid 运行',
          component: 'InputTextArea',
          componentProps: {
            rows: 2,
            placeholder: '/opt/gsuid_core/data/GsData.db',
          },
        },
        { component: 'SOFT_GROUP_BEGIN', ifShow: false, label: '过码设置' },
        {
          field: 'captcha_notice_enable',
          label: '启用撞码自动处理',
          bottomHelpMessage:
            '接管 genshin、miao-plugin 等通过公共处理器发起的米游社查询：遇到验证码后自动验证并重试当前请求，成功后继续本条指令；仍失败时提示稍后再试。签到和体力模块自身的验证重试不受此开关控制',
          component: 'Switch'
        },
        {
          field: 'auto_verify_addr',
          label: '过码服务地址',
          bottomHelpMessage:
            '签到、体力和公共撞码处理共用此地址。默认 https://mys.zvmiy.top/solve，自动携带默认 token，只发送验证码参数。填网站根地址会自动补 /solve。升级时空地址和旧默认自动切换，本地部署与自填服务保留。#过码部署 可切到本机服务；Cookie 全流程服务会收到账号 Cookie',
          component: 'Input',
          componentProps: {
            placeholder: 'https://mys.zvmiy.top/solve'
          }
        },
        {
          field: 'auto_verify_token', label: '过码服务 token', component: 'Input',
          componentProps: { type: 'password', autocomplete: 'new-password', placeholder: '无需鉴权的服务留空' },
          bottomHelpMessage: '默认服务自动配置。换用其他服务时填写该服务的 token；无需鉴权则清空。只发给当前过码服务，不写入日志'
        },
        {
          field: 'auto_verify_token_type', label: 'token 传递方式', component: 'Select',
          componentProps: { options: [
            { label: 'Authorization: Bearer（默认）', value: 'bearer' },
            { label: 'X-API-Key 请求头', value: 'x-api-key' },
            { label: 'X-Token 请求头', value: 'x-token' },
            { label: 'token 请求头', value: 'token' },
            { label: 'URL 的 token 参数', value: 'query' },
            { label: 'JSON 的 token 字段', value: 'body' },
          ] },
          bottomHelpMessage: '按服务提供方说明选择，默认服务使用 Authorization: Bearer'
        },
        {
          field: 'auto_verify_mode', label: '过码接口类型', component: 'Select',
          componentProps: { options: [
            { label: '自动识别（默认）', value: 'auto' },
            { label: 'Cookie 全流程服务', value: 'cookie' },
            { label: '极验参数解码服务', value: 'geetest' },
          ] },
          bottomHelpMessage: '自动识别默认服务和 /geetest 地址，其他地址沿用 Cookie 全流程。其他仅接收 gt/challenge 或 captcha_id 的服务请选择极验参数解码'
        },
        { component: 'Divider' },
        {
          field: 'solver_deploy_enable',
          label: '启用过码服务部署',
          bottomHelpMessage:
            '是否允许在群里发 #过码部署 / #过码服务状态。关掉后这两条指令不再响应（已装好的过码服务不受影响，撞码时照常自动处理）；过码服务地址在「撞码自动处理」页设置',
          component: 'Switch'
        },
        { component: 'SOFT_GROUP_BEGIN', ifShow: false, label: '米游币商城' },
        { field: 'coin_shop_enable', label: '启用米游币商城', component: 'Switch', bottomHelpMessage: '需安装同名模块。发送 #米游币商城 获取专属链接。优先私发给本人，私信发送失败时在原群回复，由本人确认登录。关闭后网页不可用，预约暂停。' },
        { field: 'coin_shop_public_url', label: '商城访问地址', component: 'Input', bottomHelpMessage: '复用现有网页端口，JiuLi使用2536。留空沿用宿主Bot.url；Elia没有Bot.url，须先开启其config/config/web.yaml并在这里填可访问地址（如 http://127.0.0.1:2536）。反向代理时填写可访问的HTTP/HTTPS地址，商城路径自动为 /xhh-shop/。' },
        { field: 'coin_shop_max_plans', label: '每人预约上限', component: 'InputNumber', componentProps: { min: 1, max: 50 }, bottomHelpMessage: '待执行预约数量，默认20。历史记录持续保留。' },
        { field: 'coin_shop_attempts', label: '到点尝试次数', component: 'InputNumber', componentProps: { min: 1, max: 10 }, bottomHelpMessage: '默认10次，成功即停。仅官方明确尚未开放或服务繁忙时重试；验证码、限流或提交结果不明立即停止。' },
        { field: 'coin_shop_retry_ms', label: '尝试间隔（毫秒）', component: 'InputNumber', componentProps: { min: 0, max: 5000, step: 100 }, bottomHelpMessage: '默认0，收到可重试回复后立即继续；整点直接提交，开放后最多20秒。同一米游社账号串行执行。' },
        { component: 'SOFT_GROUP_BEGIN', ifShow: false, label: '其他设置' },
        {
          field: 'reply_quote',
          label: '回复时引用消息',
          bottomHelpMessage: '关掉后所有出图和提示都不再引用你的那条消息，直接单独发出来',
          component: 'Switch'
        },
        {
          field: 'img_type',
          label: '输出图片类型',
          helpMessage: '插件所有出图指令（体力卡 / 立绘卡 / 桌面小组件 / 全部深渊 / 抽卡记录 / 帮助面板…）统一用这个格式',
          bottomHelpMessage:
            '改完下次出图就生效，不用重启。' +
            'JPEG 体积小、全平台通用（推荐）；PNG 无损但体积最大；' +
            '⚠️ 选 WebP 之前先看你的适配器：微信（ComWeChat）的图片接口不认 webp，' +
            '会把图降级成「文件」发出去 —— 群友收到的是 xxx.webp 文件卡片而不是图。' +
            'QQ / OneBot 等平台用 webp 能省三成左右体积。' +
            '另外 JPEG 装不下透明通道，质变仪 / 洞天宝钱到期提醒卡的圆角会自动改成直角（不然四角是黑的）。',
          component: 'Select',
          componentProps: {
            options: [
              { label: 'JPEG（推荐，全平台通用）', value: 'jpeg' },
              { label: 'PNG（无损，体积最大）', value: 'png' },
              { label: 'WebP（体积小，微信下会变成文件）', value: 'webp' }
            ]
          }
        },
        {
          field: 'render_scale',
          label: '渲染倍率',
          bottomHelpMessage: '全局清晰度微调。1.0=模板推荐；想更清晰可调到 1.2~1.5（图更大）',
          component: 'InputNumber',
          componentProps: {
            min: 0.8,
            max: 1.5,
            step: 0.1,
            placeholder: '默认 1.0'
          }
        },
        {
          field: 'help_bg',
          label: '帮助图背景',
          bottomHelpMessage:
            '#小火花帮助 背景。默认 plugins/xhh-TL/resources/bg/bg2.png（插件自带，Win/Linux 通用正斜杠）。可填单张图片，或目录（随机抽一张）。Windows 也可用绝对路径如 D:/Yunzai/plugins/.../xxx.png',
          component: 'Input',
          componentProps: {
            placeholder: 'plugins/xhh-TL/resources/bg/bg2.png'
          }
        },
        {
          field: 'stoken_paths',
            block: false,
          label: 'SToken/CK 搜索路径',
          bottomHelpMessage:
            '按优先级从上到下查找 {QQ}.yaml。支持多行，可写绝对路径或相对 Yunzai 根目录。留空则用默认：xhh / 逍遥 / 本插件 data/Stoken',
          component: 'InputTextArea',
          componentProps: {
            rows: 4,
            placeholder:
              'plugins/xhh/data/Stoken\nplugins/xiaoyao-cvs-plugin/data/yaml\nplugins/xhh-TL/data/Stoken'
          }
        },
        { component: 'Divider' },
        {
          field: 'nanoka_abyss_enable',
          label: '启用版本配置查询',
          bottomHelpMessage:
            '是否启用 #版本深渊 / #版本剧诗 / #版本危战 与 *版本混沌 / *版本虚构 / *版本末日 / *版本异相 等静态版本配置查询（原神与星铁共用本开关）。关掉后这些指令不再响应，帮助图里两个版本板块一并隐藏',
          component: 'Switch'
        },
        { component: 'Divider' },
        {
          field: 'gitcode_token',
          label: 'GitCode 只读令牌',
          bottomHelpMessage: '可选。原神图鉴与星铁图鉴读取 GitCode 资源仓时使用，可减少匿名请求触发的 429 频控。请在 GitCode 创建仅含读权限的访问令牌后填写，也可通过环境变量 XHH_GITCODE_TOKEN 设置；留空或令牌失效时自动匿名读取。令牌只保存在本机，不写入日志或模块包，修改后重启生效',
          component: 'Input',
          componentProps: { placeholder: '留空匿名读取（可选）' }
        },
        { component: 'Divider' },
        {
          field: 'gs_wiki_cache_action', label: '原神图鉴缓存', component: 'GButtons',
          bottomHelpMessage: '只清理本机 temp/ystj 中的小火花图鉴缓存。下次查询时重新下载，不会定时清理。',
          componentProps: { buttons: [{
            label: '清理图鉴缓存', action: 'clearGsWikiCache', danger: true,
            confirm: confirmation('确定清理本机的原神图鉴目录、详情、图片和成图缓存吗？下次查询会重新下载。'),
          }] },
        },
        { component: 'Divider' },
        {
          field: 'sr_wiki_cache_action', label: '星铁图鉴缓存', component: 'GButtons',
          bottomHelpMessage: '只清理本机 temp/xttj 中的小火花星铁图鉴缓存。下次查询时重新下载，不会定时清理。',
          componentProps: { buttons: [{
            label: '清理星铁图鉴缓存', action: 'clearSrWikiCache', danger: true,
            confirm: confirmation('确定清理本机的星铁图鉴目录、详情、图片和成图缓存吗？下次查询会重新下载。'),
          }] },
        },
        { component: 'Divider' },
        {
          field: 'tmp_clean_enable',
          label: '启用 tmp 定时清理',
          bottomHelpMessage: '自动清理 plugins/xhh-TL/data/tmp 下的渲染临时图',
          component: 'Switch'
        },
        {
          field: 'tmp_clean_cron',
          label: '清理 cron',
          bottomHelpMessage: '标准 5 段 cron（分 时 日 月 周）。默认每天 4:17：17 4 * * *',
          component: 'Input',
          componentProps: {
            placeholder: '17 4 * * *'
          }
        },
        {
          field: 'tmp_clean_max_age_hours',
          label: '保留时长（小时）',
          bottomHelpMessage: '只删除超过该小时数的文件；填 0 表示每次清空全部 tmp',
          component: 'InputNumber',
          componentProps: {
            min: 0,
            max: 720,
            placeholder: '24'
          }
        },
        { component: 'Divider' },
        {
          field: 'del_ck_hook_enable',
          label: '启用删除 CK 对账',
          bottomHelpMessage:
            '配合 genshin 的 #删除ck：记录被删账号的残留 stoken，避免它被体力查询「复活」。关掉后 #删除ck 照常由 genshin 执行，只是不再记录（没装 genshin 的环境本来就不会触发，关掉零影响）',
          component: 'Switch'
        },
        { component: 'Divider' },
        { field:'module_summary', label:'安装状态', block:false, component:'InputTextArea', componentProps:{rows:12,readonly:true}, bottomHelpMessage:'点击配置页右上角刷新按钮查看进度；准备完成后重启机器人。' },
        { field:'module_migration', label:'旧版迁移', component:'Input', componentProps:{readonly:true} },
        { field:'download_proxy',label:'模块下载代理',component:'Input',bottomHelpMessage:'需要代理时填写 HTTP 或 HTTPS 代理地址并保存；留空使用 HTTPS_PROXY 环境变量或直连。'},
        { field:'github_accel',label:'GitHub 加速前缀',component:'Input',bottomHelpMessage:'默认 https://ghp.lyln114514.top/，会拼在 GitHub 原始地址前面；留空直连。配置了模块下载代理时不生效。'},
        { field:'download_source',label:'模块下载源',component:'Select',componentProps:{options:[
          {label:'自动（测速选最快）',value:''},
          {label:'GitHub',value:'github'},
          {label:'Gitee',value:'gitee'},
          {label:'GitCode',value:'gitcode'},
        ]},bottomHelpMessage:'默认自动测速挑最快的平台；固定某个平台会跳过测速直接用它，下载失败仍会自动换源。'},
        { field:'download_threads',label:'下载并发',component:'InputNumber',componentProps:{min:1,max:8,step:1},bottomHelpMessage:'同时下载几个模块包，默认 3；网络好多可以调到 6~8 加快安装，平台限流或带宽小时调低。'},
        { field:'module_target', label:'选择模块（可多选）', component:'CheckboxGroup', componentProps:{options:getCatalog().modules.filter(m=>!m.internal).map(m=>({label:m.label,value:m.id}))}, bottomHelpMessage:'勾选一个或多个模块，安装会一次下完、重启后一起生效；卸载和更新同样支持多选。' },
        { field:'module_buttons', component:'GButtons', label:'操作', componentProps:{buttons:[
          {label:'安装',action:'moduleInstall',type:'primary',args:['#{module_target}']},
          {label:'卸载',action:'moduleUninstall',danger:true,args:['#{module_target}'],confirm:confirmation('重启后卸载所选模块，保留配置、账号和订阅数据；卸载素材包后出图会缺背景或立绘。')},
          {label:'更新',action:'moduleUpdate',args:['#{module_target}']},
          {label:'刷新目录',action:'moduleRefresh'},
          {label:'迁移旧版功能',action:'moduleMigrate',confirm:confirmation('保留原有功能开关、配置和用户数据，准备模块文件。')},
          {label:'取消待重启变更',action:'moduleCancel',confirm:confirmation('取消本次尚未生效的安装、更新和卸载。')},
        ]}},
        { field:'module_operation',label:'兼容操作',component:'Select',componentProps:{options:[
          {label:'不执行模块操作',value:''},{label:'安装所选模块',value:'install'},
          {label:'卸载所选模块（保留数据）',value:'uninstall'},{label:'更新所选模块',value:'update'},
          {label:'迁移旧版功能',value:'migrate'},{label:'刷新模块目录',value:'refresh'},
          {label:'取消待重启变更',value:'cancel'},
        ]},bottomHelpMessage:'看不到上方按钮时，选择操作后点击保存。操作完成后重新打开本页，避免重复提交。'}
      ],
      actions: {
        clearGsWikiCache: (_args, ctx) => clearWikiFiles('gs', ctx),
        clearSrWikiCache: (_args, ctx) => clearWikiFiles('sr', ctx),
        moduleInstall: (args,ctx)=>moduleAction('install',args,ctx),
        moduleUninstall: (args,ctx)=>moduleAction('uninstall',args,ctx),
        moduleUpdate: (args,ctx)=>moduleAction('update',args,ctx),
        moduleRefresh: (args,ctx)=>moduleAction('refresh',args,ctx),
        moduleMigrate: (args,ctx)=>moduleAction('migrate',args,ctx),
        moduleCancel: (args,ctx)=>moduleAction('cancel',args,ctx),
      },
      getConfigData() {
        const state=initializeState()
        return {...readPluginConfig(),module_target:[],module_operation:'',
          module_summary:moduleOverview(id=>MODULES[id]?isModuleEnabled(id):true),
          module_migration:state.migration==='required'?'待迁移：点击“迁移旧版功能”，完成后重启机器人。':(state.lastError?`上次操作失败：${userFacingError(state.lastError)||'请查看日志后重试。'}`:'无需迁移'),
        }
      },
      async setConfigData(data,ctx) {
        const action=data.module_operation
        if(action){
          try { previewOperation(action,data.module_target) }
          catch(error){globalThis.logger?.error?.('[xhh-TL][保存预检]',error);return ctx.Result.error(userFacingError(error)||'模块操作不可执行，请检查模块选择和当前状态。')}
        }
        data = { ...data }
        for (const [key,title] of [['auto_sign_push_targets','游戏签到'],['bbs_coin_push_targets','米游币']]) {
          if (!Object.hasOwn(data,key)) continue
          try { data[key] = normalizeSignTargets(data[key]) }
          catch (error) { return ctx.Result.error(title + '推送白名单：' + error.message) }
        }
        let config
        try { config = readUserConfig({ strict: true }) }
        catch (error) { return ctx.Result.error(error.message) }
        // 从公共服务换到自填地址且未改 token 时，清掉旧公共凭据。
        if (Object.hasOwn(data,'auto_verify_addr') && normalizeSolverAddress(data.auto_verify_addr) !== normalizeSolverAddress(config.auto_verify_addr) && isPublicSolverAddr(config.auto_verify_addr) && !isPublicSolverAddr(data.auto_verify_addr) && (!Object.hasOwn(data,'auto_verify_token') || data.auto_verify_token === config.auto_verify_token)) {
          data.auto_verify_token = ''
        }
        for(const [key,value] of Object.entries(data)) {
          if(key==='gs_wiki_cache_action'||key==='sr_wiki_cache_action'||key.startsWith('module_')||key==='__proto__'||key==='constructor'||key==='prototype') continue
          config[key]=value
        }
        writeUserConfig(config)
        if(action)return moduleAction(action,[data.module_target],ctx)
        return ctx.Result.ok({},'保存成功~')
      }
    }
  }
}

async function moduleAction(action,args,{Result}) {
  try {
    if(!Array.isArray(args)||args.length>1) throw new Error('模块操作参数无效')
    const message=startOperation(action,args[0])
    return Result.ok({},message)
  } catch(error) {
    globalThis.logger?.error?.('[xhh-TL][模块管理]',error)
    return Result.error(userFacingError(error)||'模块操作失败，请查看日志后重试。')
  }
}
