/**
 * 验证宿主包加载器与派活链路的前置条件。
 *
 * 背景：插件在 profile 的 node_modules 下，官方包随 DSH 安装包走，
 * 不是同一棵依赖树。裸 import('@deepseek-ai/dsh-llm') 必然失败。
 *
 * 之前 chat.mjs 裸 import 失败后静默降级到本地 stub，
 * stub 生成的 message 缺 id —— 宿主 agent.followup 报
 * `message "undefined" is already pending`，派活整条链断掉。
 * 这个坏法很隐蔽：openThread 正常、sessionId 正常，只有发送时报怪错。
 */
import { pathToFileURL } from 'node:url'

const ORCH = 'D:/软件/DSH/用户数据/ai-team-console/lib/orchestrator/'

let pass = 0
let fail = 0
const t = (n, c, d) => {
  if (c) { pass++; console.log(`  ✓ ${n}${d ? ' :: ' + d : ''}`) }
  else { fail++; console.log(`  ✗ ${n}${d ? ' :: ' + d : ''}`) }
}

const HP = await import(pathToFileURL(ORCH + 'hostPackages.mjs').href)

console.log('[1] 加载器基本能力')

const llm = await HP.loadHostPackage('@deepseek-ai/dsh-llm')
t('能加载 dsh-llm', llm !== null && typeof llm === 'object')

const tools = await HP.loadHostPackage('@deepseek-ai/dsh-tools')
t('能加载 dsh-tools', tools !== null)

const none = await HP.loadHostPackage('@deepseek-ai/definitely-not-exist')
t('不存在的包返回 null（不抛）', none === null)

// 缓存：二次加载应瞬时
const t0 = Date.now()
await HP.loadHostPackage('@deepseek-ai/dsh-llm')
t('二次加载走缓存', Date.now() - t0 < 20, `${Date.now() - t0}ms`)

console.log('\n[2] createUserMessage 契约（派活的前置条件）')

const make = await HP.loadHostExport('@deepseek-ai/dsh-llm', 'createUserMessage')
t('拿到 createUserMessage', typeof make === 'function')

if (typeof make === 'function') {
  const msg = make({
    content: [{ type: 'text', text: '测试消息' }],
    source: { kind: 'user' },
  })
  t('生成对象', msg && typeof msg === 'object')
  t('有 role=user', msg.role === 'user', String(msg.role))
  t('有 content 数组', Array.isArray(msg.content), String(msg.content?.length))
  t('content 首项是 text', msg.content?.[0]?.type === 'text', msg.content?.[0]?.type)
  // 关键断言：id 必须有，否则宿主 followup 报 already pending
  t('有 id 字段（宿主 followup 依赖它判重）',
    typeof msg.id === 'string' && msg.id.length > 0, msg.id)
  t('source 存在', Boolean(msg.source))

  // 两次调用 id 不应相同（否则会被当成重复消息）
  const msg2 = make({ content: [{ type: 'text', text: 'x' }], source: { kind: 'user' } })
  t('两次生成 id 不同', msg.id !== msg2.id, `${msg.id.slice(0, 8)} vs ${msg2.id.slice(0, 8)}`)
}

console.log('\n[3] defineTool 契约（工具面的前置条件）')

const defineTool = await HP.loadHostExport('@deepseek-ai/dsh-tools', 'defineTool')
t('拿到 defineTool', typeof defineTool === 'function')

if (typeof defineTool === 'function') {
  const tool = defineTool({
    name: 'probe',
    description: 'probe',
    parameters: { x: { type: 'string', description: 'x' } },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: { ok: { type: 'boolean', required: true } },
      },
      render: (_a, v) => [{ type: 'text', text: JSON.stringify(v) }],
    },
    execute: () => Promise.resolve({ ok: true }),
  })
  t('defineTool 生成合法工具', tool && tool.name === 'probe', tool?.name)
  t('工具带 parameters', Boolean(tool.parameters))
  t('工具带 output.render', typeof tool.output?.render === 'function')
}

console.log('\n[4] chat.mjs 与 teamTools.mjs 都走同一加载器')

import { readFileSync } from 'node:fs'
const chatSrc = readFileSync(ORCH.replace(/\//g, '\\') + 'chat.mjs', 'utf8')
const ttSrc = readFileSync(ORCH.replace(/\//g, '\\') + 'teamTools.mjs', 'utf8')

t('chat.mjs 引入 hostPackages', chatSrc.includes('hostPackages.mjs'))
t('chat.mjs 不再裸 import dsh-llm',
  !/await import\('@deepseek-ai\/dsh-llm'\)/.test(chatSrc))
t('chat.mjs 不再裸 import dsh-agent',
  !/await import\('@deepseek-ai\/dsh-agent'\)/.test(chatSrc))
t('chat.mjs 用 loadHostExport 取 createUserMessage',
  chatSrc.includes("loadHostExport('@deepseek-ai/dsh-llm', 'createUserMessage')"))

t('teamTools.mjs 引入 hostPackages', ttSrc.includes('hostPackages.mjs'))
t('teamTools.mjs 用 loadHostExport 取 defineTool',
  ttSrc.includes("loadHostExport('@deepseek-ai/dsh-tools', 'defineTool')"))

// 降级 stub 必须也带 id（宿主没导出时的最后一道防线）
t('降级 stub 也补了 id', /id:\s*\(globalThis\.crypto/.test(chatSrc)
  || /id:\s*`local-/.test(chatSrc))

console.log('\n[5] 真实派活链路可用性')

// chat.mjs 能加载说明链路代码没有语法/依赖断裂
const Chat = await import(pathToFileURL(ORCH + 'chat.mjs').href)
t('chat.mjs 可加载', Boolean(Chat))
t('导出 sendPrompt', typeof Chat.sendPrompt === 'function')
t('导出 openThread', typeof Chat.openThread === 'function')
t('导出 listThreads', typeof Chat.listThreads === 'function')

console.log(`\n结果：pass=${pass} fail=${fail}`)
process.exit(fail > 0 ? 1 : 0)
