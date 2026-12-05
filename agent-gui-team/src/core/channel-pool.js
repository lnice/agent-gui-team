/**
 * 通道池：管「哪个 GUI 实例现在能干活」。
 *
 * Route B 之后这里不再有 Bot、群、任务板——那些归原生 agent-team。
 * 本模块只回答一个问题：给定格式和偏好，哪条通道能用，用完怎么还回去。
 *
 * 三条硬规则（沿用 v1 的教训）：
 *   1. 租约 try/finally 释放，异常也释放，绝不允许任务结束还占着通道。
 *   2. 通道忙就排队等，不硬塞——塞进去会把上一条任务的产物混到这条里（V-6）。
 *   3. 进程重启会把残留的 busy 清成 idle：崩溃留下的租约不能永久堵死通道。
 */
const sleep = ms => new Promise(r => setTimeout(r, ms))

export function candidateChannels(channels, { channelId, format } = {}) {
  const all = Object.values(channels)
  const pool = channelId ? all.filter(c => c.channelId === channelId) : all
  return pool.filter(c => !format || !c.formats?.length || c.formats.includes(format))
}

export function createPool({ store, drivers, maxTaskMinutes = 10, log = () => {} }) {
  const busy = new Set()

  /** 进程启动时清残留租约：上次崩溃留下的 busy 会永久占死通道 */
  const resetLeases = () => {
    let touched = false
    for (const c of Object.values(store.state.channels)) {
      if (c.status !== 'idle' || c.taskId) {
        c.status = 'idle'
        c.taskId = null
        touched = true
      }
    }
    if (touched) store.save()
  }
  resetLeases()

  const lease = ch => { ch.status = 'busy'; ch.taskId = ch.taskId ?? null; store.save() }
  const release = ch => { ch.status = 'idle'; ch.taskId = null; store.save() }

  /**
   * 借一条通道跑 fn。排队上限 queueMinutes，超时给 CHANNEL_BUSY 让人知道是排队而不是坏了。
   */
  async function withChannel({ channelId, format, queueMinutes = 30 }, fn) {
    const cands = candidateChannels(store.state.channels, { channelId, format })
    if (!cands.length) {
      const want = [format, channelId].filter(Boolean).join(' / ')
      throw Object.assign(new Error(`没有可用通道（${want || '任意格式'}）。先确认 WorkBuddy 起来了，且通道声明的 formats 覆盖这个格式`), { code: 'NO_CHANNEL' })
    }

    const deadline = Date.now() + queueMinutes * 60_000
    let i = 0
    for (;;) {
      const ch = cands[i % cands.length]
      i += 1
      const driver = drivers[ch.gui]
      if (!driver) throw Object.assign(new Error(`通道 ${ch.channelId} 的 gui=${ch.gui} 没有驱动`), { code: 'NO_DRIVER' })

      if (!busy.has(ch.channelId) && ch.status === 'idle') {
        busy.add(ch.channelId)
        lease(ch)
        const t0 = Date.now()
        try {
          return await fn(ch, driver)
        } finally {
          busy.delete(ch.channelId)
          release(ch)
          log(`通道 ${ch.channelId} 归还（${((Date.now() - t0) / 1000).toFixed(0)}s）`)
        }
      }

      if (Date.now() > deadline) {
        const holders = cands.map(c => `${c.channelId}:${c.status}`).join(', ')
        throw Object.assign(new Error(`排队 ${queueMinutes} 分钟仍没有空闲通道（${holders}）`), { code: 'CHANNEL_BUSY' })
      }
      await sleep(1000)
    }
  }

  return { withChannel, resetLeases, drivers }
}
