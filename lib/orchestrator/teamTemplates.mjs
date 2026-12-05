/**
 * 团队模板（按场景类型定义该用什么编制的团队）
 *
 * 为什么需要：
 *   此前场景绑哪个团队就永远用哪个，不会按场景类型挑合适编制。
 *   软件开发场景应该派「pm/ui/前端/后端/qa/devops」6 人，
 *   文档场景派「研究/撰写/审校」3 人——编制不同，工具和提示词也该不同。
 *
 * 设计原则：
 *   1. 模板只描述「需要哪些角色」，不描述「团队叫什么」
 *   2. domain 与 teamHealth.CORE_DOMAINS 同一个词汇表，可复用 domainOwned 判定
 *   3. 匹配失败时回落 general（保底能干活）
 */

/** 角色定义：name 用英文（与 CORE_DOMAINS / domainOwned 匹配），title 给人看 */
export const TEAM_TEMPLATES = {
  // ── 软件开发：6 人完整研发链 ──
  software: {
    label: '软件开发',
    describe: '需求 → 设计 → 前端/后端 → 测试 → 运维',
    roles: [
      {
        name: 'pm',
        title: '产品经理',
        duty: '收集需求 / 输出原型 / 规划功能 / 协调各方 / 把控范围与排期',
        reasoningEffort: 'high',
      },
      {
        name: 'ui-designer',
        title: 'UI 设计',
        duty: '界面 / 图标 / 配色 / 视觉稿，保证页面美观统一',
        reasoningEffort: 'high',
      },
      {
        name: 'frontend',
        title: '前端开发',
        duty: '页面与交互 / 多端适配 / 对接接口 / 兼容性',
        reasoningEffort: 'high',
      },
      {
        name: 'maker',
        title: '后端开发',
        duty: '业务逻辑 / 接口 / 数据库 / 后台稳定',
        reasoningEffort: 'high',
      },
      {
        name: 'qa',
        title: '测试',
        duty: '测试用例 / 功能验证 / bug 回归 / 保障交付质量',
        reasoningEffort: 'max',
      },
      {
        name: 'devops',
        title: '运维 DevOps',
        duty: '部署环境 / 上线发布 / 服务维护 / 监控 / 故障处理',
        reasoningEffort: 'high',
      },
    ],
  },

  // ── 文档：研究 → 撰写 → 审校 ──
  docs: {
    label: '文档撰写',
    describe: '研究取证 → 撰写成稿 → 审校定稿',
    roles: [
      {
        name: 'researcher',
        title: '研究员',
        duty: '收集资料 / 核实来源 / 提炼要点 / 标注不确定项',
        reasoningEffort: 'high',
      },
      {
        name: 'writer',
        title: '撰稿人',
        duty: '组织结构 / 撰写正文 / 控制语气一致 / 按格式交付',
        reasoningEffort: 'high',
      },
      {
        name: 'reviewer',
        title: '审校',
        duty: '事实核对 / 语病修正 / 格式统一 / 给出修改清单',
        reasoningEffort: 'max',
      },
    ],
  },

  // ── 电商：选品 → 上架 → 运营 ──
  ecom: {
    label: '电商运营',
    describe: '选品调研 → 内容上架 → 数据运营',
    roles: [
      {
        name: 'researcher',
        title: '选品调研',
        duty: '竞品分析 / 价格带 / 目标人群 / 卖点提炼',
        reasoningEffort: 'high',
      },
      {
        name: 'writer',
        title: '内容上架',
        duty: '标题 / 详情页 / 主图文案 / 关键词覆盖',
        reasoningEffort: 'high',
      },
      {
        name: 'operator',
        title: '数据运营',
        duty: '转化率 / 流量来源 / 活动排期 / 复盘',
        reasoningEffort: 'high',
      },
    ],
  },

  // ── 研究：分析 → 收集 → 复核 ──
  research: {
    label: '研究分析',
    describe: '问题拆解 → 证据收集 → 独立复核',
    roles: [
      {
        name: 'analyst',
        title: '分析师',
        duty: '拆解问题 / 提出假设 / 设计方案 / 归纳结论',
        reasoningEffort: 'high',
      },
      {
        name: 'collector',
        title: '资料收集',
        duty: '检索 / 抓取 / 整理原始材料 / 保留出处',
        reasoningEffort: 'high',
      },
      {
        name: 'auditor',
        title: '复核',
        duty: '交叉验证 / 找反例 / 标出证据薄弱处',
        reasoningEffort: 'max',
      },
    ],
  },

  // ── 通用：三人最小可用编制（保底） ──
  general: {
    label: '通用',
    describe: '造规则 → 干活 → 验活（最小可用）',
    roles: [
      {
        name: 'architect',
        title: '规划',
        duty: '定目标 / 拆步骤 / 定验收标准',
        reasoningEffort: 'high',
      },
      {
        name: 'maker',
        title: '执行',
        duty: '按计划做 / 产出可验收的东西',
        reasoningEffort: 'high',
      },
      {
        name: 'auditor',
        title: '验收',
        duty: '对照验收标准逐条核对 / 指出没做到的地方',
        reasoningEffort: 'max',
      },
    ],
  },
}

/**
 * 能力域岗位目录 —— 面板「团队编制」页顶部的岗位模板区数据源。
 *
 * 与 TEAM_TEMPLATES 的区别很重要：
 *   TEAM_TEMPLATES   —— 建队时按场景类型取的最小可用编制（3-6 人），是**执行用**的
 *   DOMAIN_CATALOG   —— 行业里这个域**完整有哪些岗位**（十几条），是**展示用**的
 *
 * 之前面板把 TEAM_TEMPLATES 直接当行业目录显示，于是只有 3-6 条，
 * 看着像「这个行业就这几个岗」。实际那只是建队时的最小集合。
 *
 * 只收录本系统真实在用的域，不塞用不到的行业（用户明确要求）。
 * 每个岗位写「会什么」，不写空泛的职责名词。
 */
export const DOMAIN_CATALOG = {
  software: {
    label: '软件开发组',
    describe: '需求 → 设计 → 前端/后端 → 测试 → 运维',
    groups: [
      {
        name: '技术研发线',
        roles: [
          { title: '后端开发工程师', can: '业务逻辑 / 接口设计 / 数据库 / 服务稳定' },
          { title: '前端开发工程师', can: '页面与交互 / 多端适配 / 对接接口 / 兼容性' },
          { title: '移动端开发', can: 'Android / iOS 原生或跨端方案 / 上架发布' },
          { title: '全栈开发工程师', can: '前后端通吃 / 小团队独立交付' },
          { title: '测试工程师', can: '功能测试 / 自动化 / 性能压测 / 用例设计' },
          { title: '运维工程师 / SRE', can: '部署环境 / 上线发布 / 监控告警 / 故障处理' },
          { title: '数据库工程师 DBA', can: '建模 / 索引优化 / 备份恢复 / 慢查询治理' },
          { title: '算法工程师', can: '推荐 / CV / NLP / 模型训练与推理优化' },
          { title: '安全工程师', can: '网络安全 / 应用安全 / 渗透测试 / 合规加固' },
          { title: 'UI 设计师', can: '界面 / 图标 / 配色 / 视觉稿 / 设计规范' },
          { title: 'UX 交互设计师', can: '用户流程 / 信息架构 / 原型 / 可用性验证' },
          { title: '技术支持工程师', can: '客户问题定位 / 现场排查 / 使用答疑' },
        ],
      },
      {
        name: '产品 & 项目线',
        roles: [
          { title: '产品经理', can: '收集需求 / 输出原型 / 排优先级 / 把控范围与排期' },
          { title: '项目经理 PM', can: '计划拆解 / 进度跟踪 / 风险与依赖管理' },
          { title: '需求分析师', can: '业务调研 / 需求澄清 / 写成可开发的规格' },
        ],
      },
      {
        name: '业务 & 管理',
        roles: [
          { title: '产品运营', can: '用户运营 / 内容运营 / 数据复盘' },
          { title: '技术主管 / 研发经理', can: '技术选型 / 团队分工 / 代码评审 / 交付把控' },
          { title: 'CTO / 技术负责人', can: '技术战略 / 架构决策 / 团队建设' },
        ],
      },
    ],
  },
  research: {
    label: '研究分析组',
    describe: '问题拆解 → 证据收集 → 独立复核',
    groups: [
      {
        name: '研究分析线',
        roles: [
          { title: '分析师', can: '拆解问题 / 提出假设 / 设计方案 / 归纳结论' },
          { title: '资料收集', can: '检索 / 抓取 / 整理原始材料 / 保留出处' },
          { title: '复核', can: '交叉验证 / 找反例 / 标出证据薄弱处' },
          { title: '数据工程师', can: '数据清洗 / 口径统一 / 可复现计算' },
          { title: '文献专员', can: '文献检索 / 引用管理 / 综述整理' },
        ],
      },
      {
        name: '方法与交付线',
        roles: [
          { title: '方法论研究员', can: '流程设计 / 方法迭代 / 度量体系搭建' },
          { title: '内容策略师', can: '技术表达 / 双轨结构 / 术语统一' },
        ],
      },
    ],
  },
  content: {
    label: '内容制作组',
    describe: '选题 → 撰稿 → 审校 → 发布',
    groups: [
      {
        name: '内容线',
        roles: [
          { title: '撰稿人', can: '选题策划 / 结构设计 / 长文写作' },
          { title: '编辑 / 审校', can: '事实核对 / 语病修正 / 风格统一' },
          { title: '翻译 / 本地化', can: '术语对齐 / 文化适配 / 双语文案' },
        ],
      },
    ],
  },
}

/** 某个域在面板上该显示的岗位目录；未收录的域返回 null（调用方回落模板） */
export function catalogOf(domain) {
  const k = String(domain || '').trim().toLowerCase()
  return DOMAIN_CATALOG[k] || null
}

/**
 * 板块（group）→ 扁平岗位数组，供 UI 直接渲染
 * @returns {Array<{title:string, can:string, group:string}>}
 */
export function flattenCatalog(domain) {
  const cat = catalogOf(domain)
  if (!cat) return []
  const out = []
  for (const g of cat.groups || []) {
    for (const r of g.roles || []) out.push({ title: r.title, can: r.can, group: g.name })
  }
  return out
}

/**
 * 角色别名：同一个岗位在不同团队里可能写成不同名字。
 *
 * 为什么要这个：
 *   老团队里有人叫 `ui`、有人叫 `ui-designer`；有人叫 `frontend-dev`、
 *   有人叫 `frontend`。如果你按模板精确匹配，会把「已经配齐」误判成「缺角色」，
 *   然后再建一个同名不同姓的人，团队里出现两个 UI。
 *
 * 口径：别名只用于**判断这个岗位有没有人承接**，不用于建成员（建成员一律用模板的 name）。
 */
export const ROLE_ALIASES = {
  pm: ['pm', 'product', 'productmanager', '产品经理', '产品'],
  'ui-designer': ['ui-designer', 'uidesigner', 'ui', 'designer', '视觉', '设计'],
  frontend: ['frontend', 'frontend-dev', 'front-end', 'fe', '前端'],
  maker: ['maker', 'backend', 'back-end', 'be', 'dev', '后端', '开发'],
  qa: ['qa', 'test', 'tester', 'quality', '测试'],
  devops: ['devops', 'ops', 'sre', '运维', '部署'],
  researcher: ['researcher', 'research', 'ux-researcher', '调研', '研究'],
  writer: ['writer', 'author', 'copywriter', '撰稿', '文案'],
  reviewer: ['reviewer', 'review', 'editor', '审校', '校对'],
  analyst: ['analyst', 'data-analyst', 'analyzer', '分析'],
  collector: ['collector', 'collect', 'gatherer', '收集'],
  auditor: ['auditor', 'audit', 'verifier', '验收', '复核'],
  architect: ['architect', 'research-architect', 'planner', '规划', '架构'],
  operator: ['operator', 'operation', 'ops', '运营'],
}

/** 某岗位的别名列表（至少含 name 本身） */
export function aliasesOf(roleName) {
  const k = String(roleName || '').toLowerCase()
  return ROLE_ALIASES[k] || [k]
}

/**
 * 团队里有没有人承接这个岗位。
 *
 * 匹配顺序（从严到宽）：
 *   1. 成员 name 精确等于某个别名
 *   2. 成员 name 含某个别名（别名长度 ≥3，防 `ui` 误配 `build`）
 *   3. 成员 role 文本含某个别名 —— **仅在 name 完全对不上任何岗位时**才用
 *
 * 第 3 条的例外很重要：历史数据里有成员 role 被写成了别的岗位描述
 * （architect 的 role 写的是「产品经理（PM）：收集需求…」），
 * 如果无条件用 role 兜底，architect 就会被当成产品经理，
 * 明明缺 pm 却判「齐全」，永远补不上人。
 *
 * @param {Array} members 成员列表
 * @param {string} roleName 模板里的角色 name
 */
export function hasRole(members, roleName) {
  const list = (members || []).filter((m) => m && m.status !== 'retired')
  const als = aliasesOf(roleName)

  // 别名长度门槛：默认要求 ≥3 字，避免「ui」「be」这类两字缩写误命中一切。
  // 但中文两字词（复核/测试/验收/前端/后端…）是**完整的词**，不是缩写，
  // 一律按 3 字门槛过滤会把它们全挡掉——「复核」正是被这么挡掉的。
  // 判据：含中文的别名放宽到 ≥2 字，纯 ASCII 的仍要求 ≥3 字。
  const usable = (a) => (a.length >= 3 || /[\u4e00-\u9fff]/.test(a))

  // 1. name 精确（全部别名都认，不分长度）
  for (const m of list) {
    const n = String(m.name || '').toLowerCase()
    if (als.includes(n)) return true
  }
  // 2. name 包含
  for (const m of list) {
    const n = String(m.name || '').toLowerCase()
    if (als.some((a) => usable(a) && n.includes(a))) return true
  }
  // 3. role 文本兜底：仅当这个成员的名字**没有明确占据别的岗位**时才用
  //
  // 早先的写法是「name 对得上任何已知岗位别名就跳过 role 兜底」，
  // 用来防历史数据假阳性（architect 的 role 被误写成「产品经理（PM）」
  // 结果 architect 冒充了产品经理）。
  // 但那个限制过严：research-reviewer 这类名字含 research 的成员，
  // 会被判成「已知岗位」而彻底跳过 role 检查，
  // 哪怕它的 role 明明白白写着「研究复核」——它是真能干复核的。
  //
  // 现在的判据：只有当 name **精确等于**另一个岗位的别名时才跳过。
  //   architect 精确等于 architect（别的岗位专属名）→ 跳过，不冒充 pm
  //   research-reviewer 不等于任何岗位名（只是「含」research）→ 不跳过
  for (const m of list) {
    const n = String(m.name || '').toLowerCase()
    if (als.some((a) => n === a || (usable(a) && n.includes(a)))) continue
    const ownsExactOtherRole = Object.entries(ROLE_ALIASES).some(([roleKey, group]) =>
      roleKey !== roleName && group.some((a) => a === n))
    if (ownsExactOtherRole) continue
    const r = String(m.role || '').toLowerCase()
    if (als.some((a) => usable(a) && r.includes(a))) return true
  }
  return false
}

/**
 * 按场景类型取团队模板。
 * @param {string} kind 场景类型
 * @returns {{kind:string, label:string, describe:string, roles:Array, fellBack:boolean}}
 */
export function templateFor(kind) {
  const k = String(kind || '').trim().toLowerCase()
  if (TEAM_TEMPLATES[k]) {
    return { kind: k, ...TEAM_TEMPLATES[k], fellBack: false }
  }
  return { kind: 'general', ...TEAM_TEMPLATES.general, fellBack: true }
}

/**
 * 按团队成员的实际 domain 分布推断团队类型（纯函数，可被脚本断言）。
 *
 * 为什么需要：团队的 kind 一直取自场景注册表（scByTeam[teamId].kind），
 * 取不到就默认 software。结果是把「研究型团队」也按软件六岗去核对——
 * team-iter-v2 有 5 个人（research-architect / code-iter / method-upgrader
 * + maker / auditor），按 software 模板算出 1/6，面板一片「待补齐」，
 * 而实际上它作为研究团队是齐的。
 *
 * 口径：**域决定岗位期望**，不靠项目名猜。
 *   研究域占多数 → research（三岗：architect/maker/auditor）
 *   内容域占多数 → docs
 *   软件域占多数或打平 → software
 *   一个人都没有 → null（交回调用方按场景 kind 处理，不瞎猜）
 *
 * 打平为什么给 software：软件是既有默认，打平时不改变现状最稳；
 * 而且软件模板是超集（六岗），打平场景下按它核对不会漏人。
 *
 * @param {Array<{domain?:string}>} members 团队成员（含 domain 字段）
 * @returns {{kind:string|null, counts:object, reason:string}}
 */
export function inferKindByDomain(members) {
  const list = Array.isArray(members) ? members.filter(Boolean) : []
  if (!list.length) return { kind: null, counts: {}, reason: '没有成员，不推断' }

  const counts = { software: 0, research: 0, content: 0, unknown: 0 }
  for (const m of list) {
    const d = String(m.domain || '').toLowerCase()
    if (d === 'software' || d === 'research' || d === 'content') counts[d] += 1
    else counts.unknown += 1
  }

  const known = counts.software + counts.research + counts.content
  if (known === 0) return { kind: null, counts, reason: '成员的 domain 全部未知，不推断' }

  const top = Math.max(counts.software, counts.research, counts.content)
  const total = known
  const pct = (n) => Math.round((n / total) * 100)

  // 严格多数才算推断成立；打平按 software（见上方注释）
  if (counts.research === top && counts.research > counts.software && counts.research > counts.content) {
    return { kind: 'research', counts, reason: `research 占 ${pct(counts.research)}%（${counts.research}/${total}）` }
  }
  if (counts.content === top && counts.content > counts.software && counts.content > counts.research) {
    return { kind: 'docs', counts, reason: `content 占 ${pct(counts.content)}%（${counts.content}/${total}）` }
  }
  return { kind: 'software', counts, reason: `software 占 ${pct(counts.software)}%（${counts.software}/${total}）` }
}

/**
 * 团队是否已符合模板编制（缺哪些角色）。
 * @param {Array} members sidecar 成员列表
 * @param {string} kind 场景类型
 * @returns {{ok:boolean, kind:string|null, missing:Array<{name,title,duty}>, present:string[]}}
 */
/**
 * 团队是否已符合模板编制（缺哪些角色）。
 *
 * 判据分两级，因为「岗位有人」和「这个人真能干这活」不是一回事：
 *
 *   present —— 该岗位有承接人（按 name 别名，允许跨域复用）
 *   domainOk —— 承接人的能力域与场景类型匹配
 *
 * 为什么要分：
 *   auditor 这个岗位名同时存在于 software 与 research 模板里。
 *   一个 domain=software 的 auditor 会让研究组显示「复核 3/3 齐全」，
 *   但它是写代码审代码的，不是审研究结论的——派过去大概率不及格。
 *   只看 present 会让用户以为「齐了」，这是编造安全感。
 *
 * 所以调用方要能区分：
 *   complete      —— present 齐（可派活）
 *   domainClean   —— present 齐 且 domain 都对得上（派了大概率能成）
 *
 * 场景类型与能力域的对应（teamHealth.CORE_DOMAINS 同一词汇表）：
 *   software ← software
 *   research ← research / content（研究组要能读能写）
 *   docs     ← content / research
 *   ecom     ← software / content
 *   general  ← 任何域（通用不挑）
 *
 * @param {Array} members sidecar 成员列表
 * @param {string} kind 场景类型
 * @returns {{ok:boolean, kind:string|null, missing:Array, present:string[],
 *            domainClean:boolean, crossDomain:Array}}
 */
export function checkTeamAgainstTemplate(members, kind) {
  const tpl = templateFor(kind)
  const list = (members || []).filter((m) => m && m.status !== 'retired')
  const missing = tpl.roles.filter((r) => !hasRole(list, r.name))
  const present = tpl.roles.filter((r) => hasRole(list, r.name)).map((r) => r.name)

  // 该场景接受哪些能力域
  const ACCEPT = {
    software: ['software'],
    research: ['research', 'content'],
    docs: ['content', 'research'],
    ecom: ['software', 'content'],
    general: null, // null = 不挑
  }
  const accept = ACCEPT[tpl.kind]

  // 找出「有人承接但域不对」的岗位。
  //
  // 关键：同一个岗位可能有多个人能承接（auditor 与 research-reviewer 都能做复核）。
  // 只要其中有一个人域匹配，这个岗位就算「有人能干」，不该报跨域。
  // 之前用 list.find() 取第一个命中者，一个 software 域的 auditor 排在前面
  // 就会把整个岗位判成跨域，即使组里明明有 research 域的复核。
  const crossDomain = []
  for (const r of tpl.roles) {
    const holders = list.filter((m) => hasRole([m], r.name))
    if (!holders.length) continue

    // 能判定域的承接人里，有没有域匹配的
    const scored = holders.map((m) => {
      const d = String(m.domain || '').toLowerCase()
      // 没标 domain 的算「中性」，不参与跨域判定
      const neutral = !d
      const ok = neutral || !accept || accept.includes(d)
      return { m, d, neutral, ok }
    })

    if (scored.some((x) => x.ok)) continue // 有人能干，不算缺

    // 全部承接人域都不匹配 → 记一条，报告里列最接近的那个
    const rep = scored[0]
    crossDomain.push({ role: r.name, title: r.title, member: rep.m.name, domain: rep.d })
  }

  return {
    ok: missing.length === 0,
    kind: tpl.fellBack ? null : tpl.kind,
    missing,
    present,
    // 齐全且没有跨域借人
    domainClean: missing.length === 0 && crossDomain.length === 0,
    crossDomain,
  }
}

/**
 * 生成建成员用的角色描述（拼进 prompt / role 字段）。
 * @param {object} role 模板里的角色
 * @param {string} teamName 团队名（让 prompt 有归属感）
 */
export function rolePrompt(role, teamName) {
  return `你是「${teamName || '团队'}」的${role.title}（${role.name}）。\n`
    + `职责：${role.duty}\n`
    + '工作方式：收到任务先看验收标准，按步骤做完再回报；不确定的事先问，不猜。'
}

/**
 * 成员 name → 中文显示名。
 *
 * 为什么要这层：成员在 sidecar 里的 name 是英文（maker / research-architect），
 * 那是内部标识，改了会断历史任务归属。但界面上摆一串英文，
 * 用户看不出「research-architect」和「method-upgrader」有什么区别。
 *
 * 所以：显示用中文，内部仍用英文。UI 调 displayName(name) 拿中文。
 */
export const MEMBER_LABELS = {
  // 开发组
  pm: '产品经理',
  'ui-designer': 'UI 设计',
  ui: 'UI 设计',
  frontend: '前端开发',
  'frontend-dev': '前端开发',
  'front-end': '前端开发',
  maker: '后端开发',
  backend: '后端开发',
  qa: '测试',
  test: '测试',
  tester: '测试',
  devops: '运维',
  ops: '运维',
  sre: '运维',

  // 规划 / 验收
  architect: '架构规划',
  'research-architect': '研究架构',
  planner: '规划',
  auditor: '验收',
  reviewer: '审校',
  review: '审校',

  // 文档 / 研究
  researcher: '研究员',
  'ux-researcher': '体验研究',
  writer: '撰稿',
  author: '撰稿',
  copywriter: '文案',
  analyst: '分析师',
  'data-analyst': '数据分析',
  collector: '资料收集',
  operator: '运营',
  'method-upgrader': '方法迭代',
  'code-iter': '代码迭代',

  // 通用兜底词
  member: '成员',
  probe: '探测',

  // ── 复合名的词段（模型自己起的名字会拆开查这里）──────────────
  // 例：arch-analyst → arch + analyst → 架构分析师
  //     quality-analyst → quality + analyst → 质量分析师
  arch: '架构',
  architecture: '架构',
  quality: '质量',
  code: '代码',
  data: '数据',
  doc: '文档',
  docs: '文档',
  design: '设计',
  designer: '设计师',
  dev: '开发',
  develop: '开发',
  api: '接口',
  db: '数据库',
  database: '数据库',
  perf: '性能',
  performance: '性能',
  security: '安全',
  sec: '安全',
  infra: '基建',
  release: '发布',
  build: '构建',
  deploy: '部署',
  lead: '负责人',
  chief: '主管',
  head: '主管',
  main: '主',
  core: '核心',
  helper: '副手',
  assistant: '助理',
  senior: '资深',
  junior: '初级',
  research: '研究',
  analysis: '分析',
  collect: '收集',
  write: '撰写',
  edit: '编辑',
  check: '核对',
  verify: '校验',
  audit: '验收',
  plan: '规划',
  quick: '快速',
  fast: '快速',
  full: '完整',
  base: '基础',
  temp: '临时',
  explore: '探索',
  scout: '勘察',

  // ── 补：模型/团队实际会起的名词段 ──────────────────────────
  // 实测模型给成员起名爱用这些组合：toolchain-analyst / product-code-analyst /
  // docs-and-state-analyst / model-probe。不补的话会拼出「Product代码分析师」
  // 这种半中半英，比全英文更难读。
  toolchain: '工具链',
  tool: '工具',
  model: '模型',
  product: '产品',
  state: '状态',
  and: '与',
  or: '或',
  with: '带',
  for: '用于',
  by: '按',
  from: '来自',
  to: '至',
  in: '内',
  on: '于',
  agent: '智能体',
  bot: '机器人',
  worker: '工作者',
  runner: '执行器',
  manager: '管理员',
  admin: '管理',
  service: '服务',
  server: '服务端',
  client: '客户端',
  web: '网页',
  app: '应用',
  front: '前端',
  back: '后端',
  logic: '逻辑',
  uiux: '交互设计',
  ux: '体验',
  visual: '视觉',
  icon: '图标',
  color: '配色',
  layout: '布局',
  flow: '流程',
  step: '步骤',
  task: '任务',
}

/**
 * 取成员的中文显示名。查不到就原样返回（不猜、不编）。
 *
 * 三级匹配（从严到宽）：
 *   1. 全名精确命中        arch-analyst → 无（表里没这条）
 *   2. 整段分词各自命中     arch-analyst → arch(架构) + analyst(分析师) = 架构分析师
 *   3. 都查不到 → 原样返回
 *
 * 为什么需要第 2 级：团队成员名常是模型自己起的复合名
 * （arch-analyst / ui-analyst / quality-analyst / data-collector），
 * 精确匹配全落空，界面上就一片英文看不懂。分词后能覆盖绝大多数。
 *
 * @param {string} name 成员 name
 * @returns {string} 中文名，或原名
 */
export function displayName(name) {
  const raw = String(name == null ? '' : name).trim()
  const n = raw.toLowerCase()
  if (!n) return ''

  // 1. 全名精确
  if (MEMBER_LABELS[n]) return MEMBER_LABELS[n]
  // 探针类成员（__probe__ / __cap_probe__）不显示原始下划线名
  if (/^_+\w+_+$/.test(n)) return '探针'

  // 2. 分词匹配：按 - _ 空格 驼峰 切开，逐段查表
  //    ⚠️ 必须先切驼峰再转小写 —— 反过来做，archAnalyst 已经被拍平成
  //    archanalyst，驼峰边界就没了，整段查不到表。
  const words = raw
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')   // archAnalyst → arch-Analyst
    .toLowerCase()
    .split(/[-_\s]+/)
    .filter(Boolean)

  if (words.length > 1) {
    const parts = words.map((w) => MEMBER_LABELS[w] || null)
    const hit = parts.filter(Boolean)
    // 至少一半的段能翻译才拼，否则拼出来半中半英更难看
    if (hit.length >= Math.ceil(words.length / 2)) {
      // 拼接规则：
      //   · 全中文 → 直接连写（「质量分析师」）
      //   · 含未翻译的英文段 → 英文段首字母大写，且与中文之间留空格
      //     （「Product 代码分析师」比「Product代码分析师」好读）
      //   · 末尾的纯数字段（-2）直接跟，不加空格（「模型探测 2」→「模型探测2」）
      const CJK = /[\u4e00-\u9fa5]/
      let text = ''
      for (let i = 0; i < parts.length; i++) {
        const seg = parts[i] || (words[i].charAt(0).toUpperCase() + words[i].slice(1))
        const isNum = /^\d+$/.test(seg)
        const isCjkSeg = CJK.test(seg)
        if (text && !isNum && isCjkSeg && !CJK.test(text.slice(-1))) text += ' '
        text += seg
      }
      return text
    }
  }

  // 3. 单段但表里没有 → 原样
  return raw
}

/**
 * 清理团队名：去掉版本号、括号备注、英文标识。
 *
 * 实测要处理的名字：
 *   「AI 团队管理升级版会话（7 条方法论落地）」→ 「AI 团队管理」
 *   「ai-team-console 迭代组（第2轮）」→ 「控制台迭代组」
 *   「team-iter-v2」→ 「迭代组」
 *
 * 规则（机械可判，不猜业务含义）：
 *   1. 去括号内容（（）/()）
 *   2. 去「升级版 / 最终版 / 加强版 / 正式版 / v2 / 第N轮 / 第N版」
 *   3. 纯英文/连字符名 → 按关键词映射到中文
 *   4. 剩下空就用 kind 的中文名
 */
const TEAM_NAME_RULES = [
  [/[（(][^）)]*[）)]/g, ''],                        // 括号内容
  [/\s*(升级版|最终版|加强版|正式版|完整版)\s*/g, ''],   // 版本词
  [/\s*v\d+(\.\d+)*\s*/gi, ''],                    // v2 / v2.1
  [/\s*第\s*\d+\s*(轮|版|期)\s*/g, ''],            // 第2轮
  [/\s*[-_]\s*v\d+\s*$/i, ''],                      // -v2 结尾
]

/** 中英混合时，把英文标识词替换掉（这些是产品/仓库名，不是岗位） */
const MIXED_EN_MAP = [
  [/ai[-_ ]?team[-_ ]?console/gi, '控制台'],
  [/ai[-_ ]?team/gi, 'AI 团队'],
  [/team[-_ ]?iter[-_ ]?v?\d*/gi, '迭代组'],
]

/** 纯英文团队名 → 中文（按关键词，按顺序匹配） */
const EN_TEAM_MAP = [
  [/iter|iterate/i, '迭代组'],
  [/ai[-_ ]?team|agent[-_ ]?team/i, 'AI 团队'],
  [/console|panel|ui/i, '控制台组'],
  [/research|study/i, '研究组'],
  [/dev|develop/i, '开发组'],
  [/test|qa/i, '测试组'],
  [/ops|devops/i, '运维组'],
]

/**
 * 清理团队名。
 * @param {string} raw 原始名
 * @param {string} [kind] 场景类型（兜底用）
 * @returns {string} 清理后的名字
 */
export function cleanTeamName(raw, kind) {
  let n = String(raw == null ? '' : raw).trim()
  if (!n) return kindLabelOf(kind) + '组'

  // ── 顺序很重要 ──
  // 1. 先看原串是不是「纯英文标识」（team-iter-v2 / ai-team-tpl-test-software）
  //    这类要先按关键词判定它是什么组，再清版本号。
  //    否则 v2 被清掉后变成 team-iter，反而匹配不上 iter。
  const isPureEn = /^[a-z][a-z0-9\-_\s]*$/i.test(n) && !/[\u4e00-\u9fff]/.test(n)
  if (isPureEn) {
    for (const [re, rep] of EN_TEAM_MAP) {
      if (re.test(n)) return rep
    }
  }

  // 2. 去括号内容
  n = n.replace(/[（(][^）)]*[）)]/g, '')
  // 3. 去版本词
  n = n.replace(/\s*(升级版|最终版|加强版|正式版|完整版)\s*/g, '')
  n = n.replace(/\s*v\d+(\.\d+)*\s*/gi, '')
  n = n.replace(/\s*第\s*\d+\s*(轮|版|期)\s*/g, '')
  n = n.replace(/\s*[-_]\s*v\d+\s*$/i, '')
  // 4. 去冗余后缀「会话」（它不是团队属性）
  n = n.replace(/\s*会话\s*$/g, '')
  n = n.trim()

  // 5. 中英混合：用占位符保护替换结果，避免后续规则二次匹配。
  // 直接替换成中文的话，「ai-team-console」→「控制台」之后，
  // 下一条 /ai[-_ ]?team/ 会把替换结果里的字符当匹配目标，导致「控制台」被吃成「控制」。
  const HOLD = []
  for (const [re, rep] of MIXED_EN_MAP) {
    n = n.replace(re, function () {
      HOLD.push(rep)
      return '\u0001' + (HOLD.length - 1) + '\u0001'
    })
  }
  // 6. 剩下的英文标识（含连字符/下划线的长词）→ 去掉。
  // 注意不能用 \b：中英文交界处 \b 也成立，会把中文当边界，
  // 导致「控制台 迭代组」里的「台」被吞掉。改用「前后不是字母数字」的显式断言。
  n = n.replace(/(^|[^A-Za-z0-9])[A-Za-z][A-Za-z0-9]*(?:[-_][A-Za-z0-9]+)+($|[^A-Za-z0-9])/g,
    function (_, pre, post) { return pre + post })
  // 6b. 还原占位符
  n = n.replace(/\u0001(\d+)\u0001/g, function (_, idx) { return HOLD[Number(idx)] || '' })

  // 7. 收尾：去首尾分隔符、压空格、中英之间补一个空格
  n = n.replace(/^[\s\-_]+/, '').replace(/[\s\-_]+$/, '')
  n = n.replace(/\s{2,}/g, ' ')
  // 中文之间不留空格（「控制台 迭代组」→「控制台迭代组」），
  // 但「AI 团队」这类中英/brand 与中文之间保留一个空格。
  n = n.replace(/([\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff])/g, function (_, c) { return c })
  n = n.trim()

  // 8. 仍然没有中文（说明英文标识被删光了）→ 按 kind 兜底
  if (!/[\u4e00-\u9fff]/.test(n)) {
    for (const [re, rep] of EN_TEAM_MAP) {
      if (re.test(String(raw))) return rep
    }
    return (kindLabelOf(kind) || '通用') + '组'
  }

  return n.trim()
}

/** kind → 中文标签（内部用，避免循环依赖） */
function kindLabelOf(kind) {
  const m = { software: '开发', docs: '文档', research: '研究', ecom: '电商', general: '通用' }
  return m[String(kind || '').toLowerCase()] || '通用'
}
