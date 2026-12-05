/**
 * 验证 S2_5 不会「编外造人」
 *
 * 团队成员指出的最后一个问题：
 *   needRoles 空了以后走 missingDomains 兜底（CORE_DOMAINS 硬补），
 *   实测 research/medium R1 建 3 人、R2 又建 architect,maker
 *   （团队 5 人，模板只需 3）；docs/small 追加雇 3 个 software 人。
 *   每次重跑 S2_5 团队都会变胖。
 *
 * 根因：CORE_DOMAINS 是**软件开发线**的核心三岗（architect/maker/auditor），
 * 用它给所有场景兜底 = 研究团队模板齐了却还要补架构师和开发。
 *
 * 另外一个容易踩的语义陷阱：CORE_DOMAINS 的字段叫 domain，但值是**岗位名**
 *   { domain: 'architect', name: 'architect', role: '造规则' }
 * 所以不能拿它去和场景域（software/research/docs）比。
 * 正确判据是「这个核心岗是否属于本场景的模板」——与模板同源，不另立词汇表。
 */
import { pathToFileURL } from 'node:url'
import { readFileSync } from 'node:fs'

const PIPE = 'D:\\软件\\DSH\\用户数据\\ai-team-console\\lib\\orchestrator\\pipeline.mjs'
const src = readFileSync(PIPE, 'utf8')

let pass = 0
let fail = 0
const t = (n, c, d) => {
  if (c) { pass++; console.log(`  ✓ ${n}${d ? ' :: ' + d : ''}`) }
  else { fail++; console.log(`  ✗ ${n}${d ? ' :: ' + d : ''}`) }
}

const TeamHealth = await import(pathToFileURL(
  'D:/软件/DSH/用户数据/ai-team-console/lib/orchestrator/teamHealth.mjs',
).href)
const Tpl = await import(pathToFileURL(
  'D:/软件/DSH/用户数据/ai-team-console/lib/orchestrator/teamTemplates.mjs',
).href)

const CORE_DOMAINS = TeamHealth.CORE_DOMAINS

console.log('[1] 源码结构：兜底必须与模板同源')

t('兜底按模板岗位名筛（tplRoleNames）',
  /tplRoleNames\.has\(d\.domain\)/.test(src))
// 只查代码行，不查注释 —— 注释里会提到旧写法以便后人理解
const codeOnly = src
  .split('\n')
  .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
  .join('\n')
t('代码里不再用 acceptDomains.includes 比场景域',
  !/acceptDomains\.includes/.test(codeOnly))
t('旧的裸 CORE_DOMAINS.filter 已改（无 domainOwned 前置过滤的版本不存在）',
  !/const missingDomains = CORE_DOMAINS\.filter\(\(d\) => !domainOwned\(before, d\.domain\)\)\s*$/m.test(codeOnly))

console.log('\n[2] CORE_DOMAINS 的字段语义（这是本轮的坑）')

console.log(`  CORE_DOMAINS = ${JSON.stringify(CORE_DOMAINS.map((d) => ({ domain: d.domain, role: d.role })))}`)
t('CORE_DOMAINS.domain 的值是岗位名不是场景域',
  CORE_DOMAINS.some((d) => d.domain === 'architect') &&
  !CORE_DOMAINS.some((d) => d.domain === 'software'),
  CORE_DOMAINS.map((d) => d.domain).join(','))

console.log('\n[3] 行为模拟：模板已齐时不再补人')

function missingDomainsFor(kind, beforeMembers) {
  const tpl = Tpl.templateFor(kind)
  const tplRoleNames = new Set((tpl.roles || []).map((r) => r.name))
  const domainOwned = (members, roleName) => members.some((m) => {
    const n = String(m.name || '').toLowerCase()
    return n === roleName || n.includes(roleName)
  })
  return CORE_DOMAINS.filter((d) => {
    if (!tplRoleNames.has(d.domain)) return false
    return !domainOwned(beforeMembers, d.domain)
  })
}

const researchTeam = [
  { name: 'analyst', domain: 'research' },
  { name: 'collector', domain: 'research' },
  { name: 'auditor', domain: 'research' },
]
const mdResearch = missingDomainsFor('research', researchTeam)
console.log(`  research 模板已齐 → 兜底要补: ${mdResearch.map((d) => d.name).join(',') || '（无）'}`)
t('research 不补 architect/maker', mdResearch.length === 0, mdResearch.map((d) => d.name).join(','))

const docsTeam = [
  { name: 'researcher', domain: 'content' },
  { name: 'writer', domain: 'content' },
  { name: 'reviewer', domain: 'content' },
]
const mdDocs = missingDomainsFor('docs', docsTeam)
console.log(`  docs 模板已齐   → 兜底要补: ${mdDocs.map((d) => d.name).join(',') || '（无）'}`)
t('docs 不补 software 岗', mdDocs.length === 0, mdDocs.map((d) => d.name).join(','))

const swTeam = [
  { name: 'pm', domain: 'software' },
  { name: 'ui-designer', domain: 'software' },
  { name: 'frontend', domain: 'software' },
  { name: 'maker', domain: 'software' },
  { name: 'qa', domain: 'software' },
  { name: 'devops', domain: 'software' },
]
const mdSw = missingDomainsFor('software', swTeam)
console.log(`  software 六岗齐 → 兜底要补: ${mdSw.map((d) => d.name).join(',') || '（无）'}`)
t('software 模板齐时不补人', mdSw.length === 0, mdSw.map((d) => d.name).join(','))

// software 模板里没有 architect/auditor（模板是 pm/ui/frontend/maker/qa/devops）
// 所以即使缺这两个，也不该由「兜底」补 —— 它们不属于 software 模板
const mdSw2 = missingDomainsFor('software', swTeam)
t('software 模板不含 architect/auditor 时不硬补',
  !mdSw2.some((d) => d.domain === 'architect' || d.domain === 'auditor'),
  mdSw2.map((d) => d.name).join(','))

// general 模板含 architect/maker/auditor，缺了才补
const generalTeam = [{ name: 'architect', domain: 'software' }]
const mdGen = missingDomainsFor('general', generalTeam)
console.log(`  general 只一个架构 → 兜底要补: ${mdGen.map((d) => d.name).join(',') || '（无）'}`)
t('general 缺 maker/auditor 时会补', mdGen.length > 0, mdGen.map((d) => d.name).join(','))

console.log('\n[4] 关键回归：连跑多轮人数不增长')

for (const [kind, team] of [
  ['research', [...researchTeam]],
  ['docs', [...docsTeam]],
  ['software', [...swTeam]],
]) {
  let cur = [...team]
  const sizes = [cur.length]
  for (let round = 1; round <= 4; round++) {
    const md = missingDomainsFor(kind, cur)
    for (const d of md) cur.push({ name: d.name, domain: d.domain })
    sizes.push(cur.length)
  }
  console.log(`  ${kind.padEnd(9)} 连跑 5 轮: ${sizes.join(' → ')}`)
  t(`${kind} 连跑人数不增长`, sizes.every((s) => s === sizes[0]), sizes.join('→'))
}

console.log(`\n结果：pass=${pass} fail=${fail}`)
process.exit(fail > 0 ? 1 : 0)
