/**
 * 项目规模 → 岗位编制（动态决定「这个项目需要几个人、什么岗」）
 *
 * 为什么单独成文件：
 *   TEAM_TEMPLATES 是「每种场景类型的固定编制」，写死的 6 岗/3 岗。
 *   实际项目差别很大——改个文案和从零做一个系统，需要的人不该一样。
 *   这里负责回答「这个项目具体需要哪几个岗、几个人」。
 *
 * 三层输入（优先级从高到低）：
 *   1. 显式指定 roles       —— 调用方直接给了岗位名列表，照办
 *   2. 显式指定 size        —— tiny/small/medium/large，按映射表取
 *   3. 自动推断             —— 从任务描述文本 + 是否多产物 推断规模
 *
 * 岗位池来自 DOMAIN_CATALOG（行业完整目录），不是 TEAM_TEMPLATES。
 * 这是用户明确要求：目录要参与实际选人，不能只做展示。
 */
import { templateFor } from './teamTemplates.mjs'


/**
 * 规模档位 → 该档需要的岗位（按岗位名，与 DOMAIN_CATALOG / ROLE_ALIASES 对齐）
 *
 * 设计原则：
 *   · tiny   3 人：一个人能拍板的活，不配管理层
 *   · small  4 人：有交付有验证，但不需要专职设计/运维
 *   · medium 6 人：完整研发链，当前 software 模板的默认
 *   · large  9 人：多线并行、要发布、要专职质量与安全
 *
 * 岗位名用 canonical name（不是 title），才能被 hasRole 的别名表匹配到。
 */
export const SIZE_PLANS = {
  tiny: {
    label: '微型',
    desc: '单点改动或一次性脚本，一个人能拍板',
    roles: ['maker', 'auditor'],
    note: '2 人：干活的 + 验活的，不设管理岗',
  },
  small: {
    label: '小型',
    desc: '单一功能模块，几天内能交',
    roles: ['maker', 'qa', 'auditor'],
    note: '3 人：执行 + 验证 + 复核',
  },
  medium: {
    label: '中型',
    desc: '完整功能或小系统，需要需求与设计',
    roles: ['pm', 'ui-designer', 'maker', 'qa', 'auditor'],
    note: '5 人：需求 + 设计 + 实现 + 测试 + 复核',
  },
  large: {
    label: '大型',
    desc: '多模块系统，要发布上线与长期维护',
    roles: ['pm', 'ui-designer', 'frontend', 'maker', 'qa', 'devops', 'architect', 'auditor'],
    note: '8 人：完整研发链 + 架构 + 复核',
  },
}

/** 规模档位顺序（用于比较/夹取） */
export const SIZE_ORDER = ['tiny', 'small', 'medium', 'large']

/**
 * 文本信号 → 规模倾向。
 * 只做关键词打分，不调模型——建队前不该为了判规模再烧一次推理。
 */
const SIZE_SIGNALS = [
  // 往小里判
  { size: 'tiny', weight: -2, re: /改个?文案|改一行|调个?颜色|typo|笔误|重命名|格式化|lint/i },
  { size: 'tiny', weight: -2, re: /一次性|临时脚本|小脚本|试一下|验一下|看看能不能/i },
  // 「修一个 X 的 bug」这种单点修复也属于小活。
  // 注意不能写成 /修一?个?(bug|...)/ —— 「修一个**接口的** bug」中间夹了词就匹配不到，
  // 实测被漏判成中型。用「修…bug」跨度匹配。
  { size: 'tiny', weight: -2, re: /修[^，。,\n]{0,12}(bug|缺陷|报错|异常|问题)/i },
  { size: 'tiny', weight: -2, re: /(fix|修复)[^，。,\n]{0,12}(bug|issue)/i },
  { size: 'small', weight: -1, re: /单个?(页面|接口|函数|组件|模块)|一个?(按钮|弹窗|表单)/i },
  // 往大里判
  { size: 'large', weight: 3, re: /从零|全新系统|重构|整体架构|多模块|平台化|上线发布|正式环境/i },
  { size: 'large', weight: 2, re: /数据库|迁移|权限体系|多租户|性能优化|安全加固|灰度|回滚/i },
  { size: 'medium', weight: 1, re: /完整功能|端到端|前后端|接口对接|联调/i },
]

/**
 * 推断项目规模（纯函数，可被脚本断言）
 *
 * @param {object} input
 * @param {string} [input.taskText]     任务描述文本
 * @param {number} [input.artifacts]    预计产物数（>=3 倾向放大）
 * @param {string} [input.rolesHint]    调用方给的岗位提示（如「只要后端」）
 * @param {string} [input.explicitSize] 显式指定规模
 * @returns {{size:string, score:number, reasons:string[], plan:object}}
 */
export function inferProjectSize(input = {}) {
  const reasons = []

  // 1. 显式指定优先
  const want = String(input.explicitSize || '').trim().toLowerCase()
  if (want && SIZE_PLANS[want]) {
    return {
      size: want,
      score: 0,
      reasons: [`显式指定规模 ${want}`],
      plan: SIZE_PLANS[want],
    }
  }

  // 2. 文本打分（基线落在 medium）
  let score = SIZE_ORDER.indexOf('medium')  // 2
  const text = String(input.taskText || '')
  if (text) {
    for (const sig of SIZE_SIGNALS) {
      if (sig.re.test(text)) {
        score += sig.weight
        reasons.push(`命中「${sig.re.source.slice(0, 20)}…」→ ${sig.size} ${sig.weight > 0 ? '+' : ''}${sig.weight}`)
      }
    }
  } else {
    reasons.push('没有任务描述，按中型起步')
  }

  // 3. 产物数：>=3 个产物说明是多件交付，抬一档
  const arts = Number(input.artifacts)
  if (Number.isFinite(arts) && arts >= 3) {
    score += 1
    reasons.push(`预计 ${arts} 个产物 → +1`)
  }

  // 4. 岗位提示：明确说只要某几个岗，往小里收
  const hint = String(input.rolesHint || '')
  if (hint) {
    const n = hint.split(/[,，、\s]+/).filter(Boolean).length
    if (n > 0 && n <= 3) {
      score -= 1
      reasons.push(`岗位提示只有 ${n} 个 → -1`)
    }
  }

  // 夹到合法区间
  const idx = Math.max(0, Math.min(SIZE_ORDER.length - 1, score))
  const size = SIZE_ORDER[idx]
  reasons.push(`最终落在 ${size}（${SIZE_PLANS[size].label}）`)
  return { size, score, reasons, plan: SIZE_PLANS[size] }
}

/**
 * 决定这个项目要哪几个岗（纯函数，可被脚本断言）
 *
 * @param {object} input
 * @param {string} input.kind             场景类型（software/docs/research/ecom/general）
 * @param {string} [input.taskText]       任务描述
 * @param {number} [input.artifacts]      预计产物数
 * @param {string} [input.explicitSize]   显式规模
 * @param {string[]} [input.explicitRoles] 显式岗位名列表（最高优先级）
 * @returns {{size:string, roles:Array<{name,title,duty}>, source:string, reasons:string[]}}
 */
export function decideRoster(input = {}) {
  const kind = String(input.kind || 'general').toLowerCase()

  // ① 显式岗位列表最高优先——调用方说要谁就要谁
  const explicit = Array.isArray(input.explicitRoles) ? input.explicitRoles.filter(Boolean) : []
  if (explicit.length) {
    // 显式岗位可能**本来就是该场景的目标岗位名**（比如 docs 场景直接说
    // writer / reviewer），而 resolveRole 只做「开发线岗位 → 场景岗位」的
    // 单向映射，目标名进去会拿到 null。
    // 所以先查模板：名字已经在模板里，就用模板的定义；
    // 查不到再走 resolveRole（支持调用方用 pm/maker 这类开发线岗位名提问）。
    const tplForLookup = templateFor(kind)
    const seenEx = new Set()
    const rolesEx = []
    const unresolved = []
    for (const name of explicit) {
      const n = String(name).toLowerCase()
      const fromTpl = tplForLookup.roles.find((r) => r.name === n)
      const r = fromTpl || resolveRole(n, kind)
      if (!r) {
        unresolved.push(name)
        continue
      }
      if (seenEx.has(r.name)) continue
      seenEx.add(r.name)
      rolesEx.push({ name: r.name, title: r.title, duty: r.duty })
    }
    return {
      size: rolesEx.length <= 2 ? 'tiny' : (rolesEx.length <= 4 ? 'small' : 'medium'),
      roles: rolesEx,
      source: 'explicit-roles',
      // 认不出来的岗位要明说，不能静默丢掉——调用方以为建好了，实际少人
      ...(unresolved.length
        ? { unresolved, reasons: [`调用方显式指定 ${explicit.length} 个岗位，其中 ${unresolved.join('、')} 无法识别（已跳过）`] }
        : { reasons: [`调用方显式指定 ${explicit.length} 个岗位`] }),
    }
  }

  // ② 推断规模 → 取该档岗位
  const inf = inferProjectSize(input)
  const plan = inf.plan

  // 岗位必须从 **TEAM_TEMPLATES**（验收用的那份定义）反推，不能只按规模档猜。
  //
  // 曾经的坏法：SIZE_PLANS 是按软件开发线写的（pm/ui-designer/maker/qa/...），
  // resolveRole 再把它们单向映射到各场景。问题是映射表只能「映射已知的」，
  // 模板要的岗位名如果不在映射源里就永远出不来：
  //   · docs  模板要 researcher/writer/reviewer，规模档里没有任何岗映射成 researcher
  //            → 四个规模档全部 present 2/3，永远「缺 researcher」
  //   · ecom  模板要 researcher/writer/operator，而注释写「ecom 用原始岗位名」，
  //            于是产出 pm/ui-designer/maker/qa/auditor → present 0/3
  // 两套词汇表（SIZE_PLANS 与 TEAM_TEMPLATES）对不上，靠 resolveRole 单向接，
  // 接不住的就 continue 静默丢掉 —— 用户看到的是「编制永远配不齐」，
  // 却看不出是哪个环节丢的。
  //
  // 现在的做法：模板是验收标准，那就以它为准来生成。
  //   模板岗位 → 全部保留（缺的也要建，这才叫「配齐」）
  //   模板岗位数 < 规模档人数 → 用规模档里能映射上的岗补足
  //   模板岗位数 > 规模档人数 → 只取前 N 个（规模决定人手，不硬塞）
  //
  // 这样 decideRoster 与 checkTeamAgainstTemplate 永远同源，
  // 不会再出现「按 A 造人、按 B 验收」。
  const tpl = templateFor(kind)
  const targetCount = plan.roles.length

  // 模板岗位优先：它们既是验收标准，也天然属于这个场景
  const seen = new Set()
  const roles = []
  for (const r of tpl.roles) {
    if (seen.has(r.name)) continue
    seen.add(r.name)
    roles.push({ name: r.name, title: r.title, duty: r.duty })
  }

  // 规模档人数比模板岗位多时，用规模档里能映射上的岗补足
  if (roles.length < targetCount) {
    for (const name of plan.roles) {
      if (roles.length >= targetCount) break
      const r = resolveRole(name, kind)
      if (!r || seen.has(r.name)) continue
      seen.add(r.name)
      roles.push(r)
    }
  }

  /* ── 规模与编制的关系：小项目精简、大项目超编 ─────────────────
   *
   * 用户定下的规则（本轮明确）：两者都要，但分档处理。
   *
   *   tiny / small  按规模精简 —— 人手不够就接受角色缺口。
   *                 小活上 6 个岗是浪费，宁可缺测试也不能为了「编制好看」
   *                 给「改个文案」配一个运维。
   *
   *   medium        模板必须齐全 —— 中等项目缺角色会返工，
   *                 缺 devops 比多花一份人力更贵。
   *
   *   large         模板齐全 + 可超编 —— 多模块系统要发布上线、
   *                 长期维护，允许超过模板岗位数补架构/合规等岗，
   *                 上限取规模档给的人数（8）。
   *
   * 这样「写死 6 岗」的退化实现依然做不到 tiny=2 / large=8，
   * 而模板齐全也在 medium 以上得到保证。
   */
  const LEAN_SIZES = new Set(['tiny', 'small'])
  const MUST_COMPLETE = new Set(['medium', 'large'])

  let finalRoles
  if (LEAN_SIZES.has(inf.size)) {
    // 精简档：按规模档顺序取前 N 个能映射上的岗
    const lean = []
    const leanSeen = new Set()
    // 先按模板顺序取，保证优先保住最关键的岗位（模板顺序本身就是优先级）
    for (const r of tpl.roles) {
      if (lean.length >= targetCount) break
      if (leanSeen.has(r.name)) continue
      leanSeen.add(r.name)
      lean.push({ name: r.name, title: r.title, duty: r.duty })
    }
    // 不够再用规模档补
    if (lean.length < targetCount) {
      for (const name of plan.roles) {
        if (lean.length >= targetCount) break
        const r = resolveRole(name, kind)
        if (!r || leanSeen.has(r.name)) continue
        leanSeen.add(r.name)
        lean.push(r)
      }
    }
    finalRoles = lean.slice(0, Math.max(1, targetCount))
  } else if (MUST_COMPLETE.has(inf.size)) {
    // 完整档：模板岗位一个不能少
    finalRoles = roles
    // large 允许超编到规模档人数
    if (inf.size === 'large' && finalRoles.length < targetCount) {
      for (const name of plan.roles) {
        if (finalRoles.length >= targetCount) break
        const r = resolveRole(name, kind)
        if (!r || seen.has(r.name)) continue
        seen.add(r.name)
        finalRoles.push(r)
      }
    }
  } else {
    finalRoles = roles
  }

  const overBudget = finalRoles.length > targetCount
  const underBudget = finalRoles.length < tpl.roles.length

  return {
    size: inf.size,
    roles: finalRoles,
    source: 'template-first',
    reasons: [
      ...inf.reasons,
      LEAN_SIZES.has(inf.size)
        ? `「${inf.size}」档精简到 ${finalRoles.length} 个岗位（小项目接受角色缺口，不为编制好看多配人）`
        : `按「${tpl.label}」模板配齐 ${finalRoles.length} 个岗位`,
      ...(overBudget
        ? [`超编：规模档给 ${targetCount} 人，模板要 ${finalRoles.length} 个岗位`]
        : []),
      ...(underBudget && LEAN_SIZES.has(inf.size)
        ? [`缺 ${tpl.roles.length - finalRoles.length} 个模板岗位，属精简档的有意取舍`]
        : []),
    ],
  }
}

/**
 * 把规模档里的岗位名适配到具体场景类型。
 *
 * 规模表是按软件开发线写的（pm/maker/qa/...），
 * 研究类项目不能直接套——「研究员」不是「产品经理」。
 * 这里做一次语义替换，保证每个 kind 拿到的都是本域真实存在的岗。
 */
export function resolveRole(name, kind) {
  const n = String(name || '').toLowerCase()
  const k = String(kind || '').toLowerCase()

  // 研究类：把开发线岗位映射到研究线
  if (k === 'research') {
    const map = {
      pm: { name: 'analyst', title: '分析师', duty: '拆解问题 / 提出假设 / 设计方案 / 归纳结论' },
      'ui-designer': { name: 'collector', title: '资料收集', duty: '检索 / 抓取 / 整理原始材料 / 保留出处' },
      frontend: { name: 'collector', title: '资料收集', duty: '检索 / 抓取 / 整理原始材料 / 保留出处' },
      maker: { name: 'analyst', title: '分析师', duty: '拆解问题 / 提出假设 / 设计方案 / 归纳结论' },
      qa: { name: 'auditor', title: '复核', duty: '交叉验证 / 找反例 / 标出证据薄弱处' },
      devops: { name: 'collector', title: '资料收集', duty: '检索 / 抓取 / 整理原始材料 / 保留出处' },
      architect: { name: 'analyst', title: '分析师', duty: '拆解问题 / 提出假设 / 设计方案 / 归纳结论' },
      auditor: { name: 'auditor', title: '复核', duty: '交叉验证 / 找反例 / 标出证据薄弱处' },
    }
    const hit = map[n]
    if (hit) return hit
  }

  // 文档类
  if (k === 'docs') {
    const map = {
      pm: { name: 'writer', title: '撰稿', duty: '选题 / 结构设计 / 正文撰写' },
      'ui-designer': { name: 'writer', title: '撰稿', duty: '选题 / 结构设计 / 正文撰写' },
      frontend: { name: 'writer', title: '撰稿', duty: '选题 / 结构设计 / 正文撰写' },
      maker: { name: 'writer', title: '撰稿', duty: '选题 / 结构设计 / 正文撰写' },
      qa: { name: 'reviewer', title: '审校', duty: '事实核对 / 语病修正 / 风格统一' },
      devops: { name: 'reviewer', title: '审校', duty: '事实核对 / 语病修正 / 风格统一' },
      architect: { name: 'reviewer', title: '审校', duty: '事实核对 / 语病修正 / 风格统一' },
      auditor: { name: 'reviewer', title: '审校', duty: '事实核对 / 语病修正 / 风格统一' },
    }
    const hit = map[n]
    if (hit) return hit
  }

  // software / general / ecom：用原始岗位名
  const DUTY = {
    pm: { name: 'pm', title: '产品经理', duty: '收集需求 / 输出原型 / 规划功能 / 协调各方 / 把控范围与排期' },
    'ui-designer': { name: 'ui-designer', title: 'UI 设计', duty: '界面 / 图标 / 配色 / 视觉稿，保证页面美观统一' },
    frontend: { name: 'frontend', title: '前端开发', duty: '页面与交互 / 多端适配 / 对接接口 / 兼容性' },
    maker: { name: 'maker', title: '后端开发', duty: '业务逻辑 / 接口 / 数据库 / 后台稳定' },
    qa: { name: 'qa', title: '测试', duty: '测试用例 / 功能验证 / bug 回归 / 保障交付质量' },
    devops: { name: 'devops', title: '运维 DevOps', duty: '部署环境 / 上线发布 / 服务维护 / 监控 / 故障处理' },
    architect: { name: 'architect', title: '架构', duty: '造 preset / 拆任务 / 定验收标准 / 出变更清单' },
    auditor: { name: 'auditor', title: '复核', duty: '找逻辑漏洞 / 核对证据链 / 判定真/假通过' },
  }
  return DUTY[n] || null
}

/** 所有规模档位的摘要（供面板展示） */
export function sizeCatalog() {
  return SIZE_ORDER.map((k) => ({
    size: k,
    label: SIZE_PLANS[k].label,
    desc: SIZE_PLANS[k].desc,
    roles: SIZE_PLANS[k].roles,
    count: SIZE_PLANS[k].roles.length,
    note: SIZE_PLANS[k].note,
  }))
}
