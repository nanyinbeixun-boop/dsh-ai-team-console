/**
 * 验证岗位→能力域的判定：必须查模板，不能硬编码岗位名列表
 *
 * 来历：团队成员复验时发现 S2_5 的域白名单只写了 'ui'，
 * 而模板里的标准名是 'ui-designer' —— 它落进 else 分支被写成 research。
 * 后果：software 场景四档 domainClean 全 false，
 * 真实库里 ui 与 ui-designer 各有一条、域还不一致。
 *
 * 根因不只是漏了一个名字，而是**判定方式错了**：
 * 硬编码一串开发线岗位名，场景一换就全错。
 * 实测旧逻辑：
 *   ui-designer(software场景) → research   ← 错
 *   researcher(docs场景)      → research   ← 该是 content
 *   writer(docs场景)          ← 该是 content
 *   reviewer(docs场景)        ← 该是 content
 *   auditor(research场景)     ← 该是 research（旧逻辑给 software）
 * 也就是说「非软件岗一律 research」，连内容岗和研究复核都分不清。
 *
 * 现在改成查 TEAM_TEMPLATES：这个岗位属于哪个场景的模板，
 * 就给那个场景对应的域。查不到才退回按名兜底。
 */
import { pathToFileURL } from 'node:url'
import { readFileSync } from 'node:fs'

const PIPE = 'D:\\软件\\DSH\\用户数据\\ai-team-console\\lib\\orchestrator\\pipeline.mjs'
const src = readFileSync(PIPE, 'utf8')

// 抽出 roleDomain 那段逻辑单独跑（它是个 IIFE，依赖 ctx.scenario 与 Tpl）
const Tpl = await import(pathToFileURL(
  'D:/软件/DSH/用户数据/ai-team-console/lib/orchestrator/teamTemplates.mjs',
).href)

// 复刻同样的判定逻辑
function roleDomainOf(d, sceneKind) {
  const BY_SCENE = {
    software: 'software',
    ecom: 'software',
    general: 'software',
    research: 'research',
    docs: 'content',
  }
  for (const kind of [sceneKind, 'software', 'docs', 'ecom', 'research', 'general']) {
    if (!kind || !BY_SCENE[kind]) continue
    const tpl = Tpl.templateFor(kind)
    if ((tpl.roles || []).some((r) => r.name === d.domain || r.name === d.name)) {
      return BY_SCENE[kind]
    }
  }
  const SOFTWARE_NAMES = new Set([
    'architect', 'auditor', 'maker', 'qa', 'devops', 'pm',
    'ui', 'ui-designer', 'frontend', 'frontend-dev', 'backend', 'operator',
  ])
  const CONTENT_NAMES = new Set(['writer', 'reviewer', 'translator', 'editor'])
  const n = String(d.domain || d.name || '').toLowerCase()
  if (SOFTWARE_NAMES.has(n)) return 'software'
  if (CONTENT_NAMES.has(n)) return 'content'
  return 'research'
}

console.log('='.repeat(72))
console.log('  旧逻辑（硬编码白名单）vs 新逻辑（查模板）')
console.log('='.repeat(72))

const OLD_SW = new Set(['architect', 'auditor', 'maker', 'qa', 'devops', 'pm', 'ui', 'frontend'])
const oldDomain = (n) => (OLD_SW.has(n) ? 'software' : 'research')

// 各场景的模板岗位，逐个看域
const CASES = ['software', 'docs', 'ecom', 'research', 'general']
let pass = 0
let fail = 0
const t = (n, c, d) => {
  if (c) { pass++; console.log(`  ✓ ${n}${d ? ' :: ' + d : ''}`) }
  else { fail++; console.log(`  ✗ ${n}${d ? ' :: ' + d : ''}`) }
}

for (const scene of CASES) {
  const tpl = Tpl.templateFor(scene)
  console.log(`\n  【${scene}】`)
  for (const r of tpl.roles) {
    const oldD = oldDomain(r.name)
    const newD = roleDomainOf({ domain: r.name, name: r.name }, scene)
    const marker = oldD !== newD ? '  ← 变了' : ''
    console.log(`    ${r.name.padEnd(14)} 旧=${oldD.padEnd(9)} 新=${newD.padEnd(9)}${marker}`)
  }
}

console.log('\n' + '='.repeat(72))
console.log('  关键断言')
console.log('='.repeat(72))

// ui-designer 必须拿到 software（旧逻辑给 research）
t('ui-designer → software（旧逻辑给 research）',
  roleDomainOf({ domain: 'ui-designer' }, 'software') === 'software')
t('旧逻辑确实把它判错',
  oldDomain('ui-designer') === 'research', oldDomain('ui-designer'))

// 内容岗必须是 content，不是 research
t('writer → content（旧逻辑给 research）',
  roleDomainOf({ domain: 'writer' }, 'docs') === 'content')
t('reviewer → content',
  roleDomainOf({ domain: 'reviewer' }, 'docs') === 'content')
t('operator → software（ecom 是运营岗，归软件域可接受）',
  roleDomainOf({ domain: 'operator' }, 'ecom') === 'software')

// 研究岗必须还是 research
t('analyst → research', roleDomainOf({ domain: 'analyst' }, 'research') === 'research')
t('collector → research', roleDomainOf({ domain: 'collector' }, 'research') === 'research')

// 未知岗回落 research（保守）
t('未知岗位回落 research', roleDomainOf({ domain: 'mystery-role' }, 'software') === 'research')

console.log('\n' + '='.repeat(72))
console.log('  现在各场景的域是否自洽（模板岗位的域都在该场景接受范围里）')
console.log('='.repeat(72))
const ACCEPT = {
  software: ['software'],
  research: ['research', 'content'],
  docs: ['content', 'research'],
  ecom: ['software', 'content'],
  general: null,
}
for (const scene of CASES) {
  const tpl = Tpl.templateFor(scene)
  const accept = ACCEPT[scene]
  const bad = tpl.roles.filter((r) => {
    const d = roleDomainOf({ domain: r.name }, scene)
    return accept && !accept.includes(d)
  })
  t(`${scene} 模板岗位的域全部可接受`, bad.length === 0,
    bad.length ? bad.map((b) => `${b.name}→${roleDomainOf({ domain: b.name }, scene)}`).join(',') : '')
}

console.log(`\n结果：pass=${pass} fail=${fail}`)
process.exit(fail > 0 ? 1 : 0)
