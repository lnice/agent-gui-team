import fs from 'node:fs'
import { selectBot } from './capability.js'
import { readMeta, saveMeta, commit } from './taskboard.js'

// 预算：整任务只有 1 次「再来一遍」，执行失败重派与审查打回共用（D-19 合并版）
export const MAX_RETRIES = 1

// 需要「真的打开看效果」的格式（呈现审查），其余只做内容审查
const VISUAL = new Set(['pptx', 'xlsx', 'pdf', 'html', 'png', 'jpg'])

const readDir = dir => {
  try { return fs.readdirSync(dir).filter(f => !f.startsWith('.')) } catch { return [] }
}

/** 主 Bot 的分析：把一句需求拆成可派的子任务。接真实模型前先用确定性拆解。 */
export async function defaultAnalyze(meta) {
  // 任务正文必须带上：否则执行 Bot 只会看到「输出一份 md」这种空壳要求，内容全靠猜
  const whole = (meta.brief ?? '').trim()
  return (meta.expects ?? []).map((e, i) => {
    const part = (e.brief ?? '').trim()
    return {
      index: i + 1,
      format: e.format,
      brief: !whole ? (part || meta.title) : (!part || part === whole ? whole : `${whole}\n\n交付口径：${part}`),
      render: VISUAL.has(e.format),
    }
  })
}

export async function runTask({ store, taskId, drivers, log = () => {}, analyze = defaultAnalyze }) {
  const L = store.L
  const meta = readMeta(L, taskId)
  if (meta.retries === undefined) meta.retries = 0
  // 只记事件，不改状态——状态由流程显式设置，避免 status 被事件名污染
  const note = (stage, msg, extra) => {
    meta.updatedAt = new Date().toISOString()
    meta.history.push({ t: meta.updatedAt, stage, note: msg, ...extra })
    saveMeta(L, meta)
    log(`${stage} ${msg}`)
    return msg
  }

  const lease = chId => { const c = store.state.channels[chId]; if (c) { c.status = 'busy'; c.taskId = taskId; store.save() } }
  const release = chId => { const c = store.state.channels[chId]; if (c) { c.status = 'idle'; c.taskId = null; store.save() } }
  const freeChannels = () => new Set(
    Object.values(store.state.channels).filter(c => c.status === 'idle').map(c => c.channelId),
  )

  const writeReport = () => {
    const outputs = readDir(L.outputDir(taskId))
    const lines = [
      `# ${meta.title}`, '',
      `- 任务：${meta.taskId}`,
      `- 状态：**${meta.status}**`,
      `- 执行次数：${meta.attempts}（重做 ${meta.retries}/${MAX_RETRIES}）`,
      `- 执行 Bot：${meta.execBotId ?? '—'}`,
      `- 审查 Bot：${meta.reviewerBotId ?? '—'}`,
      `- 产物目录：${L.outputDir(taskId)}`, '',
      '## 产物', outputs.length ? outputs.map(f => `- ${f}`).join('\n') : '- （无）', '',
      '## 审查结论',
      meta.review ? (meta.review.pass ? '通过' : `未通过：${meta.review.fixHint ?? ''}`) : '未执行', '',
    ]
    if (meta.error) lines.push('## 失败原因', '', `- ${meta.error.code}：${meta.error.detail}`, '')
    fs.writeFileSync(L.reportPath(taskId), lines.join('\n'))
    meta.updatedAt = new Date().toISOString()
    saveMeta(L, meta)
    commit(L, taskId, `report: ${meta.status}`)
    log(`report ${meta.status}`)
    return { taskId, status: meta.status, error: meta.error, outputs, review: meta.review, attempts: meta.attempts, retries: meta.retries }
  }

  const fail = (code, detail, stage = 'failed') => {
    meta.error = { code, detail }
    meta.status = stage
    note(stage, `${code}：${detail}`)
    return writeReport()
  }

  try {
    meta.status = 'planning'
    note('planning', `主 Bot 分析：${meta.title}`)
    const subtasks = await analyze(meta)
    meta.subtasks = subtasks.map(s => ({ ...s, status: 'pending' }))
    saveMeta(L, meta)

    for (const sub of meta.subtasks) {
      const need = { kind: 'worker', formatsOut: [sub.format], write: true, estMinutes: 5 }
      let brief = sub.brief
      let passed = false

      for (;;) {
        // —— 第 1 跳：主 Bot 派给执行 Bot ——
        const pick = selectBot(store.botsOf('worker'), need, { freeChannels: freeChannels() })
        if (!pick.ok) {
          sub.status = 'blocked'
          return fail('NO_CAPABLE_BOT', `找不到能做 ${sub.format} 的执行 Bot，缺：${pick.missing.join(', ')}`, 'blocked')
        }

        const execBot = pick.bot
        const prevBotId = meta.execBotId
        meta.execBotId = execBot.botId
        meta.channelId = execBot.channelId
        meta.status = 'running'
        note('dispatch', `主 Bot → ${execBot.name}：${sub.format}`)

        const driver = drivers[execBot.gui]
        if (!driver) return fail('NO_DRIVER', `没有 gui=${execBot.gui} 的驱动`)

        // —— 第 2 跳：驱动 Bot 唤醒 GUI 干活 ——
        meta.attempts += 1
        lease(execBot.channelId)
        let res
        try {
          res = await driver.exec({
            bot: execBot, channel: store.state.channels[execBot.channelId], taskId,
            taskDir: L.taskDir(taskId), outputDir: L.outputDir(taskId),
            brief, format: sub.format, attempt: meta.attempts, log,
          })
        } finally {
          release(execBot.channelId)
        }
        store.recordRun(execBot.botId, { ok: !!res?.ok, minutes: res?.minutes, reason: res?.error })

        if (!res?.ok) {
          note('exec-failed', `GUI 执行失败：${res?.error ?? 'UNKNOWN'}`)
          if (prevBotId && prevBotId === execBot.botId) {
            const b = store.state.bots[execBot.botId]
            if (!b.stats.demoted.includes(sub.format)) { b.stats.demoted.push(sub.format); store.save() }
          }
          if (meta.retries < MAX_RETRIES) { meta.retries += 1; note('retry', '换个 Bot 重派一次'); continue }
          return fail('EXEC_FAILED', `执行失败且重做预算已用完（${res?.error ?? 'UNKNOWN'}）`)
        }

        commit(L, taskId, `exec: ${execBot.botId} ${sub.format} attempt ${meta.attempts}`)
        note('exec-done', `${execBot.name} 完成，产出 ${res.files?.length ?? 0} 个文件`)

        // —— 第 3 跳：交给审查 Bot ——
        const rneed = { kind: 'reviewer', read: true, render: sub.render ? [sub.format] : [], estMinutes: 5 }
        const rpick = selectBot(store.botsOf('reviewer'), rneed, { freeChannels: freeChannels() })
        if (!rpick.ok) {
          return fail('NO_CAPABLE_BOT', `找不到能审 ${sub.format} 的审查 Bot，缺：${rpick.missing.join(', ')}`, 'blocked')
        }

        const revBot = rpick.bot
        meta.reviewerBotId = revBot.botId
        const rdriver = drivers[revBot.gui]
        if (!rdriver) return fail('NO_DRIVER', `没有 gui=${revBot.gui} 的驱动`)

        meta.status = 'reviewing'
        lease(revBot.channelId)
        let verdict
        try {
          verdict = await rdriver.review({
            bot: revBot, taskId, taskDir: L.taskDir(taskId),
            outputDir: L.outputDir(taskId), reviewDir: L.reviewDir(taskId),
            format: sub.format, title: meta.title, attempt: meta.attempts, log,
          })
        } finally {
          release(revBot.channelId)
        }

        meta.review = verdict
        if (verdict?.pass) {
          note('review', `${revBot.name} 审查通过`)
          sub.status = 'done'
          passed = true
          break
        }

        note('review', `${revBot.name} 打回：${verdict?.fixHint ?? ''}`)
        if (meta.retries < MAX_RETRIES) {
          meta.retries += 1
          brief = `${sub.brief}\n\n【审查意见，必须修】\n${verdict?.fixHint ?? ''}`
          note('retry', '预算内重做一次，审查意见已拼进新指令')
          continue
        }
        return fail('REVIEW_REJECTED', `两次未通过审查：${verdict?.fixHint ?? ''}`)
      }

      if (!passed) return fail('UNKNOWN', '子任务未完成且无明确原因')
    }

    meta.status = 'done'
    note('report', '主 Bot 汇总，回给用户')
    return writeReport()
  } catch (err) {
    meta.status = 'failed'
    meta.error = { code: 'INTERNAL', detail: String(err?.message ?? err) }
    saveMeta(L, meta)
    log(`internal error: ${meta.error.detail}`)
    return { taskId, status: 'failed', error: meta.error, outputs: readDir(L.outputDir(taskId)), review: meta.review, attempts: meta.attempts, retries: meta.retries }
  }
}
