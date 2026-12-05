import { pathToFileURL } from 'node:url'

const ORCH = 'D:\\软件\\DSH\\用户数据\\ai-team-console\\lib\\orchestrator\\'
const Tpl = await import(pathToFileURL(ORCH + 'teamTemplates.mjs').href)

let pass = 0
let fail = 0
const t = (n, c, d) => {
  if (c) { pass++; console.log(`  ✓ ${n}${d ? ' :: ' + d : ''}`) }
  else { fail++; console.log(`  ✗ ${n}${d ? ' :: ' + d : ''}`) }
}

console.log('='.repeat(72))
console.log('  历史假阳性不得复发')
console.log('='.repeat(72))

// architect 的 role 被误写成「产品经理（PM）」的历史数据
const badData = [
  { name: 'architect', role: '产品经理（PM）：收集需求，输出原型，规划功能' },
  { name: 'auditor', role: '测试（QA）：编写测试用例，功能验证' },
]
t('architect 的 role 写产品经理 不冒充 pm', Tpl.hasRole(badData, 'pm') === false)
t('auditor 的 role 写测试 不冒充 qa', Tpl.hasRole(badData, 'qa') === false)

console.log('\n' + '='.repeat(72))
console.log('  新需求：role 文本能兜底识别')
console.log('='.repeat(72))

// 这是本轮的真实场景：名字不撞任何岗位名，但 role 明确写着复核
const reviewer = [
  { name: 'research-reviewer', domain: 'research', role: '研究复核：交叉验证结论与证据链，找反例' },
]
t('research-reviewer 能承接 auditor 岗位', Tpl.hasRole(reviewer, 'auditor') === true)

// 名字是中性词的更该兜底
const neutral = [
  { name: 'member-1', role: '产品经理：收集需求' },
]
t('中性名 + role 含产品经理 能承接 pm', Tpl.hasRole(neutral, 'pm') === true)

console.log('\n' + '='.repeat(72))
console.log('  两个都能做复核时，域匹配的那个优先（不报跨域）')
console.log('='.repeat(72))

const team = [
  { name: 'auditor', domain: 'software', role: '测试用例 / 功能验证' },
  { name: 'research-reviewer', domain: 'research', role: '研究复核：交叉验证结论' },
]
const check = Tpl.checkTeamAgainstTemplate(team, 'research')
t('编制考虑岗位已有人', check.present.includes('auditor') || check.ok)
// 这条只关心「有没有跨域」，不关心编制齐不齐
// （该测试团队只放了 2 人，research 模板要 3 人，必然不齐全）
t('不报跨域（因为有 research 域的复核）', check.crossDomain.length === 0,
  JSON.stringify(check.crossDomain))

// 只有 software 域的 auditor 时，仍应报跨域
const onlySw = [
  { name: 'auditor', domain: 'software', role: '测试用例 / 功能验证' },
]
const check2 = Tpl.checkTeamAgainstTemplate(onlySw, 'research')
t('只有 software 域 auditor 时报跨域', check2.crossDomain.length === 1,
  JSON.stringify(check2.crossDomain.map((x) => `${x.role}←${x.member}(${x.domain})`)))

console.log('\n' + '='.repeat(72))
console.log('  真实团队核对')
console.log('='.repeat(72))
const Store = await import(pathToFileURL(ORCH + 'localStore.mjs').href)
for (const tm of Store.listTeams()) {
  const mem = (tm.members || []).filter((m) => m.status !== 'retired' && m.status !== 'failed')
  const inf = Tpl.inferKindByDomain(mem)
  // 与 index.js 一致：场景登记优先（这里没有 registry，只能按域推断，仅作展示）
  const kind = inf.kind || 'general'
  const c = Tpl.checkTeamAgainstTemplate(mem, kind)
  console.log(`  ${String(Tpl.cleanTeamName(tm.name, kind)).slice(0, 22).padEnd(24)} ${kind.padEnd(9)} ${c.ok ? '齐全' : '缺' + c.missing.length} ${c.domainClean ? '域匹配' : '跨域 ' + c.crossDomain.length}`)
}
Store.close()

console.log(`\n结果：pass=${pass} fail=${fail}`)
process.exit(fail > 0 ? 1 : 0)
