import fs from 'node:fs'
import { layout, resolveRoot } from './paths.js'

export const KINDS = ['main', 'worker', 'reviewer', 'memory']
export const COST_LEVELS = ['low', 'mid', 'high']

const emptyState = () => ({
  version: 1,
  mainBotId: null,
  bots: {},
  channels: {},
  groups: {},
  tasks: {},
  seq: 0,
})

export function openStore(root = resolveRoot()) {
  const L = layout(root)
  fs.mkdirSync(L.tasksDir, { recursive: true })
  fs.mkdirSync(L.sharedDir, { recursive: true })

  let state = emptyState()
  if (fs.existsSync(L.statePath)) state = JSON.parse(fs.readFileSync(L.statePath, 'utf8'))

  const store = {
    L,
    get state() { return state },
    save() {
      const tmp = L.statePath + '.tmp'
      fs.writeFileSync(tmp, JSON.stringify(state, null, 2))
      fs.renameSync(tmp, L.statePath)
    },

    addChannel({ channelId, gui, label, formats = [], maxTaskMinutes, identity, prompt, reviewIdentity, reviewPrompt }) {
      if (!channelId || !gui) throw new Error('channelId 与 gui 必填')
      if (state.channels[channelId]) throw new Error(`通道已存在：${channelId}`)
      state.channels[channelId] = {
        channelId, gui, label: label ?? channelId,
        // formats 空数组 = 什么格式都接；写死列表则只接这些（能力筛选的唯一凭据）
        formats: [...formats],
        maxTaskMinutes: maxTaskMinutes ?? null,
        // 身份 = 一句话角色名；prompt = 前置提示词，每次投递原样带上
        identity: identity ?? '',
        prompt: prompt ?? '',
        reviewIdentity: reviewIdentity ?? '',
        reviewPrompt: reviewPrompt ?? '',
        status: 'idle',
        taskId: null,
      }
      store.save()
      return state.channels[channelId]
    },

    /** 按配置补齐已有通道的能力声明，不动运行状态 */
    syncChannel(cfg) {
      const { channelId, gui, label, formats, maxTaskMinutes } = cfg
      const ch = state.channels[channelId]
      if (!ch) return store.addChannel(cfg)
      if (gui && ch.gui !== gui) ch.gui = gui
      if (label) ch.label = label
      if (formats) ch.formats = [...formats]
      if (maxTaskMinutes !== undefined && maxTaskMinutes !== null) ch.maxTaskMinutes = maxTaskMinutes
      // 空字符串是合法取值（表示"清空这条提示词"），所以只跳过 undefined
      for (const k of ['identity', 'prompt', 'reviewIdentity', 'reviewPrompt']) {
        if (cfg[k] !== undefined) ch[k] = cfg[k] ?? ''
      }
      store.save()
      return ch
    },

    addBot(bot) {
      const { botId, name, kind, gui, channelId, identity, promptId } = bot
      if (!botId || !name) throw new Error('botId 与 name 必填')
      if (!KINDS.includes(kind)) throw new Error(`kind 必须是 ${KINDS.join('/')}`)
      if (state.bots[botId]) throw new Error(`Bot 已存在：${botId}`)

      // D-18：主 Bot 不绑 GUI、不接任务，只做调度
      if (kind === 'main') {
        if (gui || channelId) throw new Error('主 Bot 不允许绑定 GUI 或通道（D-18）')
        if (state.mainBotId) throw new Error(`主 Bot 已存在：${state.mainBotId}`)
        state.mainBotId = botId
      } else {
        if (!channelId) throw new Error(`${kind} 必须绑定一个通道`)
        if (!state.channels[channelId]) throw new Error(`通道不存在：${channelId}`)
        if (!gui) throw new Error(`${kind} 必须声明 gui`)
      }

      const cap = bot.cap ?? {}
      state.bots[botId] = {
        botId, name, kind,
        gui: kind === 'main' ? null : gui,
        channelId: kind === 'main' ? null : channelId,
        identity: identity ?? '',
        promptId: promptId ?? null,
        cap: {
          canReadFiles: !!cap.canReadFiles,
          canWriteFiles: !!cap.canWriteFiles,
          formatsIn: cap.formatsIn ?? [],
          formatsOut: cap.formatsOut ?? [],
          canRender: cap.canRender ?? [],
          canBrowseWeb: !!cap.canBrowseWeb,
          needsApproval: !!cap.needsApproval,
          maxTaskMinutes: cap.maxTaskMinutes ?? 10,
          concurrency: 1, // D-16 固定
          costLevel: COST_LEVELS.includes(cap.costLevel) ? cap.costLevel : 'mid',
        },
        stats: { runs: 0, successes: 0, successRate: 0, avgMinutes: 0, lastFailReason: null, demoted: [] },
      }
      store.save()
      return state.bots[botId]
    },

    addGroup({ groupId, name, members = [] }) {
      if (!groupId || !name) throw new Error('groupId 与 name 必填')
      for (const m of members) {
        if (!state.bots[m]) throw new Error(`群成员不存在：${m}`)
        if (state.bots[m].kind === 'main') throw new Error('主 Bot 不进群（它只负责调度）')
      }
      state.groups[groupId] = { groupId, name, members: [...members], createdAt: new Date().toISOString() }
      store.save()
      return state.groups[groupId]
    },

    nextTaskId(date = new Date()) {
      state.seq += 1
      // 用本地日期：toISOString 是 UTC，凌晨派的单会落到前一天，翻日志会莫名对不上
      const p = n => String(n).padStart(2, '0')
      const ymd = `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}`
      return `T-${ymd}-${String(state.seq).padStart(4, '0')}`
    },

    botsOf(kind) {
      return Object.values(state.bots).filter(b => !kind || b.kind === kind)
    },

    recordRun(botId, { ok, minutes, reason }) {
      const b = state.bots[botId]
      if (!b) return
      const s = b.stats
      s.runs += 1
      if (ok) s.successes += 1
      else s.lastFailReason = reason ?? 'UNKNOWN'
      s.successRate = s.runs ? s.successes / s.runs : 0
      s.avgMinutes = s.runs ? (s.avgMinutes * (s.runs - 1) + (minutes ?? 0)) / s.runs : (minutes ?? 0)
      store.save()
    },
  }

  return store
}
