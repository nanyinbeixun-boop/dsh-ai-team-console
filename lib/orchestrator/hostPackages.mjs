/**
 * 宿主包加载器
 *
 * ## 为什么需要
 *
 * 插件运行在 profile 目录下，`import('@deepseek-ai/xxx')` 解析的是
 * **profile 的 node_modules**，而宿主的官方包随 DSH 安装包走
 * （`<install>/resources/app/node_modules/@deepseek-ai/`），
 * 两边不是同一棵依赖树。所以裸包名 import 会失败。
 *
 * 这个坑踩过两次：
 *   · teamTools 要 defineTool，裸 import 报 Cannot find module
 *   · chat 要 createUserMessage，同样报错，然后降级到本地 stub——
 *     stub 生成的 message 缺 id 字段，宿主 followup 直接报
 *     `message "undefined" is already pending`，派活链路整条断掉
 *
 * ## 做法
 *
 * 按「环境变量 → 平台默认安装位置 → DSH_HOME 逐级试探」找安装目录，
 * 再按绝对路径动态 import。找不到返回 null，调用方决定降级行为——
 * 绝不把插件拉崩，也不把本机路径写死在源码里。
 *
 * 加载结果按包名缓存，避免每次调用都走一遍文件系统。
 */

import { pathToFileURL } from 'node:url'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

/** 候选安装目录（去重、只留真实存在的） */
function appDirCandidates() {
  const out = []

  // 1. 显式指定
  if (process.env.DSH_APP_DIR) out.push(process.env.DSH_APP_DIR)

  // 2. 平台默认安装位置（不写死用户名）
  const localApp = process.env.LOCALAPPDATA || ''
  if (localApp) out.push(join(localApp, 'Programs', 'DSH Desktop', 'resources', 'app'))
  const progFiles = process.env.PROGRAMFILES || ''
  if (progFiles) out.push(join(progFiles, 'DSH Desktop', 'resources', 'app'))

  // 3. 从 DSH_HOME 逐级试探
  const dshHome = process.env.DSH_HOME || ''
  if (dshHome) {
    let dir = dshHome
    for (let i = 0; i < 4; i++) {
      out.push(join(dir, 'resources', 'app'))
      const parent = dir.replace(/[\\/][^\\/]+$/, '')
      if (parent === dir) break
      dir = parent
    }
  }

  return [...new Set(out.filter(Boolean))]
}

/** 包名 → 加载结果（module 或 null） */
const cache = new Map()

/**
 * 按绝对路径加载宿主的 @deepseek-ai 包。
 *
 * @param {string} pkg 包名（可带子路径，如 '@deepseek-ai/dsh-llm'）
 * @returns {Promise<object|null>} 模块命名空间；找不到返回 null
 */
export async function loadHostPackage(pkg) {
  if (cache.has(pkg)) return cache.get(pkg)

  // 包名 → 目录 + 入口。'@scope/name' 或 '@scope/name/sub'
  const seg = pkg.split('/')
  const dirName = seg.slice(0, 2).join('/')
  const subPath = seg.slice(2).join('/')

  for (const app of appDirCandidates()) {
    const base = join(app, 'node_modules', ...dirName.split('/'))
    const candidates = subPath
      ? [join(base, ...subPath.split('/'), 'lib', 'index.js'), join(base, ...subPath.split('/'))]
      : [join(base, 'lib', 'index.js')]

    for (const p of candidates) {
      if (!existsSync(p)) continue
      try {
        const mod = await import(pathToFileURL(p).href)
        if (mod) {
          cache.set(pkg, mod)
          return mod
        }
      } catch {
        // 换下一个候选
      }
    }
  }

  cache.set(pkg, null)
  return null
}

/**
 * 加载并取一个具名导出（同步返回函数或 null）。
 *
 * @param {string} pkg
 * @param {string} exportName
 * @returns {Promise<Function|null>}
 */
export async function loadHostExport(pkg, exportName) {
  const mod = await loadHostPackage(pkg)
  if (!mod) return null
  const fn = mod[exportName] || (mod.default && mod.default[exportName])
  return typeof fn === 'function' ? fn : null
}

/** 清空缓存（测试用） */
export function clearHostPackageCache() {
  cache.clear()
}
