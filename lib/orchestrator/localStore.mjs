/**
 * 本地团队数据层 —— 取代 hunmer 的 dsh-team sidecar。
 *
 * 背景：
 *   此前所有团队/成员/任务数据都存在别人的 sidecar（127.0.0.1:4317 + team.db）。
 *   现在改成插件自持：数据落在 SQLite（本项目自己的库），接口形状与旧 sidecar 兼容，
 *   上层 14 个调用点一行都不用改。
 *
 * 设计取舍：
 *   1. 用 node:sqlite（Node 22+ 内置），不引入第三方依赖——本插件一直是零依赖
 *   2. 表结构照搬 team.db 的核心列名（team_id / agent_session_id 等），
 *      方便一次性把历史数据迁进来
 *   3. 对外返回的 JSON 键名用 camelCase（与旧 sidecar 一致），DB 内部用 snake_case
 *   4. 时间一律 ISO 字符串，与旧数据对齐
 */

import { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import * as Paths from './paths.mjs'

let _db = null

/** 数据库文件路径：放在插件自己的数据目录，不碰 .dsh/team */
export function dbPath() {
  // 优先用插件目录下的 data/（符合本机存储铁律：DSH 数据一律在 D:\软件\DSH）
  // 环境变量可覆盖，便于测试与迁移
  if (process.env.ATC_DB_PATH) return process.env.ATC_DB_PATH
  try {
    return join(Paths.pluginDataDir(), 'team.db')
  } catch {
    return join(process.cwd(), 'data', 'team.db')
  }
}

/** 打开（或创建）数据库，幂等 */
export function open() {
  if (_db) return _db
  const p = dbPath()
  mkdirSync(dirname(p), { recursive: true })
  _db = new DatabaseSync(p)
  _db.exec('PRAGMA journal_mode = WAL')
  _db.exec('PRAGMA foreign_keys = ON')
  migrate(_db)
  return _db
}

export function close() {
  if (_db) {
    try { _db.close() } catch { /* 已关闭 */ }
    _db = null
  }
}

/** 建表。全部用 IF NOT EXISTS，可重复执行 */
function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS team (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      workspace TEXT,
      max_members INTEGER NOT NULL DEFAULT 8,
      max_concurrency INTEGER NOT NULL DEFAULT 3,
      failure_policy TEXT DEFAULT 'continue',
      max_attempts INTEGER DEFAULT 3,
      permission_preset TEXT DEFAULT 'danger-full-access',
      agent_preset TEXT,
      lead_session_id TEXT,
      archived_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS member (
      id TEXT PRIMARY KEY,
      team_id TEXT NOT NULL REFERENCES team(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      role TEXT,
      model TEXT,
      agent_provider TEXT,
      reasoning_effort TEXT,
      agent_preset TEXT,
      permission_preset TEXT DEFAULT 'danger-full-access',
      context_mode TEXT DEFAULT 'fresh',
      agent_session_id TEXT,
      parent_session_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_member_team ON member(team_id);

    CREATE TABLE IF NOT EXISTS member_state (
      member_id TEXT PRIMARY KEY REFERENCES member(id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'idle',
      current_task_id TEXT,
      seq INTEGER NOT NULL DEFAULT 0,
      last_active_at TEXT,
      note TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS task (
      id TEXT PRIMARY KEY,
      team_id TEXT REFERENCES team(id) ON DELETE CASCADE,
      member_id TEXT,
      assignee TEXT,
      subject TEXT,
      body TEXT,
      status TEXT NOT NULL DEFAULT 'queued',
      kind TEXT,
      result TEXT,
      error TEXT,
      seq INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      started_at TEXT,
      ended_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_task_team ON task(team_id);
    CREATE INDEX IF NOT EXISTS idx_task_status ON task(status);

    CREATE TABLE IF NOT EXISTS message (
      id TEXT PRIMARY KEY,
      team_id TEXT REFERENCES team(id) ON DELETE CASCADE,
      task_id TEXT,
      sender TEXT,
      recipient TEXT,
      kind TEXT DEFAULT 'note',
      body TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_msg_team ON message(team_id);

    CREATE TABLE IF NOT EXISTS artifact (
      id TEXT PRIMARY KEY,
      team_id TEXT REFERENCES team(id) ON DELETE CASCADE,
      task_id TEXT,
      member_id TEXT,
      name TEXT,
      path TEXT,
      kind TEXT,
      content TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_artifact_team ON artifact(team_id);

    CREATE TABLE IF NOT EXISTS memory (
      id TEXT PRIMARY KEY,
      team_id TEXT REFERENCES team(id) ON DELETE CASCADE,
      member_id TEXT,
      task_id TEXT,
      scope TEXT DEFAULT 'team',
      title TEXT,
      body TEXT,
      tags TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_memory_team ON memory(team_id);

    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT
    );

    CREATE TABLE IF NOT EXISTS employment (
      team_id TEXT NOT NULL REFERENCES team(id) ON DELETE CASCADE,
      member_id TEXT NOT NULL REFERENCES member(id) ON DELETE CASCADE,
      position TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      hired_at TEXT,
      released_at TEXT,
      note TEXT,
      PRIMARY KEY (team_id, member_id)
    );
    CREATE INDEX IF NOT EXISTS idx_employment_team ON employment(team_id);
    CREATE INDEX IF NOT EXISTS idx_employment_member ON employment(member_id);
  `)

  /* ── 为什么 employment 必须在这里建 ──────────────────────────
   *
   * member 表 = 人才池，一人一条，全局唯一
   * employment 表 = 雇佣关系，同一人可被多个团队雇佣
   *
   * 这张表曾经**不在 migrate 里**：当前实例能跑，是因为库里有一张
   * 手工迁移留下的 employment（两份备份库都没有，代码里也搜不到建表语句），
   * 而 listMembers() 一开头就是从 employment JOIN member 取数。
   *
   * 后果：全新空库上 open() 成功，但一调 createTeam / listMembers 就报
   * no such table: employment —— 换机或重装必炸，而自测全绿把它盖住了。
   * 这是「校验用的定义和干活用的定义不是同一份」的典型。
   */

  /* ── 补列：老库升级路径 ──────────────────────────────────────
   *
   * CREATE TABLE IF NOT EXISTS 对**已存在**的表什么都不做，
   * 所以表结构变更必须单独补。以前这些补列散在 scripts/backfill-*.mjs 里，
   * 结果是「跑过 backfill 的库能用、没跑过的库缺列」——
   * 而 migrate 本该是 schema 的唯一事实来源。
   *
   * 下面每个补列都是幂等的：先查 PRAGMA table_info，没有才 ALTER。
   */
  const ensureColumn = (table, column, decl) => {
    try {
      const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name)
      if (cols.length === 0) return // 表不存在，交给上面的 CREATE
      if (cols.includes(column)) return
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${decl}`)
    } catch {
      // 补列失败不阻塞启动；后续读取会暴露真实问题，不静默假装成功
    }
  }

  // member.domain：岗位能力域，编制判定与跨域检测都靠它
  ensureColumn('member', 'domain', 'TEXT')
  // task.member_id：任务归属成员（早期版本没有）
  ensureColumn('task', 'member_id', 'TEXT')
  // member.emp_position / emp_status：人才池视图用的派生字段
  ensureColumn('member', 'emp_position', 'TEXT')
  ensureColumn('member', 'emp_status', 'TEXT')

  // team.archived_at：listTeams() 的 WHERE 条件直接用它过滤软删团队。
  // 老库没有这一列时，listTeams() 会抛 no such column: archived_at，
  // 而 stats() 的 catch 把它吞成 teams=0 —— 表面健康、实际读不出任何团队。
  ensureColumn('team', 'archived_at', 'TEXT')
  // team 上还有几个后加的列，一并兜住（都是 addColumn，缺了会静默少字段）
  ensureColumn('team', 'max_attempts', 'INTEGER DEFAULT 3')
  ensureColumn('team', 'failure_policy', "TEXT DEFAULT 'continue'")
  ensureColumn('team', 'lead_session_id', 'TEXT')

  // memory.member_id / task_id：记忆条目与成员/任务的关联。
  // 以前靠 scripts/backfill-memory-link.mjs 手工 ALTER —— 这正是
  // 「migrate 不是唯一事实来源」的残留。手工脚本跑过才有列，
  // 没跑过的库读到就少字段，且没有任何提示。
  ensureColumn('memory', 'member_id', 'TEXT')
  ensureColumn('memory', 'task_id', 'TEXT')

  // 补完列之后，把 migrate 里那些带 UNIQUE/索引的补充结构也补齐
  // （CREATE INDEX IF NOT EXISTS 是幂等的，老库上建索引不会伤数据）
  try {
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_team_archived ON team(archived_at);
      CREATE INDEX IF NOT EXISTS idx_memory_member ON memory(member_id);
      CREATE INDEX IF NOT EXISTS idx_memory_task ON memory(task_id);
    `)
  } catch { /* 索引失败不阻塞启动 */ }
}

/* ── 小工具 ───────────────────────────────────────────────── */

function now() {
  return new Date().toISOString()
}

/** 生成短 id：前缀 + 时间戳36 + 随机 */
export function newId(prefix) {
  const t = Date.now().toString(36)
  const r = Math.random().toString(36).slice(2, 8)
  return `${prefix}_${t}${r}`
}

/** snake_case 行 → camelCase 对象（对外接口用） */
function toCamel(row) {
  if (!row) return row
  const o = {}
  for (const [k, v] of Object.entries(row)) {
    const ck = k.replace(/_([a-z])/g, (_, c) => c.toUpperCase())
    o[ck] = v
  }
  return o
}

/* ── team ─────────────────────────────────────────────────── */

export function listTeams() {
  const db = open()
  const rows = db.prepare(
    'SELECT * FROM team WHERE archived_at IS NULL ORDER BY created_at ASC',
  ).all()
  return rows.map((r) => {
    const t = toCamel(r)
    // 成员必须走 listMembers（查 employment 雇佣关系），
    // 不能直查 member.team_id —— 模型改成「全局人才池 + 项目雇佣」之后，
    // member.team_id 只是迁移前的遗留列，记录的是「最后归属」，
    // 不代表当前在编。用它会让 listTeams 与 listMembers 返回不同的名单：
    // 面板显示研究组 4 人，实际雇佣了 6 人，auditor 被漏掉，
    // 编制核对于是误报「缺复核」。
    const members = listMembers(r.id)
    t.memberCount = members.length
    t.members = members
    return t
  })
}

export function getTeam(id) {
  const db = open()
  const r = db.prepare('SELECT * FROM team WHERE id = ?').get(String(id))
  if (!r) return null
  const t = toCamel(r)
  const members = listMembers(id)
  t.memberCount = members.length
  t.members = members
  return t
}

export function createTeam({ id, name, workspace, maxMembers, maxConcurrency, permissionPreset, agentPreset }) {
  const db = open()
  const tid = id || newId('team')
  const ts = now()

  // 用事务包住「写一行 + 读回来」。
  //
  // 不包会有个很难查的坏法：INSERT 成功、getTeam 里的 listMembers 抛错
  // （比如缺 employment 表），调用方看到的是异常，但 team 表已经留下一行。
  // 之后再建同名/再查，就撞上这个半截数据，而报错信息完全指不到这里。
  // 实测过：空库上 createTeam 抛 `no such table: employment`，
  // 而 team 表真的多了一行。
  db.exec('BEGIN')
  try {
    db.prepare(`
      INSERT INTO team (id, name, workspace, max_members, max_concurrency,
                        permission_preset, agent_preset, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      tid, String(name || 'team'), workspace || null,
      Number(maxMembers ?? 8), Number(maxConcurrency ?? 3),
      permissionPreset || 'danger-full-access', agentPreset || null, ts, ts,
    )
    const created = getTeam(tid)
    db.exec('COMMIT')
    return created
  } catch (e) {
    try {
      db.exec('ROLLBACK')
    } catch { /* 回滚失败时保留原始错误，不覆盖 */ }
    throw e
  }
}

export function updateTeam(id, patch) {
  const db = open()
  const map = {
    name: 'name', workspace: 'workspace', maxMembers: 'max_members',
    maxConcurrency: 'max_concurrency', permissionPreset: 'permission_preset',
    agentPreset: 'agent_preset', leadSessionId: 'lead_session_id',
    archivedAt: 'archived_at',
  }
  const sets = []
  const vals = []
  for (const [k, col] of Object.entries(map)) {
    if (patch[k] !== undefined) { sets.push(`${col} = ?`); vals.push(patch[k]) }
  }
  if (!sets.length) return getTeam(id)
  sets.push('updated_at = ?')
  vals.push(now(), String(id))
  db.prepare(`UPDATE team SET ${sets.join(', ')} WHERE id = ?`).run(...vals)
  return getTeam(id)
}

export function deleteTeam(id) {
  const db = open()
  db.prepare('DELETE FROM team WHERE id = ?').run(String(id))
  return { ok: true }
}

/* ── member ───────────────────────────────────────────────── */

/** member 行 + member_state 合并成外部形状 */
function withState(m) {
  const db = open()
  const st = db.prepare('SELECT * FROM member_state WHERE member_id = ?').get(m.id)
  const o = { ...m }
  o.status = st ? st.status : 'idle'
  o.current_task_id = st ? st.current_task_id : null
  o.seq = st ? st.seq : 0
  o.last_active_at = st ? st.last_active_at : null
  return o
}

/**
 * 列某团队的在编成员（**走雇佣关系，不读 member.team_id**）。
 *
 * 模型变更（2026-11-23）：成员归属从「团队自带复制人」改成
 * 「全局人才池 + 项目雇佣」。
 *   · member 表 = 人才池，一个人只有一条记录（全局唯一）
 *   · employment 表 = 雇佣关系，同一人可被多个团队雇佣
 *
 * 所以「团队有哪些人」必须查 employment，不能查 member.team_id——
 * 后者是迁移前的遗留列，只记录「最后归属」，不代表当前在编。
 */
export function listMembers(teamId) {
  const db = open()
  const rows = db.prepare(`
    SELECT m.*, e.position AS emp_position, e.status AS emp_status
    FROM employment e
    JOIN member m ON m.id = e.member_id
    WHERE e.team_id = ? AND e.status = 'active'
    ORDER BY m.created_at ASC
  `).all(String(teamId))
  return rows.map((r) => toCamel(withState(r)))
}

/** 人才池：全部成员，可按域过滤 */
export function listTalentPool({ domain } = {}) {
  const db = open()
  const rows = domain
    ? db.prepare('SELECT * FROM member WHERE domain = ? ORDER BY name').all(String(domain))
    : db.prepare('SELECT * FROM member ORDER BY name').all()
  return rows.map((r) => toCamel(withState(r)))
}

/** 某团队的雇佣清单（含已释放的，用于审计） */
export function listEmployment(teamId) {
  const db = open()
  return db.prepare(`
    SELECT e.*, m.name, m.domain, m.role
    FROM employment e JOIN member m ON m.id = e.member_id
    WHERE e.team_id = ? ORDER BY e.hired_at
  `).all(String(teamId)).map((r) => ({
    teamId: r.team_id, memberId: r.member_id, position: r.position,
    status: r.status, hiredAt: r.hired_at, releasedAt: r.released_at,
    name: r.name, domain: r.domain, role: r.role,
  }))
}

/**
 * 雇佣：把一个池子里的人挂到项目下。
 * 同一个 (team, member) 只保留一条，重复雇佣是幂等的。
 */
export function hire(teamId, memberId, position) {
  const db = open()
  const ts = now()
  const exists = db.prepare('SELECT status FROM employment WHERE team_id = ? AND member_id = ?')
    .get(String(teamId), String(memberId))
  if (exists) {
    if (exists.status === 'active') return { ok: true, existed: true, teamId, memberId }
    db.prepare("UPDATE employment SET status = 'active', released_at = NULL, hired_at = ?, position = ? WHERE team_id = ? AND member_id = ?")
      .run(ts, position || null, String(teamId), String(memberId))
    return { ok: true, rehired: true, teamId, memberId }
  }
  db.prepare(`
    INSERT INTO employment (team_id, member_id, position, status, hired_at)
    VALUES (?, ?, ?, 'active', ?)
  `).run(String(teamId), String(memberId), position || null, ts)
  return { ok: true, hired: true, teamId, memberId }
}

/** 解雇/释放：只改雇佣状态，不删人才池记录 */
export function release(teamId, memberId) {
  const db = open()
  db.prepare("UPDATE employment SET status = 'released', released_at = ? WHERE team_id = ? AND member_id = ?")
    .run(now(), String(teamId), String(memberId))
  return { ok: true, released: true, teamId, memberId }
}

export function getMember(id) {
  const db = open()
  const r = db.prepare('SELECT * FROM member WHERE id = ?').get(String(id))
  return r ? toCamel(withState(r)) : null
}

/**
 * 按名字在**人才池**里找人（全局，跨团队）。
 *
 * 与 findMember(teamId, name) 的区别：
 *   findMember  → 「这个项目里有没有叫这个名字的人」（走后视雇佣关系）
 *   findInPool  → 「人才市场里有没有这个人」（全局唯一）
 * 补编制时该用 findInPool：池子里已有 qa，就不该再造一个 qa。
 */
export function findInPool(name) {
  const db = open()
  const r = db.prepare('SELECT * FROM member WHERE LOWER(name) = LOWER(?)').get(String(name))
  return r ? toCamel(withState(r)) : null
}

export function findMember(teamId, name) {
  const db = open()
  const r = db.prepare(`
    SELECT m.* FROM employment e JOIN member m ON m.id = e.member_id
    WHERE e.team_id = ? AND LOWER(m.name) = LOWER(?) AND e.status = 'active'
  `).get(String(teamId), String(name))
  return r ? toCamel(withState(r)) : null
}

/**
 * 建人才（入池）+ 自动雇佣到指定团队。
 *
 * 语义变更：以前 createMember 是「给团队造一个成员」（团队自带复制人），
 * 现在是「往人才市场登记一个人，然后这个项目雇佣他」。
 * 同名的已在池里 → 不重复造，直接雇佣那一个（返回 existed:true）。
 */
export function createMember(teamId, m) {
  const db = open()
  const ts = now()
  const name = String(m.name || 'member')

  // 池子里已有同名 → 复用，只补雇佣关系
  const existing = db.prepare('SELECT id FROM member WHERE LOWER(name) = LOWER(?)').get(name)
  if (existing) {
    hire(teamId, existing.id, name)
    return getMember(existing.id)
  }

  const mid = m.id || newId('m')
  db.prepare(`
    INSERT INTO member (id, team_id, name, role, model, agent_provider, reasoning_effort,
                        agent_preset, permission_preset, context_mode, agent_session_id,
                        parent_session_id, domain, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    mid, String(teamId), name, m.role || null, m.model || null,
    m.agentProvider || null, m.reasoningEffort || null, m.agentPreset || null,
    m.permissionPreset || 'danger-full-access', m.contextMode || 'fresh',
    m.agentSessionId || null, m.parentSessionId || null, m.domain || null, ts, ts,
  )
  db.prepare(`
    INSERT INTO member_state (member_id, status, seq, updated_at) VALUES (?, ?, ?, ?)
  `).run(mid, m.status || 'idle', 0, ts)
  hire(teamId, mid, name)
  return getMember(mid)
}

export function updateMember(id, patch) {
  const db = open()
  const map = {
    name: 'name', role: 'role', model: 'model', agentProvider: 'agent_provider',
    reasoningEffort: 'reasoning_effort', agentPreset: 'agent_preset',
    permissionPreset: 'permission_preset', contextMode: 'context_mode',
    agentSessionId: 'agent_session_id', parentSessionId: 'parent_session_id',
  }
  const sets = []
  const vals = []
  for (const [k, col] of Object.entries(map)) {
    if (patch[k] !== undefined) { sets.push(`${col} = ?`); vals.push(patch[k]) }
  }
  if (sets.length) {
    sets.push('updated_at = ?')
    vals.push(now(), String(id))
    db.prepare(`UPDATE member SET ${sets.join(', ')} WHERE id = ?`).run(...vals)
  }
  if (patch.status !== undefined) setMemberStatus(id, patch.status)
  return getMember(id)
}

export function setMemberStatus(id, status, extra = {}) {
  const db = open()
  const ts = now()
  const exists = db.prepare('SELECT member_id FROM member_state WHERE member_id = ?').get(String(id))
  if (exists) {
    const sets = ['status = ?', 'updated_at = ?', 'last_active_at = ?']
    const vals = [String(status), ts, ts]
    if (extra.currentTaskId !== undefined) { sets.push('current_task_id = ?'); vals.push(extra.currentTaskId) }
    if (extra.note !== undefined) { sets.push('note = ?'); vals.push(extra.note) }
    vals.push(String(id))
    db.prepare(`UPDATE member_state SET ${sets.join(', ')} WHERE member_id = ?`).run(...vals)
  } else {
    db.prepare(`
      INSERT INTO member_state (member_id, status, current_task_id, seq, last_active_at, note, updated_at)
      VALUES (?, ?, ?, 0, ?, ?, ?)
    `).run(String(id), String(status), extra.currentTaskId || null, ts, extra.note || null, ts)
  }
  return getMember(id)
}

/** 退役：状态置 retired（不物理删除，保留历史归属） */
export function retireMember(id) {
  return setMemberStatus(id, 'retired')
}

/* ── task ─────────────────────────────────────────────────── */

export function listTasks({ teamId, status, limit = 200 } = {}) {
  const db = open()
  const cond = []
  const vals = []
  if (teamId) { cond.push('team_id = ?'); vals.push(String(teamId)) }
  if (status) { cond.push('status = ?'); vals.push(String(status)) }
  const where = cond.length ? `WHERE ${cond.join(' AND ')}` : ''
  vals.push(Number(limit))
  const rows = db.prepare(
    `SELECT * FROM task ${where} ORDER BY created_at DESC LIMIT ?`,
  ).all(...vals)
  return rows.map(toCamel)
}

export function getTask(id) {
  const db = open()
  const r = db.prepare('SELECT * FROM task WHERE id = ?').get(String(id))
  return r ? toCamel(r) : null
}

export function createTask(t) {
  const db = open()
  const tid = t.id || newId('task')
  const ts = now()
  db.prepare(`
    INSERT INTO task (id, team_id, member_id, assignee, subject, body, status, kind,
                      seq, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    tid, t.teamId || null, t.memberId || null, t.assignee || null,
    t.subject || null, t.body || null, t.status || 'queued', t.kind || null,
    Number(t.seq ?? 0), ts, ts,
  )
  return getTask(tid)
}

export function updateTask(id, patch) {
  const db = open()
  const map = {
    status: 'status', result: 'result', error: 'error', assignee: 'assignee',
    memberId: 'member_id', body: 'body', subject: 'subject', kind: 'kind',
    startedAt: 'started_at', endedAt: 'ended_at',
  }
  const sets = []
  const vals = []
  for (const [k, col] of Object.entries(map)) {
    if (patch[k] !== undefined) { sets.push(`${col} = ?`); vals.push(patch[k]) }
  }
  if (!sets.length) return getTask(id)
  sets.push('updated_at = ?')
  vals.push(now(), String(id))
  db.prepare(`UPDATE task SET ${sets.join(', ')} WHERE id = ?`).run(...vals)
  return getTask(id)
}

/* ── message ──────────────────────────────────────────────── */

export function listMessages({ teamId, limit = 80 } = {}) {
  const db = open()
  const rows = teamId
    ? db.prepare('SELECT * FROM message WHERE team_id = ? ORDER BY created_at DESC LIMIT ?').all(String(teamId), Number(limit))
    : db.prepare('SELECT * FROM message ORDER BY created_at DESC LIMIT ?').all(Number(limit))
  return rows.map(toCamel)
}

export function addMessage(m) {
  const db = open()
  const id = m.id || newId('msg')
  db.prepare(`
    INSERT INTO message (id, team_id, task_id, sender, recipient, kind, body, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, m.teamId || null, m.taskId || null, m.sender || null,
    m.recipient || null, m.kind || 'note', m.body || null, now())
  return id
}

/* ── artifact ─────────────────────────────────────────────── */

export function listArtifacts({ teamId, limit = 100 } = {}) {
  const db = open()
  const rows = teamId
    ? db.prepare('SELECT id, team_id, task_id, member_id, name, path, kind, created_at FROM artifact WHERE team_id = ? ORDER BY created_at DESC LIMIT ?').all(String(teamId), Number(limit))
    : db.prepare('SELECT id, team_id, task_id, member_id, name, path, kind, created_at FROM artifact ORDER BY created_at DESC LIMIT ?').all(Number(limit))
  return rows.map(toCamel)
}

export function addArtifact(a) {
  const db = open()
  const id = a.id || newId('art')
  db.prepare(`
    INSERT INTO artifact (id, team_id, task_id, member_id, name, path, kind, content, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, a.teamId || null, a.taskId || null, a.memberId || null,
    a.name || null, a.path || null, a.kind || null, a.content || null, now())
  return id
}

/* ── memory ───────────────────────────────────────────────── */

export function listMemory({ teamId, limit = 200 } = {}) {
  const db = open()
  const rows = teamId
    ? db.prepare('SELECT * FROM memory WHERE team_id = ? ORDER BY created_at DESC LIMIT ?').all(String(teamId), Number(limit))
    : db.prepare('SELECT * FROM memory ORDER BY created_at DESC LIMIT ?').all(Number(limit))
  return rows.map(toCamel)
}

export function addMemory(m) {
  const db = open()
  const id = m.id || newId('mem')
  db.prepare(`
    INSERT INTO memory (id, team_id, scope, title, body, tags, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(id, m.teamId || null, m.scope || 'team', m.title || null,
    m.body || null, m.tags || null, now())
  return id
}

export function getMemory(id) {
  const db = open()
  const r = db.prepare('SELECT * FROM memory WHERE id = ?').get(String(id))
  return r ? toCamel(r) : null
}

/* ── 统计 ─────────────────────────────────────────────────── */

/**
 * 库的统计信息。
 *
 * ## 为什么不吞异常
 *
 * 原实现是 `try { ... } catch { return 0 }`，把「表不存在」「列不存在」
 * 这类**结构性错误**吞成「0 条记录」—— 两者含义完全不同：
 *
 *   0 = 真的没有数据（正常）
 *   catch → 0 = schema 坏了或库读不了（严重）
 *
 * 后果是具体的：`lib/index.js` 的启动日志会打「本地数据层就绪：0 团队」，
 * `localSidecar` 的 /api/health 无条件 ok:true 并回这份 stats ——
 * **表结构坏了，健康面照样报全绿**。实测过：team 表缺 archived_at 时
 * listTeams() 抛 no such column，而 stats().teams 安静地报 0。
 *
 * ## 现在的行为
 *
 *   · 正常查询 → 返回数字
 *   · 查询失败 → 该项返回 null，并把原因收进 errors
 *   · errors 非空时 ok=false —— 让调用方能判「数据层真的病了」
 *
 * 返回 null 而不是 0，是因为 0 会被当成合法值继续往下传，
 * 而 null 在 JSON 里一眼能看出「这项没测出来」。
 *
 * @returns {{ok:boolean, teams:number|null, members:number|null, tasks:number|null,
 *            messages:number|null, artifacts:number|null, memory:number|null,
 *            dbPath:string, errors:Array<{item:string, error:string}>}}
 */
export function stats() {
  const errors = []
  let db
  try {
    db = open()
  } catch (e) {
    // 连库都打不开：全部记为未知，ok=false
    const msg = String(e && e.message ? e.message : e)
    return {
      ok: false,
      teams: null,
      members: null,
      tasks: null,
      messages: null,
      artifacts: null,
      memory: null,
      dbPath: dbPath(),
      errors: [{ item: 'open', error: msg }],
    }
  }

  const one = (item, sql, ...a) => {
    try {
      const v = db.prepare(sql).get(...a)
      return v && typeof v.c === 'number' ? v.c : 0
    } catch (e) {
      // 结构性错误不装成 0：记下来，让上层能看见
      errors.push({ item, error: String(e && e.message ? e.message : e) })
      return null
    }
  }

  const teams = one('teams', 'SELECT COUNT(*) AS c FROM team WHERE archived_at IS NULL')
  const members = one('members', 'SELECT COUNT(*) AS c FROM member')
  const tasks = one('tasks', 'SELECT COUNT(*) AS c FROM task')
  const messages = one('messages', 'SELECT COUNT(*) AS c FROM message')
  const artifacts = one('artifacts', 'SELECT COUNT(*) AS c FROM artifact')
  const memory = one('memory', 'SELECT COUNT(*) AS c FROM memory')

  return {
    ok: errors.length === 0,
    teams,
    members,
    tasks,
    messages,
    artifacts,
    memory,
    dbPath: dbPath(),
    errors,
  }
}

/**
 * 数据层自检：确认 schema 与读取路径期望的一致。
 *
 * stats() 只查 COUNT，能查出「表不存在」但查不出「列不存在」
 * （COUNT(*) 不碰具体列）。这个函数按**实际读取路径**逐项探一遍，
 * 是比 stats() 更硬的体检。
 *
 * @returns {{ok:boolean, checks:Array<{name:string, ok:boolean, error?:string}>}}
 */
export function selfCheck() {
  const checks = []
  let db
  try {
    db = open()
  } catch (e) {
    return { ok: false, checks: [{ name: 'open', ok: false, error: String(e && e.message ? e.message : e) }] }
  }

  const probe = (name, fn) => {
    try {
      fn()
      checks.push({ name, ok: true })
    } catch (e) {
      checks.push({ name, ok: false, error: String(e && e.message ? e.message : e) })
    }
  }

  // 按真实读取路径探，不用 COUNT 糊
  probe('team 表与 archived_at 列', () => {
    db.prepare('SELECT id, archived_at FROM team LIMIT 1').all()
  })
  probe('member 表与 domain 列', () => {
    db.prepare('SELECT id, name, domain, agent_session_id FROM member LIMIT 1').all()
  })
  probe('employment 表', () => {
    db.prepare('SELECT team_id, member_id, status FROM employment LIMIT 1').all()
  })
  probe('task 表与 member_id 列', () => {
    db.prepare('SELECT id, member_id FROM task LIMIT 1').all()
  })
  probe('memory 表与关联列', () => {
    db.prepare('SELECT id, member_id, task_id FROM memory LIMIT 1').all()
  })
  probe('member_state 表', () => {
    db.prepare('SELECT member_id, status FROM member_state LIMIT 1').all()
  })
  probe('listTeams 可执行', () => {
    listTeams()
  })
  probe('listMembers 可执行', () => {
    // 用不存在的 team 也行：目的是验证 SQL 能编译能跑
    listMembers('__selfcheck__')
  })

  return { ok: checks.every((c) => c.ok), checks }
}
