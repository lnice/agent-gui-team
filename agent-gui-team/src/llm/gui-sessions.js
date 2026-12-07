/**
 * Bot 会话 ↔ GUI 会话的映射。
 *
 * 每个 Bot 在 ds-bot 里是一条长会话（sessionId 稳定），给它绑一张 WorkBuddy 的
 * 会话卡片标题，就能做到"各管各的上下文"：下次说话先切回自己那张卡。
 *
 * 存成 JSON，坏了就当空表重来，不让它挡住对话。
 */
import fs from 'node:fs'
import path from 'node:path'

export const fileOf = root => path.join(root, 'gui-sessions.json')

export function readMap(root) {
  try {
    const raw = JSON.parse(fs.readFileSync(fileOf(root), 'utf8'))
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
    const out = {}
    for (const [k, v] of Object.entries(raw)) {
      if (typeof k === 'string' && k && v && typeof v === 'object' && typeof v.label === 'string') {
        // cwd / bot 一起存：ds-bot 恢复会话时不一定再带一次，丢了就只能猜
        out[k] = {
          label: v.label,
          cwd: typeof v.cwd === 'string' && v.cwd ? v.cwd : '',
          bot: typeof v.bot === 'string' && v.bot ? v.bot : '',
          at: Number(v.at) || 0,
        }
      }
    }
    return out
  } catch {
    return {}
  }
}

export function writeMap(root, map) {
  fs.mkdirSync(root, { recursive: true })
  const tmp = `${fileOf(root)}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(map, null, 2))
  fs.renameSync(tmp, fileOf(root))
}

export function createSessionMap(root) {
  let cache = null
  const load = () => (cache ??= readMap(root))
  return {
    get: sessionId => (sessionId ? load()[sessionId] : undefined),
    /** 同一个 Bot 换过 ACP 会话后，回来找它上次用的那张卡（取最近一次）
     *  给了 cwd 就只认同一目录的卡：卡片的目录固定在 GUI 会话里，
     *  接错卡会让文件操作落回旧目录。 */
    findByBot(bot, cwd) {
      if (!bot) return ''
      const norm = s => String(s ?? '').trim().replace(/[\\/]+$/, '').toLowerCase()
      const want = norm(cwd)
      let best = ''
      let at = -1
      for (const v of Object.values(load())) {
        if (!v || v.bot !== bot || !v.label) continue
        if (want && norm(v.cwd) !== want) continue
        if (v.at >= at) { best = v.label; at = v.at }
      }
      return best
    },
    set(sessionId, label, cwd, bot) {
      if (!sessionId || !label) return
      const map = load()
      const before = map[sessionId]
      // cwd / bot 传空时保留上一次记下的，别被一次"没带参数的恢复"抹掉
      const keepCwd = typeof cwd === 'string' && cwd ? cwd : (before?.cwd ?? '')
      const keepBot = typeof bot === 'string' && bot ? bot : (before?.bot ?? '')
      map[sessionId] = { label, cwd: keepCwd, bot: keepBot, at: Date.now() }
      writeMap(root, map)
      cache = map
    },
    drop(sessionId) {
      const map = load()
      delete map[sessionId]
      writeMap(root, map)
      cache = map
    },
    reload() { cache = null; return load() },
  }
}

/** 从请求里挑出本轮用户说的话（content 可能是字符串，也可能是块数组） */
export function userTextOf(messages) {
  const list = Array.isArray(messages) ? messages : []
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const m = list[i]
    if (m?.role !== 'user') continue
    const c = m.content
    if (typeof c === 'string') return c.trim()
    if (Array.isArray(c)) {
      return c.filter(b => b && (b.type === 'text' || typeof b.text === 'string')).map(b => b.text ?? '').join('\n').trim()
    }
  }
  return ''
}

/** 系统提示（Bot 的身份/instructions）——GUI 那边要靠它扮演角色 */
export function systemTextOf(options) {
  const direct = options?.system ?? options?.instructions
  if (typeof direct === 'string' && direct.trim()) return direct.trim()
  const list = Array.isArray(options?.messages) ? options.messages : []
  const parts = list.filter(m => m && m.role === 'system' && typeof m.content === 'string').map(m => m.content.trim())
  return parts.join('\n\n').trim()
}

const MAX_SYSTEM = 4000

/** 拼给 GUI 的话：身份在前，本轮在后，避免它把背景当成新任务 */
export function buildChatPrompt({ system, user, botName }) {
  const lines = []
  if (botName) lines.push(`【你是「${botName}」】`)
  if (system) {
    const s = system.length > MAX_SYSTEM ? `${system.slice(0, MAX_SYSTEM)}\n（以上为背景摘要，已截断）` : system
    lines.push('【常驻要求】', s)
  }
  lines.push('【本轮】', user || '（空消息，请只说一句"收到"）')
  lines.push('', '只说结论和下一步，不要复述我的要求。')
  return lines.join('\n')
}
