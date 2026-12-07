/**
 * 极简 CDP 客户端：只依赖 Node 22 内置的全局 WebSocket，不引第三方包。
 *
 * 之所以自己写而不上 puppeteer：插件必须保持零运行时依赖（peerDependencies 只写 "*"），
 * 而这里只需要 4 个能力——列 target、发命令、求值、收事件。
 */

const DEFAULT_PORT = 9222

const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

async function httpJson(port, path) {
  const res = await fetch(`http://127.0.0.1:${port}${path}`)
  if (!res.ok) throw new Error(`CDP ${path} → HTTP ${res.status}`)
  return res.json()
}

export async function listTargets(port = DEFAULT_PORT) {
  // /json/list 偶尔在刚启动时返回空，重试两次足够
  for (let i = 0; i < 3; i += 1) {
    const list = await httpJson(port, '/json/list')
    if (Array.isArray(list) && list.length) return list
    await new Promise(r => setTimeout(r, 300))
  }
  return []
}

export async function version(port = DEFAULT_PORT) {
  return httpJson(port, '/json/version')
}

export async function waitForPort(port = DEFAULT_PORT, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    try {
      return await version(port)
    } catch {
      if (Date.now() > deadline) throw new Error(`CDP 端口 ${port} 在 ${timeoutMs}ms 内没起来`)
      await new Promise(r => setTimeout(r, 500))
    }
  }
}

/**
 * 连到一个页面 target。找不到时返回 null，让调用方决定报什么错。
 * @param {{port?:number, match?:string|string[]|RegExp}} opts
 *   match 用来挑页面：字符串按"标题或 URL 包含"匹配；
 *   Trae 的页面标题会变成当前任务名（不是固定 `TRAE CN - Agent`），所以允许传数组/
 *   正则，并且永远兜底到第一个 file:// 页面（Electron 应用自己的窗口）。
 */
export async function connectPage({ port = DEFAULT_PORT, match = 'WorkBuddy', retryMs = 8_000 } = {}) {
  const patterns = (Array.isArray(match) ? match : [match]).filter(Boolean)
  const hitOf = list => {
    // 埋点/统计/devtools 页面也挂在同一个调试口上，且 URL 里常常也带着产品名。
    // 连上去不会报错，但求值拿到的是空页面，窗口一关还可能把命令挂到超时。
    const pages = list.filter(t => t.type === 'page' && !/analytics|collector|devtools|\.asar\/electron\//i.test(String(t.url)))
    if (!pages.length) return null
    const hit = pages.find(t => patterns.some(p => (p instanceof RegExp ? p : new RegExp(escapeRe(String(p)), 'i')).test(`${t.title} ${t.url}`)))
    return hit ?? pages.find(t => String(t.url).startsWith('file://')) ?? pages[0]
  }
  let hit = hitOf(await listTargets(port))
  // 应用刚起来时页面 target 可能还没注册，等一会儿再试
  const deadline = Date.now() + retryMs
  while (!hit && Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 500))
    hit = hitOf(await listTargets(port).catch(() => []))
  }
  if (!hit) return null

  const ws = new WebSocket(hit.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    ws.onopen = resolve
    ws.onerror = e => reject(new Error(`CDP WebSocket 连接失败：${e?.message ?? 'unknown'}`))
  })

  let seq = 0
  const pending = new Map()
  const listeners = new Set()

  ws.onmessage = ev => {
    let msg
    try { msg = JSON.parse(ev.data) } catch { return }
    if (msg.id !== undefined) {
      const p = pending.get(msg.id)
      if (!p) return
      pending.delete(msg.id)
      if (msg.error) p.reject(new Error(`${msg.error.message} (${msg.error.code})`))
      else p.resolve(msg.result)
      return
    }
    for (const fn of listeners) fn(msg)
  }

  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq
    pending.set(id, { resolve, reject })
    ws.send(JSON.stringify({ id, method, params }))
    // 单条命令 30s 兜底，避免 WebSocket 假死把整个任务挂住
    setTimeout(() => {
      if (pending.delete(id)) reject(new Error(`CDP 命令超时：${method}`))
    }, 30_000).unref?.()
  })

  /** 在页面里求值，返回 JSON 化的结果 */
  const evaluate = async (expression, { awaitPromise = true } = {}) => {
    const r = await send('Runtime.evaluate', {
      expression,
      awaitPromise,
      returnByValue: true,
      userGesture: true,
    })
    if (r.exceptionDetails) {
      throw new Error(`页面求值异常：${r.exceptionDetails.text} ${r.exceptionDetails.exception?.description ?? ''}`)
    }
    return r.result?.value
  }

  return {
    target: hit,
    send,
    evaluate,
    on: fn => { listeners.add(fn); return () => listeners.delete(fn) },
    close: () => { try { ws.close() } catch { /* ignore */ } },
  }
}

/** 轮询直到条件成立，返回 true；超时返回 false */
export async function until(fn, { timeoutMs = 60_000, intervalMs = 500 } = {}) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    if (await fn()) return true
    if (Date.now() > deadline) return false
    await new Promise(r => setTimeout(r, intervalMs))
  }
}
