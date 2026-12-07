/**
 * Host 侧入口（Route B：寄生在原生 agent-team）。
 *
 * 分工：
 *   - 原生 agent-team 管「谁做什么」：subagent、共享任务板、依赖、看板 UI、成员记忆。
 *   - 本插件只管「谁真的动手」：给 GUI 通道、投递、等完成、验产物。
 *
 * 所以这里只有三个工具，没有 Bot / 群 / 任务状态机：
 *   gui_channels  看有几条 GUI 通道、谁在忙、能做什么格式
 *   gui_run       让 GUI 在指定目录干活，回文件清单
 *   gui_review    让 GUI 审指定目录，回结构化结论
 *
 * 四个硬约束：
 *   1. 不 import 任何 @deepseek-ai/*：外部插件装在 profile 里，peer 包解析不到。
 *      ctx.tools.register 收纯对象即可（对照本机已装的 dsh-purge-community）。
 *   2. 产物一律绝对路径落盘，不用「会话工作区」——实测 GUI 能直接写任意绝对路径。
 *   3. 运行时数据在 $DSH_HOME/agent-team，不碰 ds-bot 的 state.json。
 *   4. 通道串行排队，不假装并行；单 GUI 实例时并发只能是 1（V-1）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { openStore } from './core/store.js'
import { resolveRoot, STATE_DIR } from './core/paths.js'
import { createPool } from './core/channel-pool.js'
import { createDrivers } from './drivers/index.js'

const textOut = () => ({
  schema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string' } } },
  render: (_args, value) => [{ type: 'text', text: String(value?.text ?? '') }],
})

const stamp = () => {
  const d = new Date()
  const p = n => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

function requireAbsDir(dir, field = 'dir') {
  if (!dir || !path.isAbsolute(dir)) {
    throw new Error(`${field} 必须是绝对路径（收到：${dir ?? '空'}）。GUI 的当前工作目录不可控，相对路径会落到你猜不到的地方`)
  }
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

/** 把配置里的通道灌进 store；已存在的能力声明按配置补齐，运行状态不动 */
export function syncChannels(store, cfg = {}) {
  for (const ch of cfg.channels ?? []) store.syncChannel(ch)
}

/**
 * 读一个配置字段的当前值。
 * volatile 字段传进来的是 Volatile 引用（有 .get()），普通字段就是值本身。
 * 空字符串按"没设"处理，好让通道级配置或默认值兜底。
 */
export function live(v, fallback = '') {
  let value = v
  if (value && typeof value.get === 'function') value = value.get()
  if (value === undefined || value === null || value === '') return fallback
  return value
}

/** 当前配置里的 Bot 名单（volatile 数组，现读现用）；字段里的引用也一并摊平 */
export function readBots(cfg) {
  const raw = live(cfg?.bots, [])
  if (!Array.isArray(raw)) return []
  return raw.map((b, i) => ({
    id: String(live(b?.id, `bot-${i + 1}`)),
    name: String(live(b?.name, `Bot ${i + 1}`)),
    identity: String(live(b?.identity)),
    prompt: String(live(b?.prompt)),
    reviewIdentity: String(live(b?.reviewIdentity)),
    reviewPrompt: String(live(b?.reviewPrompt)),
    formats: Array.isArray(live(b?.formats, [])) ? [...live(b?.formats, [])] : [],
    channelId: String(live(b?.channelId)),
  }))
}

/**
 * 算出这次派活用哪套人设。
 * 优先级：调用参数里的 identity > Bot 自己的 > 全局默认 > 通道的 > 通道名。
 */
export function personaFor(cfg, { bot, identity, scope = 'exec' } = {}) {
  const bots = readBots(cfg)
  // 没点名就用聊天界面里选中的那个 Bot
  const ref = bot || live(cfg?.activeBot) || ''
  const picked = ref ? bots.find(b => b.id === ref || b.name === ref) : null
  if (ref && !picked) {
    const names = bots.map(b => `${b.name}(${b.id})`).join(' / ')
    const err = new Error(`没有这个 Bot：${ref}。可选：${names || '（还没配 Bot，先去设置里加一个）'}`)
    err.code = 'NO_BOT'
    throw err
  }
  const idKey = scope === 'review' ? 'reviewIdentity' : 'identity'
  const promptKey = scope === 'review' ? 'reviewPrompt' : 'prompt'
  return {
    bot: picked,
    identity: identity || (picked?.[idKey] ?? '') || live(cfg?.[idKey]) || '',
    prompt: (picked?.[promptKey] ?? '') || live(cfg?.[promptKey]) || '',
  }
}

export function apply(ctx, config = {}) {
  const cfg = {
    workspace: '',
    // 单任务预期时长：派活时拿它跟任务估时比（capability 的 tooSlow），
    // 也是通道的默认上限。GUI 类任务动辄二三十分钟，10 分钟会让长任务
    // 直接被排除在这个通道之外，看起来就像"被改派给别人"。
    maxTaskMinutes: 30,
    queueMinutes: 30,
    ...config,
  }
  const root = resolveRoot(live(cfg.workspace) ? { AGENT_TEAM_WORKSPACE: live(cfg.workspace) } : process.env)
  const store = openStore(root)
  syncChannels(store, cfg.team ?? {})

  // 驱动按通道上的 gui 名懒建：没装 WorkBuddy 的机器不该在启动时就炸
  const guiNames = [...new Set(Object.values(store.state.channels).map(c => c.gui))]
  let pool = null
  const getPool = () => {
    if (!pool) {
      pool = createPool({
        store,
        drivers: createDrivers(guiNames, { maxTaskMinutes: live(cfg.maxTaskMinutes, 10) }),
        maxTaskMinutes: live(cfg.maxTaskMinutes, 10),
        log: m => ctx.logger?.info?.(`[agent-gui-team] ${m}`),
      })
    }
    return pool
  }

  ctx.tools.register({
    name: 'gui_channels',
    description: '列出可用的 Agent GUI 通道：哪条空闲、正在跑什么、能产出哪些格式。派活前先看一眼，别把单派给正在忙的通道。',
    parameters: { type: 'object', additionalProperties: false, properties: {} },
    output: textOut(),
    async execute() {
      const chs = Object.values(store.state.channels)
      const bots = readBots(cfg)
      const active = live(cfg.activeBot)
      const head = `通道根：${root}\n\nBot 名单：${bots.length ? '' : '（还没配，先用默认人设）'}`
      const botLines = bots.map(b => {
        const mark = active && (b.id === active || b.name === active) ? '▸ ' : '  '
        return `${mark}· ${b.name}（${b.id}）— ${b.identity || '（未设身份）'}｜手：${b.channelId || '任意通道'}${b.formats.length ? `｜${b.formats.join('/')}` : ''}`
      })
      if (!chs.length) return { text: `${head}\n${botLines.join('\n')}\n\n没有配置任何通道。在 ${root}/state.json 或插件配置的 team.channels 里加一条。` }
      const lines = chs.map(c => [
        `${c.channelId}　${c.gui}　${c.status === 'idle' ? '空闲' : `忙（${c.taskId ?? '?'}）`}`,
        `  默认身份：${live(cfg.identity) || c.identity || '（未设）'}｜前置提示词 ${(live(cfg.prompt) || c.prompt || '').length || 0} 字`,
        `  审查：${live(cfg.reviewIdentity) || c.reviewIdentity || '（未设）'}｜${(live(cfg.reviewPrompt) || c.reviewPrompt || '').length || 0} 字`,
        `  格式：${c.formats?.length ? c.formats.join('/') : '不限'}`,
        `  单任务超时：${c.maxTaskMinutes ?? live(cfg.maxTaskMinutes, 10)} 分钟`,
      ].join('\n'))
      return { text: [head, ...botLines, '', ...lines].join('\n') }
    },
  })

  ctx.tools.register({
    name: 'gui_run',
    description: '让 Agent GUI 在指定目录里干一件活：投递指令、等它做完、校验产物真的落盘。返回文件名清单。通道忙会自动排队。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['brief', 'dir'],
      properties: {
        brief: { type: 'string', description: '要 GUI 做什么，写清交付物内容与验收口径' },
        dir: { type: 'string', description: '产物目录，必须是绝对路径；GUI 会把文件写进这里' },
        format: { type: 'string', description: '产物格式，如 md / pptx / xlsx，默认 md' },
        bot: { type: 'string', description: '可选，点名用哪个 Bot（写 id 或名字）。Bot 自带身份和前置提示词；不填用默认人设' },
        identity: { type: 'string', description: '可选，临时覆盖这次的角色名，优先级最高' },
        channelId: { type: 'string', description: '可选，指定走哪条通道；不填则挑空闲且支持该格式的' },
        timeoutMinutes: { type: 'integer', description: '可选，覆盖通道默认超时' },
      },
    },
    output: textOut(),
    async execute(args) {
      const dir = requireAbsDir(args.dir)
      const format = String(args.format ?? 'md').replace(/^\./, '')
      const taskId = `G-${stamp()}`
      // Bot 不存在要立刻报错，别等排完队才发现人设是空的
      const p = personaFor(cfg, { bot: args.bot, identity: args.identity, scope: 'exec' })
      // Bot 可以绑定某条通道（= 指定用哪个 GUI）；调用参数优先
      const channelId = args.channelId || p.bot?.channelId || undefined

      const r = await getPool().withChannel(
        { channelId, format, queueMinutes: live(cfg.queueMinutes, 30) },
        (ch, driver) => driver.exec({
          bot: {
            identity: p.identity || ch.identity || ch.label,
            prompt: p.prompt || ch.prompt || '',
          },
          taskId,
          outputDir: dir,
          brief: args.brief,
          format,
          log: m => ctx.logger?.info?.(`[agent-gui-team] ${m}`),
        }).then(res => ({ ...res, channelId: ch.channelId, timeoutMinutes: args.timeoutMinutes })),
      )

      if (r.ok) {
        return {
          text: [
            `完成（${r.channelId}，${(r.minutes * 60).toFixed(0)}s）`,
            `产物：${(r.files ?? []).join(', ')}`,
            `目录：${dir}`,
          ].join('\n'),
        }
      }
      return {
        text: [
          `失败：${r.error}${r.detail ? ` — ${r.detail}` : ''}`,
          `通道：${r.channelId}`,
          r.reply ? `GUI 最后说：${String(r.reply).slice(0, 400)}` : '',
          `目录：${dir}`,
        ].filter(Boolean).join('\n'),
      }
    },
  })

  ctx.tools.register({
    name: 'gui_review',
    description: '让 Agent GUI 审一个产物目录并给结构化结论（pass / fixHint），结论同时落一份 md。审完不要改文件。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['dir'],
      properties: {
        dir: { type: 'string', description: '待审目录，绝对路径' },
        format: { type: 'string', description: '审查对象格式，默认 md' },
        title: { type: 'string', description: '任务标题，帮审查员对焦' },
        criteria: { type: 'string', description: '可选，额外的验收标准' },
        reviewDir: { type: 'string', description: '可选，审查结论落哪；默认 <dir>/.review' },
        channelId: { type: 'string', description: '可选，指定通道' },
        bot: { type: 'string', description: '可选，点名用哪个 Bot 的审查人设（id 或名字）' },
        identity: { type: 'string', description: '可选，本次审查员的角色名，优先级最高' },
      },
    },
    output: textOut(),
    async execute(args) {
      const dir = requireAbsDir(args.dir)
      const reviewDir = args.reviewDir ? requireAbsDir(args.reviewDir, 'reviewDir') : requireAbsDir(path.join(dir, '.review'), 'reviewDir')
      const format = String(args.format ?? 'md').replace(/^\./, '')
      const taskId = `R-${stamp()}`
      const title = [args.title, args.criteria].filter(Boolean).join('　验收补充：')
      const p = personaFor(cfg, { bot: args.bot, identity: args.identity, scope: 'review' })
      const channelId = args.channelId || p.bot?.channelId || undefined

      const r = await getPool().withChannel(
        { channelId, format, queueMinutes: live(cfg.queueMinutes, 30) },
        (ch, driver) => driver.review({
          bot: {
            identity: p.identity || ch.reviewIdentity || '审查员',
            prompt: p.prompt || ch.reviewPrompt || '',
          },
          taskId, outputDir: dir, reviewDir, format, title,
          log: m => ctx.logger?.info?.(`[agent-gui-team] ${m}`),
        }).then(res => ({ ...res, channelId: ch.channelId })),
      )

      if (r.error) return { text: `审查没跑完：${r.error}。${r.items?.[0]?.detail ?? ''}` }
      return {
        text: [
          r.pass ? '通过' : '不通过',
          r.pass ? '' : `修改要求：${r.fixHint ?? '未说明'}`,
          `结论文件：${path.join(reviewDir, `${taskId}.review.md`)}`,
        ].filter(Boolean).join('\n'),
      }
    },
  })

  ctx.effect(() => () => {
    for (const d of Object.values(pool?.drivers ?? {})) d.close?.()
    pool = null
  }, 'agent-gui-team: release GUI channels')
}

export { STATE_DIR }
