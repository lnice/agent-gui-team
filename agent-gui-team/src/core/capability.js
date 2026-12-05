// 能力筛选。粒度固定为「格式」（CAP-01），不引入动作词表。
const COST = { low: 0, mid: 1, high: 2 }

const has = (list, x) => Array.isArray(list) && list.includes(x)

// demoted：被实测连续失败而自动降级的能力项，不再参与筛选
const demotedSet = bot => new Set(bot.stats?.demoted ?? [])

export function missingFor(bot, need, ctx = {}) {
  const cap = bot.cap ?? {}
  const dem = demotedSet(bot)
  const miss = []

  if (need.kind && bot.kind !== need.kind) miss.push(`kind:${need.kind}`)
  if (!ctx.freeChannels || !ctx.freeChannels.has(bot.channelId)) miss.push('channel:busy')
  if (need.read && !cap.canReadFiles) miss.push('canReadFiles')
  if (need.write && !cap.canWriteFiles) miss.push('canWriteFiles')
  if (need.web && !cap.canBrowseWeb) miss.push('canBrowseWeb')

  for (const f of need.formatsOut ?? []) {
    if (!has(cap.formatsOut, f) || dem.has(f)) miss.push(`out:${f}`)
  }
  for (const f of need.formatsIn ?? []) {
    if (!has(cap.formatsIn, f) || dem.has(f)) miss.push(`in:${f}`)
  }
  for (const f of need.render ?? []) {
    if (!has(cap.canRender, f) || dem.has(f)) miss.push(`render:${f}`)
  }
  if (need.estMinutes && (cap.maxTaskMinutes ?? 10) < need.estMinutes) miss.push('tooSlow')

  return miss
}

/**
 * 三步：硬过滤 → 排序 → 兜底。
 * 兜底返回 { ok:false }，调用方必须上报「无人能做」，不允许硬派。
 */
export function selectBot(bots, need, ctx = {}) {
  const pool = bots.filter(b => b.kind === need.kind)
  if (!pool.length) {
    return { ok: false, reason: 'NO_CAPABLE_BOT', missing: [`团队里没有 kind=${need.kind} 的 Bot`], candidates: [] }
  }

  const scored = pool.map(bot => ({ bot, miss: missingFor(bot, need, ctx) }))
  const eligible = scored.filter(s => s.miss.length === 0).map(s => s.bot)

  if (eligible.length) {
    const load = id => ctx.loadOf?.(id) ?? 0
    eligible.sort((a, b) => {
      const r = (b.stats?.successRate ?? 0) - (a.stats?.successRate ?? 0)
      if (r) return r
      const c = COST[a.cap?.costLevel ?? 'mid'] - COST[b.cap?.costLevel ?? 'mid']
      if (c) return c
      return load(a.botId) - load(b.botId)
    })
    return { ok: true, bot: eligible[0], candidates: eligible }
  }

  // 挑「差得最少」的那个，把差距原样报出去，方便用户补人或补能力
  scored.sort((a, b) => a.miss.length - b.miss.length)
  return {
    ok: false,
    reason: 'NO_CAPABLE_BOT',
    missing: scored[0].miss,
    closest: scored[0].bot.botId,
    candidates: [],
  }
}
