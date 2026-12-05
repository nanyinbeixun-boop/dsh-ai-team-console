/**
 * 团队模式的工具面 + 命令面。
 *
 * ## 为什么要有这一层
 *
 * 此前插件只有 HTTP 路由 + UI 面板两个入口：
 *   · 不开面板就用不了
 *   · AI 自己也调不到——team preset 的 persona 里只提了 DSH 原生
 *     的 send_message / spawn_teammate，完全不知道这个插件存在
 *
 * 于是插件的核心能力（按场景类型配编制、识别任务类型、匹配团队、
 * 补失效会话）都停在「人手动点」的层面。
 *
 * ## 现在补两条入口，共用同一套底层
 *
 *   tool 面（ctx.tools.register）—— AI 能主动调用
 *   command 面（ctx.commands.register）—— 用户在会话里敲 /team
 *
 * 两者都只是薄封装，真正干活的是 localStore / taskMatch / teamTemplates /
 * 以及 chat.mjs 的 openThread，不重复实现业务逻辑。
 *
 * ## defineTool 的契约（实测得来，写错就抛 JsonSchemaError）
 *
 *   parameters      —— 属性映射 { 参数名: {...} }，不是完整 JSON Schema
 *   output.schema   —— 纯对象即可；properties 每一项用 required: true 标记必填
 *                       （oneOf 至少两项，单分支别用）
 *   output.render   —— 必须返回 [{ type:'text', text }] 数组
 *   execute(args)   —— 返回 Promise
 */

import { pathToFileURL } from 'node:url'
import { existsSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'

import * as Store from './localStore.mjs'
import * as Tpl from './teamTemplates.mjs'
import * as TaskMatch from './taskMatch.mjs'
import * as Paths from './paths.mjs'
import * as Reg from './registry.mjs'

/* ── 定位宿主侧的 defineTool ────────────────────────────────
 *
 * @deepseek-ai/dsh-tools 不在 profile 的 node_modules 里，
 * 它随 DSH 安装包走。按「环境变量 → 平台默认安装位置 → 从自身位置反推」
 * 三种方式找，找不到就降级（只注册命令，不注册工具），
 * 不能把整个插件拉崩，也不能把本机路径写死在源码里（换台机器就跑不通）。
 */

/** 从 DSH 相关环境变量推导安装目录 */
function appDirCandidates() {
  const out = []

  // 1. 显式指定（最高优先级）
  if (process.env.DSH_APP_DIR) out.push(process.env.DSH_APP_DIR)

  // 2. 平台默认安装位置（按平台拼，不写死用户名）
  const localApp = process.env.LOCALAPPDATA || ''
  if (localApp) out.push(join(localApp, 'Programs', 'DSH Desktop', 'resources', 'app'))

  // 3. 从当前文件位置反推：<install>/resources/app/node_modules/@deepseek-ai/dsh-tools
  //    本文件在 <plugin>/lib/orchestrator/ 下，但插件是链到 profile 的，
  //    所以用 import.meta.url 反推得不到安装目录；改从 DSH_HOME 的常见布局找。
  const dshHome = process.env.DSH_HOME || ''
  if (dshHome) {
    // 桌面端 DSH_HOME 常是 <install>/resources/app/../.. 之类，逐级试探
    let dir = dshHome
    for (let i = 0; i < 4; i++) {
      out.push(join(dir, 'resources', 'app'))
      const parent = dir.replace(/[\\/][^\\/]+$/, '')
      if (parent === dir) break
      dir = parent
    }
  }

  // 去重 + 只留存在的
  return [...new Set(out.filter(Boolean))]
}

/** 动态加载 defineTool；失败返回 null */
export async function loadDefineTool() {
  for (const app of appDirCandidates()) {
    const p = join(app, 'node_modules', '@deepseek-ai', 'dsh-tools', 'lib', 'index.js')
    if (!existsSync(p)) continue
    try {
      const m = await import(pathToFileURL(p).href)
      const dt = m.defineTool || (m.default && m.default.defineTool)
      if (typeof dt === 'function') return dt
    } catch {
      // 换下一个候选，不因为一个坏路径停下
    }
  }
  return null
}

/* ── 底层操作：tool 与 command 共用 ────────────────────────── */

/**
 * 读团队 → 场景类型的映射。
 *
 * 为什么需要：团队表本身没有「这是软件开发还是研究」的信息，
 * 那是场景（scenario）的属性。没有这个映射就只能把 kind 当 general，
 * 于是所有团队都按 3 人模板算编制——software 的 6 人团队会被判成「缺 3 个角色」。
 *
 * **必须与 index.js 的 op=team-overview 同源**：
 * 那边用 Reg.listScenarios()（registry.mjs 的路径推导 + 惰性对账），
 * 早先这里自己拼路径读 _registry.json，结果和 index.js 读到了不同的副本
 * （插件 data 目录下残留过一份 11-23 的旧档），于是同一个团队
 * 在 HTTP 接口里报「域匹配」、在 /team 命令里报「跨域借人」。
 * 现在统一走 registry.mjs。
 *
 * 同步缓存：Reg.listScenarios() 是 async，而 teamOverview/命令面是同步的，
 * 所以首次调用时发起异步读取并缓存结果；缓存 5 秒失效，
 * 保证改完 registry 不用重启也能看到新值。
 */
let _kindCache = { at: 0, map: {} }
const KIND_CACHE_TTL = 5000

function scenarioKindByTeam() {
  const now = Date.now()
  if (now - _kindCache.at < KIND_CACHE_TTL) return _kindCache.map

  const out = {}
  // 优先用 registry.mjs（与 index.js 同源）
  try {
    if (Reg && typeof Reg.listScenarios === 'function') {
      // 异步取，先返回旧缓存；取到后刷新缓存供下次使用
      Reg.listScenarios().then((reg) => {
        const m = {}
        for (const s of (reg && reg.scenarios) || []) {
          if (s.teamId && s.kind) m[s.teamId] = s.kind
        }
        if (Object.keys(m).length) _kindCache = { at: Date.now(), map: m }
      }).catch(() => { /* 读失败保留旧缓存 */ })
      // 本轮先用已有缓存（首次调用会返回空，用文件兜底补上）
      if (Object.keys(_kindCache.map).length) return _kindCache.map
    }
  } catch {
    // Reg 不可用，走文件兜底
  }

  // 文件兜底：只在 registry.mjs 拿不到时用
  try {
    const roots = [
      join(dirname(dirname(Paths.userDataRoot())), '_AI团队手册', '_registry.json'),
      join(Paths.userDataRoot(), '..', '..', '_AI团队手册', '_registry.json'),
    ].filter(Boolean)

    let best = null
    let bestCount = -1
    for (const p of roots) {
      if (!existsSync(p)) continue
      try {
        const d = JSON.parse(readFileSync(p, 'utf8'))
        const n = (d.scenarios || []).filter((s) => s.teamId && s.kind).length
        if (n > bestCount) {
          best = d
          bestCount = n
        }
      } catch {
        // 单份坏掉不阻塞，试下一份
      }
    }
    if (best) {
      for (const s of best.scenarios || []) {
        if (s.teamId && s.kind) out[s.teamId] = s.kind
      }
      _kindCache = { at: Date.now(), map: out }
    }
  } catch {
    // 读不到就退回 general，不阻塞
  }
  return out
}

/**
 * 预热 kind 缓存（供测试与启动时调用，等异步读取真正完成）。
 * @returns {Promise<object>}
 */
export async function warmKindCache() {
  try {
    const reg = await Reg.listScenarios()
    const m = {}
    for (const s of (reg && reg.scenarios) || []) {
      if (s.teamId && s.kind) m[s.teamId] = s.kind
    }
    if (Object.keys(m).length) _kindCache = { at: Date.now(), map: m }
    return m
  } catch {
    return _kindCache.map
  }
}

/** 团队概览：每个团队 + 编制完成度 + 可派人数 */
export function teamOverview() {
  const teams = Store.listTeams()
  const kindByTeam = scenarioKindByTeam()

  return teams.map((t) => {
    // 场景类型优先取 registry，取不到才回落 general
    const kind = kindByTeam[t.id] || 'general'
    const tpl = Tpl.templateFor(kind)
    const members = (t.members || []).filter((m) => m.status !== 'retired' && m.status !== 'failed')
    // 必须传完整成员对象，不能只挑 name + domain。
    //
    // checkTeamAgainstTemplate 内部靠 hasRole 判断「谁承接这个岗位」，
    // 而 hasRole 的第 3 步要用 role 文本兜底——
    // research-reviewer 的名字不含任何 auditor 别名，
    // 是靠 role 里写的「研究复核」才被认出来的。
    // 只传 name + domain 会把 role 丢掉，于是它认不出来，
    // 岗位被算到 software 域的 auditor 头上，误报「跨域借人」。
    //
    // 实测：同一份成员，传 { name, domain } 得 domainClean=false，
    // 传完整对象得 domainClean=true。两处口径必须一致。
    const check = Tpl.checkTeamAgainstTemplate(members, kind)
    return {
      id: t.id,
      name: Tpl.cleanTeamName(t.name, kind),
      rawName: t.name,
      kind,
      kindLabel: tpl.label,
      members: members.length,
      maxMembers: t.maxMembers || 0,
      bound: members.filter((m) => m.agentSessionId).length,
      idle: members.filter((m) => m.status === 'idle').length,
      // 编制完成度：按该场景类型应有的角色数算，不是固定 3
      rosterFilled: check.present.length,
      rosterTotal: tpl.roles.length,
      rosterComplete: check.ok,
      missingRoles: check.missing.map((r) => r.title),
      // 「齐全」和「真能干」是两件事：
      // 岗位有人但能力域不对（software 的 auditor 顶研究组复核）也算齐全，
      // 派过去大概率不及格。domainClean 把这种情况单独标出来。
      domainClean: check.domainClean,
      crossDomain: check.crossDomain.map((x) => ({
        role: x.title,
        member: x.member,
        memberDomain: x.domain,
      })),
    }
  })
}

/** 团队成员明细（含会话绑定状态） */
export function teamMembers(teamId) {
  const members = Store.listMembers(teamId)
  return members
    .filter((m) => m.status !== 'retired' && m.status !== 'failed')
    .map((m) => ({
      name: m.name,
      label: Tpl.displayName(m.name),
      status: m.status || 'idle',
      role: String(m.role || '').slice(0, 60),
      provider: m.agentProvider || '',
      model: m.model || '',
      session: m.agentSessionId || null,
      canWork: Boolean(m.agentSessionId),
    }))
}

/** 识别任务类型并推荐团队 */
export function matchTask(taskText) {
  // 必须带上真实 kind，否则 matchTeam 的「类型一致 +30 分」永远拿不到，
  // 推荐结果会退化成「谁人多名额大就推谁」，而不是「谁跟这活对路」。
  const kindByTeam = scenarioKindByTeam()
  const teams = Store.listTeams().map((t) => ({
    id: t.id,
    name: Tpl.cleanTeamName(t.name, kindByTeam[t.id] || 'general'),
    kind: kindByTeam[t.id] || 'general',
    maxMembers: t.maxMembers,
    status: 'idle',
    members: (t.members || []).filter((m) => m.status !== 'retired' && m.status !== 'failed'),
  }))
  return TaskMatch.matchTask(taskText, teams)
}

/** 列出所有场景类型对应的编制模板 */
export function listTemplates() {
  // TEMPLATE_KINDS 在 teamTemplates 里没有导出，直接用 TEAM_TEMPLATES 的键
  return Object.keys(Tpl.TEAM_TEMPLATES).map((k) => {
    const t = Tpl.templateFor(k)
    return {
      kind: k,
      label: t.label,
      describe: t.describe,
      size: t.roles.length,
      roles: t.roles.map((r) => ({ name: r.name, title: r.title, duty: r.duty })),
    }
  })
}

/**
 * 把工具整理成人能读的纯文本（给 command 面用，也便于日志排查）。
 * @param {string} op
 * @param {object} [arg]
 */
export function renderForHuman(op, arg = {}) {
  if (op === 'status') {
    const teams = teamOverview()
    if (!teams.length) return '还没有任何团队。'
    const lines = [`团队 ${teams.length} 个：`]
    for (const t of teams) {
      let roster
      if (!t.rosterComplete) {
        roster = `缺 ${t.missingRoles.length} 个：${t.missingRoles.join('、')}`
      } else if (t.domainClean) {
        roster = `编制齐全 ${t.rosterFilled}/${t.rosterTotal}`
      } else {
        roster = `齐全但跨域借人：${t.crossDomain.map((x) => x.role).join('、')}`
      }
      lines.push(
        `  · ${t.name}  [${t.kindLabel}]  ${t.members}/${t.maxMembers} 人  可派 ${t.bound}`
        + `  ${roster}`,
      )
    }
    return lines.join('\n')
  }

  if (op === 'members') {
    const id = arg.teamId
    if (!id) return '需要 teamId。先跑 /team status 看有哪些团队。'
    const ms = teamMembers(id)
    if (!ms.length) return `团队 ${id} 没有在职成员。`
    const lines = [`${id} 的成员（${ms.length} 人）：`]
    for (const m of ms) {
      lines.push(
        `  · ${String(m.label).padEnd(8)} ${m.status.padEnd(7)} `
        + `${m.canWork ? '可接任务' : '无会话'}  ${m.model || ''}`,
      )
    }
    return lines.join('\n')
  }

  if (op === 'templates') {
    const ts = listTemplates()
    const lines = [`编制模板 ${ts.length} 种：`]
    for (const t of ts) {
      lines.push(`  · ${t.label}（${t.kind}）${t.size} 人：${t.roles.map((r) => r.title).join('、')}`)
    }
    return lines.join('\n')
  }

  if (op === 'match') {
    const text = arg.task
    if (!text) return '需要给出任务描述：/team match <任务>'
    const r = matchTask(text)
    const lines = [
      `任务类型：${r.taskLabel}（置信 ${r.confidence}）`,
      `判定依据：${r.classifyReason}`,
    ]
    if (r.recommend) {
      lines.push(`推荐团队：${r.recommend.name}`)
      lines.push(`理由：${r.matchReason}`)
      lines.push(`编制：${r.recommend.present.length}/${r.recommend.roles.length}`)
    } else {
      lines.push('没有可用团队，建议按模板新建。')
    }
    lines.push(`并行建议：${r.concurrencyHint}`)
    return lines.join('\n')
  }

  return '未知操作。'
}

/* ── tool 面 ──────────────────────────────────────────────── */

/** 共用的 output schema 片段 */
const TEAM_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', required: true },
    name: { type: 'string', required: true },
    kind: { type: 'string', required: true },
    kindLabel: { type: 'string', required: true },
    members: { type: 'number', required: true },
    maxMembers: { type: 'number', required: true },
    bound: { type: 'number', required: true },
    idle: { type: 'number', required: true },
    rosterFilled: { type: 'number', required: true },
    rosterTotal: { type: 'number', required: true },
    rosterComplete: { type: 'boolean', required: true },
    missingRoles: { type: 'array', required: true, items: { type: 'string' } },
    domainClean: { type: 'boolean', required: true },
    crossDomain: { type: 'array', required: true, items: { type: 'string' } },
  },
}

const MEMBER_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    name: { type: 'string', required: true },
    label: { type: 'string', required: true },
    status: { type: 'string', required: true },
    canWork: { type: 'boolean', required: true },
    model: { type: 'string' },
  },
}

/**
 * 构造并注册全部工具。
 * @param {object} ctx Cordis context
 * @param {function} defineTool 宿主提供的定义器
 * @returns {number} 注册成功的工具数
 */
export function registerTools(ctx, defineTool) {
  if (!ctx || !ctx.tools || typeof ctx.tools.register !== 'function') return 0
  let n = 0
  const reg = (opts) => {
    try {
      ctx.tools.register(defineTool(opts))
      n++
    } catch (e) {
      console.warn(`[ai-team-console] 注册工具 ${opts.name} 失败：${e && e.message ? e.message : e}`)
    }
  }

  // ① 团队状态
  reg({
    name: 'team_status',
    description:
      '列出本机所有 Agent 团队及其编制状态（成员数、名额、可派人数）。'
      + '「可派」指该成员已绑定宿主会话、能真正接收任务；有成员但可派为 0 说明会话失效，需要重建。',
    parameters: {
      teamId: {
        type: 'string',
        description: '只看某个团队；省略返回全部。',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          count: { type: 'number', required: true },
          teams: { type: 'array', required: true, items: TEAM_SCHEMA },
        },
      },
      render(_a, v) {
        const lines = [`团队 ${v.count} 个`]
        for (const t of v.teams) {
          let roster
          if (!t.rosterComplete) {
            roster = `缺 ${t.missingRoles.length} 个角色（${t.missingRoles.join('、')}）`
          } else if (t.domainClean) {
            roster = `编制齐全 ${t.rosterFilled}/${t.rosterTotal}`
          } else {
            // crossDomain 是对象数组，取 role 名拼，别直接 join
            const names = (t.crossDomain || []).map((x) => (
              typeof x === 'string' ? x : `${x.role}←${x.member}(${x.memberDomain})`
            ))
            roster = `编制齐全但跨域借人：${names.join('、')}`
          }
          lines.push(`${t.name} [${t.kindLabel}] ${t.members}/${t.maxMembers} 人 可派 ${t.bound} · ${roster}`)
        }
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    execute(args) {
      const all = teamOverview()
      const teams = args.teamId ? all.filter((t) => t.id === args.teamId) : all
      return Promise.resolve({ ok: true, count: teams.length, teams })
    },
  })

  // ② 团队成员
  reg({
    name: 'team_members',
    description: '列出指定团队的成员、各自绑定的模型，以及能否接收任务（canWork）。',
    parameters: {
      teamId: {
        type: 'string',
        required: true,
        description: '团队 id，从 team_status 取。',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          teamId: { type: 'string', required: true },
          count: { type: 'number', required: true },
          members: { type: 'array', required: true, items: MEMBER_SCHEMA },
        },
      },
      render(_a, v) {
        const lines = [`${v.teamId} 成员 ${v.count} 人`]
        for (const m of v.members) {
          lines.push(`${m.label} ${m.status} ${m.canWork ? '可接' : '无会话'}`)
        }
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    execute(args) {
      const ms = teamMembers(args.teamId)
      return Promise.resolve({ ok: true, teamId: args.teamId, count: ms.length, members: ms })
    },
  })

  // ③ 编制模板
  reg({
    name: 'team_templates',
    description:
      '列出所有场景类型对应的团队编制模板（软件开发 6 人 / 文档 3 人 / 研究 3 人 / 电商 3 人 / 通用 3 人），'
      + '含每个岗位的名称与职责。建队前用它决定该配几个人、配哪些角色。',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          templates: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                kind: { type: 'string', required: true },
                label: { type: 'string', required: true },
                describe: { type: 'string', required: true },
                size: { type: 'number', required: true },
                roleTitles: { type: 'array', required: true, items: { type: 'string' } },
              },
            },
          },
        },
      },
      render(_a, v) {
        const lines = [`编制模板 ${v.templates.length} 种`]
        for (const t of v.templates) {
          lines.push(`${t.label} ${t.size} 人：${t.roleTitles.join('、')}`)
        }
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    execute() {
      const ts = listTemplates().map((t) => ({
        kind: t.kind,
        label: t.label,
        describe: t.describe,
        size: t.size,
        roleTitles: t.roles.map((r) => r.title),
      }))
      return Promise.resolve({ ok: true, templates: ts })
    },
  })

  // ④ 任务匹配
  reg({
    name: 'team_match',
    description:
      '根据任务描述识别它属于哪类工作（软件开发/文档/研究/电商/通用），'
      + '并从现有团队里推荐最合适的一个，同时给出建议的并行上限。'
      + '派活前先调它，不要凭感觉挑团队。',
    parameters: {
      task: {
        type: 'string',
        required: true,
        description: '用户的任务描述原文。',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          taskKind: { type: 'string', required: true },
          taskLabel: { type: 'string', required: true },
          confidence: { type: 'number', required: true },
          reason: { type: 'string', required: true },
          recommendTeamId: { type: 'string' },
          recommendName: { type: 'string' },
          fit: { type: 'string' },
          missing: { type: 'array', items: { type: 'string' } },
          concurrencyHint: { type: 'number', required: true },
        },
      },
      render(_a, v) {
        return [{
          type: 'text',
          text: `${v.taskLabel}（${v.confidence}）→ ${v.recommendName || '无合适团队'}`
            + `，并发建议 ${v.concurrencyHint}`,
        }]
      },
    },
    execute(args) {
      const r = matchTask(args.task)
      const rec = r.recommend
      return Promise.resolve({
        ok: true,
        taskKind: r.taskKind,
        taskLabel: r.taskLabel,
        confidence: r.confidence,
        reason: r.classifyReason,
        recommendTeamId: rec ? rec.teamId : undefined,
        recommendName: rec ? rec.name : undefined,
        fit: rec ? rec.fit : undefined,
        missing: rec ? rec.missing.map((x) => x.title) : [],
        concurrencyHint: r.concurrencyHint,
      })
    },
  })

  return n
}

/* ── command 面 ───────────────────────────────────────────── */

const USAGE = [
  '/team              看所有团队编制状态',
  '/team status       同上',
  '/team members <id> 看某团队成员与可派状态',
  '/team templates    看 5 种场景的编制模板',
  '/team match <任务>  识别任务类型并推荐团队',
  '/team help         用法',
].join('\n')

/**
 * 处理 /team 命令。
 * @param {object} invocation { rawInput }
 * @returns {{kind:'success'|'error', text:string}}
 */
export function handleTeamCommand(invocation) {
  const raw = String((invocation && invocation.rawInput) || '').trim()
  const parts = raw.split(/\s+/).filter(Boolean)
  const sub = (parts[0] || '').toLowerCase()

  try {
    if (!sub || sub === 'status') {
      return { kind: 'success', text: renderForHuman('status') }
    }
    if (sub === 'help' || sub === '?') {
      return { kind: 'success', text: USAGE }
    }
    if (sub === 'templates') {
      return { kind: 'success', text: renderForHuman('templates') }
    }
    if (sub === 'members') {
      const id = parts[1]
      if (!id) return { kind: 'error', text: '需要 teamId。先跑 /team status 看有哪些团队。\n\n' + USAGE }
      return { kind: 'success', text: renderForHuman('members', { teamId: id }) }
    }
    if (sub === 'match') {
      const task = parts.slice(1).join(' ')
      if (!task) return { kind: 'error', text: '需要任务描述：/team match <任务>\n\n' + USAGE }
      return { kind: 'success', text: renderForHuman('match', { task }) }
    }
    return { kind: 'error', text: `未知子命令：${sub}\n\n${USAGE}` }
  } catch (e) {
    return { kind: 'error', text: `执行失败：${e && e.message ? e.message : e}` }
  }
}

/**
 * 注册 /team 命令。宿主没提供 commands 服务时降级为 no-op。
 * @returns {boolean} 是否注册成功
 */
export function registerCommand(ctx) {
  if (!ctx || !ctx.commands || typeof ctx.commands.register !== 'function') return false
  try {
    ctx.commands.register({
      definitionId: 'dsh-ai-team-console',
      name: 'team',
      description: '团队模式：看编制状态 / 团队成员 / 编制模板 / 按任务匹配团队',
      input: { hint: '[status|members <id>|templates|match <任务>|help]' },
      handler: (invocation) => handleTeamCommand(invocation),
    })
    return true
  } catch (e) {
    console.warn(`[ai-team-console] 注册 /team 命令失败：${e && e.message ? e.message : e}`)
    return false
  }
}
