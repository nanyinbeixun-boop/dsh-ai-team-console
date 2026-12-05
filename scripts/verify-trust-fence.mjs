/**
 * 验证 HTTP 准入校验（trust fence）。
 *
 * 这条路由 /ai-team/api 比内核的 /api 长，会抢在内核准入之前执行，
 * 所以本插件必须自己把关。此前实现有两个真实漏洞：
 *   · `if (!origin) return true` —— curl / 任意脚本都能调
 *   · 不读内核 connection 服务 —— 内核的身份校验被整个跳过
 * 实测确认过：伪造 Origin 的 POST 能把数据写进场景表。
 */
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'

const HERE = 'D:/软件/DSH/用户数据/ai-team-console/lib/orchestrator/'
const T = await import(pathToFileURL(join(HERE, 'trustFence.mjs')).href)

let pass = 0
let fail = 0
const t = (n, c, d) => {
  if (c) { pass++; console.log(`  ✓ ${n}${d ? ' :: ' + d : ''}`) }
  else { fail++; console.log(`  ✗ ${n}${d ? ' :: ' + d : ''}`) }
}

const mk = (headers, remote = '127.0.0.1') => ({ headers, socket: { remoteAddress: remote } })

console.log('[1] 应放行的来源')

t('loopback Host、无 Origin（桌面端原生壳）',
  T.rejectionFor(mk({ host: '127.0.0.1:49341' })) === undefined)
t('loopback Host、同源 Origin（浏览器）',
  T.rejectionFor(mk({ host: '127.0.0.1:49341', origin: 'http://127.0.0.1:49341' })) === undefined)
t('dsh-app 中继 Referer',
  T.rejectionFor(mk({ host: '127.0.0.1:49341', referer: 'dsh-app://app' })) === undefined)
t('file:// 中继 Origin',
  T.rejectionFor(mk({ host: '127.0.0.1:49341', origin: 'file:///index.html' })) === undefined)
t('localhost 同源',
  T.rejectionFor(mk({ host: 'localhost:8080', origin: 'http://localhost:8080' })) === undefined)
t('IPv6 loopback 同源',
  T.rejectionFor(mk({ host: '[::1]:49341', origin: 'http://[::1]:49341' })) === undefined)

console.log('\n[2] 应拒绝的来源（核心安全断言）')

t('跨站 Origin 拒绝',
  T.rejectionFor(mk({ host: '127.0.0.1:49341', origin: 'https://evil.example.com' })) === 403)
t('跨站 Referer 拒绝',
  T.rejectionFor(mk({ host: '127.0.0.1:49341', referer: 'https://evil.example.com/x' })) === 403)
t('非 loopback Host 拒绝',
  T.rejectionFor(mk({ host: 'example.com' })) === 403)
t('远程 socket、无 Origin 拒绝（旧实现在这里放行）',
  T.rejectionFor(mk({}, 'remote-non-loopback')) === 403)
t('坏 Origin 拒绝',
  T.rejectionFor(mk({ host: '127.0.0.1:1', origin: 'not-a-url' })) === 403)
t('坏 Referer 拒绝',
  T.rejectionFor(mk({ host: '127.0.0.1:1', referer: '%%%' })) === 403)

console.log('\n[3] 内核否决权（只能收紧，不能放宽）')

const kernelReject403 = { admit: () => ({ rejection: 403 }) }
t('内核 403 则拒绝',
  T.rejectionFor(mk({ host: '127.0.0.1:1', origin: 'http://127.0.0.1:1' }), kernelReject403) === 403)

// 这条是关键回归：内核对插件路由一律 401（因为请求不带内核凭据），
// 如果把 401 当否决，整块 API 都会打不开——上线后实测踩过。
const kernelReject401 = { admit: () => ({ rejection: 401 }) }
t('内核 401 不否决（插件路由本来就不带内核凭据）',
  T.rejectionFor(mk({ host: '127.0.0.1:1', origin: 'http://127.0.0.1:1' }), kernelReject401) === undefined)

const kernelPass = { admit: () => undefined }
t('内核放行不影响结构层的结论',
  T.rejectionFor(mk({ host: '127.0.0.1:1' }), kernelPass) === undefined)

const kernelThrows = { admit: () => { throw new Error('boom') } }
t('内核判定抛错则退回结构层（不 500）',
  T.rejectionFor(mk({ host: '127.0.0.1:1' }), kernelThrows) === undefined)

// 结构层拒绝时，内核放行也不能救
t('结构层拒绝优先（内核放行也不能救）',
  T.rejectionFor(mk({ host: '127.0.0.1:1', origin: 'https://evil.com' }), kernelPass) === 403)

console.log('\n[4] connectionAdmissionView')

const view = T.connectionAdmissionView(() => ({ admit: () => ({ rejection: 403 }) }))
t('admit 可调用', typeof view.admit === 'function')
t('正确转发', (view.admit({}) || {}).rejection === 403)
t('服务未就绪时 admit 为 undefined',
  T.connectionAdmissionView(() => undefined).admit === undefined)
t('服务抛错时 admit 为 undefined',
  T.connectionAdmissionView(() => { throw new Error('x') }).admit === undefined)
t('兼容旧宿主 requestRejection',
  (T.connectionAdmissionView(() => ({ requestRejection: () => 401 })).admit({}) || {}).rejection === 401)

console.log('\n[5] checkAdmission 便捷封装')

const ok = T.checkAdmission(mk({ host: '127.0.0.1:1' }))
t('放行时 allowed=true', ok.allowed === true)
const bad = T.checkAdmission(mk({ host: '127.0.0.1:1', origin: 'https://evil.com' }))
t('拒绝时 allowed=false', bad.allowed === false)
t('拒绝带状态码', bad.status === 403)
t('拒绝带原因', typeof bad.reason === 'string' && bad.reason.length > 0, bad.reason)

console.log('\n[6] index.js 接线')

const idx = await import(pathToFileURL(join(HERE, '..', 'index.js')).href)
t('inject 含 webServer', idx.inject.includes('webServer'))
t('inject 含 commands', idx.inject.includes('commands'))
t('inject 含 tools', idx.inject.includes('tools'))
t('inject 含 connection（准入要用）', idx.inject.includes('connection'))

console.log(`\n结果：pass=${pass} fail=${fail}`)
process.exit(fail > 0 ? 1 : 0)
