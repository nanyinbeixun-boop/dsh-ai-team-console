#!/usr/bin/env node
/**
 * 真实派活验收（端到端冒烟）
 *
 * **这个脚本会真实调用模型、消耗额度，所以不进 verify-all。**
 * 按需手动跑：
 *
 *   node scripts/smoke-live.mjs [端口]
 *
 * 端口取参数或 ATC_PORT 环境变量（DSH Web GUI 端口每次重启都可能变）。
 *
 * 验收标准（三条都必须过）：
 *   1. chat-send 返回 ok:true
 *   2. 90 秒内 chat-read 读到助手回复
 *   3. 回复内容正确（PACKAGE_JSON_CHARS 等于本地实测值）
 *
 * 为什么用「读文件报字符数」当任务：结果客观可判真假，
 * 不依赖模型判断力，也不受措辞影响。模型只要真读了文件就能答对，
 * 没读就答不对——这是验「链路通不通」，不是验「模型聪不聪明」。
 *
 * 背景：这个冒烟第一次跑就抓到真 bug —— chat-send 报
 * `message "undefined" is already pending`，根因是插件裸 import
 * '@deepseek-ai/dsh-llm' 解析不到、降级 stub 缺 id 字段。
 * 修完（hostPackages.mjs 按安装目录绝对路径加载）之后才通过。
 */
import { readFileSync } from 'node:fs'

const PORT = process.argv[2] || process.env.ATC_PORT || '56655'
const API = `http://127.0.0.1:${PORT}/ai-team/api`

const TARGET = 'D:\\软件\\DSH\\用户数据\\ai-team-console\\package.json'

async function op(name, body) {
  const r = await fetch(`${API}?op=${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body || {}),
  })
  const text = await r.text()
  let data
  try {
    data = JSON.parse(text)
  } catch {
    data = { raw: text.slice(0, 300) }
  }
  return { status: r.status, data }
}

let pass = 0
let fail = 0
const t = (name, ok, detail) => {
  if (ok) {
    pass++
    console.log(`  ✅ ${name}${detail ? ' :: ' + detail : ''}`)
  } else {
    fail++
    console.log(`  ❌ ${name}${detail ? ' :: ' + detail : ''}`)
  }
}

const REAL = readFileSync(TARGET, 'utf8').length
console.log(`本地 package.json 字符数：${REAL}\n`)

const SCENE = `smoke-${Date.now()}`

console.log('='.repeat(74))
console.log('  1. chat-open')
console.log('='.repeat(74))
const opened = await op('chat-open', {
  sceneId: SCENE,
  title: '冒烟：端到端派活',
  provider: 'workbuddy',
  model: 'deepseek-v4.1-flash',
  preset: 'standard',
})
const sid = opened.data?.thread?.sessionId
t('chat-open 返回 ok', opened.data?.ok === true)
t('拿到 sessionId', Boolean(sid), sid ? sid.slice(0, 8) : '(无)')

if (!sid) {
  console.log('\n开会话失败，终止：')
  console.log(JSON.stringify(opened.data).slice(0, 400))
  process.exit(1)
}

console.log('\n' + '='.repeat(74))
console.log('  2. chat-send（验收点 1）')
console.log('='.repeat(74))
const TASK = [
  '用 read 工具读文件 ',
  TARGET,
  '，然后只回答一行：PACKAGE_JSON_CHARS=<该文件的字符数>',
  '不要解释，不要做别的事。',
].join('')
const sent = await op('chat-send', { sceneId: SCENE, sessionId: sid, text: TASK })
t('chat-send 返回 ok:true（验收点 1）', sent.data?.ok === true,
  sent.data?.ok ? `耗时 ${sent.data.ms}ms` : JSON.stringify(sent.data).slice(0, 220))

if (!sent.data?.ok) {
  console.log('\n  错误详情：')
  console.log('  ' + JSON.stringify(sent.data).slice(0, 500))
}

console.log('\n' + '='.repeat(74))
console.log('  3. chat-read 轮询（验收点 2）')
console.log('='.repeat(74))

let msgs = []
let answer = null
for (let i = 1; i <= 12; i++) {
  await new Promise((r) => setTimeout(r, 8000))
  const rd = await op('chat-read', { sceneId: SCENE, sessionId: sid, limit: 80 })
  msgs = rd.data?.messages || rd.data?.items || []
  const n = msgs.length
  console.log(`  [${i * 8}s] ${n} 条消息${rd.data?.ok === false ? ' [' + (rd.data.reason || '') + ']' : ''}`)

  if (n > 0) {
    const all = msgs.map((m) => String(m.text || m.content || '')).join('\n')
    const hit = all.match(/PACKAGE_JSON_CHARS\s*=\s*(\d+)/)
    if (hit) {
      answer = Number(hit[1])
      console.log(`\n  命中回复：PACKAGE_JSON_CHARS=${answer}`)
      break
    }
    const last = msgs[n - 1]
    const role = last.role || last.type || '?'
    const txt = String(last.text || last.content || '').replace(/\s+/g, ' ').slice(0, 120)
    if (txt) console.log(`        最后一条 [${role}] ${txt}`)
  }
}

t('90 秒内读到消息（验收点 2）', msgs.length > 0, `${msgs.length} 条`)
t('回复含 PACKAGE_JSON_CHARS', answer !== null, answer === null ? '未命中' : String(answer))
t('数值正确（验收点 3）', answer === REAL,
  answer === null ? '无回复' : `${answer} vs 真实 ${REAL}`)

console.log('\n' + '='.repeat(74))
console.log('  结果')
console.log('='.repeat(74))
console.log(`  pass=${pass} fail=${fail}`)

if (msgs.length) {
  console.log('\n  对话记录（最后 4 条）：')
  for (const m of msgs.slice(-4)) {
    const role = m.role || m.type || '?'
    const txt = String(m.text || m.content || '').replace(/\s+/g, ' ').slice(0, 150)
    console.log(`    [${String(role).padEnd(10)}] ${txt}`)
  }
}

process.exit(fail > 0 ? 1 : 0)
