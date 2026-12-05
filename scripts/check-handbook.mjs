#!/usr/bin/env node
/**
 * 手册文档一致性检查
 *
 * 这个脚本的来历：挖 dsh-agent-team-playbook 时看到它有一个
 * scripts/check-docs.mjs，把「反复手改文档踩过的坑」固化成了可执行检查。
 * 用同样的思路检查本机的手册目录，第一次跑就抓到真问题：
 *
 *   00-团队协议.md 的变更记录表从 v1.1 直接跳到 v1.3，缺 v1.2；
 *   而 README.md 记的恰好是 v1.2。两处对不上，
 *   以后翻记录会以为 v1.2 没发生过。
 *
 * 检查项：
 *   A 版本连续：变更记录里不能跳版本号
 *   B 标题一致：文件标题的版本 = 变更记录最后一行的版本
 *   C 表格连续：表格中间不能空行（会让 Markdown 渲染断裂）
 *   D 双处一致：协议表与 README 记录的版本集合不能互相缺项
 *   E 长度提示：核心文件超过 12k 字符给警告（只提示，不失败）
 *
 * 退出码 0 = A–D 全过；E 只是警告。
 *
 * 用法：
 *   node scripts/check-handbook.mjs [手册目录]
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, basename } from 'node:path'

const HB = process.argv[2] || 'D:\\软件\\DSH\\用户数据\\_AI团队手册'

const problems = []
const warnings = []
const fail = (code, msg) => problems.push(`${code} ${msg}`)
const warn = (code, msg) => warnings.push(`${code} ${msg}`)

function readIf(p) {
  try {
    return existsSync(p) ? readFileSync(p, 'utf8') : ''
  } catch {
    return ''
  }
}

if (!existsSync(HB)) {
  console.error(`手册目录不存在：${HB}`)
  process.exit(2)
}

const files = readdirSync(HB).filter((n) => n.endsWith('.md'))
const docs = new Map()
for (const f of files) docs.set(f, readIf(join(HB, f)))

console.log(`扫描 ${files.length} 个文档：${HB}\n`)

/* ── C 表格连续 ──────────────────────────────────────────── */
for (const [name, text] of docs) {
  const lines = text.split('\n')
  for (let i = 0; i < lines.length - 2; i++) {
    const a = lines[i].trim()
    const b = lines[i + 1].trim()
    const c = lines[i + 2].trim()
    if (a.startsWith('|') && b === '' && c.startsWith('|')) {
      fail('C1', `${name}:L${i + 1} 表格中间有空行，Markdown 会渲染断裂`)
    }
  }
}

/* ── A 版本连续 ──────────────────────────────────────────── */
const proto = docs.get('00-团队协议.md') || ''
const protoRows = [...proto.matchAll(/\|\s*(v\d+)\.(\d+)\s*\|/g)]
  .map((m) => ({ major: Number(m[1].slice(1)), minor: Number(m[2]) }))

if (protoRows.length === 0) {
  warn('A0', '00-团队协议.md 没有找到变更记录表')
} else {
  // 只在同一 major 内检查连续性
  const byMajor = new Map()
  for (const v of protoRows) {
    if (!byMajor.has(v.major)) byMajor.set(v.major, [])
    byMajor.get(v.major).push(v.minor)
  }
  for (const [major, minors] of byMajor) {
    const sorted = [...minors].sort((x, y) => x - y)
    for (let i = 1; i < sorted.length; i++) {
      if (sorted[i] !== sorted[i - 1] + 1) {
        fail('A1', `00-团队协议.md 变更记录跳版本：v${major}.${sorted[i - 1]} 之后直接是 v${major}.${sorted[i]}`)
      }
    }
    // 从 0 开始也要求连续
    if (sorted[0] !== 0 && !protoRows.some((v) => v.major < major)) {
      warn('A2', `00-团队协议.md 的 v${major} 系列从 v${major}.${sorted[0]} 开始，不是 .0`)
    }
  }
}

/* ── B 标题 vs 变更记录末行 ──────────────────────────────── */
const titleMatch = /^#\s*AI 团队协议\s*v(\d+)\.(\d+)/m.exec(proto)
if (!titleMatch) {
  warn('B0', '00-团队协议.md 标题没写版本（形如「# AI 团队协议 v1.3」）')
} else if (protoRows.length > 0) {
  const last = protoRows[protoRows.length - 1]
  const titleVer = `${titleMatch[1]}.${titleMatch[2]}`
  const lastVer = `${last.major}.${last.minor}`
  if (titleVer !== lastVer) {
    fail('B1', `00-团队协议.md 标题是 v${titleVer}，但变更记录最后一行是 v${lastVer}`)
  }
}

/* ── D 协议表 vs README 双处一致 ─────────────────────────── */
const readme = docs.get('README.md') || ''
const readmeVers = new Set(
  [...readme.matchAll(/^\s*(v\d+\.\d+)\s*\//gm)].map((m) => m[1]),
)
const protoVers = new Set(protoRows.map((v) => `v${v.major}.${v.minor}`))

if (readmeVers.size > 0 || protoVers.size > 0) {
  const onlyProto = [...protoVers].filter((v) => !readmeVers.has(v))
  const onlyReadme = [...readmeVers].filter((v) => !protoVers.has(v))
  // v1.0 是首版，README 通常不单列，允许一侧缺
  const onlyProtoReal = onlyProto.filter((v) => v !== 'v1.0')
  if (onlyProtoReal.length) {
    fail('D1', `这些版本只在协议表里、README 没记：${onlyProtoReal.join('、')}`)
  }
  if (onlyReadme.length) {
    fail('D2', `这些版本只在 README 里、协议表没记：${onlyReadme.join('、')}`)
  }
}

/* ── E 长度提示 ──────────────────────────────────────────── */
for (const [name, text] of docs) {
  const n = [...text].length
  if (n > 12000) warn('E1', `${name} 已 ${n} 字符（>12k），考虑拆分或裁掉重复段`)
}

/* ── 输出 ────────────────────────────────────────────────── */
if (problems.length === 0) {
  console.log('✅ A–D 全部通过')
} else {
  console.log(`❌ ${problems.length} 个问题：`)
  for (const p of problems) console.log(`   ${p}`)
}
if (warnings.length > 0) {
  console.log(`\n⚠ ${warnings.length} 个提示：`)
  for (const w of warnings) console.log(`   ${w}`)
}

process.exit(problems.length > 0 ? 1 : 0)
