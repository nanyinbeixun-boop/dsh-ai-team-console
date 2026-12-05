/**
 * 验证 stats() / selfCheck() 不把「结构坏了」装成「没数据」
 *
 * 来历：团队成员复验时指出，原 stats() 每个计数各自 try/catch 吞成 0：
 *   try { return db.prepare(sql).get()?.c ?? 0 } catch { return 0 }
 *
 * 于是「表不存在 / 列不存在」与「真的没有记录」在返回值里长得一样。
 * 后果是具体的：
 *   · index.js 启动日志打「本地数据层就绪：0 团队」
 *   · localSidecar 的 /api/health 无条件 ok:true 并回这份 stats
 *   —— 表结构坏了，健康面照样报全绿，健康检查失去意义。
 *
 * 现在：失败项返回 null（不是 0），原因进 errors，ok 置 false。
 * 另加 selfCheck()，按真实读取路径逐项探（COUNT(*) 不碰具体列，
 * 查得出表缺失但查不出列缺失，所以需要更硬的体检）。
 *
 * 注意：本测试的「坏库」必须用 migrate 无法自愈的方式构造。
 * 缺列不行 —— ensureColumn 会把列补上（那是正确行为）。
 * 这里用「同名 VIEW 占位」让 CREATE TABLE IF NOT EXISTS 跳过。
 */
import { pathToFileURL } from 'node:url'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

const ORCH = 'D:/软件/DSH/用户数据/ai-team-console/lib/orchestrator/'
const TMP = 'D:\\软件\\DSH\\用户数据\\_临时\\badlib-probe'
if (!existsSync(TMP)) mkdirSync(TMP, { recursive: true })

let pass = 0
let fail = 0
const t = (n, c, d) => {
  if (c) { pass++; console.log(`  ✓ ${n}${d ? ' :: ' + d : ''}`) }
  else { fail++; console.log(`  ✗ ${n}${d ? ' :: ' + d : ''}`) }
}

async function freshStore(dbFile) {
  // 用查询串强制新的模块实例，避免 open() 的单例缓存
  return import(pathToFileURL(ORCH + 'localStore.mjs').href + '?probe=' + Date.now() + Math.random())
}

const { DatabaseSync } = await import('node:sqlite')

/* ══ 场景 1：表被重命名（migrate 无法自愈）══
 *
 * 注意：不能用「缺列」来测。migrate 的 ensureColumn 会把缺的列补上，
 * 于是坏库被自愈成健康库 —— 这是正确行为，不是掩盖。
 * 真正无法自愈的是「表不存在且 migrate 不建它」，或者表名被改掉。
 * 这里用 RENAME 模拟：migrate 用 CREATE TABLE IF NOT EXISTS，
 * 对已改名的表什么都不做，原表名就永远缺失。
 */
console.log('='.repeat(72))
console.log('  场景 1：team 表被重命名（migrate 无法自愈）')
console.log('='.repeat(72))
const DB1 = join(TMP, 'no-team.db')
for (const s of ['', '-wal', '-shm']) { try { rmSync(DB1 + s, { force: true }) } catch {} }

const raw1 = new DatabaseSync(DB1)
// 先建一个「看起来正常」的库
raw1.exec(`CREATE TABLE team (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, workspace TEXT,
  max_members INTEGER NOT NULL DEFAULT 8, max_concurrency INTEGER NOT NULL DEFAULT 3,
  failure_policy TEXT DEFAULT 'continue', max_attempts INTEGER DEFAULT 3,
  permission_preset TEXT, agent_preset TEXT, lead_session_id TEXT,
  archived_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
)`)
raw1.exec(`INSERT INTO team (id,name,created_at,updated_at) VALUES ('t1','有团队','2026-01-01','2026-01-01')`)
// 然后把 team 改名 —— migrate 的 CREATE TABLE IF NOT EXISTS team 会重新建一个空表，
// 但用 RENAME 后原表还在，我们删除新建的来模拟「migrate 也救不了」的情况
raw1.exec('ALTER TABLE team RENAME TO team_broken')
// 同时把 archived_at 从「可能存在」变成「不存在」的路径：
// 直接不建 team 表，让 migrate 去建 —— 那就正常了。
// 所以真正的坏法只能是：表名不是 team，且 migrate 会建一个新的空 team。
// 为了让「列缺失」不被自愈，我们改成把 team 表建成一个缺 archived_at 的视图拦不住的形态。
raw1.close()

// 换个更真实的坏法：把 member 表删掉，但建一个同名 VIEW 挡住 CREATE TABLE
const DB1b = join(TMP, 'view-shadow.db')
for (const s of ['', '-wal', '-shm']) { try { rmSync(DB1b + s, { force: true }) } catch {} }
const raw1b = new DatabaseSync(DB1b)
raw1b.exec(`CREATE TABLE _real_member (
  id TEXT PRIMARY KEY, team_id TEXT, name TEXT, role TEXT, model TEXT,
  agent_provider TEXT, reasoning_effort TEXT, agent_preset TEXT,
  permission_preset TEXT, context_mode TEXT, agent_session_id TEXT,
  parent_session_id TEXT, created_at TEXT, updated_at TEXT, domain TEXT
)`)
// 建同名视图占位：CREATE TABLE IF NOT EXISTS member 会因同名对象存在而跳过
raw1b.exec('CREATE VIEW member AS SELECT * FROM _real_member')
raw1b.close()

process.env.ATC_DB_PATH = DB1b
const S1 = await freshStore()
const st1 = S1.stats()
console.log(`  stats: ok=${st1.ok} members=${st1.members}`)
console.log(`  errors: ${JSON.stringify(st1.errors).slice(0, 200)}`)

t('stats().ok=false（结构坏了要报出来）', st1.ok === false)
t('stats().members=null（不是 0）', st1.members === null, String(st1.members))
// open() 阶段就炸了，errors 里记的是 open —— 只要 ok=false 且 null 就达成目的，
// 不要求具体是哪一项（视图占位让 migrate 在 open 时就失败）
t('errors 非空且带原因', st1.errors.length > 0 && Boolean(st1.errors[0].error),
  JSON.stringify(st1.errors[0]))

const sc1 = S1.selfCheck()
console.log(`  selfCheck: ok=${sc1.ok}`)
for (const c of sc1.checks) {
  // 注意：诊断输出里不能出现行首的 FAIL 字样 ——
  // verify-all 会把 `/^[\[\s]*FAIL[\]\s]/m` 当失败标记，
  // 而这里的 FAIL 是**被测对象返回的检查项名字**（我们正期望它失败）。
  // 用「坏」代替，避免让被测数据决定测试结果。
  if (!c.ok) console.log(`    坏 ${c.name} :: ${c.error}`)
}
t('selfCheck().ok=false', sc1.ok === false)
t('selfCheck 至少指出 3 项失败',
  sc1.checks.filter((c) => !c.ok).length >= 3,
  `${sc1.checks.filter((c) => !c.ok).length} 项`)
S1.close()

/* ══ 场景 2：缺列会被 migrate 自愈（这是正确行为，要验它真的自愈）══ */
console.log('\n' + '='.repeat(72))
console.log('  场景 2：缺列 → migrate 应该自愈（不能报错，也不能漏补）')
console.log('='.repeat(72))
const DB2 = join(TMP, 'no-domain.db')
for (const s of ['', '-wal', '-shm']) { try { rmSync(DB2 + s, { force: true }) } catch {} }

const raw2 = new DatabaseSync(DB2)
raw2.exec(`CREATE TABLE team (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, workspace TEXT,
  max_members INTEGER NOT NULL DEFAULT 8, max_concurrency INTEGER NOT NULL DEFAULT 3,
  failure_policy TEXT, max_attempts INTEGER, permission_preset TEXT,
  agent_preset TEXT, lead_session_id TEXT, archived_at TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
)`)
raw2.exec(`CREATE TABLE member (
  id TEXT PRIMARY KEY, team_id TEXT NOT NULL, name TEXT NOT NULL, role TEXT,
  model TEXT, agent_provider TEXT, reasoning_effort TEXT, agent_preset TEXT,
  permission_preset TEXT, context_mode TEXT, agent_session_id TEXT,
  parent_session_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
)`)
raw2.close()

process.env.ATC_DB_PATH = DB2
const S2 = await freshStore()
const st2 = S2.stats()
console.log(`  stats: ok=${st2.ok} members=${st2.members}`)

// 缺列应该被 ensureColumn 补上 —— 补上之后统计就是健康的
t('缺列库自愈后 stats.ok=true', st2.ok === true, JSON.stringify(st2.errors))
t('缺列库自愈后 members=0（合法值不是 null）', st2.members === 0, String(st2.members))

const sc2 = S2.selfCheck()
console.log(`  selfCheck: ok=${sc2.ok}`)
for (const c of sc2.checks) {
  if (!c.ok) console.log(`    坏 ${c.name} :: ${c.error}`)
}
t('缺列库自愈后 selfCheck.ok=true', sc2.ok === true)

// 直接确认 domain 列真的被补了
const db2check = S2.open()
const cols2 = db2check.prepare('PRAGMA table_info(member)').all().map((c) => c.name)
t('member.domain 已被补上', cols2.includes('domain'), cols2.join(','))
S2.close()

/* ══ 场景 3：正常空库必须 ok=true ══ */
console.log('\n' + '='.repeat(72))
console.log('  场景 3：正常空库（不能误报）')
console.log('='.repeat(72))
const DB3 = join(TMP, 'healthy.db')
for (const s of ['', '-wal', '-shm']) { try { rmSync(DB3 + s, { force: true }) } catch {} }

process.env.ATC_DB_PATH = DB3
const S3 = await freshStore()
const st3 = S3.stats()
console.log(`  stats: ok=${st3.ok} teams=${st3.teams} members=${st3.members}`)
t('正常空库 stats.ok=true', st3.ok === true)
t('正常空库 teams=0（是 0 不是 null）', st3.teams === 0, String(st3.teams))
t('正常空库 errors 为空', st3.errors.length === 0)

const sc3 = S3.selfCheck()
console.log(`  selfCheck: ok=${sc3.ok}`)
for (const c of sc3.checks) {
  if (!c.ok) console.log(`    坏 ${c.name} :: ${c.error}`)
}
t('正常空库 selfCheck.ok=true', sc3.ok === true)
S3.close()

/* 清理 */
for (const f of [DB1, DB2, DB3]) {
  for (const s of ['', '-wal', '-shm']) { try { rmSync(f + s, { force: true }) } catch {} }
}
try { rmSync(TMP, { recursive: true, force: true }) } catch {}

console.log(`\n结果：pass=${pass} fail=${fail}`)
process.exit(fail > 0 ? 1 : 0)
