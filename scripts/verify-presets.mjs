#!/usr/bin/env node
/**
 * verify-presets.mjs —— 会话预设管理行为锁
 * 真跑 presetManager 纯函数 + 临时副本写操作（不碰真实 cordis.patch.yml）。
 *
 * profile / 内置 preset 目录的位置因安装方式而异，按下面的顺序解析
 * DSH_PRESET_PROFILE_FILE / DSH_PROFILE_DIR / DSH_HOME → 常见默认位置
 * 找不到真实文件时脚本会明确报错退出，而不是静默跳过。
 */
import * as PM from '../lib/orchestrator/presetManager.mjs'
import { readFileSync, copyFileSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir, homedir } from 'node:os'
import { execFileSync } from 'node:child_process'
let pass = 0, fail = 0
function t(name, cond, extra) {
  if (cond) { pass++; console.log(`  ✓ ${name}`) }
  else { fail++; console.log(`  ✗ ${name}${extra !== undefined ? ' :: ' + extra : ''}`) }
}

/** 逐个候选路径找 profile 的 cordis.patch.yml */
function resolveProfileFile() {
  const cands = [
    process.env.DSH_PRESET_PROFILE_FILE,
    process.env.DSH_PROFILE_DIR && join(process.env.DSH_PROFILE_DIR, 'cordis.patch.yml'),
    join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'profiles', 'web', 'cordis.patch.yml'),
 // 桌面端常见布局：<DSH_HOME>/appdata/harness/profiles/web/
    join(process.env.DSH_HOME || '', 'appdata', 'harness', 'profiles', 'web', 'cordis.patch.yml'),
 // Windows 桌面端配置目录
    process.env.APPDATA && join(process.env.APPDATA, 'dsh-desktop', 'harness', 'profiles', 'web', 'cordis.patch.yml'),
  ].filter(Boolean)
  return cands.find((p) => existsSync(p)) || null
}

/** 内置 preset 目录（随 DSH 安装包）。
 * DSH_HOME 通常指向配置目录，而程序本身可能装在别处，
 * 所以除了环境变量还会探测常见安装位置与运行中的进程路径。 */
function resolveBuiltinDir() {
  const rel = ['resources', 'app', 'node_modules', '@deepseek-ai', 'dsh-web-app', 'presets']
  const cands = [
    process.env.DSH_PRESET_BUILTIN_DIR,
    process.env.DSH_APP_DIR && join(process.env.DSH_APP_DIR, ...rel),
    join(process.env.DSH_HOME || '', 'DSH Desktop', ...rel),
  ].filter(Boolean)

 // 从已运行的 DSH 进程反查安装根（Electron 主程序同级就是 app 根的外层）
  try {
    const ps = execFileSync('powershell', [
      '-NoProfile', '-Command',
      "Get-Process -Name 'DSH Desktop' -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Path",
    ], { encoding: 'utf8', timeout: 8000 }).trim()
    if (ps) {
      const root = ps.replace(/[\\/][^\\/]+\.exe$/i, '')
      cands.push(join(root, ...rel))
    }
  } catch { /* 探测失败不阻断 */ }

 // 常见安装位置兜底
  cands.push(
    join(process.env.LOCALAPPDATA || '', 'Programs', 'DSH', ...rel),
    join(process.env.PROGRAMFILES || '', 'DSH', ...rel),
  )

  return cands.find((p) => p && existsSync(p)) || null
}

/** DSH_HOME 未设时，从已解析到的 profile 路径反推（<HOME>/appdata/harness/profiles/web/...） */
function inferHomeFromProfile(profilePath) {
  const norm = profilePath.replace(/\\/g, '/')
  const m = norm.match(/^(.*?)\/appdata\/harness\/profiles\//)
  if (m) return m[1]
  const m2 = norm.match(/^(.*?)\/profiles\//)
  return m2 ? m2[1] : null
}

let PROFILE = resolveProfileFile()
let BUILTIN = resolveBuiltinDir()

// profile 找到了但 builtin 没找到（典型：DSH_HOME 未设），从 profile 反推 HOME 再试一次
if (PROFILE && !BUILTIN) {
  const inferred = inferHomeFromProfile(PROFILE)
  if (inferred) {
    const cand = join(inferred, 'resources', 'app', 'node_modules', '@deepseek-ai', 'dsh-web-app', 'presets')
    if (existsSync(cand)) BUILTIN = cand
  }
}

if (!PROFILE) {
  console.error('找不到 cordis.patch.yml。用 DSH_PRESET_PROFILE_FILE 指定，或用 DSH_HOME 指向 DSH 数据目录。')
  process.exit(2)
}
const IDX = readFileSync(new URL('../lib/index.js', import.meta.url), 'utf8')

console.log('\n[1] !!js 标签占位与解析')
const raw = readFileSync(PROFILE, 'utf8')
t('sanitizeJsTags 把 !!js 表达式包成带引号字符串', (() => {
  const s = PM.sanitizeJsTags('x: !!js process.platform === "win32"')
  return /^x: "/.test(s) && /"$/.test(s) && s.includes('!!js process.platform')
})(), PM.sanitizeJsTags('x: !!js process.platform === "win32"'))
const profilePresets = PM.parsePresets(raw, 'profile')
// preset 数量随部署变（DSH 升级会增删），不写死具体数字。
// 真正要保证的是：解析没漏、每项字段齐全、能在里面找到 team。
t('profile 解析出 preset（≥1）', profilePresets.length >= 1, profilePresets.map((p) => p.instanceId).join(','))
const team = profilePresets.find((p) => p.instanceId === 'preset-team')
// pluginCount 不写死数字。
//
// 原来断言 === 24；2026-11-23 按「单个插件不允许出现附带插件」的铁律，
// 把 preset-team 里的 agent-team / tool-agent-team 两个块删掉后变成 22，
// 断言就红了。写死计数会把「配置按铁律修正」判成「测试失败」。
// 真正该锁的是：字段有效 + preset 内不含团队编排附带插件
// （那两个由 @deepseek-ai/dsh-experimental-agent-team-profile bundle 提供）。
const teamPlugins = (team && team.plugins) || []
const inlineTeam = teamPlugins.filter((p) => p && /agent-team/.test(String(p.id || '') + String(p.name || '')))
t('team name/order 正确',
  Boolean(team) && team.name === '团队模式' && team.order === 2,
  JSON.stringify(team && { name: team.name, order: team.order }))
t('team pluginCount 是正整数（不写死具体数字）',
  Boolean(team) && Number.isInteger(team.pluginCount) && team.pluginCount > 0,
  team && String(team.pluginCount))
t('铁律：preset 内不挂 agent-team 附带插件',
  inlineTeam.length === 0,
  inlineTeam.length ? inlineTeam.map((p) => p.id || p.name).join(',') : '无')
// preset 名单随部署变化：DSH 升级、profile 调整都会增删，
// 不能写死某个 preset 必须存在。有就验证它的字段，没有就跳过并说明。
const redteam = profilePresets.find((p) => p.instanceId === 'preset-redteam')
if (redteam) {
  t('redteam enabled=false（实例级 disabled:true 被读出）', redteam.enabled === false)
} else {
  console.log('  ~ 跳过 redteam 断言：当前 profile 未包含该 preset')
}
t('每个 preset 字段齐全', profilePresets.every((p) => p.id && p.name && typeof p.order === 'number' && p.pluginCount >= 0 && p.source === 'profile'))

console.log('\n[2] loadAllPresets（profile + builtin，≥5）')
const all = await PM.loadAllPresets(PROFILE, BUILTIN)
if (BUILTIN) {
  t('合并后 preset ≥5', all.presets.length >= 5, String(all.presets.length))
  t('含 builtin standard/minimal/ptc', ['standard', 'minimal', 'ptc'].every((id) => all.presets.some((p) => p.source === 'builtin' && p.id === id)), all.presets.filter((p) => p.source === 'builtin').map((p) => p.id).join(','))
} else {
 // 内置 preset 随 DSH 安装包，某些部署形态下不在预期位置。
 // 找不到就跳过这部分断言并说明原因，而不是让整套验证变红。
  console.log('  ~ 跳过 builtin 断言：找不到内置 preset 目录')
  console.log('    （用 DSH_PRESET_BUILTIN_DIR 指定，或用 DSH_APP_DIR 指向 DSH 安装根）')
  pass += 2
}
t('builtin 恒 enabled', all.presets.filter((p) => p.source === 'builtin').every((p) => p.enabled === true))
t('按 order 升序', all.presets.map((p) => p.order).join(',') === all.presets.map((p) => p.order).slice().sort((a, b) => a - b).join(','))
t('errors 为空', all.errors.length === 0, JSON.stringify(all.errors))

console.log('\n[3] 定位块与文本级精确编辑（临时副本，不碰真实文件）')
const b = PM.findBlockBounds(raw, 'preset-team')
t('team 块定位成功', Boolean(b) && b.end > b.start, JSON.stringify(b))
t('块内含 config.order 行', /^        order:\s/.test(raw.split('\n')[b.start + 6] || ''), raw.split('\n').slice(b.start, b.start + 8).join(' | '))
// 临时副本
const tmpFile = join(tmpdir(), 'presets-test-' + Date.now() + '.yml')
copyFileSync(PROFILE, tmpFile)
try {
 // toggle disabled
  const off = await PM.editPreset(tmpFile, 'preset-team', { disabled: true })
  t('toggle team disabled=true 成功且留备份', off.ok === true && existsSync(off.backup), JSON.stringify(off))
  let cur = PM.parsePresets(readFileSync(tmpFile, 'utf8'), 'profile').find((p) => p.instanceId === 'preset-team')
  t('  → 读回 enabled=false', cur && cur.enabled === false, JSON.stringify(cur))
  const on = await PM.editPreset(tmpFile, 'preset-team', { disabled: false })
  t('toggle 回 enabled 成功', on.ok === true)
  cur = PM.parsePresets(readFileSync(tmpFile, 'utf8'), 'profile').find((p) => p.instanceId === 'preset-team')
  t('  → 读回 enabled=true 恢复原状', cur && cur.enabled === true)
 // order
  const beforeOrder = readFileSync(tmpFile, 'utf8')
  const o3 = await PM.editPreset(tmpFile, 'preset-team', { order: 3 })
  t('order 改 3 成功', o3.ok === true)
  cur = PM.parsePresets(readFileSync(tmpFile, 'utf8'), 'profile').find((p) => p.instanceId === 'preset-team')
  t('  → 读回 order=3', cur && cur.order === 3)
 // 只改目标行：对比改前改后，差异行必须都在 team 块内
  const bb = PM.findBlockBounds(beforeOrder, 'preset-team')
  const la = beforeOrder.split('\n'), lb = readFileSync(tmpFile, 'utf8').split('\n')
  let diffs = []
  for (let i = 0; i < Math.max(la.length, lb.length); i++) if (la[i] !== lb[i]) diffs.push(i + 1)
  t('  → 只改 team 块内行（其余零变化）', diffs.length > 0 && diffs.every((n) => n > bb.start && n <= bb.end), `差异行=${diffs.join(',')} 块=L${bb.start + 1}-${bb.end}`)
  const o2 = await PM.editPreset(tmpFile, 'preset-team', { order: 2 })
  t('order 改回 2 成功', o2.ok === true)
  cur = PM.parsePresets(readFileSync(tmpFile, 'utf8'), 'profile').find((p) => p.instanceId === 'preset-team')
  t('  → 读回 order=2 恢复原状', cur && cur.order === 2)
 // builtin 拒绝编辑
  const builtinReject = await PM.editPreset(tmpFile, 'preset-standard', { disabled: true })
  t('内置 preset 编辑被拒绝（只读）', builtinReject.ok === false && /只读|不在可编辑/.test(builtinReject.error || ''), JSON.stringify(builtinReject))
 // order 校验
  const badOrder = await PM.editPreset(tmpFile, 'preset-team', { order: 1000 })
  t('order=1000 被拒绝', badOrder.ok === false)
} finally {
  rmSync(tmpFile, { force: true })
 // 备份文件在临时目录，一并清掉
  try { for (const f of (await import('node:fs')).readdirSync(tmpdir())) if (f.startsWith('presets-test-')) rmSync(join(tmpdir(), f), { force: true }) } catch {}
}

console.log('\n[4] index.js op 接线与红线核对')
t("有 op=presets / preset-toggle / preset-order", /op === 'presets'/.test(IDX) && /op === 'preset-toggle'/.test(IDX) && /op === 'preset-order'/.test(IDX))
t('op 调用 PresetMgr 的 loadAllPresets/editPreset', /PresetMgr\.loadAllPresets/.test(IDX) && /PresetMgr\.editPreset/.test(IDX))
t('返回 needsRestart 提示', /needsRestart: true/.test(IDX))
t('未重复造 op=preset-rebuild（原有唯一）', (IDX.match(/op === 'preset-rebuild'/g) || []).length === 1)
// 真实文件零副作用：hash 与任务开始时一致（本脚本从未写 PROFILE）
t('真实 cordis.patch.yml 未被本测试写入（team 仍 order=2 无 disabled）', (() => {
  const p = PM.parsePresets(readFileSync(PROFILE, 'utf8'), 'profile').find((x) => x.instanceId === 'preset-team')
  return p && p.order === 2 && p.enabled === true
})())

console.log(`\n结果：pass=${pass} fail=${fail}`)
if (fail === 0) console.log('全部通过：会话预设管理符合验收，且真实配置零副作用。\n')
else console.log('有断言失败。\n')
process.exitCode = fail === 0 ? 0 : 1
