import plugin from '../../../lib/plugins/plugin.js'
import { findStaminaOriginal } from '../utils/staminaOriginal.js'
import { replyQuote } from '../utils/replyHelper.js'

/** 核心统一入口：只安装体力推送/到期提醒、没装体力查询时也能取原图。 */
export class staminaOriginal extends plugin {
  constructor() {
    super({
      name: '[小火花]体力原图',
      dsc: '引用体力图获取当时使用的立绘',
      event: 'message',
      priority: -100,
      rule: [{ reg: '^\\s*#?原图\\s*$', fnc: 'originalPortrait' }],
    })
  }
  async originalPortrait(e) {
    let found;
    try { found = await findStaminaOriginal(e); }
    catch (error) { logger?.error?.('[xhh-TL][体力原图] 读取失败：' + error.message); }
    // 未命中本插件体力图时让其他插件处理，不抢普通图片的「原图」指令。
    if (!found) return false;
    if (found.missing || !found.files.length) {
      await replyQuote(e, '这张体力图的原立绘已不在了，请重新查询体力后引用新图回复「原图」。');
      return true;
    }
    const images = found.files.map(file => segment.image(file));
    await replyQuote(e, images.length === 1 ? images[0] : images);
    return true;
  }
}
