import fs from 'node:fs'
import path from 'node:path'

/**
 * 假 GUI：不驱任何界面，直接在 output/ 落文件。
 * 存在的意义是把「四跳流水线 + 通道租约 + 重试预算」在没有 WorkBuddy 的环境里跑通。
 */
export function createMockGui(options = {}) {
  const cfg = {
    failOnAttempts: [], // 第几次执行直接失败（模拟 GUI 超时/卡授权）
    rejectOnAttempts: [], // 第几次审查判不通过
    minutes: 0.2,
    ...options,
  }
  const stat = { execCalls: 0, reviewCalls: 0 }

  return {
    id: 'mock',
    stat,

    async exec({ outputDir, brief, format, attempt, bot, log }) {
      stat.execCalls += 1
      log?.(`  [mock/${bot.name}] 第 ${attempt} 次执行，格式 ${format}`)
      if (cfg.failOnAttempts.includes(attempt)) {
        return { ok: false, error: 'GUI_TIMEOUT', minutes: cfg.minutes }
      }
      const file = `deliverable.${format}.md`
      fs.writeFileSync(path.join(outputDir, file), [
        `<!-- mock 产物：真实场景由 ${bot.gui} 写入 -->`,
        `# 交付物（${format}）`,
        '',
        '## 正文',
        brief.split('\n')[0],
        '',
        '## 数据',
        '- 待填充',
        '',
        '## 结论',
        '- 已完成',
        '',
      ].join('\n'))
      return { ok: true, files: [file], minutes: cfg.minutes }
    },

    async review({ outputDir, attempt, bot, log }) {
      stat.reviewCalls += 1
      log?.(`  [mock/${bot.name}] 第 ${attempt} 次审查`)
      const files = fs.existsSync(outputDir) ? fs.readdirSync(outputDir).filter(f => !f.startsWith('.')) : []
      if (!files.length) {
        return { pass: false, items: [{ check: '有产物', pass: false }], fixHint: 'output/ 是空的' }
      }
      if (cfg.rejectOnAttempts.includes(attempt)) {
        return {
          pass: false,
          items: [{ check: '必填章节齐全', pass: false, detail: '缺「风险提示」' }],
          fixHint: '补第 7 页风险提示，其余保持',
        }
      }
      return { pass: true, items: [{ check: '必填章节齐全', pass: true }, { check: '有结论', pass: true }] }
    },
  }
}
