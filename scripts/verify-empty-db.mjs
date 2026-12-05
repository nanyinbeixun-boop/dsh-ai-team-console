/**
 * 空库启动验证：migrate() 必须是 schema 的唯一事实来源
 *
 * 这个测试的来历：让团队成员分析本插件时，它在空库上实跑发现了这些问题
 *   · migrate() 只建 8 张表，没有 employment
 *   · member 表没有 domain 列
 *   · createTeam 无事务，抛错后 team 表留半截行
 * 而 18 个 verify 脚本没有一个测过空库建表 —— 自测全绿把它盖住了。
 *
 * 为什么必须放进 verify-all：这类问题在开发机上永远测不出来
 * （库里早有人工迁移留下的表），只有换机、重装、清库时才炸，
 * 而那时用户看到的是「插件装好了但建不了团队」。
 *
 * 检查面：
 *   1. 空库 open() 后表与列齐全
 *   2. 空库上真实 API 可用（createTeam / listMembers）
 *   3. createTeam 失败时不留半截行（事务保护）
 *   4. 幂等：重复 open() 不重复建表、不报错
 */
import { pathToFileURL } from 'node:url'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

const ORCH = 'D:/软件/DSH/用户数据/ai-team-console/lib/orchestrator/'
const TMP = 'D:\\软件\\DSH\\用户数据\\_临时\\verify-empty-db-run'
if (!existsSync(TMP)) mkdirSync(TMP, { recursive: true })
const DBPATH = join(TMP, 'empty.db')

// 清掉上一轮残留
for (const suffix of ['', '-wal', '-shm']) {
  try { rmSync(DBPATH + suffix, { force: true }) } catch { /* ignore */ }
}

process.env.ATC_DB_PATH = DBPATH

let pass = 0
let fail = 0
const t = (n, c, d) => {
  if (c) { pass++; console.log(`  ✓ ${n}${d ? ' :: ' + d : ''}`) }
  else { fail++; console.log(`  ✗ ${n}${d ? ' :: ' + d : ''}`) }
}

const Store = await import(pathToFileURL(ORCH + 'localStore.mjs').href)

console.log('[1] 空库建表')

let db
try {
  db = Store.open()
  t('空库 open() 成功', true)
} catch (e) {
  t('空库 open() 成功', false, e.message)
  process.exit(1)
}

const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
  .all().map((r) => r.name)

const REQUIRED_TABLES = ['team', 'member', 'member_state', 'task', 'message',
  'artifact', 'memory', 'meta', 'employment']
for (const tb of REQUIRED_TABLES) {
  t(`表 ${tb}`, tables.includes(tb), tables.includes(tb) ? '' : `实际有 ${tables.length} 张`)
}

console.log('\n[2] 关键列')

const memberCols = db.prepare('PRAGMA table_info(member)').all().map((c) => c.name)
const REQUIRED_MEMBER_COLS = ['id', 'name', 'domain', 'agent_session_id', 'agent_provider', 'model']
for (const c of REQUIRED_MEMBER_COLS) {
  t(`member.${c}`, memberCols.includes(c))
}

const taskCols = db.prepare('PRAGMA table_info(task)').all().map((c) => c.name)
t('task.member_id', taskCols.includes('member_id'))

const empCols = db.prepare('PRAGMA table_info(employment)').all().map((c) => c.name)
for (const c of ['team_id', 'member_id', 'position', 'status']) {
  t(`employment.${c}`, empCols.includes(c))
}

console.log('\n[3] 空库上真实 API 可用')

let teamId = null
try {
  const tm = Store.createTeam({ name: '空库验证组' })
  teamId = tm.id
  t('createTeam 成功', Boolean(teamId), teamId)
} catch (e) {
  t('createTeam 成功', false, e.message)
}

if (teamId) {
  try {
    const ms = Store.listMembers(teamId)
    t('listMembers 正常（空团队返回 0 条）', Array.isArray(ms) && ms.length === 0)
  } catch (e) {
    t('listMembers 正常', false, e.message)
  }

  try {
    const got = Store.getTeam(teamId)
    t('getTeam 能读回', got && got.id === teamId)
  } catch (e) {
    t('getTeam 能读回', false, e.message)
  }

  // 建成员（走雇佣关系）
  try {
    const m = Store.createMember(teamId, {
      name: 'probe-member',
      domain: 'research',
      agentProvider: 'workbuddy',
      model: 'deepseek-v4.1-flash',
    })
    t('createMember 成功', Boolean(m && m.id), m && m.name)

    const after = Store.listMembers(teamId)
    t('新成员出现在 listMembers 里', after.some((x) => x.name === 'probe-member'),
      `${after.length} 人`)

    const empRow = db.prepare('SELECT * FROM employment WHERE team_id = ? AND member_id = ?')
      .get(teamId, m.id)
    t('雇佣关系已建立', Boolean(empRow), empRow ? empRow.status : '(无)')
  } catch (e) {
    t('createMember 成功', false, e.message)
  }
}

console.log('\n[4] createTeam 失败时不留半截行（事务保护）')

// 制造一次失败：先记下当前行数，再用一个不可能的字段名触发约束错误
const beforeCount = db.prepare('SELECT COUNT(*) AS c FROM team').get().c
let failedAsExpected = false
try {
  // name 是 NOT NULL，传 undefined 会走 String(name || 'team')，绕不过去；
  // 改用 id 冲突来触发失败（同一个 id 插入两次）
  const dupId = teamId || 'dup-probe'
  if (!teamId) {
    Store.createTeam({ id: dupId, name: 'dup1' })
  }
  Store.createTeam({ id: dupId, name: 'dup2' })
} catch {
  failedAsExpected = true
}
const afterCount = db.prepare('SELECT COUNT(*) AS c FROM team').get().c
t('重复 id 会失败', failedAsExpected)
t('失败后没有多出行', afterCount === beforeCount + (teamId ? 0 : 1),
  `${beforeCount} → ${afterCount}`)

console.log('\n[5] 幂等（重复 open 不重复建表）')

Store.close()
try {
  const db2 = Store.open()
  const tables2 = db2.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name)
  t('再次 open() 不报错', true)
  t('表数量不变', tables2.length === tables.length, `${tables.length} → ${tables2.length}`)
  // 数据还在
  const cnt = db2.prepare('SELECT COUNT(*) AS c FROM team').get().c
  t('数据保留', cnt >= beforeCount, String(cnt))
} catch (e) {
  t('再次 open() 不报错', false, e.message)
}

Store.close()
// 清理
for (const suffix of ['', '-wal', '-shm']) {
  try { rmSync(DBPATH + suffix, { force: true }) } catch { /* ignore */ }
}

console.log(`\n结果：pass=${pass} fail=${fail}`)
process.exit(fail > 0 ? 1 : 0)
