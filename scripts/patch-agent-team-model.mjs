#!/usr/bin/env node
/**
 * DSH 官方包补丁：让 spawn_teammate 支持指定模型
 * =================================================
 *
 * 问题
 * ----
 * 团队成员一律继承 Lead 的模型，无法按能力域分派不同模型。
 *
 * 根因（三层，只有中间一层是断点）
 * --------------------------------
 *   ① tool-agent-team  spawn_teammate 入参 schema 里没有 model 字段
 *   ② agent-team       spawnAdmitted 调 startActivation 时只传 { prompt, parent }
 *                      —— 没把 agentOptions 传下去  ← 这就是断点
 *   ③ dsh-subagent     startLocal 完整支持 request.agentOptions.model，
 *                      经 resolveChildAgentOptions(parent, requested, depth) 覆盖父级取值
 *
 * 补丁做三件事
 * ------------
 *   [1] dsh-experimental-tool-agent-team/lib/index.js
 *       spawn_teammate 参数表加 model / agentProvider / reasoningEffort 三项
 *       并把它们装进 agentOptions 传给 spawnTeammate
 *   [2] dsh-experimental-agent-team/lib/index.js
 *       spawnAdmitted 把 request.agentOptions 原样透传给 startActivation
 *   [3] 两处均写入幂等标记，重复运行安全
 *
 * 幂等设计
 * --------
 *   每处改动前后各打一个识别标记（PATCH:DYNAMODEL:*）。
 *   运行时先检测标记：已打过就跳过，不会重复插入。
 *   这样升级 DSH 后重跑本脚本即可重新打上，不需要手工回滚旧补丁。
 *
 * 用法
 * ----
 *   node patch-agent-team-model.mjs            # 打补丁（已打过则跳过）
 *   node patch-agent-team-model.mjs --check    # 只检测状态
 *   node patch-agent-team-model.mjs --revert   # 回滚（从 .bak-dynamodel 恢复）
 *   node patch-agent-team-model.mjs --diff     # 显示将要做的改动
 */
import { readFileSync, writeFileSync, copyFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { execSync } from 'node:child_process'

const APP = process.env.DSH_APP_DIR || 'D:\\软件\\DSH\\DSH Desktop\\resources\\app'
const NM = join(APP, 'node_modules', '@deepseek-ai')

const TOOL_FILE = join(NM, 'dsh-experimental-tool-agent-team', 'lib', 'index.js')
const TEAM_FILE = join(NM, 'dsh-experimental-agent-team', 'lib', 'index.js')

const MARK_TOOL_PARAMS = 'PATCH:DYNAMODEL:TOOL:PARAMS'
const MARK_TOOL_EXEC = 'PATCH:DYNAMODEL:TOOL:EXEC'
const MARK_TEAM = 'PATCH:DYNAMODEL:TEAM'
const MARK_POLICY = 'PATCH:DELEGATEFIRST:POLICY'
const MARK_IDENTITY = 'PATCH:DELEGATEFIRST:IDENTITY'
const MARK_MEMBER_MODEL = 'PATCH:KEEPMODEL:MEMBER'
const MARK_MEMBER_VIEW = 'PATCH:KEEPMODEL:VIEW'
const MARK_MEMBER_SCHEMA = 'PATCH:KEEPMODEL:SCHEMA'
const MARK_LIST_MODEL = 'PATCH:KEEPMODEL:LIST'
const MARK_NAMING = 'PATCH:NAMING:POLICY'
const MARK_MODEL_MANDATE = 'PATCH:MODELMANDATE:POLICY:v3'
const MARK_DEFAULT_CFG = 'PATCH:DEFAULTCFG:SCHEMA'
const MARK_DEFAULT_USE = 'PATCH:DEFAULTCFG:EXEC'

const mode = process.argv.includes('--check') ? 'check'
  : process.argv.includes('--revert') ? 'revert'
    : process.argv.includes('--diff') ? 'diff'
      : 'apply'

function read(p) {
  if (!existsSync(p)) { console.error(`✗ 文件不存在: ${p}`); process.exit(1) }
  return readFileSync(p, 'utf8')
}

function backup(p) {
  const bak = p + '.bak-dynamodel'
  if (!existsSync(bak)) {
    copyFileSync(p, bak)
    console.log(`  已备份 → ${bak.split('\\').pop()}`)
  } else {
    console.log(`  备份已存在，不覆盖 → ${bak.split('\\').pop()}`)
  }
}

/* ────────────────────────────────────────────────────────────────
 * 补丁 [1] tool-agent-team：spawn_teammate 加三个参数并传下去
 * ──────────────────────────────────────────────────────────────── */

// 参数表：在 context 参数之后插入三项
const TOOL_PARAM_ANCHOR = `\t\t\t\tcontext: {
\t\t\t\t\ttype: "string",
\t\t\t\t\tenum: ["fresh", "fork"],
\t\t\t\t\tdescription: "fresh starts without Lead history; fork inherits completed Lead turns. Defaults to fresh."
\t\t\t\t}
\t\t\t},`

const TOOL_PARAM_PATCHED = `\t\t\t\tcontext: {
\t\t\t\t\ttype: "string",
\t\t\t\t\tenum: ["fresh", "fork"],
\t\t\t\t\tdescription: "fresh starts without Lead history; fork inherits completed Lead turns. Defaults to fresh."
\t\t\t\t},
\t\t\t\t// ${MARK_TOOL_PARAMS} —— 按能力域指定子成员模型（补丁新增，见 patch-agent-team-model.mjs）
\t\t\t\tmodel: {
\t\t\t\t\ttype: "string",
\t\t\t\t\tdescription: "Child model id. Overrides the parent's model for this teammate."
\t\t\t\t},
\t\t\t\tagentProvider: {
\t\t\t\t\ttype: "string",
\t\t\t\t\tdescription: "Child model provider. Pair with model; omitted keeps the parent's provider."
\t\t\t\t},
\t\t\t\treasoningEffort: {
\t\t\t\t\ttype: "string",
\t\t\t\t\tdescription: "Child reasoning effort. Requires model or agentProvider to take effect."
\t\t\t\t}
\t\t\t},`

// execute 体：把三项装进 agentOptions
const TOOL_EXEC_ANCHOR = `\t\t\t\treturn { member: modelMember((await ctx.agentTeams.spawnTeammate(agent, {
\t\t\t\t\tname: args.name,
\t\t\t\t\tdescription: args.description,
\t\t\t\t\tprompt: [{
\t\t\t\t\t\ttype: "text",
\t\t\t\t\t\ttext: args.prompt
\t\t\t\t\t}],
\t\t\t\t\tcontext,
\t\t\t\t\tprovider: context === "fork" ? config.forkProvider : config.freshProvider,
\t\t\t\t\tsignal: exec.signal
\t\t\t\t})).member) };`

const TOOL_EXEC_PATCHED = `\t\t\t\t// ${MARK_TOOL_EXEC}
\t\t\t\t//
\t\t\t\t// 单靠提示词要求「必须传 model」不可靠 —— 实测模型照样不传，
\t\t\t\t// 成员一律继承 Lead 的模型。所以这里做成**代码级兜底**：
\t\t\t\t// 调用方没显式指定时，自动补一个默认路由，
\t\t\t\t// 让「不传」也拿不到 Lead 的模型。
\t\t\t\t//
\t\t\t\t// 默认值从 config 取（由 cordis.patch.yml 的 tool-agent-team 配置块提供），
\t\t\t\t// 不写死在代码里 —— tool-agent-team 是独立包，读不到 ai-team-console 的
\t\t\t\t// FREE_POOL，写死会导致免费通道一换就得回来重打补丁。
\t\t\t\t// 当前默认对准 FREE_POOL 首个 stable 项：raccoon/sn-sensenova-6-8-flash。
\t\t\t\tconst DEFAULT_ROUTE = {
\t\t\t\t\tprovider: config.defaultModelProvider ?? "raccoon",
\t\t\t\t\tmodel: config.defaultModel ?? "sn-sensenova-6-8-flash",
\t\t\t\t\treasoningEffort: config.defaultModelEffort ?? "on"
\t\t\t\t};
\t\t\t\tconst agentOptions = {};
\t\t\t\tconst pickedProvider = args.agentProvider ?? DEFAULT_ROUTE.provider;
\t\t\t\tconst pickedModel = args.model ?? DEFAULT_ROUTE.model;
\t\t\t\tconst pickedEffort = args.reasoningEffort ?? DEFAULT_ROUTE.reasoningEffort;
\t\t\t\tif (pickedProvider !== void 0) agentOptions.provider = pickedProvider;
\t\t\t\tif (pickedModel !== void 0) agentOptions.model = pickedModel;
\t\t\t\tif (pickedEffort !== void 0) agentOptions.reasoningEffort = pickedEffort;
\t\t\t\treturn { member: modelMember((await ctx.agentTeams.spawnTeammate(agent, {
\t\t\t\t\tname: args.name,
\t\t\t\t\tdescription: args.description,
\t\t\t\t\tprompt: [{
\t\t\t\t\t\ttype: "text",
\t\t\t\t\t\ttext: args.prompt
\t\t\t\t\t}],
\t\t\t\t\tcontext,
\t\t\t\t\tprovider: context === "fork" ? config.forkProvider : config.freshProvider,
\t\t\t\t\tagentOptions,
\t\t\t\t\tsignal: exec.signal
\t\t\t\t})).member) };`

/* ────────────────────────────────────────────────────────────────
 * 补丁 [2] agent-team：spawnAdmitted 透传 agentOptions
 * ──────────────────────────────────────────────────────────────── */

const TEAM_ANCHOR = `\t\t\t\trequest: {
\t\t\t\t\tprompt: request.prompt,
\t\t\t\t\tparent: root
\t\t\t\t},`

const TEAM_PATCHED = `\t\t\t\trequest: {
\t\t\t\t\tprompt: request.prompt,
\t\t\t\t\tparent: root,
\t\t\t\t\t// ${MARK_TEAM} —— 透传子成员模型选择。
\t\t\t\t\t// 不断这一层，上面 tool 层收的 model 就到不了 dsh-subagent 的
\t\t\t\t\t// resolveChildAgentOptions，成员只能继承 Lead 的模型。
\t\t\t\t\t...(request.agentOptions !== void 0 ? { agentOptions: request.agentOptions } : {})
\t\t\t\t},`

/* ────────────────────────────────────────────────────────────────
 * 补丁 [3] 委派优先：teamPolicy 明确要求 Lead 每轮都派活
 *
 * 问题：实测团队模式只有第一轮会委派，第 2 轮起 Lead 全自己干。
 *
 * 根因：官方 teamPolicy 只讲「工具怎么用」（怎么 spawn、怎么 send、
 * 任务怎么 claim），**没有一个字说「Lead 该把活派出去」**。
 * 加上 preset-team 的 persona.prefix 是空字符串，模型没有任何
 * 「我是管理者」的角色认知，于是退回通用助手行为——自己能干就干。
 *
 * 第一轮之所以会派，是因为用户明确说了「开个团队/派给人」；
 * 后续轮用户直接下任务，Lead 就自己上了。
 *
 * 修法：在 teamPolicy 开头插入一段委派纪律，明确 Lead 的角色与默认动作。
 * ──────────────────────────────────────────────────────────────── */

// 锚点用「单行 + 真实的换行与制表符」，不要跨多行拼——
// 跨行拼时只要缩进或空行有一个字节不符就匹配不上（踩过）。
//
// 标记放哪：不能放进模板字符串（会变成模型读到的提示文本），
// 所以放函数上方的注释里。用 POLICY_ANCHOR 上方那行注释承载标记。
const POLICY_FUNC_LINE = 'function teamPolicy(interrupt) {'
const POLICY_FUNC_PATCHED = `// ${MARK_POLICY}\n${POLICY_FUNC_LINE}`

const POLICY_ANCHOR = '\treturn `Agent Teams is available in this session'

const POLICY_PATCHED = `\t// ${MARK_POLICY}\n\treturn \`Agent Teams is available in this session

DELEGATION IS THE DEFAULT. You are the Team Lead: your job is to decide who does what, not to do the work yourself.
For EVERY new request — the first turn and every turn after it — do this before touching any file:
1. Decide whether a teammate should own it. The answer is yes whenever any existing or creatable member could do it.
2. If a suitable member exists, call send_message to that member with a complete brief (goal, constraints, file paths, acceptance). An inactive member is woken by send_message.
3. If none exists, call spawn_teammate first, then send_message.
4. Work on it yourself ONLY when no member could plausibly do it (for example a one-line answer, or a decision only the Lead can make). When you do, state explicitly why it was not delegated.
Do not let a later turn degrade into solo work. The team persists across turns; reuse existing members instead of respawning, and do not silently take over a task you already assigned.`

/* 补丁 [4] 身份提示：Lead 身份里也强调一次（identity 每轮都注入，覆盖面最广） */

// 同样用单行锚点，只替换三元里的 lead 分支。
// 标记放上一个语句行（const { role, name } = ...）之后作注释，不进提示文本。
const IDENTITY_ANCHOR = '"You are the Team Lead named \\"lead\\"."'
const IDENTITY_PATCHED = '"You are the Team Lead named \\"lead\\". Delegate every task to a teammate by default; do it yourself only when no member could, and say why."'
const IDENTITY_MARK_COMMENT = '\t\t\t\tconst { role, name } = ctx.agentTeams.membership(agent);'
const IDENTITY_MARK_PATCHED = `${IDENTITY_MARK_COMMENT}\n\t\t\t\t// ${MARK_IDENTITY}`

/* ────────────────────────────────────────────────────────────────
 * 补丁 [5] 模型持久化：member 记录里存下创建时的模型
 *
 * 问题：成员一旦跑完变成 inactive，list_agents 显示的模型就退回默认值。
 *
 * 根因：memberView 里这行
 *   ...live?.options.model === void 0 ? {} : { model: live.options.model }
 * 读的是**当前活着的会话**的模型；会话销毁后 live 是 undefined，
 * 于是这个字段整个消失，界面回落到默认值。
 * 而 spawnAdmitted 构造的 member 对象里根本没有 model 字段，
 * 所以也没法回落 —— 模型信息在会话结束时彻底丢了。
 *
 * 证明（实测两轮）：
 *   model-probe   建时返回 sn-sensenova-6-8-flash      跑完后显示 deepseek-v4.1-flash ❌
 *   model-probe-2 建时返回 sn-sensenova-6-8-flash-lite 正在跑显示 sn-sensenova-6-8-flash-lite ✅
 *
 * 修法两处：
 *   [5a] spawnAdmitted 的 member 对象记下 request.agentOptions 里的模型
 *   [5b] memberView 在 live 缺失时回落到 member.model
 * ──────────────────────────────────────────────────────────────── */

const MEMBER_ANCHOR = `		const member = {
			id: childId,
			name,
			description,
			provider: requiredText(request.provider, "provider", 200),
			context: request.context,
			phase: "provisioning"
		};`

const MEMBER_PATCHED = `		const member = {
			id: childId,
			name,
			description,
			provider: requiredText(request.provider, "provider", 200),
			context: request.context,
			// ${MARK_MEMBER_MODEL} —— 记下创建时指定的模型。
			// 会话销毁后 live 会消失，memberView 靠这个字段回落，
			// 否则 list_agents 会显示成默认模型（看起来像补丁没生效）。
			...(request.agentOptions?.model !== void 0 ? { model: request.agentOptions.model } : {}),
			...(request.agentOptions?.reasoningEffort !== void 0 ? { reasoningEffort: request.agentOptions.reasoningEffort } : {}),
			phase: "provisioning"
		};`

const VIEW_ANCHOR = '\t\t\t...live?.options.model === void 0 ? {} : { model: live.options.model },'
const VIEW_PATCHED = `\t\t\t// ${MARK_MEMBER_VIEW} —— live 优先，会话已销毁时回落到 member 上记的值。
			// 只读 live 的话，成员一跑完模型就显示成默认值，看起来像指定失效。
			...live?.options.model !== void 0
				? { model: live.options.model }
				: (member.model !== void 0 ? { model: member.model } : {}),`

/* ────────────────────────────────────────────────────────────────
 * 补丁 [5d] 修复 list_agents 的模型回落（这才是根因）
 *
 * [5b] 改的是 memberView()，但 list_agents 根本不走那个方法 ——
 * 它走 TeamRoster.list()，那里的逻辑是：
 *
 *   const model = live?.options.model ?? root.options.model;
 *                                 ↑ 会话死了就回落到 **Lead** 的模型
 *
 * 所以成员一跑完，界面上就显示 Lead 正在用的 deepseek-v4.1-flash，
 * 看起来像「模型参数完全没生效」。
 *
 * 正确顺序应该是：活会话 → 成员自己的记录 → Lead（最后兜底）。
 * ──────────────────────────────────────────────────────────────── */

const LIST_ANCHOR = '\t\t\tconst model = live?.options.model ?? root.options.model;'
const LIST_PATCHED = `\t\t\t// ${MARK_LIST_MODEL} —— 回落链改成：活会话 → 成员自己记的 → Lead 兜底。
			// 原来只有 live ?? root.options.model：成员一 inactive 就显示成 Lead 的模型，
			// 界面看起来像「指定的模型没生效」，实际会话跑的是对的。
			const model = live?.options.model ?? member.model ?? root.options.model;`

/* ────────────────────────────────────────────────────────────────
 * 补丁 [5c] 扩展 member 持久化 schema
 *
 * 为什么必须有这一处：[5a] 往 member 对象里加了 model/reasoningEffort，
 * 但 teamMemberSnapshotSchema 是 **.strict()** 的，多一个字段就抛：
 *   Error: persisted Agent Teams team/member payload is invalid
 *   （cause 是 zod 的 unrecognized_keys）
 * 也就是说 [5a] 只改了一半 —— 写进去的字段被校验挡下，spawn 直接失败。
 *
 * 修法：在 schema 里声明这两个可选字段。
 * 用 .optional() 而不是 .default()，这样老数据（没有这两个字段）仍然能解析。
 * ──────────────────────────────────────────────────────────────── */

// 锚点必须带上**下一行**才能唯一命中：
// `phase` + `error` + `}).strict();` 这段在 member 和 task 两个 schema 里完全相同，
// 只靠它匹配会命中 2 处（实测遇到了）。用紧随其后的定义名区分。
const MEMBER_SCHEMA_ANCHOR = `	phase: z$1.enum([
		"provisioning",
		"active",
		"failed"
	]),
	error: z$1.string().optional()
}).strict();
const teamTaskSnapshotSchema = z$1.object({`

const MEMBER_SCHEMA_PATCHED = `	phase: z$1.enum([
		"provisioning",
		"active",
		"failed"
	]),
	error: z$1.string().optional(),
	// ${MARK_MEMBER_SCHEMA} —— 补上 [5a] 写进 member 的两个字段。
	// 这个 schema 是 .strict() 的：不在这里声明，写进去就抛
	// 「persisted Agent Teams team/member payload is invalid」。
	// 用 optional 保证老记录（没这两个字段）仍能解析。
	model: z$1.string().optional(),
	reasoningEffort: z$1.string().optional()
}).strict();
const teamTaskSnapshotSchema = z$1.object({`

/* ────────────────────────────────────────────────────────────────
 * 补丁 [6] 成员命名规范：禁止自造复合名
 *
 * 问题：模型给成员起名爱用自造复合词——
 *   toolchain-analyst / product-code-analyst / docs-and-state-analyst
 * 界面上全是英文看不懂。
 *
 * 根因有两层：
 *   ① MEMBER_NAME 正则 /^[a-z0-9]+(?:-[a-z0-9]+)*$/ 强制小写 ASCII，
 *      中文名根本不合法 —— 这层不能动（名字进 journal 键、URL、查找逻辑）
 *   ② 宿主没规定「该用哪些名字」，模型自由发挥造复合词
 *
 * 修法：不动正则（风险太高），改在 teamPolicy 里给出**固定岗位名清单**，
 * 让模型从清单里挑，而不是现编。名字保持在 ASCII 契约内、
 * 且与 DOMAIN_CATALOG / ROLE_ALIASES 的岗位名对齐，
 * 面板再用 displayName 翻成中文。
 * ──────────────────────────────────────────────────────────────── */

// 标记必须放在模板字符串外。放进 `return \`...\`` 里那行文字会直接被模型读到
// （踩过：// PATCH:NAMING:POLICY 出现在提示正文第一行）。
// 做法：先单独往 return 上方插一行标记注释，再替换正文首句。
const NAMING_RETURN_ANCHOR = '\treturn `Agent Teams is available in this session'
const NAMING_RETURN_PATCHED = `\t// ${MARK_NAMING}\n${NAMING_RETURN_ANCHOR}`

const NAMING_ANCHOR = 'DELEGATION IS THE DEFAULT.'

// 只在正文里插命名规范，不带任何标记
const NAMING_PATCHED = `NAMING: member names are lowercase-kebab-case ASCII only (Chinese is rejected by the runtime). Pick a name from this fixed roster instead of inventing compound words:
  product-manager, ui-designer, ux-designer, frontend, backend, fullstack, mobile, qa, devops, dba, algorithm, security, tech-lead, architect, auditor, analyst, collector, data-engineer, writer, editor, translator
If none fits, use one of those as the base plus a short suffix, but never invent a chain of three or more words. Put the human-readable Chinese title in "description", not in the name.

DELEGATION IS THE DEFAULT.`

/* ────────────────────────────────────────────────────────────────
 * 补丁 [8] 兜底模型改为可配置（不再写死）
 *
 * 问题：补丁 [1b] 把兜底写死在代码里：
 *   const DEFAULT_ROUTE = { provider: "raccoon", model: "sn-sensenova-6-8-flash" }
 *
 * 这是错的 —— tool-agent-team 是独立包，读不到 ai-team-console 的 FREE_POOL。
 * 免费池一变（新增通道、通道失效、换成 1024K 上下文的 ofm 免费档），
 * 兜底完全不知情，只能回来重打补丁。
 *
 * 修法：把 defaultModelProvider / defaultModel / defaultModelEffort
 * 做成 Config 的三个可选项，在 cordis.patch.yml 的 tool-agent-team 配置块里传值。
 * 以后调整免费通道只改配置，不动代码。
 * ──────────────────────────────────────────────────────────────── */

const CONFIG_SCHEMA_ANCHOR = `const Config = z.object({
\tinterrupt: z.boolean().default(true),
\tfreshProvider: z.string().default("spawn"),
\tforkProvider: z.string().default("fork")
});`

const CONFIG_SCHEMA_PATCHED = `const Config = z.object({
\tinterrupt: z.boolean().default(true),
\tfreshProvider: z.string().default("spawn"),
\tforkProvider: z.string().default("fork"),
\t// ${MARK_DEFAULT_CFG} —— 子成员的兜底模型，从 cordis.patch.yml 传入。
\t// 默认值取 FREE_POOL 里第一个 stable 项（raccoon/sn-sensenova-6-8-flash）。
\t// 换免费通道时只改配置，不用重打补丁。
\tdefaultModelProvider: z.string().required(false),
\tdefaultModel: z.string().required(false),
\tdefaultModelEffort: z.string().required(false)
});`

const CONFIG_RESOLVED_ANCHOR = `\tconst resolved = {
\t\tinterrupt: config.interrupt ?? true,
\t\tfreshProvider: config.freshProvider ?? "spawn",
\t\tforkProvider: config.forkProvider ?? "fork"
\t};`

const CONFIG_RESOLVED_PATCHED = `\tconst resolved = {
\t\tinterrupt: config.interrupt ?? true,
\t\tfreshProvider: config.freshProvider ?? "spawn",
\t\tforkProvider: config.forkProvider ?? "fork",
\t\t// ${MARK_DEFAULT_CFG}:RESOLVED —— 兜底模型的 resolved 值
\t\tdefaultModelProvider: config.defaultModelProvider ?? "raccoon",
\t\tdefaultModel: config.defaultModel ?? "sn-sensenova-6-8-flash",
\t\tdefaultModelEffort: config.defaultModelEffort ?? "on"
\t};`

// execute 里改用 config 来源，不再写死
const DEFAULT_ROUTE_ANCHOR = `\t\t\t\tconst DEFAULT_ROUTE = {
\t\t\t\t\tprovider: "raccoon",
\t\t\t\t\tmodel: "sn-sensenova-6-8-flash",
\t\t\t\t\treasoningEffort: "on"
\t\t\t\t};`

const DEFAULT_ROUTE_PATCHED = `\t\t\t\t// ${MARK_DEFAULT_USE} —— 从 config 取，不再写死。
\t\t\t\t// config 由 cordis.patch.yml 的 tool-agent-team 配置块提供，
\t\t\t\t// 与 ai-team-console 的 FREE_POOL 保持人工同步（免费通道变了改配置即可）。
\t\t\t\tconst DEFAULT_ROUTE = {
\t\t\t\t\tprovider: config.defaultModelProvider ?? "raccoon",
\t\t\t\t\tmodel: config.defaultModel ?? "sn-sensenova-6-8-flash",
\t\t\t\t\treasoningEffort: config.defaultModelEffort ?? "on"
\t\t\t\t};`

/* ────────────────────────────────────────────────────────────────
 * 补丁 [7] 模型强制：spawn 必须带 model/agentProvider
 *
 * 为什么还需要这一条：
 *   [1a][1b] 让 spawn_teammate **能** 接收 model 参数，
 *   [2] + agent-loop 的 prepareRequest 让它 **真的生效**，
 *   [5a][5c][5b][5d] 让它 **存得下、读得出**。
 *   但传不传，是 Lead 在调用时自己决定的 —— 官方 policy 从未要求过。
 *   实测：模型自己 spawn 时只传 name/description/prompt，
 *   model 一律继承 Lead，于是所有成员都跑在 Lead 的模型上。
 *
 * 修法：在 teamPolicy 里把「必须传 model」写成硬性要求，
 * 并给出本机实际可用的 provider/model 清单，
 * 免得模型瞎编一个不存在的模型名（那会 NO_ADAPTER 直接失败）。
 * ──────────────────────────────────────────────────────────────── */

const MODEL_ANCHOR = 'NAMING: member names are lowercase-kebab-case ASCII only'

// 标记单独插在 return 上方，不进正文（这是踩过两次的坑）
const MODEL_RETURN_ANCHOR = '\treturn `Agent Teams is available in this session'
const MODEL_RETURN_PATCHED = `\t// ${MARK_MODEL_MANDATE}\n${MODEL_RETURN_ANCHOR}`

const MODEL_PATCHED = `MODEL IS MANDATORY ON SPAWN. Every spawn_teammate call MUST pass agentProvider, model and reasoningEffort. Omitting them no longer inherits your model — the runtime fills a configured free fallback — but an explicit pick still beats the fallback, so choose deliberately.

FREE CHANNELS ARE NOT PAID CHANNELS. A zero credit balance does not disable them: they are free at the protocol level. Always prefer a free channel over a paid one.
  code work (writing / refactoring / running scripts)
      raccoon / sn-sensenova-6-8-flash        effort "on"    free, text+image, ~8.6s — FIRST CHOICE
      raccoon / sn-sensenova-6-8-flash-lite   effort "on"    free, text+image, faster and cheaper
  quick mechanical work (rename / format / bulk edit)
      raccoon / sn-sensenova-6-8-flash-lite   effort "on"    free
      qodercn / qfmodel                       effort "medium" free, China region, fastest ~4.5s
  review / audit / cross-checking
      deepseek-official / deepseek-flash      effort "max"   paid — use only when a free route already failed
  visual / image understanding
      raccoon / sn-sensenova-6-8-flash        effort "on"     free and multimodal — try this first
      modlens-workbuddy / mimo-v2.6-pro       effort "high"   paid vision route

TWO CHANNELS LOOK FREE BUT ARE NOT RELIABLE, so do not lead with them:
  workbuddy / hy4flash-free   multiplier 0, but it is a LIMITED-TIME PROMO (Nov 16–30, "daily free allowance").
                              When that day's allowance runs out the call fails with "unreachable".
                              Fine as a fallback after a raccoon route; never as the first pick.
  workbuddy / deepseek-v4.1-flash and deepseek-v4-pro   PAID. Blocked by the provider cap in this profile.

Do not invent provider or model ids. If a route fails with NO_ADAPTER, a provider cap, "unreachable", or a rate-limit error, fall through the list above and report which one failed — do not drop to a paid route while a free one is still untried.

NAMING: member names are lowercase-kebab-case ASCII only`

/* ──────────────────────────────────────────────────────────────── */

function applyTo(content, anchor, patched, mark, label) {
  if (content.includes(mark)) {
    console.log(`  ⏭ ${label}：已打过补丁，跳过`)
    return { content, changed: false }
  }
  if (!content.includes(anchor)) {
    console.log(`  ✗ ${label}：找不到锚点，可能版本已变 —— 需人工核对`)
    return { content, changed: false, failed: true }
  }
  // 锚点唯一性检查：多处命中说明上下文不够精确，宁可停下
  const hits = content.split(anchor).length - 1
  if (hits > 1) {
    console.log(`  ✗ ${label}：锚点命中 ${hits} 处，无法确定目标 —— 需人工核对`)
    return { content, changed: false, failed: true }
  }
  console.log(`  ✅ ${label}：锚点命中，将替换 1 处`)
  return { content: content.replace(anchor, patched), changed: true }
}

function run() {
  console.log(`模式：${mode}`)
  console.log(`APP: ${APP}\n`)

  let toolSrc = read(TOOL_FILE)
  let teamSrc = read(TEAM_FILE)

  const toolState = toolSrc.includes(MARK_TOOL_PARAMS) && toolSrc.includes(MARK_TOOL_EXEC)
  const teamModelState = teamSrc.includes(MARK_TEAM)
  // [3][4] 的系统提示文本定义在 tool 包里，不在 team 包（曾查错过文件）
  const policyState = toolSrc.includes(MARK_POLICY) && toolSrc.includes(MARK_NAMING)
  const modelMandateState = toolSrc.includes(MARK_MODEL_MANDATE)
  const defaultCfgState = toolSrc.includes(MARK_DEFAULT_CFG) && toolSrc.includes(MARK_DEFAULT_CFG + ':RESOLVED')
  const identityState = toolSrc.includes(MARK_IDENTITY)
  const memberModelState = teamSrc.includes(MARK_MEMBER_MODEL) && teamSrc.includes(MARK_MEMBER_VIEW) && teamSrc.includes(MARK_MEMBER_SCHEMA) && teamSrc.includes(MARK_LIST_MODEL)

  if (mode === 'check') {
    console.log(`[1] tool-agent-team  spawn_teammate 带模型参数：${toolState ? '✅ 已打' : '❌ 未打'}`)
    console.log(`[2] agent-team        spawnAdmitted 透传 agentOptions：${teamModelState ? '✅ 已打' : '❌ 未打'}`)
    console.log(`[5] agent-team        成员模型持久化（inactive 后仍可见）：${memberModelState ? '✅ 已打' : '❌ 未打'}`)
    console.log(`[3] tool-agent-team    teamPolicy 委派纪律 + 命名规范：${policyState ? '✅ 已打' : '❌ 未打'}`)
    console.log(`[7] tool-agent-team    teamPolicy 模型强制（spawn 必带 model）：${modelMandateState ? '✅ 已打' : '❌ 未打'}`)
    console.log(`[8] tool-agent-team    兜底模型可配置（读 cordis.patch.yml）：${defaultCfgState ? '✅ 已打' : '❌ 未打'}`)
    console.log(`[4] tool-agent-team    Lead 身份补委派职责：${identityState ? '✅ 已打' : '❌ 未打'}`)
    console.log(`\n备份文件：`)
    for (const p of [TOOL_FILE, TEAM_FILE]) {
      const bak = p + '.bak-dynamodel'
      console.log(`  ${existsSync(bak) ? '有' : '无'}  ${bak.split('\\').slice(-3).join('\\')}`)
    }
    return toolState && teamModelState && policyState && identityState ? 0 : 1
  }

  if (mode === 'revert') {
    let ok = true
    for (const p of [TOOL_FILE, TEAM_FILE]) {
      const bak = p + '.bak-dynamodel'
      if (!existsSync(bak)) { console.log(`  ✗ 没有备份，无法回滚：${p.split('\\').slice(-3).join('\\')}`); ok = false; continue }
      copyFileSync(bak, p)
      console.log(`  ✅ 已回滚：${p.split('\\').slice(-3).join('\\')}`)
    }
    return ok ? 0 : 1
  }

  // ── tool-agent-team 侧：三处改动（模型参数 2 处 + 系统提示 2 处，共 4 处）──
  // 注意 teamPolicy / team:identity 两个系统提示文本都定义在 tool 包里，
  // 不在 agent-team 包。最初写错过，靠内容探测纠正的。
  // [8a] Config schema 加三个兜底模型字段
  const r8a = applyTo(toolSrc, CONFIG_SCHEMA_ANCHOR, CONFIG_SCHEMA_PATCHED, MARK_DEFAULT_CFG,
    '[8a] Config schema 加 defaultModelProvider/defaultModel/defaultModelEffort')
  // [8b] apply 里 resolved 出这三个值
  const r8b = applyTo(r8a.content, CONFIG_RESOLVED_ANCHOR, CONFIG_RESOLVED_PATCHED, MARK_DEFAULT_CFG + ':RESOLVED',
    '[8b] resolved 里取兜底模型配置')
  const toolSrc2 = r8b.content
  const r1 = applyTo(toolSrc2, TOOL_PARAM_ANCHOR, TOOL_PARAM_PATCHED, MARK_TOOL_PARAMS,
    '[1a] 参数表加 model/agentProvider/reasoningEffort')
  const r1b = applyTo(r1.content, TOOL_EXEC_ANCHOR, TOOL_EXEC_PATCHED, MARK_TOOL_EXEC,
    '[1b] execute 装 agentOptions')
  // [3] 的标记随 POLICY_PATCHED 一起写进 `return` 上方的行注释，
  // 不进模板字符串 —— 否则那行 "// PATCH:..." 会被当成提示文本喂给模型。
  const r3 = applyTo(r1b.content, POLICY_ANCHOR, POLICY_PATCHED, MARK_POLICY,
    '[3] teamPolicy 加委派优先纪律')
  // [6a] 先往 return 上方插标记注释（模板字符串外），[6b] 再改正文首句
  const r6mark = applyTo(r3.content, NAMING_RETURN_ANCHOR, NAMING_RETURN_PATCHED, MARK_NAMING,
    '[6a] teamPolicy 处插入命名规范标记')
  let r6 = r6mark
  if (!r6mark.failed && !r6mark.content.includes(NAMING_PATCHED)) {
    if (!r6mark.content.includes(NAMING_ANCHOR)) {
      console.log('  ✗ [6b] 命名规范：找不到正文锚点 —— 需人工核对')
      r6 = { ...r6mark, failed: true }
    } else {
      r6 = { ...r6mark, content: r6mark.content.replace(NAMING_ANCHOR, NAMING_PATCHED) }
      console.log('  ✅ [6b] 命名规范正文：锚点命中，将替换 1 处')
    }
  }
  // [7] 模型强制：同样两阶段 —— 先插标记注释，再往正文加 MODEL IS MANDATORY 段
  const r7mark = applyTo(r6.content, MODEL_RETURN_ANCHOR, MODEL_RETURN_PATCHED, MARK_MODEL_MANDATE,
    '[7a] teamPolicy 处插入模型强制标记')
  let r7 = r7mark
  if (!r7mark.failed && !r7mark.content.includes(MODEL_PATCHED)) {
    if (!r7mark.content.includes(MODEL_ANCHOR)) {
      console.log('  ✗ [7b] 模型强制：找不到正文锚点 —— 需人工核对')
      r7 = { ...r7mark, failed: true }
    } else {
      r7 = { ...r7mark, content: r7mark.content.replace(MODEL_ANCHOR, MODEL_PATCHED) }
      console.log('  ✅ [7b] 模型强制正文：锚点命中，将替换 1 处')
    }
  }
  // [4] 标记单独插在 membership 解构语句后（行注释），再替换三元里的 lead 分支。
  // 4b 不用 applyTo：它的"已打过"判据由 4a 的标记代表，避免两套标记打架。
  const r4mark = applyTo(r7.content, IDENTITY_MARK_COMMENT, IDENTITY_MARK_PATCHED, MARK_IDENTITY,
    '[4a] identity 处插入补丁标记')
  let toolFinal = r4mark.content
  if (!r4mark.failed && !r4mark.content.includes(IDENTITY_PATCHED)) {
    if (!r4mark.content.includes(IDENTITY_ANCHOR)) {
      console.log('  ✗ [4b] Lead 身份：找不到锚点 —— 需人工核对')
      r4mark.failed = true
    } else {
      toolFinal = r4mark.content.replace(IDENTITY_ANCHOR, IDENTITY_PATCHED)
      console.log('  ✅ [4b] Lead 身份补委派职责：锚点命中，将替换 1 处')
    }
  } else if (r4mark.content.includes(IDENTITY_PATCHED)) {
    console.log('  ⏭ [4b] Lead 身份：已打过补丁，跳过')
  }

  // ── agent-team 侧：3 处（透传 agentOptions、member 记模型、memberView 回落）──
  const r2 = applyTo(teamSrc, TEAM_ANCHOR, TEAM_PATCHED, MARK_TEAM,
    '[2] spawnAdmitted 透传 agentOptions')
  const r5a = applyTo(r2.content, MEMBER_ANCHOR, MEMBER_PATCHED, MARK_MEMBER_MODEL,
    '[5a] member 记录创建时的模型')
  const r5c = applyTo(r5a.content, MEMBER_SCHEMA_ANCHOR, MEMBER_SCHEMA_PATCHED, MARK_MEMBER_SCHEMA,
    '[5c] 扩展 member 持久化 schema（strict 模式必须声明）')
  const r5b = applyTo(r5c.content, VIEW_ANCHOR, VIEW_PATCHED, MARK_MEMBER_VIEW,
    '[5b] memberView 在会话销毁后回落到 member.model')
  const r5d = applyTo(r5b.content, LIST_ANCHOR, LIST_PATCHED, MARK_LIST_MODEL,
    '[5d] list_agents 的模型回落链修复（真正的根因）')
  const teamFinal = r5d.content

  if (mode === 'diff') {
    console.log('\n=== tool 文件改动预览 ===')
    console.log(toolFinal === read(TOOL_FILE) ? '（无变化）' : '（会变化，见上方标记）')
    console.log('\n=== team 文件改动预览 ===')
    console.log(teamFinal === read(TEAM_FILE) ? '（无变化）' : '（会变化，见上方标记）')
    return 0
  }

  const anyFail = r8a.failed || r8b.failed || r1.failed || r1b.failed || r2.failed || r3.failed || r4mark.failed || r5a.failed || r5b.failed || r5c.failed || r5d.failed || r6.failed || r7.failed
  if (anyFail) {
    console.log('\n⚠️ 有锚点未命中，未写盘。请人工核对版本差异。')
    return 1
  }

  if (toolFinal !== read(TOOL_FILE)) {
    backup(TOOL_FILE)
    writeFileSync(TOOL_FILE, toolFinal, 'utf8')
    console.log(`  已写入 tool-agent-team`)
  }
  if (teamFinal !== read(TEAM_FILE)) {
    backup(TEAM_FILE)
    writeFileSync(TEAM_FILE, teamFinal, 'utf8')
    console.log(`  已写入 agent-team`)
  }

  // 语法自检：补丁后必须能解析
  console.log('\n=== 语法自检 ===')
  for (const p of [TOOL_FILE, TEAM_FILE]) {
    try {
      execSync(`node --check "${p}"`, { stdio: 'pipe' })
      console.log(`  ✅ ${p.split('\\').slice(-3).join('\\')}`)
    } catch (e) {
      console.log(`  ❌ ${p.split('\\').slice(-3).join('\\')} 语法错误，回滚中`)
      const bak = p + '.bak-dynamodel'
      if (existsSync(bak)) copyFileSync(bak, p)
      return 1
    }
  }
  console.log('\n✅ 补丁完成。重启 DSH 后生效。')
  return 0
}

process.exit(run())
