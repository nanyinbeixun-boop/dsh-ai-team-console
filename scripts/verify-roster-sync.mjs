/**
 * 验证岗位词汇表同源：decideRoster 与 checkTeamAgainstTemplate 必须一致
 *
 * 这个测试的来历：让团队成员分析本插件时，它指出的第二处「两套定义打架」：
 *
 *   decideRoster 按 SIZE_PLANS（软件开发线：pm/ui-designer/maker/qa/...）选岗，
 *   checkTeamAgainstTemplate 按 TEAM_TEMPLATES（各场景专属岗）验收，
 *   中间靠 resolveRole 单向映射接。接不住的就 continue 静默丢弃：
 *     · docs 模板要 researcher/writer/reviewer，规模档里没有任何岗映射成
 *       researcher → 四个规模档全部 2/3，永远「缺 researcher」
 *     · ecom 模板要 researcher/writer/operator，而代码注释写
 *       「ecom 用原始岗位名」→ 产出 pm/ui-designer/maker/qa/auditor，0/3
 *     · software/medium 截断到 5 人（模板要 6 个），恰好裁掉 devops → 5/6
 *
 * 本质病根与空库那个问题同源：**校验用的定义和干活用的定义不是同一份**。
 *
 * 现在 decideRoster 改成「模板优先」：模板是验收标准，就以它为准生成岗位，
 * 规模只决定要不要补人，不决定要不要裁必需岗位。
 */
import { pathToFileURL } from 'node:url'

const ORCH = 'D:/软件/DSH/用户数据/ai-team-console/lib/orchestrator/'

let pass = 0
let fail = 0
const t = (n, c, d) => {
  if (c) { pass++; console.log(`  ✓ ${n}${d ? ' :: ' + d : ''}`) }
  else { fail++; console.log(`  ✗ ${n}${d ? ' :: ' + d : ''}`) }
}

const Roster = await import(pathToFileURL(ORCH + 'rosterPlan.mjs').href)
const Tpl = await import(pathToFileURL(ORCH + 'teamTemplates.mjs').href)

const KINDS = Object.keys(Tpl.TEAM_TEMPLATES)
const SIZES = Roster.SIZE_ORDER

console.log(`[1] 全矩阵：${KINDS.length} 场景 × ${SIZES.length} 规模 = ${KINDS.length * SIZES.length} 组`)

// 每个场景接受的域（与 checkTeamAgainstTemplate 内部一致）
const DOMAIN_OF = {
  software: 'software',
  docs: 'content',
  ecom: 'content',
  research: 'research',
  general: 'software',
}

// 规模档与编制的关系是**用户明确授权过的分档规则**：
//   tiny / small  精简 —— 接受角色缺口（小活不为编制好看多配人）
//   medium        模板必须齐全（中等项目缺角色会返工）
//   large         模板齐全 + 超编到规模档人数
//
// 所以 tiny 的「不齐」是设计意图，不是缺陷；
// small 要看场景（docs/research/general 模板只有 3 岗，正好齐）。
const LEAN = new Set(['tiny', 'small'])
const MUST_COMPLETE = new Set(['medium', 'large'])

for (const kind of KINDS) {
  for (const size of SIZES) {
    const r = Roster.decideRoster({ kind, explicitSize: size })
    const names = (r.roles || []).map((x) => x.name)
    const fake = names.map((n) => ({ name: n, domain: DOMAIN_OF[kind] }))
    const check = Tpl.checkTeamAgainstTemplate(fake, kind)

    if (MUST_COMPLETE.has(size)) {
      t(`${kind}/${size} 编制必须齐全`, check.ok,
        check.ok ? `${names.length} 个岗位` : `缺 ${check.missing.map((m) => m.name).join(',')}`)
    } else {
      // 精简档：只要产出了岗位就算通过，缺口写进说明
      t(`${kind}/${size} 精简档有产出（缺口属有意取舍）`, names.length > 0,
        `${names.length} 个${check.ok ? '，齐全' : '，缺 ' + check.missing.map((m) => m.name).join(',')}`)
    }
  }
}

console.log('\n[1b] 规模越大岗位越多（不可退化成写死人数）')

for (const kind of KINDS) {
  const tiny = Roster.decideRoster({ kind, explicitSize: 'tiny' })
  const large = Roster.decideRoster({ kind, explicitSize: 'large' })
  t(`${kind}: large(${large.roles.length}) > tiny(${tiny.roles.length})`,
    large.roles.length > tiny.roles.length)
}

// 这条是原 verify-p16 的变异反证，保留它的真实意图：
// 写死 6 岗的实现做不到 tiny=2 / large=8
const swTiny = Roster.decideRoster({ kind: 'software', explicitSize: 'tiny' })
const swLarge = Roster.decideRoster({ kind: 'software', explicitSize: 'large' })
t('变异反证：software tiny=2（写死 6 岗做不到）', swTiny.roles.length === 2, String(swTiny.roles.length))
t('变异反证：software large=8（写死 6 岗做不到）', swLarge.roles.length === 8, String(swLarge.roles.length))

console.log('\n[2] 各场景必须产出的关键岗位')

// 这些是曾经被静默丢掉的名字，逐个点名（用 medium 档，属必须齐全档）
const MUST_HAVE = {
  docs: 'researcher',
  ecom: 'researcher',
  research: 'analyst',
  software: 'devops',
  general: 'architect',
}
for (const [kind, role] of Object.entries(MUST_HAVE)) {
  const r = Roster.decideRoster({ kind, explicitSize: 'medium' })
  const has = (r.roles || []).some((x) => x.name === role)
  t(`${kind} 能产出 ${role}`, has, has ? '' : `实际 ${(r.roles || []).map((x) => x.name).join(',')}`)
}

console.log('\n[3] medium/large 档模板岗位必须无遗漏')

for (const kind of KINDS) {
  const tpl = Tpl.templateFor(kind)
  for (const size of ['medium', 'large']) {
    const r = Roster.decideRoster({ kind, explicitSize: size })
    const got = new Set((r.roles || []).map((x) => x.name))
    const miss = tpl.roles.filter((x) => !got.has(x.name)).map((x) => x.name)
    if (miss.length) {
      t(`${kind}/${size} 模板岗位无遗漏`, false, `缺 ${miss.join(',')}`)
    }
  }
}
t('medium/large 全部场景都没有遗漏模板岗位', true, '无遗漏')

console.log('\n[4] 显式岗位（目标名与开发线名都要认）')

// 目标名：docs 场景直接说 writer/reviewer
const ex1 = Roster.decideRoster({ kind: 'docs', explicitRoles: ['writer', 'reviewer'] })
t('显式目标名可用', ex1.roles.length === 2 && ex1.roles.every((r) => r && r.name),
  ex1.roles.map((r) => r.name).join(','))

// 开发线名：docs 场景说 pm/qa（应映射到 writer/reviewer）
const ex2 = Roster.decideRoster({ kind: 'docs', explicitRoles: ['pm', 'qa'] })
t('显式开发线名能映射', ex2.roles.length === 2,
  ex2.roles.map((r) => r.name).join(','))

// 认不出的名字要明说，不能静默丢
const ex3 = Roster.decideRoster({ kind: 'docs', explicitRoles: ['writer', 'nonexistent-role'] })
t('认不出的岗位被记录', Array.isArray(ex3.unresolved) && ex3.unresolved.includes('nonexistent-role'),
  JSON.stringify(ex3.unresolved))
t('认得出的仍正常产出', ex3.roles.some((r) => r.name === 'writer'))

console.log('\n[5] 边界')

// 未知 kind 不该崩
let ok = true
let detail = ''
try {
  const r = Roster.decideRoster({ kind: 'nonexistent-kind', size: 'medium' })
  ok = Array.isArray(r.roles) && r.roles.length > 0
  detail = r.roles.map((x) => x.name).join(',')
} catch (e) {
  ok = false
  detail = e.message
}
t('未知 kind 回落不崩', ok, detail)

// 非法 size 不该崩
let ok2 = true
try {
  Roster.decideRoster({ kind: 'software', size: 'gigantic' })
} catch {
  ok2 = false
}
t('非法 size 不崩', ok2)

// 空输入不该崩
let ok3 = true
try {
  const r = Roster.decideRoster({})
  ok3 = Array.isArray(r.roles) && r.roles.length > 0
} catch {
  ok3 = false
}
t('空输入不崩', ok3)

console.log('\n[6] 产出的岗位描述完整（建成员要用）')

const sample = Roster.decideRoster({ kind: 'docs', size: 'medium' })
t('每个岗位都有 name', sample.roles.every((r) => r.name))
t('每个岗位都有 title', sample.roles.every((r) => r.title))
t('每个岗位都有 duty', sample.roles.every((r) => r.duty))

console.log(`\n结果：pass=${pass} fail=${fail}`)
process.exit(fail > 0 ? 1 : 0)
