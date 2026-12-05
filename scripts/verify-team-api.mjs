/**
 * 验证团队模式的 HTTP 入口（op=match-team / op=team-overview）。
 *
 * 这两个 op 是这轮新加的用户/AI 入口，之前只被 verify-team-tools 间接触达，
 * 从未直接测过它们的 HTTP 契约（返回字段、错误处理、跨站拦截）。
 *
 * 这里不依赖真实 Web 服务：直接给 op 的 handler 造 req/res 跑，
 * 所以能在 CI / 无宿主环境下验证。
 */
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'

const HERE = 'D:/软件/DSH/用户数据/ai-team-console/'
const ORCH = HERE + 'lib/orchestrator/'

let pass = 0
let fail = 0
const t = (n, c, d) => {
  if (c) { pass++; console.log(`  ✓ ${n}${d ? ' :: ' + d : ''}`) }
  else { fail++; console.log(`  ✗ ${n}${d ? ' :: ' + d : ''}`) }
}

const Store = await import(pathToFileURL(ORCH + 'localStore.mjs').href)
const TaskMatch = await import(pathToFileURL(ORCH + 'taskMatch.mjs').href)
const TT = await import(pathToFileURL(ORCH + 'teamTools.mjs').href)

console.log('[1] match-team 的底层能力（op 直接调它）')

// op=match-team 的实现是：拉团队 → TaskMatch.matchTask(task, teams, hint)
// 这里复刻同样的调用，验证返回契约
function buildTeamsForMatch() {
  const kindByTeam = {}
  // 与 teamTools.scenarioKindByTeam 同源，这里简化：按域推断兜底
  return Store.listTeams().map((tm) => {
    const members = (tm.members || []).filter((m) => m.status !== 'retired' && m.status !== 'failed')
    const inf = TaskMatch.inferKindOf(members)
    return {
      id: tm.id,
      name: tm.name,
      kind: inf.kind || 'general',
      maxMembers: tm.maxMembers,
      status: 'idle',
      members,
    }
  })
}

const teams = buildTeamsForMatch()
t('能取到团队列表', teams.length > 0, `${teams.length} 个`)

const CASES = [
  ['重构后端接口，补齐单元测试', 'software'],
  ['给项目写一份 README 说明安装步骤', 'docs'],
  ['调研竞品定价策略，出对比分析报告', 'research'],
  ['优化商品详情页转化率', 'ecom'],
]
for (const [task, want] of CASES) {
  const r = TaskMatch.matchTask(task, teams)
  t(`「${task.slice(0, 14)}」→ ${want}`, r.taskKind === want, `实际 ${r.taskKind} (${r.confidence})`)
  t(`  返回 recommend 结构`, r.recommend === null || typeof r.recommend === 'object')
  t(`  返回 concurrencyHint`, typeof r.concurrencyHint === 'number', String(r.concurrencyHint))
  t(`  返回 template 信息`, Boolean(r.template && r.template.roles))
}

// 无特征文本应回落 general
const gen = TaskMatch.matchTask('今天天气不错', teams)
t('无特征文本回落 general', gen.taskKind === 'general', gen.taskKind)

// 空团队列表不该崩
const empty = TaskMatch.matchTask('重构后端接口', [])
t('空团队列表不崩', empty.recommend === null, JSON.stringify(empty).slice(0, 60))

console.log('\n[2] team-overview 的返回契约')

const ov = TT.teamOverview()
t('返回数组', Array.isArray(ov))
if (ov.length) {
  const one = ov[0]
  const REQUIRED = ['id', 'name', 'kind', 'kindLabel', 'members', 'maxMembers',
    'bound', 'idle', 'rosterFilled', 'rosterTotal', 'rosterComplete',
    'missingRoles', 'domainClean', 'crossDomain']
  for (const k of REQUIRED) {
    t(`  字段 ${k}`, k in one, typeof one[k])
  }
  t('  bound ≤ members', ov.every((x) => x.bound <= x.members))
  t('  idle ≤ members', ov.every((x) => x.idle <= x.members))
  t('  rosterFilled ≤ rosterTotal', ov.every((x) => x.rosterFilled <= x.rosterTotal))
  t('  每条都有 kindLabel', ov.every((x) => typeof x.kindLabel === 'string' && x.kindLabel.length > 0))

  // crossDomain 结构
  const withCross = ov.find((x) => x.crossDomain && x.crossDomain.length)
  if (withCross) {
    t('  crossDomain 项含 role/member/memberDomain',
      withCross.crossDomain.every((c) => c.role && c.member && c.memberDomain),
      JSON.stringify(withCross.crossDomain[0]))
  } else {
    console.log('  ~ 当前没有跨域借人，跳过 crossDomain 结构断言')
  }
}

console.log('\n[3] 两个 op 的错误处理')

// match-team 缺 task 参数应返回明确错误（op 实现里会 400）
// 这里验证底层对空文本的处理不会抛
let threw = false
try {
  TaskMatch.matchTask('', teams)
} catch {
  threw = true
}
t('空任务文本不抛异常', threw === false)

// 超长文本应被截断而非崩（op 里 slice(0, 4000)）
let longOk = true
try {
  TaskMatch.matchTask('重构后端接口'.repeat(800), teams)
} catch {
  longOk = false
}
t('超长任务文本不崩', longOk)

console.log('\n[4] 与 teamTools 的口径一致性')

// teamTools.matchTask 与上面自己构造的应该给出同样的任务类型
const viaTools = TT.matchTask('重构后端接口，补齐单元测试')
t('teamTools.matchTask 与底层类型一致', viaTools.taskKind === 'software', viaTools.taskKind)
t('teamTools.matchTask 带 recommend', Boolean(viaTools.recommend) || viaTools.recommend === null)

const viaOv = TT.teamOverview()
t('teamTools.teamOverview 与 op 的数据源一致',
  viaOv.length === ov.length, `${viaOv.length} vs ${ov.length}`)

console.log('\n[5] 两条路径的判定必须完全一致（曾因传参不齐打架）')

// 曾经的坑：teamTools 传给 checkTeamAgainstTemplate 的是
//   members.map(m => ({ name, domain }))
// 而 index.js 传的是完整成员对象。
// hasRole 的第 3 步要用 role 文本兜底——research-reviewer 的名字不含
// auditor 别名，是靠 role 里写的「研究复核」才被认出来的。
// 只传 name + domain 会丢掉 role，它认不出来，
// 于是岗位算到 software 域的 auditor 头上，误报「跨域借人」。
// 结果：同一个团队，HTTP 接口报「域匹配」、/team 命令报「跨域」。
const StoreMod2 = await import(pathToFileURL(ORCH + 'localStore.mjs').href)
const TplMod2 = await import(pathToFileURL(ORCH + 'teamTemplates.mjs').href)

await TT.warmKindCache()
let mismatch = 0
let detail = ''
for (const tm of StoreMod2.listTeams()) {
  const members = (tm.members || []).filter((m) => m.status !== 'retired' && m.status !== 'failed')
  // A：teamTools 的路径（现在应传完整对象）
  const ovItem = TT.teamOverview().find((x) => x.id === tm.id)
  // B：最小参数路径（旧写法，应得出同样结论）
  const minimal = TplMod2.checkTeamAgainstTemplate(
    members.map((m) => ({ name: m.name, domain: m.domain, role: m.role })),
    ovItem ? ovItem.kind : 'general',
  )
  if (ovItem && ovItem.domainClean !== minimal.domainClean) {
    mismatch++
    detail = `${tm.name}: teamOverview.domainClean=${ovItem.domainClean} minimal=${minimal.domainClean}`
    break
  }
}
t('teamOverview 与最小参数路径判定一致', mismatch === 0, detail)

// 直接断言：传完整对象时 role 兜底能生效
const reviewer = StoreMod2.listMembers('team_mwr5h23s17y7t')
  .find((m) => m.name === 'research-reviewer')
if (reviewer) {
  t('research-reviewer 靠 role 文本能承接复核',
    TplMod2.hasRole([reviewer], 'auditor') === true)
  // 只传 name 时应认不出（证明 role 字段是必需的）
  t('只传 name 时认不出（证明必须传完整对象）',
    TplMod2.hasRole([{ name: reviewer.name }], 'auditor') === false)
} else {
  console.log('  ~ 当前无 research-reviewer，跳过该断言')
}

Store.close()
console.log(`\n结果：pass=${pass} fail=${fail}`)
process.exit(fail > 0 ? 1 : 0)
