/**
 * 验证团队模式的 AI 入口（tool 面）与用户入口（command 面）。
 *
 * 这两条入口是「插件能被真正用上」的前提：
 *   此前只有 HTTP + 面板，AI 调不到、用户不开面板用不了。
 *
 * 断言分三层：
 *   1. 底层数据函数能跑出真实结果（不是空壳）
 *   2. command 面：子命令分发正确、错误有明确提示
 *   3. tool 面：defineTool 契约合法、execute/render 可跑
 */
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'
import { existsSync } from 'node:fs'

const HERE = 'D:/软件/DSH/用户数据/ai-team-console/lib/orchestrator/'
const TT = await import(pathToFileURL(join(HERE, 'teamTools.mjs')).href)

let pass = 0
let fail = 0
const t = (n, c, d) => {
  if (c) { pass++; console.log(`  ✓ ${n}${d ? ' :: ' + d : ''}`) }
  else { fail++; console.log(`  ✗ ${n}${d ? ' :: ' + d : ''}`) }
}

console.log('[1] 底层数据函数')

const teams = TT.teamOverview()
t('teamOverview 返回数组', Array.isArray(teams))
t('每项带 id/name/members/maxMembers/bound',
  teams.every((x) => x.id && x.name !== undefined
    && typeof x.members === 'number'
    && typeof x.maxMembers === 'number'
    && typeof x.bound === 'number'))
t('bound 不超过 members', teams.every((x) => x.bound <= x.members))

const tpls = TT.listTemplates()
t('模板 5 种', tpls.length === 5, String(tpls.length))
t('software 编制 6 人', tpls.find((x) => x.kind === 'software')?.size === 6)
t('每种模板都有 roles', tpls.every((x) => Array.isArray(x.roles) && x.roles.length > 0))
t('每个角色有 title 与 duty',
  tpls.every((x) => x.roles.every((r) => r.title && r.duty)))

const members = teams.length ? TT.teamMembers(teams[0].id) : []
t('teamMembers 返回数组', Array.isArray(members))
t('成员带 canWork 布尔',
  members.every((m) => typeof m.canWork === 'boolean'))
t('canWork 与 session 一致',
  members.every((m) => m.canWork === Boolean(m.session)))

const match = TT.matchTask('重构后端接口并补齐单元测试')
t('matchTask 识别为 software', match.taskKind === 'software', match.taskKind)
t('matchTask 有置信度', typeof match.confidence === 'number')
t('matchTask 给并发建议', typeof match.concurrencyHint === 'number')

console.log('\n[2] command 面')

const cases = [
  ['', 'success', '空参数=看状态'],
  ['status', 'success', 'status'],
  ['help', 'success', 'help'],
  ['templates', 'success', 'templates'],
  ['bogus', 'error', '未知子命令要报错'],
]
for (const [input, want, label] of cases) {
  const r = TT.handleTeamCommand({ rawInput: input })
  t(`/team ${input || '(空)'}（${label}）`, r.kind === want, r.kind)
}

const noId = TT.handleTeamCommand({ rawInput: 'members' })
t('members 缺 id 要报错', noId.kind === 'error')
t('错误里给用法', noId.text.includes('/team'))

const noTask = TT.handleTeamCommand({ rawInput: 'match' })
t('match 缺任务要报错', noTask.kind === 'error')

const matchCmd = TT.handleTeamCommand({ rawInput: 'match 调研竞品定价出对比报告' })
t('match 走通', matchCmd.kind === 'success' && matchCmd.text.includes('研究'),
  matchCmd.text.split('\n')[0])

// 命令处理不能因为内部异常把进程带崩
const weird = TT.handleTeamCommand({ rawInput: 'members ../../../etc/passwd' })
t('异常 id 不崩、给可读结果', weird.kind === 'success' || weird.kind === 'error')

console.log('\n[3] tool 面')

const defineTool = await TT.loadDefineTool()
t('loadDefineTool 返回函数', typeof defineTool === 'function',
  defineTool ? 'ok' : '宿主未提供 dsh-tools，工具面降级')

if (typeof defineTool === 'function') {
  const reg = []
  const n = TT.registerTools({ tools: { register: (x) => reg.push(x) } }, defineTool)
  t('注册 4 个工具', n === 4, String(n))
  const names = reg.map((x) => x.name).sort()
  t('工具名齐全',
    JSON.stringify(names) === JSON.stringify(['team_match', 'team_members', 'team_status', 'team_templates']),
    names.join(','))

  for (const tool of reg) {
    t(`${tool.name} 有 description`, Boolean(tool.description))
    t(`${tool.name} 有 parameters 对象`, typeof tool.parameters === 'object')
    t(`${tool.name} 有 output.schema`, Boolean(tool.output && tool.output.schema))
    t(`${tool.name} 有 output.render`, typeof (tool.output || {}).render === 'function')
  }

  // execute 实跑
  const byName = Object.fromEntries(reg.map((x) => [x.name, x]))
  const s = await byName.team_status.execute({}, {})
  t('team_status.execute 返回 ok', s && s.ok === true)
  t('team_status 返回 count 与 teams', typeof s.count === 'number' && Array.isArray(s.teams))

  const tt = await byName.team_templates.execute({}, {})
  t('team_templates 返回 5 种', tt.templates.length === 5)

  const mm = await byName.team_match.execute({ task: '重构后端接口' }, {})
  t('team_match 返回 taskKind', Boolean(mm.taskKind), mm.taskKind)

  // render 契约：必须是 [{type:'text',text}]
  for (const tool of reg) {
    const args = tool.name === 'team_members' && teams.length ? { teamId: teams[0].id }
      : tool.name === 'team_match' ? { task: '测试' } : {}
    const out = await tool.execute(args, {})
    const r = tool.output.render(args, out)
    const okShape = Array.isArray(r) && r.length > 0
      && r[0].type === 'text' && typeof r[0].text === 'string'
    t(`${tool.name}.render 返回 text 块`, okShape)
  }
} else {
  console.log('  ~ 跳过 tool 断言：宿主 dsh-tools 不可用（已降级，不影响命令面）')
}

console.log('\n[4] 团队 kind 与编制（曾因写死 general 全算错）')

// 曾经的 bug：teamOverview 把 kind 写死 'general'，
// 于是 software 的 6 人团队按 3 人模板算，全员被判「缺 3 个角色」。
const TplMod = await import(pathToFileURL(join(HERE, 'teamTemplates.mjs')).href)
const TPL_SIZE = {}
for (const k of Object.keys(TplMod.TEAM_TEMPLATES)) {
  TPL_SIZE[k] = TplMod.templateFor(k).roles.length
}

const ov2 = TT.teamOverview()
t('每个团队都带 kind', ov2.every((x) => typeof x.kind === 'string' && x.kind.length > 0))
t('每个团队都带 kindLabel', ov2.every((x) => typeof x.kindLabel === 'string'))
t('每个团队都带编制字段',
  ov2.every((x) => typeof x.rosterFilled === 'number'
    && typeof x.rosterTotal === 'number'
    && typeof x.rosterComplete === 'boolean'))
t('rosterTotal 与模板人数一致',
  ov2.every((x) => x.rosterTotal === (TPL_SIZE[x.kind] ?? 3)),
  ov2.map((x) => `${x.kind}:${x.rosterTotal}`).join(' '))
t('rosterFilled 不超过 rosterTotal',
  ov2.every((x) => x.rosterFilled <= x.rosterTotal))

// matchTask 也要带上真实 kind，否则「类型一致」加分永远拿不到
const mm2 = TT.matchTask('重构后端接口补单元测试')
t('matchTask 推荐项带 kind', !mm2.recommend || typeof mm2.recommend.kind === 'string',
  mm2.recommend && mm2.recommend.kind)
if (mm2.recommend) {
  t('匹配团队 kind 与任务类型对齐（无同类时才回落）',
    mm2.recommend.kind === mm2.taskKind || !ov2.some((x) => x.kind === mm2.taskKind),
    `task=${mm2.taskKind} team=${mm2.recommend.kind}`)
}

// 成员名单一致性：listTeams 必须与 listMembers 给出同一份名单。
// 曾经 listTeams 直查 member.team_id（迁移前的遗留列），而 listMembers 查
// employment 雇佣关系，两者不一致 —— 面板显示研究组 4 人、实际雇佣 6 人，
// auditor 被漏掉，编制误报「缺复核」。
const StoreMod = await import(pathToFileURL(join(HERE, 'localStore.mjs')).href)
let rosterConsistent = true
let rosterDetail = ''
for (const team of StoreMod.listTeams()) {
  const viaTeams = (team.members || []).map((m) => m.name).sort().join(',')
  const viaMembers = StoreMod.listMembers(team.id).map((m) => m.name).sort().join(',')
  if (viaTeams !== viaMembers) {
    rosterConsistent = false
    rosterDetail = `${team.name}: listTeams=${viaTeams} listMembers=${viaMembers}`
    break
  }
}
t('listTeams 与 listMembers 名单一致', rosterConsistent, rosterDetail)

// crossDomain 必须是对象数组（曾被误当字符串 join 出 [object Object]）
const t7 = ov2.find((x) => x.crossDomain && x.crossDomain.length)
if (t7) {
  t('crossDomain 是对象数组', typeof t7.crossDomain[0] === 'object'
    && typeof t7.crossDomain[0].role === 'string', JSON.stringify(t7.crossDomain[0]))
  t('domainClean 与 crossDomain 互斥',
    t7.domainClean === (t7.crossDomain.length === 0))
}

console.log('\n[5] inject 声明（Cordis 硬要求）')
const idxMod = await import(pathToFileURL(join(HERE, '..', 'index.js')).href)
t('index 导出 inject 数组', Array.isArray(idxMod.inject), JSON.stringify(idxMod.inject))
for (const need of ['webServer', 'commands', 'tools']) {
  t(`inject 声明了 ${need}`, idxMod.inject.includes(need))
}

console.log(`\n结果：pass=${pass} fail=${fail}`)
process.exit(fail > 0 ? 1 : 0)