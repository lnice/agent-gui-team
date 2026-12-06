/**
 * 从 DS Bot 的 state.json 里读每个 Bot 当前的「工作文件夹」。
 *
 * 为什么要绕这一圈：DS Bot 在建会话那一刻就把目录写进会话头（`A Session keeps its
 * folder`），之后在 Bot 详情里换工作文件夹，老会话不会跟着搬，ACP 收到的 cwd 一直是
 * 旧值。桥这边没有别的通道能知道新目录，只能回到它的状态文件里查。
 *
 * 读不到（文件不在、格式变了、没有这个 Bot）就返回 undefined，调用方继续用 ACP 给的 cwd。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** DS Bot 的团队状态文件；AGENT_GUI_BOT_STATE 可指向别处（多首页面/测试用） */
export function stateFile() {
  const custom = process.env.AGENT_GUI_BOT_STATE
  if (custom) return custom
  return path.join(os.homedir(), '.dsh', 'bot', 'state.json')
}

export function createBotFolders(file = stateFile()) {
  let cache
  let stamp = -1

  /** Bot 名 → 工作文件夹（没设过的是 undefined）。每次按 mtime 判断要不要重读 */
  function folders() {
    let stat
    try {
      stat = fs.statSync(file)
    } catch {
      return {}
    }
    const key = stat.mtimeMs
    if (cache !== undefined && key === stamp) return cache
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
      const bots = raw?.bots
      const out = {}
      if (bots && typeof bots === 'object') {
        for (const bot of Object.values(bots)) {
          const name = typeof bot?.name === 'string' ? bot.name.trim() : ''
          const dir = typeof bot?.workDir === 'string' ? bot.workDir.trim() : ''
          if (name && dir) out[name] = dir
        }
      }
      cache = out
      stamp = key
      return cache
    } catch {
      return cache ?? {}
    }
  }

  /** 这个 Bot 现在的工作文件夹；不认识的返回 undefined */
  function folderOf(botName) {
    if (!botName) return undefined
    return folders()[botName]
  }

  return { folderOf, folders, file }
}
