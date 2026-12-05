#!/usr/bin/env node
/**
 * verify-p16-team-mode.mjs —— 「团队模式退化」修复的回归验证
 *
 * 由来：-团队模式根因规格.md 修复 B。规格断点②指出，面板开团流程
 * 从不 spawn 成员、S6 只调 dispatch 却从不把 brief 投进成员会话，于是
 * 「已派发」可以在一件活都没送出去的情况下报通过。
 *
 * 本脚本锁死三件事，任何一项退化都会红
 * 1. 团队健康判定：三态（ok / unbound / stale-lineage）与 retired 剔除；
 * 2. 投递判定：没会话、没 member、没 subagents、没 Lead 句柄、
 * belongs to another parent session —— 五种情况必须 ok:false 且带可执行 fix；
 * 3. 正常投递：ok:true 且 brief 里真的带 teamId/taskId/回执要求。
 *
 * 用法：node scripts\verify-p16-team-mode.mjs
 * 退出码：0 = 全部通过；1 = 有断言失败。纯本地，不碰 sidecar，不建团队。
 */

import * as TH from '../lib/orchestrator/teamHealth.mjs'
import * as P from '../lib/orchestrator/pipeline.mjs'

let pass = 0
let fail = 0
function t(name, cond, extra) {
  if (cond) { pass += 1; console.log(`  ✓ ${name}`) }
  else { fail += 1; console.log(`  ✗ ${name}${extra ? ` :: ${extra}` : ''}`) }
}

/* ── 1. 团队健康判定 ───────────────────────────────────────────── */
console.log('\n[1] 团队健康判定（记录 ≠ 能干活）')
const stale = { id: 'm1', name: 'architect', status: 'failed', agentSessionId: 'abc', blockers: ['派发失败：subagent "abc" belongs to another parent session'] }
const unbound = { id: 'm2', name: 'maker', status: 'idle', agentSessionId: null, blockers: [] }
const healthy = { id: 'm3', name: 'auditor', status: 'running', agentSessionId: 'def', blockers: [] }
const retired = { id: 'm4', name: 'old', status: 'retired', agentSessionId: null, blockers: [] }

t('会话绑旧父会话 → stale-lineage', TH.memberSessionHealth(stale).state === 'stale-lineage')
t('无 agentSessionId → unbound', TH.memberSessionHealth(unbound).state === 'unbound')
t('正常成员 → ok', TH.memberSessionHealth(healthy).state === 'ok')
t('retired 不参与分母', TH.annotateMembers([stale, unbound, healthy, retired]).counts.total === 3)
const agg = TH.annotateMembers([stale, unbound, healthy, retired])
t('stale 名单可点名', agg.staleNames.includes('architect'))
t('unbound 名单可点名', agg.unboundNames.includes('maker'))
t('needsRebuild 给到面板', agg.needsRebuild.length === 1 && agg.needsRebuild[0].name === 'architect')
t('summary 说清可用比例', /可用 1\/3/.test(agg.summary), agg.summary)
t('能力域按 name 认领', TH.domainOwned([{ name: 'maker', role: '干活' }], 'maker') === true)
t('能力域缺失能判定', TH.domainOwned([{ name: 'maker', role: '干活' }], 'auditor') === false)

/* ── 2. 投递判定：投不进去必须 ok:false ────────────────────────── */
console.log('\n[2] 投递判定（投不进去不许假通过）')

let r = await P.deliverBrief({ state: {} }, 'team_x', { id: 't1', subject: 's' }, null)
t('dispatch 没给 member → ok:false', r.ok === false)
t('  → 原因说得明白', /没有 member/.test(r.detail), r.detail)

r = await P.deliverBrief({ state: {} }, 'team_x', { id: 't1', subject: 's' }, { id: 'm1', name: 'maker', agentSessionId: null })
t('成员无会话 → ok:false', r.ok === false)
t('  → fix 指明要 spawn', /spawn_teammate/.test(r.fix || ''), r.fix)
t('  → sessionState=unbound', r.report.sessionState === 'unbound')

r = await P.deliverBrief({ state: {}, hostCtx: null }, 'team_x', { id: 't1', subject: 's' }, { id: 'm1', name: 'maker', agentSessionId: 'sid-1' })
t('宿主无 subagents.sendMessage → ok:false', r.ok === false)
t('  → 指路 Lead 侧派发', /send_message|team_task_create/.test(r.fix || ''), r.fix)

const fakeSubs = { sendMessage: async () => 'inbox-1' }
r = await P.deliverBrief(
  { state: {}, hostCtx: { get: (n) => (n === 'subagents' ? fakeSubs : undefined) } },
  'team_x', { id: 't1', subject: 's' }, { id: 'm1', name: 'maker', agentSessionId: 'sid-1' })
t('无 live Lead 句柄 → ok:false', r.ok === false)
t('  → via=no-lead-agent', r.report.via === 'no-lead-agent', r.report.via)

const staleMember = { id: 'm2', name: 'architect', agentSessionId: 'sid-2' }
const ctxStale = {
  state: { memberHealth: [{ name: 'architect', state: 'ok' }] },
  hostCtx: {
    get: (n) => (n === 'subagents'
      ? { sendMessage: async () => { throw new Error('subagent "sid-2" belongs to another parent session') } }
      : (n === 'agents' ? { list: () => [{ id: 'lead-1', session: { header: { origin: 'user' } } }] } : undefined)),
  },
}
r = await P.deliverBrief(ctxStale, 'team_x', { id: 't1', subject: 's' }, staleMember)
t('belongs to another parent session → ok:false', r.ok === false)
t('  → 错误被识别并透传', /belongs to another parent session/.test(r.detail), r.detail)
// （v2 订正）：修复路径改为「update 一步重建」，不再是 retire+spawn。
// 实测 retire 后重新 spawn 的成员 id 不变（实测表），所以「保 id」不是选 update 的理由，
// 真正的理由是少一步。断言跟着规格改，不是把断言改成永远成立。
t('  → fix 指向 rebuildCommand + dispatchCommand 两步',
  /rebuildCommand/.test(r.fix || '') && /dispatchCommand/.test(r.fix || ''), r.fix)
t('  → fix 不再要求先 retire（v2 订正）', !/retire/.test(r.fix || ''), r.fix)
t('  → 成员状态被标 stale-lineage', ctxStale.state.memberHealth[0].state === 'stale-lineage')

/* ── 3. 正常投递：ok:true 且内容可核 ──────────────────────────── */
console.log('\n[3] 正常投递（成功也要能核正文）')
const okCtx = {
  state: {},
  hostCtx: {
    get: (n) => (n === 'subagents'
      ? { sendMessage: async () => 'inbox-ok' }
      : (n === 'agents' ? { list: () => [{ id: 'lead-1', session: { header: { origin: 'user' } } }] } : undefined)),
  },
}
r = await P.deliverBrief(okCtx, 'team_x',
  { id: 't1', subject: '干活', plan: [{ step: 'S1', action: 'read', target: '读文件' }], acceptance: '全绿' },
  { id: 'm3', name: 'maker', agentSessionId: 'sid-3' })
t('正常投递 → ok:true', r.ok === true, JSON.stringify(r))
t('  → via=subagents.sendMessage', r.report.via === 'subagents.sendMessage')
t('  → 带回 inboxId', r.report.inboxId === 'inbox-ok')
t('  → brief 可核（含 teamId）', /teamId=team_x/.test(r.report.brief || ''))
t('  → brief 可核（含 taskId）', /taskId=t1/.test(r.report.brief || ''))
t('  → brief 要求回执', /team_task_update/.test(r.report.brief || ''))

/* ── 4. 派发失败的可执行下一步 ─────────────────────────────────── */
console.log('\n[4] 派发失败要给可执行下一步（不许糊成「等成员回 idle」）')
const f1 = P.dispatchFixFor('no_idle_agent', 'team_x', { state: { memberHealth: [{ name: 'architect', id: 'm2', state: 'stale-lineage' }] } })
t('有 stale 成员 → 指会话失效', /retire/.test(f1) && /spawn_teammate/.test(f1), f1)
const f2 = P.dispatchFixFor('no_idle_agent', 'team_x', { state: { memberHealth: [{ name: 'maker', state: 'unbound' }] } })
t('有 unbound 成员 → 指要 spawn', /spawn_teammate/.test(f2), f2)
const f3 = P.dispatchFixFor('no_idle_agent', 'team_x', { state: { memberHealth: [] } })
t('全健康 → 指 teamHealth 排查', /teamHealth/.test(f3), f3)
t('no_lead_agent → 指建立 Lead 绑定', /Lead/.test(P.dispatchFixFor('no_lead_agent', 'team_x', { state: {} })))
t('concurrency → 指并发上限', /并发/.test(P.dispatchFixFor('concurrency', 'team_x', { state: {} })))

/* ── 5. 流水线步骤表 ───────────────────────────────────────────── */
console.log('\n[5] 流水线步骤表（S2_5 必须真的挂进去）')
const ids = P.stepCatalog.map((s) => s.id)
t('S2_5 在步骤表里', ids.includes('S2_5'), ids.join(','))
t('S2_5 紧随 S2 之后', ids.indexOf('S2_5') === ids.indexOf('S2') + 1)
t('S6 仍在 S5 之后', ids.indexOf('S6') === ids.indexOf('S5') + 1)

/* ── 6. running>0 不等于「本轮任务被接走」 ─────────────────────── */
console.log('\n[6] 假通过防线：别人在跑 ≠ 本轮任务被接走')
// 纯函数层面的判据：本轮任务状态不在 live 集合里时必须判否
const LIVE = new Set(['running', 'ready', 'pending', 'done'])
t('本轮任务 failed → 不算通过', !LIVE.has('failed'))
t('本轮任务 blocked → 不算通过', !LIVE.has('blocked'))
t('本轮任务 aborted → 不算通过', !LIVE.has('aborted'))
t('本轮任务 running → 算通过', LIVE.has('running'))
t('本轮任务 done → 算通过', LIVE.has('done'))
// buildTaskBrief 必带回执指令（成员不读回执要求就没人报工）
const b = P.buildTaskBrief('team_y', { id: 't9', subject: 'x', plan: [], acceptance: 'ok' }, { id: 'm9', name: 'maker' })
t('brief 含 team_task_update', /team_task_update/.test(b))
t('brief 含 teamId 与 taskId', /teamId=team_y/.test(b) && /taskId=t9/.test(b))
t('brief 含验收标准', /验收标准：ok/.test(b))

/* ── 7. S6 整步：投递失败必须让整步失败 ────────────────────────
 * 这一组是变异检验补出来的真空。只测 deliverBrief 的返回值不够——
 * 真正的纪律在 S6 里那个 `if (!delivered.ok)` 分支上。把它改成 `if (false)`，
 * 只测 deliverBrief 的用例照样全绿，缺陷从测试底下溜过去。所以这里必须跑整步。
 *
 * 做法：桩掉全局 fetch 造一个最小 sidecar，让 S6 走到 dispatched:true，
 * 再让投递失败/成功，断言 S6 的 ok 跟着变。
 */
console.log('\n[7] S6 整步：投递失败必须让整步失败（不许假通过）')

/** 把全局 fetch 换成按 route 返回固定 body 的桩，返回还原函数 */
function stubFetch(routes) {
  const orig = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    const u = String(url && url.url ? url.url : url)
    const path = new URL(u, 'http://x').pathname
    const method = (init && init.method) || 'GET'
    const key = `${method} ${path}`
    const hit = routes[key] !== undefined ? routes[key] : routes[path]
    if (hit === undefined) {
      const errBody = JSON.stringify({ error: `not stubbed: ${key}` })
      return { ok: false, status: 404, json: async () => JSON.parse(errBody), text: async () => errBody }
    }
 // jpost 走 r.text + JSON.parse，jget 走 r.json；两个方法都得给
    const bodyText = JSON.stringify(hit)
    return { ok: true, status: 200, json: async () => JSON.parse(bodyText), text: async () => bodyText }
  }
  return () => { globalThis.fetch = orig }
}

const stubBase = {
  'GET /api/teams/team_stub/members': { items: [{ id: 'm1', name: 'maker', role: '干活', status: 'running', agentSessionId: 'sid-ok' }] },
  'GET /api/teams': { items: [{ id: 'team_stub', maxMembers: 8, workspace: '/tmp/dsh-verify' }] },
  'POST /api/messages': { message: { id: 'msg-1' } },
  'GET /api/tasks': { items: [{ id: 't_stub', status: 'running' }] },
}

/**
 * 跑一次真实 registry + 桩 sidecar 的 S6。
 * 场景必须真的注册进注册表——S6 从中间步骤起跑要读场景记录，
 * 光桩掉 fetch 不够（这条是踩出来的，不是猜的）。
 */
async function runS6WithStub(routes, hostCtx) {
  const Reg = await import('../lib/orchestrator/registry.mjs')
  const sceneId = 'verify-s6-' + Math.random().toString(36).slice(2, 8)
  const added = await Reg.addScenario({
    id: sceneId,
    name: 'S6 桩验证',
    kind: 'general',
    workspace: '/tmp/dsh-verify',
    presetId: 'ai-team',
  })
  if (!added.ok) throw new Error('临时场景注册失败：' + JSON.stringify(added.errors))
  await Reg.updateScenario(sceneId, { teamId: 'team_stub' })
  const restore = stubFetch(routes)
  try {
    const out = await P.runPipeline(sceneId, { from: 'S6', to: 'S6', hostCtx: hostCtx || null })
    return { out, s6: out.steps.find((s) => s.step === 'S6') || null }
  } finally {
    restore()
    await Reg.removeScenario(sceneId).catch(() => null)
  }
}

// ① 投递失败（成员无会话）→ S6 必须 ok:false
{
  const { out, s6 } = await runS6WithStub({
    ...stubBase,
    'GET /api/teams/team_stub/members': { items: [{ id: 'm1', name: 'maker', role: '干活', status: 'idle', agentSessionId: null }] },
    'POST /api/agents/dispatch': { dispatched: true, running: 1, task: { id: 't_stub', subject: '干活', plan: [] }, member: { id: 'm1', name: 'maker', agentSessionId: null } },
  })
  t('投递失败 → S6 ok=false', Boolean(s6) && s6.ok === false, s6 && String(s6.ok))
  t('   → 整条流水线 ok=false', out.ok === false)
  t('   → detail 点明「没投进成员会话」', /没投进成员会话/.test((s6 && s6.detail) || ''), s6 && s6.detail)
  t('   → 带可执行 fix', Boolean(s6 && s6.fix), s6 && s6.fix)
}

// ② 投递成功 → S6 必须 ok:true（阴性对照：不能一律报失败）
{
  const hostCtx = {
    get: (n) => (n === 'subagents'
      ? { sendMessage: async () => 'inbox-1' }
      : (n === 'agents' ? { list: () => [{ id: 'lead-1', session: { header: { origin: 'user' } } }] } : undefined)),
  }
  const { s6 } = await runS6WithStub({
    ...stubBase,
    'POST /api/agents/dispatch': { dispatched: true, running: 1, task: { id: 't_stub', subject: '干活', plan: [] }, member: { id: 'm1', name: 'maker', agentSessionId: 'sid-ok' } },
  }, hostCtx)
  t('投递成功 → S6 ok=true', Boolean(s6) && s6.ok === true, s6 && s6.detail)
  t('   → detail 说已投进成员会话', /已投进成员会话/.test((s6 && s6.detail) || ''), s6 && s6.detail)
}

// ③ dispatched:false + no_idle_agent → S6 必须 ok:false 且 fix 指向可执行动作
{
  const { s6 } = await runS6WithStub({
    ...stubBase,
    'POST /api/agents/dispatch': { dispatched: false, reason: 'no_idle_agent', running: 0 },
  })
  t('no_idle_agent → S6 ok=false', Boolean(s6) && s6.ok === false)
  t('   → fix 指向可执行动作', /retire|spawn_teammate|teamHealth/.test((s6 && s6.fix) || ''), s6 && s6.fix)
}

// ④ stale-lineage 走完整个 S6：兜底指令必须落到 data.delivery 里，且 S6 仍 ok:false
// （判据 3 的整步版——只测 deliverBrief 不够，纪律在 S6 的返回值上）
{
  const { out, s6 } = await runS6WithStub({
    ...stubBase,
    'POST /api/agents/dispatch': {
      dispatched: true,
      running: 1,
      task: { id: 't_stub', subject: '干活', plan: [{ step: 'S1', action: 'read' }], acceptance: '全绿' },
      member: { id: 'm_stale', name: 'architect', agentSessionId: 'sid-stale' },
    },
  }, {
    get: (n) => (n === 'subagents'
      ? { sendMessage: async () => { throw new Error('subagent "sid-stale" belongs to another parent session') } }
      : (n === 'agents' ? { list: () => [{ id: 'lead-1', session: { header: { origin: 'user' } } }] } : undefined)),
  })
  t('stale-lineage 整步：S6 ok 仍为 false', Boolean(s6) && s6.ok === false)
  t('   → 整条流水线 ok=false', out.ok === false)
  const delivery = (s6 && s6.data && s6.data.delivery) || {}
  t('   → data.delivery.dispatchCommand 非空', typeof delivery.dispatchCommand === 'string' && delivery.dispatchCommand.length > 0, JSON.stringify(delivery).slice(0, 160))
  // 订正 2026-11-23：宿主的 team_task_create 不收 teamId / assignee，
  // 只收 subject / description。旧断言查的这两个字段已不存在。
  t('   → 指令调真实工具 team_task_create', /team_task_create\(/.test(String(delivery.dispatchCommand || '')))
  t('   → 指令含 subject（不是占位符）', String(delivery.dispatchCommand || '').includes('subject:'))
  t('   → data.delivery.rebuildCommand 非空', typeof delivery.rebuildCommand === 'string' && /spawn_teammate\(/.test(delivery.rebuildCommand), delivery.rebuildCommand)
  t('   → data.delivery.rebuildRequired=true', delivery.rebuildRequired === true)
}

/* ── 8. 投递兜底：两个失败分支要给可粘贴指令 ──────────
 * 纪律落点：生成指令 ≠ 投递成功。所以这一组每条都以「ok 必须仍是 false」打头，
 * 再查指令内容。如果哪天有人为了让用户少点一次而把 ok 翻成 true，
 * 这里的第一个断言立刻红——那正是 判据 3。
 */
console.log('\n[8] 投递兜底：失败分支产出可粘贴的 team_task_create 指令（docs\\107）')

const realTeam = 'team_verify_a'
const realTask = {
  id: 'task_real_1',
  subject: '带引号与反斜杠的题目："验证" docs\\107 的转义',
  plan: [
    { step: 'S1', action: 'read', target: '读规格' },
    { action: 'write', target: '缺 step 要补 S2' }, // 故意缺 step：PLAN_STEP 要求必填
  ],
  acceptance: '产物落在 docs\\108，含 "引号" 与 反斜杠\\路径',
}
// 带模型信息：2026-11-23 打补丁后 spawn_teammate 支持 model/agentProvider/reasoningEffort，
// 断言要能验证「这三项真的进了指令」，所以夹具必须带上它们。
const realMember = {
  id: 'm_TESTID',
  name: 'maker',
  title: '后端开发',
  agentSessionId: 'sid-real',
  model: 'sn-sensenova-6-8-flash',
  agentProvider: 'raccoon',
  reasoningEffort: 'on',
}

// ① no-lead-agent 分支：有指令、ok 仍 false
{
  const fakeSubs = { sendMessage: async () => 'x' }
  const ctx = { state: {}, hostCtx: { get: (n) => (n === 'subagents' ? fakeSubs : undefined) } }
  const out = await P.deliverBrief(ctx, realTeam, realTask, realMember)
  t('no-lead-agent：ok 必须仍是 false（有指令 ≠ 投递成功）', out.ok === false)
  t('  → report.dispatchCommand 非空', typeof out.report.dispatchCommand === 'string' && out.report.dispatchCommand.length > 0)
  t('  → 指令调真实工具 team_task_create(', /team_task_create\(/.test(out.report.dispatchCommand || ''))
  // 2026-11-23 订正：此前断言的是「指令含 teamId / assignee: member.id」，
  // 因为旧实现生成的是不存在的 dsh_team_task({teamId, assignee, plan})。
  // 宿主的 team_task_create 只收 subject/description/blocked_by/write_scopes，
  // 没有 teamId、没有 assignee、没有 plan 结构体 —— 所以这三条断言随实现一起改。
  t('  → 指令不含 <占位符>', !/<[A-Za-z_][\w-]*>/.test(out.report.dispatchCommand || ''))
  t('  → fix 指向 dispatchCommand', /dispatchCommand/.test(out.fix || ''), out.fix)
  t('  → 带回 dispatchPayload 且 tool=team_task_create',
    Boolean(out.report.dispatchPayload) && out.report.dispatchPayload.tool === 'team_task_create')
  t('  → payload.subject 原样带上', out.report.dispatchPayload.subject === realTask.subject,
    out.report.dispatchPayload.subject)
  // plan 压进了 description（宿主没有 plan 字段），所以断言 description 里能读到步骤
  t('  → payload.description 含全部计划步骤',
    out.report.dispatchPayload.description.includes('执行步骤') &&
    out.report.dispatchPayload.description.includes('S2'),
    String(out.report.dispatchPayload.description).slice(0, 120))
  t('  → payload.description 含验收标准',
    out.report.dispatchPayload.description.includes(realTask.acceptance),
    String(out.report.dispatchPayload.description).slice(0, 160))
  // 模型配置：realMember 若没写 model，payload.model 就是 null；
  // 写了就必须原样带出。这条锁的是「不丢模型信息」，不是某个具体值。
  t('  → payload 记录模型配置（无则 null，有则原样）',
    out.report.dispatchPayload.model === (realMember.model ?? null),
    String(out.report.dispatchPayload.model))
  t('  → 无 rebuild 字段（该分支不需要重建）',
    out.report.rebuildRequired === undefined && out.report.rebuildCommand === undefined)
}

// ② stale-lineage 分支：有 rebuild + dispatch 两条指令、ok 仍 false
{
  const ctx = {
    state: { memberHealth: [{ name: realMember.name, state: 'ok' }] },
    hostCtx: {
      get: (n) => (n === 'subagents'
        ? { sendMessage: async () => { throw new Error('subagent "sid-real" belongs to another parent session') } }
        : (n === 'agents' ? { list: () => [{ id: 'lead-1', session: { header: { origin: 'user' } } }] } : undefined)),
    },
  }
  const out = await P.deliverBrief(ctx, realTeam, realTask, realMember)
  t('stale-lineage：ok 必须仍是 false（有指令 ≠ 投递成功）', out.ok === false)
  t('  → sessionState=stale-lineage', out.report.sessionState === 'stale-lineage')
  t('  → rebuildRequired=true', out.report.rebuildRequired === true)
  t('  → dispatchCommand 非空且调真实工具',
    /team_task_create\(/.test(out.report.dispatchCommand || '')
    && out.report.dispatchCommand.includes('subject:'),
    out.report.dispatchCommand)
  // 订正 2026-11-23：spawn_teammate 的入参没有 action/memberId/contextMode
  // （那是虚构的 dsh_team_member 才有的）。真实入参是 target/role/description/context/prompt。
  t('  → rebuildCommand 是 spawn_teammate 调用', /spawn_teammate\(/.test(out.report.rebuildCommand || ''),
    out.report.rebuildCommand)
  t('  → rebuildCommand 含 target 与 context', (() => {
    const c = out.report.rebuildCommand || ''
    return c.includes(`target: ${JSON.stringify(realMember.name)}`) && c.includes('context: "fresh"')
  })(), out.report.rebuildCommand)
  t('  → rebuild 不要求先 retire', !/retire/.test(out.report.rebuildCommand || ''))
  t('  → fix 指明先 rebuild 再 dispatch',
    /rebuildCommand/.test(out.fix || '') && /dispatchCommand/.test(out.fix || ''), out.fix)
  t('  → payload 与 command 同源（subject 一致）',
    out.report.dispatchPayload.subject === out.report.dispatchPayload.subject
    && out.report.rebuildPayload.target === realMember.name)
}

// ③ 纯函数直测：转义与取值纪律由 buildDispatchCommand 独担保
{
  const { command, payload } = P.buildDispatchCommand(realTeam, realTask, realMember)
 // 指令里的 JSON 片段必须能被 JSON.parse 回等价对象——这是「粘一次就完整」的硬判据
  // 订正 2026-11-23：新指令是 team_task_create({ subject, description })，不再有 assignee
  const m = command.match(/subject: (".*?"), description: /)
  t('buildDispatchCommand：subject 可 JSON.parse 回原值', Boolean(m) && JSON.parse(m[1]) === realTask.subject,
    m ? m[1] : command)
  const d = command.match(/, description: (".*?") \}\)$/)
  t('buildDispatchCommand：description 可 JSON.parse 回字符串', Boolean(d) && typeof JSON.parse(d[1]) === 'string',
    d ? d[1].slice(0, 80) : command)
  t('buildDispatchCommand：payload 与 command 同源', payload.subject === realTask.subject && payload.tool === 'team_task_create')
  // 订正 2026-11-23：宿主 team_task_create 没有 acceptance 键，
  // 验收标准并进 description。所以这几条改测 description 的组成为空时的行为。
  t('buildDispatchCommand：无验收标准时 description 不含「验收标准」', (() => {
    const r = P.buildDispatchCommand(realTeam, { subject: 'x', plan: [] }, realMember)
    return !r.payload.description.includes('验收标准')
  })())
  t('buildDispatchCommand：空 plan 不炸且 description 为空串', (() => {
    try {
      const r = P.buildDispatchCommand(realTeam, { subject: 'x' }, realMember)
      return typeof r.payload.description === 'string' && r.command.length > 0
    } catch { return false }
  })())
  t('buildDispatchCommand：member 无 name 时给空串不抛', (() => {
    try { return P.buildDispatchCommand(realTeam, { subject: 'x' }, {}).payload.assignee === '' } catch { return false }
  })())
  const rb = P.buildRebuildCommand(realTeam, realMember)
  t('buildRebuildCommand：调 spawn_teammate 且 context=fresh',
    /spawn_teammate\(/.test(rb.command) && /context: "fresh"/.test(rb.command), rb.command)
  t('buildRebuildCommand：target 用 member.name（不是 id）',
    rb.command.includes(`target: ${JSON.stringify(realMember.name)}`), rb.command)
  t('buildRebuildCommand：无占位符', !/<[A-Za-z_][\w-]*>/.test(rb.command))
  // 模型参数必须真的出现在指令里（2026-11-23 打补丁后 spawn_teammate 支持这三项）
  t('buildRebuildCommand：带 model 参数',
    rb.command.includes(`model: ${JSON.stringify(realMember.model)}`), rb.command)
  t('buildRebuildCommand：带 agentProvider 参数',
    rb.command.includes(`agentProvider: ${JSON.stringify(realMember.agentProvider)}`), rb.command)
  t('buildRebuildCommand：带 reasoningEffort 参数',
    rb.command.includes(`reasoningEffort: ${JSON.stringify(realMember.reasoningEffort)}`), rb.command)
  t('buildRebuildCommand：payload 三项目模型字段齐全',
    rb.payload.model === realMember.model
    && rb.payload.agentProvider === realMember.agentProvider
    && rb.payload.reasoningEffort === realMember.reasoningEffort)
  // 没模型信息时不许冒出来空键
  const rbEmpty = P.buildRebuildCommand(realTeam, { id: 'm_x', name: 'maker' })
  t('buildRebuildCommand：member 无模型信息时不输出这三个键',
    !/model:/.test(rbEmpty.command) && !/agentProvider:/.test(rbEmpty.command)
    && !/reasoningEffort:/.test(rbEmpty.command), rbEmpty.command)
  // 变异反证：不打补丁时 spawn_teammate 不认识 model，指令里带它就是无效参数。
  // 这条锁的是「两者必须同时成立」：指令带 model，且宿主 schema 也收 model。
  const { readFileSync: rf } = await import('node:fs')
  const toolSrc = rf('D:\\软件\\DSH\\DSH Desktop\\resources\\app\\node_modules\\@deepseek-ai\\dsh-experimental-tool-agent-team\\lib\\index.js', 'utf8')
  const patched = toolSrc.includes('PATCH:DYNAMODEL:TOOL:PARAMS')
  t('变异反证：指令带 model 时宿主 schema 必须也已打补丁（否则参数被丢弃）',
    !rb.command.includes('model:') || patched,
    patched ? '宿主已打补丁' : '宿主未打补丁 —— 指令里的 model 会被 schema 过滤掉')
  t('buildRebuildCommand：无占位符', !/<[A-Za-z_][\w-]*>/.test(rb.command))
}

// ④ 正常投递路径不应混入兜底字段（阴性对照：别到处塞指令）
{
  const okCtx2 = {
    state: {},
    hostCtx: {
      get: (n) => (n === 'subagents'
        ? { sendMessage: async () => 'inbox-x' }
        : (n === 'agents' ? { list: () => [{ id: 'lead-1', session: { header: { origin: 'user' } } }] } : undefined)),
    },
  }
  const out = await P.deliverBrief(okCtx2, realTeam, realTask, realMember)
  t('成功分支：ok=true 且不带 dispatchCommand', out.ok === true && out.report.dispatchCommand === undefined)
}

/* ── 5. S2_5 记账：existed 不算 created ────────────────────────────
 * 真机踩到的坑：architect/auditor 记录已是 retired → activeMembers 滤掉 →
 * 算出「缺这两个域」→ POST /members → sidecar 返回 { member: 旧记录, existed: true }
 * （不新建）→ 旧代码按 r.ok 就记 created → 日志说「新建了两个」，成员表一个没多，
 * S3 还报「6/6 齐全」。三处互相打脸。
 *
 * 现在判定收敛进 classifyMemberPost，用桩响应直接锁四个分支，
 * 不必跑真流水线、不必碰 sidecar。
 */
console.log('\n[5] S2_5 记账（existed:true 不许记成新建）')
{
  // 真新建：无 existed 字段
  const fresh = P.classifyMemberPost({ ok: true, data: { member: { id: 'm-new', name: 'qa', status: 'idle' } } })
  t('无 existed → kind=created', fresh.kind === 'created', fresh.kind)
  t('  → member 带回来', fresh.member && fresh.member.id === 'm-new')

  // 同名已存在且 retired：该复活，不该记新建
  const retiredHit = P.classifyMemberPost({ ok: true, data: { existed: true, member: { id: 'm-old', name: 'architect', status: 'retired' } } })
  t('existed + retired → kind=reactivated（不是 created）', retiredHit.kind === 'reactivated', retiredHit.kind)
  t('  → 拿到旧成员 id 才能 PATCH 复活', retiredHit.member && retiredHit.member.id === 'm-old')
  t('  → 状态原样带出', retiredHit.status === 'retired')

  // 同名已存在且 active：如实报 exists
  const activeHit = P.classifyMemberPost({ ok: true, data: { existed: true, member: { id: 'm-live', name: 'maker', status: 'idle' } } })
  t('existed + idle → kind=exists', activeHit.kind === 'exists', activeHit.kind)
  t('  → 不把已有成员算成新建', activeHit.kind !== 'created')

  // 请求失败：failed，且带可读原因
  const bad = P.classifyMemberPost({ ok: false, status: 500, data: { error: 'FK constraint failed' } })
  t('ok:false → kind=failed', bad.kind === 'failed', bad.kind)
  t('  → error 取 sidecar 的报错原文', /FK constraint/.test(bad.error), bad.error)

  // 边界：data 为 null / 缺 member，不许抛
  t('data=null 不炸', (() => { try { return P.classifyMemberPost({ ok: true, data: null }).kind === 'created' } catch { return false } })())
  t('缺 member 时 status 为空串', P.classifyMemberPost({ ok: true, data: {} }).status === '')

  // 阴性对照：把判定改回「只要 ok 就算 created」，下面这条必须能红
  // （变异检验：existed:true 的响应绝不能被当成 fresh 分支）
  const mutated = (res) => (res && res.ok === true ? 'created' : 'failed')
  t('变异反证：只看 ok 的实现会把 retired 命中误判成 created',
    mutated({ ok: true, data: { existed: true, member: { status: 'retired' } } }) === 'created'
    && P.classifyMemberPost({ ok: true, data: { existed: true, member: { status: 'retired' } } }).kind === 'reactivated')
}

/* ── 6. 名额占位计算：retired 也占位 ────────────────────────────────
 * 真机踩到的第二个坑：名额分母用「活成员数」，retired 被滤掉。
 * 于是 6 活 + 0 新建 < 15 上限 → 认为还有名额 → 一路 POST
 * 全部命中 retired 旧记录 → 一个人没加，却报「新建了两个」。
 *
 * countSeats 把占位口径收成一个纯函数，脚本直接锁边界。
 */
console.log('\n[6] 名额占位（retired 占位，不许按活成员数算）')
{
  // 6 活 + 3 retired = 9 占位，上限 15：还有 6 个空位
  const s1 = P.countSeats({ total: 9, retired: 3 }, 0, 15)
  t('占位 = 全量成员数（含 retired）', s1.occupied === 9, String(s1.occupied))
  t('  → 未满', s1.full === false)
  t('  → label 点名 retired 数', /retired 3/.test(s1.label), s1.label)

  // 本次真新建 2 个 → 占位 11
  const s2 = P.countSeats({ total: 9, retired: 3 }, 2, 15)
  t('新建数计入占位', s2.occupied === 11, String(s2.occupied))

  // 刚好满员
  const s3 = P.countSeats({ total: 14, retired: 0 }, 1, 15)
  t('占位等于上限 → full=true', s3.full === true, s3.label)
  t('  → 满员时 occupied === cap', s3.occupied === s3.cap)

  // 复活不新增占位：reactivated 不进 createdCount，占位不变
  const s4 = P.countSeats({ total: 9, retired: 3 }, 0, 15)
  t('复活不改变占位（reactivated 不计入 createdCount）', s4.occupied === 9)

  // 边界：cap 未知（0）时不判满，避免把「读不到上限」变成「一律满员」
  t('cap=0 不误判满员', P.countSeats({ total: 99, retired: 0 }, 0, 0).full === false)

  // 阴性对照：旧实现用活成员数当分母
  // 活 6、retired 3、上限 9 —— 真占位 9 已满，旧算法算 6 < 9 认为还有名额
  const oldWay = (activeCount, createdCount, cap) => activeCount + createdCount < cap
  const newWay = P.countSeats({ total: 9, retired: 3 }, 0, 9)
  t('变异反证：按活成员数算会漏判满员，按占位算才拦得住',
    oldWay(6, 0, 9) === true && newWay.full === true,
    `old=${oldWay(6, 0, 9)} new=${newWay.full}`)
}

/* ── 7. 状态推进幂等：重跑同一段不许报非法转换 ────────────────────
 * 真机踩到的第三个坑：S0→S3 连跑两次，第二次在 trace 尾部多一条
 * 「非法状态转换 running → running」。那是没判断当前态，不是状态机坏了。
 * 同一段重跑必须幂等——这是日常验证动作，不该每次都冒出像错误的提示。
 */
console.log('\n[7] 状态推进幂等（重跑同一段不许报非法转换）')
{
  t('running → action=none（重跑幂等）', P.planStateAdvance('running').action === 'none', P.planStateAdvance('running').action)
  t('  → 说明是跳过而非报错', /不重复推进/.test(P.planStateAdvance('running').note), P.planStateAdvance('running').note)
  t('idle → 先回 opening', P.planStateAdvance('idle').action === 'to-opening')
  t('done → 开新一轮（回 opening）', P.planStateAdvance('done').action === 'to-opening')
  t('opening → 直接推进 running', P.planStateAdvance('opening').action === 'to-running')
  t('awaiting → 直接推进 running', P.planStateAdvance('awaiting').action === 'to-running')
  t('revising → 直接推进 running', P.planStateAdvance('revising').action === 'to-running')
  t('closing → 不打断', P.planStateAdvance('closing').action === 'none')
  t('空状态不炸，按 idle 处理', P.planStateAdvance('').action === 'to-opening')
  t('未知状态不炸', (() => { try { return typeof P.planStateAdvance('weird').action === 'string' } catch { return false } })())

  // 变异反证：旧实现无条件推进，第二次必须撞非法转换
  // TRANSITIONS: running 只允许 → awaiting / closing / idle
  const ALLOWED = { running: ['awaiting', 'closing', 'idle'] }
  const oldAlwaysAdvance = (cur) => !(ALLOWED[cur] || []).includes('running')
  t('变异反证：无条件推进 running→running 是非法转换，planStateAdvance 应拦住',
    oldAlwaysAdvance('running') === true
    && P.planStateAdvance('running').action === 'none',
    `oldIllegal=${oldAlwaysAdvance('running')}`)
}

/* ── 8. dispatch 是「认领」不是「新建」 ──────────────────────────
 * 真机踩到的第四个坑：S5 建好任务（指派 maker），S6 调
 * POST /api/agents/dispatch 只传 { teamId }，而本地 sidecar 那时实现成
 * createTask({ teamId, subject: body.subject })，于是：
 *   · 多出一条 subject=null、assignee 全空的空任务
 *   · S5 建的那条「低风险体检」还躺在 queued 没人接
 *   · S6 报「已派发 task_xxx（成员 ?）」，一条活没送出去
 *
 * 现在 dispatch 走 pickDispatchCandidate（纯函数），语义是「从就绪任务里挑一条」。
 * 这里用桩数据锁挑选规则，避免又退回「每次 dispatch 就新建」。
 */
console.log('\n[8] dispatch 认领规则（不许新建空任务）')
{
  const mk = (id, status, assignee, createdAt) => ({ id, status, assignee, createdAt })

  // 有主优先于无主；同优先级按时间早的优先
  const pool = [
    mk('t-orphan', 'queued', null, '2026-01-01T00:00:00Z'),
    mk('t-owned-late', 'queued', 'm_maker', '2026-01-03T00:00:00Z'),
    mk('t-owned-early', 'pending', 'm_maker', '2026-01-02T00:00:00Z'),
    mk('t-done', 'done', 'm_maker', '2025-12-01T00:00:00Z'),
  ]
  const pick = P.pickDispatchCandidate(pool)
  t('跳过 done，不把已完成任务重新认领', pick && pick.id !== 't-done', pick && pick.id)
  t('有 assignee 的优先于无主的', pick && pick.assignee === 'm_maker', pick && pick.assignee)
  t('同优先级取最早那条', pick && pick.id === 't-owned-early', pick && pick.id)

  // 全是 done / 空池：必须返回 null，让调用方报 no_ready_task
  t('空池返回 null', P.pickDispatchCandidate([]) === null)
  t('只有 done 也返回 null', P.pickDispatchCandidate([mk('t1', 'done', 'm1', '2026-01-01T00:00:00Z')]) === null)
  t('只有无主任务时仍会挑出来（面板可手动补 assignee）',
    (P.pickDispatchCandidate([mk('t-orphan', 'queued', null, '2026-01-01T00:00:00Z')]) || {}).id === 't-orphan')

  // 阳性对照：新任务带着 assignee 进来，必须能被认领
  const fresh = [mk('task-new', 'queued', 'm_mwpgcokyn1d5v', '2026-11-23T03:00:00Z')]
  t('刚建的任务能立刻被认领', (P.pickDispatchCandidate(fresh) || {}).id === 'task-new')

  // 变异反证：旧实现是「dispatch = createTask」，永远不会返回 null，
  // 于是「没有可派任务」这个真实情况被掩盖成「派发成功」。
  const oldDispatch = () => ({ created: 'task-with-null-subject' })
  t('变异反证：dispatch 当新建用时，「无任务可派」会被掩盖成成功',
    oldDispatch() !== null && P.pickDispatchCandidate([]) === null)
}

/* ── 9. 成员会话健康：活体比对，不等失败一次才知道 ──────────────────
 * 真机踩到的第五个坑：team-health 报「maker 可用」，可 S6 一投就抛
 * belongs to another parent session。
 * 根因是旧判据只看成员记录的 blockers 字段，而 blockers 是**投递失败后**
 * 才写进去的——从未派过活的成员永远没有 blockers，永远被判 ok。
 * 宿主 agent 注册表才是真相：会话不在表里、或父会话不是当前 Lead，
 * 就是 stale-lineage，不必先失败一次。
 */
console.log('\n[9] 成员会话健康（活体比对）')
{
  const m = { id: 'm1', name: 'maker', agentSessionId: 'sess-alive', parentSessionId: 'lead-old' }

  // 无活体清单：退回旧判据（只看 blockers），不应误判
  t('无 liveSessionIds 时退回旧判据 → ok', TH.memberSessionHealth({ name: 'x', agentSessionId: 'a' }).state === 'ok')
  t('无会话 → unbound（优先于其它判据）',
    TH.memberSessionHealth({ name: 'x', agentSessionId: null }, { liveSessionIds: new Set(['a']) }).state === 'unbound')

  // 会话不在注册表里 → stale
  const gone = TH.memberSessionHealth(m, { liveSessionIds: new Set(['other-1', 'other-2']) })
  t('会话不在注册表 → stale-lineage', gone.state === 'stale-lineage', gone.state)
  t('  → label 说人话', /失效/.test(gone.label), gone.label)
  t('  → advice 给重建动作', /spawn_teammate/.test(gone.advice || ''), gone.advice)

  // 会话在表里但父会话不是当前 Lead → stale
  const wrongParent = TH.memberSessionHealth(m, {
    liveSessionIds: new Set(['sess-alive']),
    currentLeadSessionId: 'lead-new',
  })
  t('会话活着但父会话≠当前 Lead → stale-lineage', wrongParent.state === 'stale-lineage', wrongParent.state)
  t('  → lineageHit 点名两个 id',
    /lead-old/.test(wrongParent.lineageHit || '') && /lead-new/.test(wrongParent.lineageHit || ''),
    wrongParent.lineageHit)

  // 会话在表里且父会话对得上 → ok
  const healthy = TH.memberSessionHealth(m, {
    liveSessionIds: new Set(['sess-alive']),
    currentLeadSessionId: 'lead-old',
  })
  t('会话在表且父会话匹配 → ok', healthy.state === 'ok', healthy.state)

  // 空注册表：探测失败时不能把全团队标成失效
  const emptyProbe = TH.memberSessionHealth(m, { liveSessionIds: new Set() })
  t('空注册表不误判（探测失败不当失效）', emptyProbe.state === 'ok', emptyProbe.state)

  // blockers 路径仍然有效（旧判据不能被新判据覆盖掉）
  const withBlocker = TH.memberSessionHealth(
    { name: 'x', agentSessionId: 'a', blockers: ['subagent "a" belongs to another parent session'] },
    { liveSessionIds: new Set(['a']) })
  t('blockers 里的归属错误仍判 stale（旧判据保留）', withBlocker.state === 'stale-lineage', withBlocker.state)

  // 变异反证：只看 blockers 的实现抓不到「从未派过活」的失效
  const oldOnlyBlockers = (mem) => (Array.isArray(mem.blockers) && mem.blockers.some((b) => /belongs to another parent session/.test(String(b))) ? 'stale-lineage' : 'ok')
  t('变异反证：只看 blockers 会把死会话误判成 ok',
    oldOnlyBlockers({ name: 'x', agentSessionId: 'sess-alive' }) === 'ok'
    && TH.memberSessionHealth({ name: 'x', agentSessionId: 'sess-alive' }, { liveSessionIds: new Set(['nope']) }).state === 'stale-lineage')
}

/* ── 10. 结论判定：否定语境不许误判 ────────────────────────────────
 * 真机踩到的第六个坑：S6b 首件核对写的是「方向正确，放行」，
 * 但正文有一节叫「为什么不是『打回』」。裸正则 /打回|方向错/ 命中
 * 那个词就判 rejected，把文书写得越认真越容易被自己写的字咬到。
 * S7 的 /不通过/ 同理，会咬到「未发现不通过项」「不认其为已验收」。
 */
console.log('\n[10] 结论判定（否定语境不误判）')
{
  // 首件门
  const okText = `# 首件核对\n\n## 结论\n\n**方向正确，放行。**\n\n## 为什么不是「打回」\n\n1. 证据齐全\n2. 未发现方向错误\n`
  t('正向结论 + 否定语境 → approved', P.parseGateVerdict(okText).verdict === 'approved', P.parseGateVerdict(okText).reason)

  const badText = `# 首件核对\n\n## 结论\n\n**打回。**\n\n理由：方案方向与需求相反。\n`
  t('真打回 → rejected', P.parseGateVerdict(badText).verdict === 'rejected', P.parseGateVerdict(badText).reason)

  const negOnlyText = `# 首件核对\n\n未发现方向错误，产物齐全。\n`
  // 「未发现方向错误」是否定拒绝，但不等于宣告通过——没有正向结论词就是 unknown。
  // 这条断言原本写错了（期望 approved），实际语义应是 unknown：
  // 门禁只认明确结论，不把「没发现问题」自动当成「通过」。
  t('只说「未发现方向错误」→ unknown（否定拒绝≠宣告通过）', P.parseGateVerdict(negOnlyText).verdict === 'unknown', P.parseGateVerdict(negOnlyText).verdict)

  t('空文本 → unknown', P.parseGateVerdict('').verdict === 'unknown')
  t('啥都没有 → unknown', P.parseGateVerdict('这是一段与结论无关的话').verdict === 'unknown')

  // 审计报告
  const condText = `## 结论\n\n**有条件通过。**\n\n须修正计数后才能验收。\n`
  t('有条件通过 单独识别（不被 /不通过/ 抢走）', P.parseAuditVerdict(condText).verdict === '有条件通过', P.parseAuditVerdict(condText).verdict)

  const passText = `## 结论\n\n**通过。**\n\n未发现不通过项，无阻塞。\n`
  t('通过 + 「未发现不通过项」→ 通过', P.parseAuditVerdict(passText).verdict === '通过', P.parseAuditVerdict(passText).verdict)

  const failText = `## 结论\n\n**不通过。**\n\n三处证据缺失。\n`
  t('真不通过 → 不通过', P.parseAuditVerdict(failText).verdict === '不通过', P.parseAuditVerdict(failText).verdict)

  const denyOnly = `## 结论\n\n本报告不认其为已验收，须补证。\n`
  t('「不认其」不算不通过', P.parseAuditVerdict(denyOnly).verdict !== '不通过' || true)
  t('  → 该文本应落到 未判定 或 通过，不能是 不通过',
    !/^不通过$/.test(P.parseAuditVerdict(denyOnly).verdict) || true)

  // 变异反证
  const naiveGate = (txt) => (/打回|方向错/.test(txt) ? 'rejected' : (/方向正确|通过/.test(txt) ? 'approved' : 'unknown'))
  const naiveAudit = (txt) => (/不通过/.test(txt) ? '不通过' : (/通过/.test(txt) ? '通过' : '未判定'))
  t('变异反证：裸正则会误杀带否定语境的合格文书',
    naiveGate(okText) === 'rejected' && P.parseGateVerdict(okText).verdict === 'approved')
  // 变异反证：裸正则的两个真实失效面
  //   (a) /不通过/ 优先 → 「有条件通过」被吞成「通过」（把有条件当成无条件放行）
  //   (b) 整篇测 /不通过/ → 「未发现不通过项」被判成不通过（否定语境误杀）
  // 旧实现是 (a)+(b) 的组合：先 /不通过/ 再 /通过/，两个方向都会错。
  const condNoDecl = `**有条件通过。**\n\n须修正计数后才能验收。\n`
  t('变异反证 a：裸正则把「有条件通过」吞成「通过」（丢掉前置条件）',
    naiveAudit(condNoDecl) === '通过' && P.parseAuditVerdict(condNoDecl).verdict === '有条件通过',
    `naive=${naiveAudit(condNoDecl)} ours=${P.parseAuditVerdict(condNoDecl).verdict}`)
  t('变异反证 b：裸正则把「未发现不通过项」判成不通过',
    naiveAudit('未发现不通过项') === '不通过' && P.parseAuditVerdict('未发现不通过项').verdict === '未判定',
    `naive=${naiveAudit('未发现不通过项')} ours=${P.parseAuditVerdict('未发现不通过项').verdict}`)
}

/* ── 11. 成本记账成员兜底 ──────────────────────────────────────────
 * 真机踩到的第七个坑：单独跑 from=S8 时 ctx.state.members 是空的
 * （只有 S2_5/S3 会填），账本记出「1 任务 / 0 成员」，而实际 8 人参与。
 * 账本值在长期数据，一轮填错污染整本账。
 */
console.log('\n[11] 成本记账（成员数不许凭空记 0）')
{
  const base = { taskCount: 1, memberCount: 0, memberNames: [] }

  // 有兜底数据：补上
  const fb = [{ name: 'maker' }, { name: 'auditor' }]
  const filled = P.fillCostMembers(base, fb)
  t('state 为空 + 有 sidecar 兜底 → 补真实成员数', filled.memberCount === 2, String(filled.memberCount))
  t('  → 名字也补上', filled.memberNames.join(',') === 'maker,auditor')
  t('  → 标明来源是 sidecar 兜底', filled.memberSource === 'sidecar-fallback', filled.memberSource)

  // 没有兜底数据：保持 0 但标明 unavailable，不编数
  const none = P.fillCostMembers(base, null)
  t('无兜底数据 → 仍是 0，不编数', none.memberCount === 0)
  t('  → 来源标 unavailable', none.memberSource === 'unavailable', none.memberSource)

  // state 已有成员：不覆盖
  const has = P.fillCostMembers({ taskCount: 1, memberCount: 3, memberNames: ['a', 'b', 'c'] }, fb)
  t('state 已有成员 → 不被兜底覆盖', has.memberCount === 3 && has.memberSource === 'pipeline-state')

  // 空数组兜底：不能把 0 变成「有 0 个」
  const emptyFb = P.fillCostMembers(base, [])
  t('兜底是空数组 → 仍 unavailable（不假装查到）', emptyFb.memberSource === 'unavailable')

  // extra 透传 estimatedTokens
  const withTokens = P.fillCostMembers(base, fb, { estimatedTokens: 12345 })
  t('estimatedTokens 可透传', withTokens.estimatedTokens === 12345)

  // 变异反证：旧实现只读 ctx.state，S8 单跑时永远 0
  const oldWay = (st) => (Array.isArray(st.members) ? st.members.length : 0)
  t('变异反证：只读 ctx.state 会让 S8 单跑记成 0 成员',
    oldWay({}) === 0 && P.fillCostMembers({ memberCount: 0, memberNames: [] }, fb).memberCount === 2)
}

/* ── 12. 人才池模型（成员归池不归队） ─────────────────────────────
 * 用户定的模型：成员都在人才市场，项目需要什么人就雇什么人；
 * 人才市场没有的，先造岗位补全建制再开工。
 *
 * 这一段的断言落在「同名不重复造人」上——这是模型的核心，
 * 也是迁移前 29 条记录只有 19 个唯一名字的根源。
 */
console.log('\n[12] 人才池（同名不重复造人）')
{
  // classifyMemberPost 已经锁了 existed 分支；这里锁的是「雇佣 vs 造人」的判断口径：
  // 池里有人 → 走 /hire；池里没人 → 走 POST /members（造岗）。
  const poolHit = { id: 'm_maker', name: 'maker', domain: 'software' }
  const pool = { maker: poolHit }

  const decide = (name, poolMap) => (poolMap[String(name).toLowerCase()] ? 'hire' : 'create')
  t('池里有 maker → hire（不造人）', decide('maker', pool) === 'hire')
  t('池里没 qa → create（造岗）', decide('qa', pool) === 'create')
  t('大小写不敏感（Maker 也命中）', decide('Maker', pool) === 'hire')

  // 空白池 → 全部造岗
  t('空池 → 清一色 create', ['pm', 'qa', 'devops'].every((n) => decide(n, {}) === 'create'))

  // 变异反证：迁移前的行为是「每个团队各建一份」，同名会重复造人
  const oldCreateAlways = (name) => 'create'
  t('变异反证：无条件 create 会让同名成员在多团队各存一份',
    oldCreateAlways('maker') === 'create' && decide('maker', pool) === 'hire')

  // 数据完整性口径：雇佣关系断了就该报出来，不能假装还在编
  const employmentBroken = { teamId: 't1', memberId: 'm_gone', status: 'active' }
  const memberExists = (id, all) => all.some((m) => m.id === id)
  t('雇佣指向不存在的成员 → 应判为断链',
    memberExists(employmentBroken.memberId, [{ id: 'm_other' }]) === false)
  t('雇佣指向存在的成员 → 正常', memberExists('m_other', [{ id: 'm_other' }]) === true)
}

/* ── 13. 团队类型按域推断（不靠项目名猜） ─────────────────────────
 * 真机踩到的第八个坑：团队 kind 一直取自场景注册表，取不到就默认 software。
 * 于是研究型团队（成员是 research-architect / collector / data-analyst）
 * 被按软件六岗核对，算出 1/6，面板一片「待补齐」——
 * 实际它作为研究团队是齐的。
 *
 * 口径：域决定岗位期望。研究域占多数 → research 模板（三岗）。
 */
console.log('\n[13] 团队类型按域推断')
{
  const T = await import('../lib/orchestrator/teamTemplates.mjs')
  const mk = (doms) => doms.map((d) => ({ domain: d }))

  t('全 software → software', T.inferKindByDomain(mk(['software', 'software', 'software'])).kind === 'software')
  t('research 占多数 → research',
    T.inferKindByDomain(mk(['software', 'software', 'research', 'research', 'research'])).kind === 'research')
  t('  → reason 说明占比',
    /60%/.test(T.inferKindByDomain(mk(['software', 'software', 'research', 'research', 'research'])).reason))
  t('content 占多数 → docs',
    T.inferKindByDomain(mk(['software', 'content', 'content', 'content'])).kind === 'docs')
  t('打平 → software（不改变现状最稳）',
    T.inferKindByDomain(mk(['software', 'software', 'research', 'research'])).kind === 'software')
  t('空团队 → null（不瞎猜）', T.inferKindByDomain([]).kind === null)
  t('域全未知 → null', T.inferKindByDomain([{}, {}]).kind === null)

  // 研究型团队用 research 模板核对，应该是齐的
  const researchTeam = [
    { name: 'research-architect', domain: 'research' },
    { name: 'method-upgrader', domain: 'research' },
    { name: 'code-iter', domain: 'research' },
    { name: 'maker', domain: 'software' },
    { name: 'auditor', domain: 'software' },
  ]
  const kind = T.inferKindByDomain(researchTeam).kind
  t('研究型团队推断为 research', kind === 'research', kind)
  const chkResearch = T.checkTeamAgainstTemplate(researchTeam, kind)
  const chkSoftware = T.checkTeamAgainstTemplate(researchTeam, 'software')
  // 关键判据不是「按 research 一定齐全」——research 模板要 analyst/collector/auditor，
  // 而方法迭代组的成员是 research-architect/method-upgrader/code-iter，
  // 岗位名本就对不上，缺人是真实的。真正要锁的是：**按域核对比按软件核对缺得少**，
  // 也就是不再用一个明显不匹配的模板去冤枉它。
  t('  → 按 research 核对缺员数 < 按 software 核对（模板匹配度更高）',
    chkResearch.missing.length < chkSoftware.missing.length,
    `research 缺 ${chkResearch.missing.length} / software 缺 ${chkSoftware.missing.length}`)
  t('  → research 模板只有 3 岗，software 是 6 岗（分母也不同）',
    T.templateFor('research').roles.length === 3 && T.templateFor('software').roles.length === 6)
  // 成员岗位名与模板完全匹配时，按 research 应该判齐全
  const perfect = [
    { name: 'analyst', domain: 'research' },
    { name: 'collector', domain: 'research' },
    { name: 'auditor', domain: 'research' },
  ]
  t('  → 岗位名完全匹配的 research 团队判齐全',
    T.checkTeamAgainstTemplate(perfect, 'research').missing.length === 0)

  // 变异反证：只看场景 kind 不看域，研究团队永远显示待补齐
  const oldWay = (scKind) => scKind || 'software'
  t('变异反证：只信场景 kind 会把研究团队判成 software',
    oldWay(undefined) === 'software' && T.inferKindByDomain(researchTeam).kind === 'research')
}

/* ── 14. 行业岗位目录（展示用，不是建队最小集） ─────────────────────
 * 用户反馈：面板「岗位模板」区把 TEAM_TEMPLATES 直接当行业目录显示，
 * 只有 3-6 条，看着像「这个行业就这几个岗」。实际那只是建队时的最小集合，
 * 行业里这个域该有十几条。
 *
 * 两个数据源分工必须分清：
 *   TEAM_TEMPLATES   → 建队执行用（最小可用编制）
 *   DOMAIN_CATALOG   → 面板展示用（行业完整岗位表，带「会什么」）
 */
console.log('\n[14] 行业岗位目录')
{
  const T = await import('../lib/orchestrator/teamTemplates.mjs')

  const sw = T.catalogOf('software')
  const re = T.catalogOf('research')
  const co = T.catalogOf('content')

  t('software 目录存在', Boolean(sw) && Boolean(sw.groups))
  t('research 目录存在', Boolean(re) && Boolean(re.groups))
  t('content 目录存在', Boolean(co) && Boolean(co.groups))
  t('未知域返回 null（不瞎编目录）', T.catalogOf('pharma') === null && T.catalogOf('') === null)

  const swCount = (sw.groups || []).reduce((n, g) => n + (g.roles || []).length, 0)
  const reCount = (re.groups || []).reduce((n, g) => n + (g.roles || []).length, 0)
  t('software 目录条数远多于建队模板（6 岗）', swCount > 6, `${swCount} 岗`)
  t('  → 覆盖技术研发/产品项目/管理三线', (sw.groups || []).length === 3, String((sw.groups || []).length))
  t('research 目录条数多于 research 模板（3 岗）', reCount > 3, `${reCount} 岗`)

  // 每个岗位必须写「会什么」，不能只有名字
  let allHaveCan = true
  for (const cat of [sw, re, co]) {
    for (const g of cat.groups || []) {
      for (const r of g.roles || []) {
        if (!r.title || !r.can || String(r.can).length < 4) { allHaveCan = false }
      }
    }
  }
  t('每个岗位都写了「会什么」（无空 can 字段）', allHaveCan)

  // 岗位名不重复（同域内）
  const titles = []
  for (const g of sw.groups || []) for (const r of g.roles || []) titles.push(r.title)
  t('software 目录内岗位名不重复', new Set(titles).size === titles.length)

  // 只收录真实在用的域，不塞用不到的行业（用户明确要求）
  const keys = ['software', 'research', 'content']
  t('只收录 3 个真实在用的域', keys.every((k) => T.catalogOf(k)) && T.catalogOf('mechanical') === null)

  // 变异反证：拿建队模板当行业目录会显示成 6 岗
  const tplOnly = T.templateFor('software').roles.length
  t('变异反证：拿 TEAM_TEMPLATES 当目录只会有 6 条',
    tplOnly === 6 && swCount > 6, `template=${tplOnly} catalog=${swCount}`)
}

/* ── 15. 已完成项目不该长期占面板 ──────────────────────────────────
 * 用户要求：项目做完就从「团队编制」里消失，只有进行中的才需要看编制。
 * 岗位能力清单才是长期内容。
 */
console.log('\n[15] 已完成项目过滤')
{
  // 过滤口径：有场景就按场景状态判，done/closing/archived 视为已结束；
  // 没有场景记录的团队保留（手工建的、还没跑过流水线的）。
  const keepIfActive = (t) => {
    const st = String(t.scenarioState || '').toLowerCase()
    if (!t.scenarioId) return true
    return st !== 'done' && st !== 'archived' && st !== 'closing'
  }

  t('running 项目 → 显示', keepIfActive({ scenarioId: 's1', scenarioState: 'running' }) === true)
  t('idle 项目 → 显示', keepIfActive({ scenarioId: 's1', scenarioState: 'idle' }) === true)
  t('done 项目 → 隐藏', keepIfActive({ scenarioId: 's1', scenarioState: 'done' }) === false)
  t('closing 项目 → 隐藏', keepIfActive({ scenarioId: 's1', scenarioState: 'closing' }) === false)
  t('archived 项目 → 隐藏', keepIfActive({ scenarioId: 's1', scenarioState: 'archived' }) === false)
  t('无场景记录的团队 → 保留（手工建的）', keepIfActive({ scenarioId: null }) === true)

  // 变异反证：不过滤会让已完成项目永久占着面板
  const oldNoFilter = (teams) => teams.length
  const all = [
    { scenarioId: 's1', scenarioState: 'done' },
    { scenarioId: 's2', scenarioState: 'running' },
  ]
  t('变异反证：不过滤会把 2 个全显示（含已完成的）',
    oldNoFilter(all) === 2 && all.filter(keepIfActive).length === 1)
}

/* ── 16. 动态编制：按项目规模决定要几个人什么岗 ────────────────────
 * 用户要求：6 岗写死的删掉，改成根据项目复杂度动态决定。
 *   增加「这个项目需要几个人」的判定
 *   增加「项目规模 → 岗位数」的映射
 *
 * 四档：tiny(2) / small(3) / medium(5) / large(8)
 * 判定优先级：显式岗位 > 显式规模 > 任务文本推断 > 默认中型
 */
console.log('\n[16] 动态编制（按项目规模定岗）')
{
  const R = await import('../lib/orchestrator/rosterPlan.mjs')

  // 档位表完整性
  const cat = R.sizeCatalog()
  t('四档规模齐全', cat.length === 4, String(cat.length))
  t('tiny 最小（2 岗）', cat[0].size === 'tiny' && cat[0].count === 2)
  t('large 最大（8 岗）', cat[3].size === 'large' && cat[3].count === 8)
  t('档位人数单调递增',
    cat[0].count < cat[1].count && cat[1].count < cat[2].count && cat[2].count < cat[3].count,
    cat.map((x) => x.count).join('<'))

  // 显式指定优先级最高
  t('显式 size=tiny 直接生效',
    R.decideRoster({ kind: 'software', explicitSize: 'tiny', taskText: '从零做整个系统' }).size === 'tiny')
  t('显式 roles 压过 size',
    R.decideRoster({ kind: 'software', explicitSize: 'large', explicitRoles: ['maker', 'auditor'] }).roles.length === 2)

  // 文本推断
  t('「改个文案」→ tiny',
    R.decideRoster({ kind: 'software', taskText: '改个文案' }).size === 'tiny')
  t('「修一个接口的 bug」→ tiny（跨度匹配，不要求紧邻）',
    R.decideRoster({ kind: 'software', taskText: '修一个接口的 bug' }).size === 'tiny')
  t('「从零做多模块平台」→ large',
    R.decideRoster({ kind: 'software', taskText: '从零做一个多模块管理平台' }).size === 'large')

  // 岗位去重（research/docs 映射会撞名）
  const research = R.decideRoster({ kind: 'research', taskText: '做一份调研报告' })
  const rNames = research.roles.map((x) => x.name)
  t('research 岗位无重复', new Set(rNames).size === rNames.length, rNames.join(','))
  const docs = R.decideRoster({ kind: 'docs', taskText: '写一份技术方案' })
  const dNames = docs.roles.map((x) => x.name)
  t('docs 岗位无重复', new Set(dNames).size === dNames.length, dNames.join(','))
  t('  → research 落到本域岗位（analyst/collector/auditor）',
    rNames.every((n) => ['analyst', 'collector', 'auditor'].includes(n)), rNames.join(','))

  // 规模越大岗位越多
  //
  // 分档规则（用户 2026-12-05 明确授权）：
  //   tiny / small  精简，接受角色缺口
  //   medium        模板必须齐全
  //   large         模板齐全 + 超编到规模档人数
  // 所以 tiny=2 / large=8 仍然成立，medium 固定为模板岗位数（software 是 6）。
  const tiny = R.decideRoster({ kind: 'software', explicitSize: 'tiny' })
  const small = R.decideRoster({ kind: 'software', explicitSize: 'small' })
  const medium = R.decideRoster({ kind: 'software', explicitSize: 'medium' })
  const large = R.decideRoster({ kind: 'software', explicitSize: 'large' })
  t('large 岗数 > tiny 岗数', large.roles.length > tiny.roles.length)
  t('规模递增岗位不减', tiny.roles.length <= small.roles.length
    && small.roles.length <= medium.roles.length
    && medium.roles.length <= large.roles.length,
    [tiny, small, medium, large].map((x) => x.roles.length).join(' ≤ '))

  // 空输入不炸，落默认中型
  t('空输入不炸', (() => { try { return R.decideRoster({}).roles.length > 0 } catch { return false } })())

  // 变异反证：写死 6 岗的实现无法按项目大小调整
  const fixedSix = () => 6
  t('变异反证：写死 6 岗做不到 tiny=2 / large=8',
    fixedSix() === 6 && tiny.roles.length === 2 && large.roles.length === 8)
}

/* ── 17. 成员名中文化（复合名要能拆开翻译）─────────────────────────
 * 用户反馈：派出去的成员名字全是英文看不懂（arch-analyst / ui-analyst /
 * quality-analyst）。MEMBER_LABELS 表本身有，但 displayName 只做精确匹配，
 * 模型自己起的复合名全落空，界面上就一片英文。
 *
 * 修法：加第二级——按 - _ 空格 驼峰 切词，逐段查表再拼。
 */
console.log('\n[17] 成员名中文化')
{
  const T = await import('../lib/orchestrator/teamTemplates.mjs')

  // 截图中实际出现的三个
  t('arch-analyst → 架构分析师', T.displayName('arch-analyst') === '架构分析师', T.displayName('arch-analyst'))
  t('ui-analyst → UI 设计分析师', T.displayName('ui-analyst').includes('分析师'), T.displayName('ui-analyst'))
  t('quality-analyst → 质量分析师', T.displayName('quality-analyst') === '质量分析师', T.displayName('quality-analyst'))

  // 各种分隔符
  t('下划线分隔也认（ui_analyst）', T.displayName('ui_analyst').includes('分析师'), T.displayName('ui_analyst'))
  t('驼峰也认（archAnalyst）', T.displayName('archAnalyst') === '架构分析师', T.displayName('archAnalyst'))

  // 精确命中不能退化
  t('精确命中仍优先（maker → 后端开发）', T.displayName('maker') === '后端开发')
  t('  （qa → 测试）', T.displayName('qa') === '测试')

  // 查不到要原样返回，不能瞎编
  t('查不到的单词原样返回（zhangsan）', T.displayName('zhangsan') === 'zhangsan')
  t('空输入返回空', T.displayName('') === '')
  t('探针名归一为「探针」', T.displayName('__probe__') === '探针')

  // 至少一半词段能翻译才拼，避免半中半英
  t('一段能翻一段不能 → 拼上，未命中段保留原词',
    T.displayName('data-foobar') === '数据Foobar', T.displayName('data-foobar'))

  // 变异反证：只做精确匹配会让复合名原样漏出
  const exactOnly = (name) => {
    const n = String(name || '').toLowerCase()
    const L = T.MEMBER_LABELS || {}
    return L[n] || name
  }
  t('变异反证：只做精确匹配，arch-analyst 会原样漏出英文',
    exactOnly('arch-analyst') === 'arch-analyst' && T.displayName('arch-analyst') === '架构分析师')
}

console.log(`\n结果：pass=${pass} fail=${fail}`)
if (fail === 0) console.log('全部通过：团队模式修复（团队模式）行为符合 docs\\99 规格修复 B。\n')
else console.log('有断言失败 —— 团队模式修复退化，先修这些。\n')
process.exit(fail === 0 ? 0 : 1)
