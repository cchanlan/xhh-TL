import path from 'node:path'
import fs from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const resourceRoot = fileURLToPath(new URL('../resources/', import.meta.url))

export function resolveRenderPaths({ tpl, tplFile, ppath }, root = resourceRoot) {
  const route = String(tpl || '').replace(/\\/g, '/').replace(/\.html$/, '')
  const candidates = [path.join(root, route + '.html'), path.join(root, route, path.basename(route) + '.html')]
  const template = tplFile || candidates.find(file => fs.existsSync(file))
  if (!template || !fs.existsSync(template)) throw new Error(`未找到出图模板：${tpl}`)
  // 旧模块会显式传 4/5 层 ../，模块更新前也统一指向实际安装目录。
  const legacyPrefix = /^(?:\.\.\/)+plugins\/xhh-TL\/resources\/$/
  return {
    tplFile: path.resolve(template),
    ppath: !ppath || legacyPrefix.test(ppath) ? pathToFileURL(path.resolve(root) + path.sep).href : ppath,
  }
}
