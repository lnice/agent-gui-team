/**
 * GUI 登录状态：给 ds-bot 的「Agent GUI」列表用。
 *
 * ds-bot 那一行原本显示的是命令行（`C:\...\agent-gui.cmd`），对用户毫无意义。
 * 它自己的列表只认 CLI 的 signedIn，不认识我们这种"套壳"Agent，所以：
 *   1. 这里定时问各份 GUI（CDP 读账号区）→ 写一份 gui-status.json；
 *   2. 同时开一个只监听 127.0.0.1 的小 HTTP 口，界面补丁从这儿取；
 *   3. 界面里那一行改成「昵称 · 套餐」，取不到就显示"状态未知"，不再露路径。
 */
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { GUI_TARGETS } from './targets.js'

/** 固定端口：界面补丁里写死了这个地址，换端口要一起改 */
export const STATUS_PORT = 45231

export const statusPathOf = root => path.join(root, 'gui-status.json')

const timed = (promise, ms) => Promise.race([
  promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error(`超时 ${ms}ms`)), ms)),
])

/**
 * 问一圈各份 GUI，返回 { updatedAt, targets: { <guiId>: { gui, ok, signedIn, account, plan, error? } } }
 * 单份读不到只影响它自己。
 */
export async function collectStatus(chats, { timeoutMs = 6000 } = {}) {
  const targets = {}
  await Promise.all(Object.entries(chats ?? {}).map(async ([id, chat]) => {
    const gui = GUI_TARGETS[id]?.name ?? id
    if (typeof chat?.loginStatus !== 'function') {
      targets[id] = { gui, ok: false, signedIn: false, account: '', plan: '', error: '驱动不支持读登录状态' }
      return
    }
    // 只有读得到余额的 GUI 才在界面上给「额度」按钮，别让别的项点了没反应
    const hasQuota = typeof chat?.quota === 'function'
    try {
      const res = await timed(chat.loginStatus(), timeoutMs)
      targets[id] = { gui, ok: !!res?.ok, signedIn: !!res?.signedIn, account: res?.account ?? '', plan: res?.plan ?? '', ...(hasQuota ? { quota: true } : {}) }
    } catch (error) {
      targets[id] = { gui, ok: false, signedIn: false, account: '', plan: '', ...(hasQuota ? { quota: true } : {}), error: String(error?.message ?? error) }
    }
  }))
  return { updatedAt: new Date().toISOString(), targets }
}

export function writeStatus(root, status) {
  try {
    fs.mkdirSync(root, { recursive: true })
    fs.writeFileSync(statusPathOf(root), `${JSON.stringify(status, null, 2)}\n`, 'utf8')
    return true
  } catch {
    return false
  }
}

export function readStatus(root) {
  try {
    return JSON.parse(fs.readFileSync(statusPathOf(root), 'utf8'))
  } catch {
    return null
  }
}

/**
 * 开状态口 + 定时刷新。
 * @returns {{ refresh: Function, latest: Function, close: Function, port: number }}
 */
export function startStatusServer({ chats, root, intervalMs = 60_000, log = () => {} }) {
  let latest = readStatus(root) ?? { updatedAt: '', targets: {} }
  let running = null

  // 额度是"点开账户菜单读一行"，一次只准一个在跑，读过的缓存一分钟
  const quotaCache = new Map()
  let quotaChain = Promise.resolve()
  const quotaOf = (id) => {
    const hit = quotaCache.get(id)
    if (hit && Date.now() - hit.at < 60_000) return Promise.resolve(hit.value)
    const chat = chats?.[id]
    if (typeof chat?.quota !== 'function') return Promise.resolve(null)
    const job = quotaChain.then(async () => {
      const again = quotaCache.get(id)
      if (again && Date.now() - again.at < 60_000) return again.value
      const value = await chat.quota()
      quotaCache.set(id, { at: Date.now(), value })
      return value
    }).catch((error) => {
      log(`读额度失败（${id}）：${error?.message ?? error}`)
      return null
    })
    quotaChain = job.catch(() => {})
    return job
  }

  const refresh = () => {
    if (running) return running
    running = collectStatus(chats)
      .then((snapshot) => {
        latest = snapshot
        writeStatus(root, snapshot)
        return snapshot
      })
      .catch((error) => {
        log(`读登录状态失败：${error?.message ?? error}`)
        return latest
      })
      .finally(() => { running = null })
    return running
  }

  const server = http.createServer((req, res) => {
    // 界面是本地页面，跨源只读这一个接口：放开 CORS，别放 cookie
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Cache-Control', 'no-store')

    // /icon/<id>.png：各份 GUI 自己的图标（bin/build-icons.ps1 从各自安装目录抠出来的）
    const icon = /^\/icon\/([a-z0-9-]+)\.png$/.exec(req.url ?? '')
    if (icon) {
      const file = path.join(root, 'icons', `${icon[1]}.png`)
      try {
        const buf = fs.readFileSync(file)
        res.setHeader('Content-Type', 'image/png')
        res.setHeader('Cache-Control', 'public, max-age=86400')
        res.end(buf)
      } catch {
        res.statusCode = 404
        res.end('{"error":"no icon"}')
      }
      return
    }

    if (!(req.url ?? '').startsWith('/status')) {
      // /quota?id=<guiId>：这个 GUI 的套餐与积分余额（点一下它的账户菜单再收起来）
      const quota = /^\/quota\?(?:.*&)?id=([a-z0-9-]+)/.exec(req.url ?? '')
      if (quota) {
        const id = quota[1]
        void quotaOf(id).then((value) => {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          if (!value) {
            res.statusCode = 404
            res.end(JSON.stringify({ ok: false, id }))
            return
          }
          res.end(JSON.stringify({ ok: true, id, gui: GUI_TARGETS[id]?.name ?? id, credits: value.credits, text: value.text, plan: value.plan ?? '', at: Date.now() }))
        })
        return
      }
      res.statusCode = 404
      res.end('{"error":"not found"}')
      return
    }
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.end(JSON.stringify(latest))
  })
  server.on('error', (error) => log(`登录状态口 ${STATUS_PORT} 起不来（${error?.message ?? error}），界面会显示"状态未知"`))
  server.listen(STATUS_PORT, '127.0.0.1', () => log(`登录状态口就绪：http://127.0.0.1:${STATUS_PORT}/status`))

  void refresh()
  const timer = setInterval(() => { void refresh() }, intervalMs)
  timer.unref?.()

  return {
    port: STATUS_PORT,
    refresh,
    latest: () => latest,
    close() {
      clearInterval(timer)
      server.close()
    },
  }
}
