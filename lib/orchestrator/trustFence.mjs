/**
 * HTTP 准入校验（trust fence）
 *
 * ## 为什么必须有
 *
 * `/ai-team/api` 这条路由比内核的 `/api` 长，按「最长前缀优先」会
 * **抢在内核的准入检查之前执行**。不自己把关就等于没有准入：
 *
 *   · 无 Origin 头一律放行（curl / 任意脚本可调）
 *   · 伪造 Origin 也放行
 *   · 跨站 POST 能写数据（实测确认过）
 *
 * ## 为什么不能直接套内核的 admit()
 *
 * 内核的 `connection.admit()` 做的是**浏览器身份认证**：
 *   1. isTrusted(request) —— 来源信任
 *   2. browserAuth.isAuthenticated / authenticateApi —— 要求 Cookie 或 Token
 *
 * 插件路由是给面板与本地工具用的，请求本身不带内核凭据。
 * 直接套用会把**所有请求（含同源）都判 401**——实测确认过：
 * 修复上线后连 health 都打不开，日志是 `kernel: connection service rejected`。
 *
 * 结论：内核 admit 只能作为「额外的拒绝信号」参考，不能作为放行依据。
 * 放行由本插件自己的结构判据决定。
 *
 * ## 两层判定
 *
 *   第一层：结构判据（决定放行）
 *     · 非 loopback Host 一律 403
 *     · Origin / Referer 必须与 Host 同源
 *     · dsh-app:// 与 file:// 中继例外（桌面端原生壳）
 *     · 既无 Origin 也无 Referer 时，要求 socket.remoteAddress 是 loopback
 *       （远程浏览器伪造不了这个字段）
 *
 *   第二层：内核否决权（只能收紧，不能放宽）
 *     内核明确返回 rejection 且不是 401（401 是「没凭据」，插件路由本来就不带）
 *     时才采纳，用于承接内核将来新增的硬规则（比如 IP 黑名单）。
 */

const LOOPBACK_NAMES = new Set(['127.0.0.1', '[::1]', '::1', 'localhost'])

/**
 * 把 connection 服务包成 `{ admit }` 视图。
 * 传 thunk 而不是实例：服务可能在插件加载之后才发布。
 * @param {object|(() => object|undefined)} service
 */
export function connectionAdmissionView(service) {
  return {
    get admit() {
      let current
      try {
        current = typeof service === 'function' ? service() : service
      } catch {
        return undefined
      }
      if (current === undefined || current === null) return undefined
      if (typeof current.admit === 'function') return (req) => current.admit(req)
      if (typeof current.requestRejection === 'function') {
        return (req) => {
          const status = current.requestRejection(req)
          return status === undefined || status === null ? undefined : { rejection: status }
        }
      }
      return undefined
    },
  }
}

/** Host 头是不是 loopback */
function isLoopbackHost(host) {
  if (!host) return false
  let h = String(host).trim().toLowerCase()
  if (h.startsWith('[')) {
    const end = h.indexOf(']')
    if (end > 0) h = h.slice(0, end + 1)
  } else {
    const c = h.lastIndexOf(':')
    if (c > 0) h = h.slice(0, c)
  }
  return LOOPBACK_NAMES.has(h)
}

/** 桌面端原生壳的中继来源 */
function isDesktopRelay(value) {
  if (!value) return false
  const v = String(value)
  return v.startsWith('dsh-app://') || v.startsWith('file://')
}

/**
 * 结构判据：这是放行的唯一依据。
 * @returns {number|undefined} 拒绝码；undefined = 放行
 */
function structureCheck(req) {
  const headers = (req && req.headers) || {}
  const host = typeof headers.host === 'string' ? headers.host : ''

  if (host && !isLoopbackHost(host)) return 403

  const origin = typeof headers.origin === 'string' ? headers.origin : ''
  const referer = typeof headers.referer === 'string' ? headers.referer : ''

  if (isDesktopRelay(referer) || isDesktopRelay(origin)) return undefined

  if (origin) {
    try {
      const u = new URL(origin)
      if (host && u.host !== host) return 403
      if (!host && !isLoopbackHost(u.host)) return 403
    } catch {
      return 403
    }
    return undefined
  }

  if (referer) {
    try {
      const u = new URL(referer)
      if (host && u.host !== host) return 403
    } catch {
      return 403
    }
    return undefined
  }

  // 无 Origin 也无 Referer：要求 socket 归属 loopback
  const remote = (req && req.socket && req.socket.remoteAddress)
    ? String(req.socket.remoteAddress)
    : ''
  const remoteLoopback = remote === '127.0.0.1' || remote === '::1'
    || remote === '::ffff:127.0.0.1'
  if (remoteLoopback && (!host || isLoopbackHost(host))) return undefined
  return 403
}

/**
 * 判定一次请求。
 *
 * @param {import('node:http').IncomingMessage} req
 * @param {object} [connection] connectionAdmissionView() 的结果
 * @param {(d: {status:number, source:string, reason:string}) => void} [onRejection]
 * @returns {number|undefined} 拒绝码；undefined = 放行
 */
export function rejectionFor(req, connection, onRejection) {
  const note = (status, source, reason) => {
    if (typeof onRejection === 'function') onRejection({ status, source, reason })
    return status
  }

  // 第一层：结构判据决定放不放
  const structural = structureCheck(req)
  if (structural !== undefined) {
    return note(structural, 'structure', 'structure check failed')
  }

  // 第二层：内核否决权——只采纳「非 401」的明确拒绝。
  //
  // 401 表示「缺内核凭据」，而插件路由本来就不带内核凭据（面板与本地工具
  // 走的是结构信任），不能因此拒绝。403 之类才是内核的硬规则（如来源黑名单）。
  if (connection && typeof connection.admit === 'function') {
    try {
      const verdict = connection.admit(req)
      const code = verdict && (verdict.rejection !== undefined ? verdict.rejection : undefined)
      if (code !== undefined && code !== null && code !== 401) {
        return note(code, 'kernel', `kernel rejected with ${code}`)
      }
    } catch {
      // 内核判定抛错：结构层已放行，继续放行，不让探测失败变成拒绝
    }
  }
  return undefined
}

/**
 * 便捷封装。
 * @param {import('node:http').IncomingMessage} req
 * @param {object} [connection]
 * @returns {{ allowed: boolean, status?: number, reason?: string }}
 */
export function checkAdmission(req, connection) {
  let detail = null
  const status = rejectionFor(req, connection, (d) => { detail = d })
  if (status === undefined) return { allowed: true }
  return {
    allowed: false,
    status,
    reason: detail ? `${detail.source}: ${detail.reason}` : 'rejected',
  }
}
