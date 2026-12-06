/**
 * 驱动登记表：新增一份 GUI 只要在 targets.js 里加一行，这里不用改。
 */
import { createMockGui } from './mock.js'
import { createWorkBuddyGui, id as workbuddyId } from './workbuddy.js'
import { GUI_TARGETS, resolveTarget } from './targets.js'

/** 按 gui 名建驱动实例；同一个通道复用同一个实例，避免重复建 CDP 连接 */
export function createDrivers(names, options = {}) {
  const out = {}
  for (const name of names) {
    if (name === 'mock') { out[name] = createMockGui(options.mock); continue }
    if (name === workbuddyId || GUI_TARGETS[name]) {
      // 同一套界面，只是调试端口不同：WorkBuddy 9222、WorkBuddy AI 9223
      const t = resolveTarget(name)
      out[name] = createWorkBuddyGui({
        port: options.ports?.[name] ?? t.port,
        match: t.match,
        maxTaskMinutes: options.maxTaskMinutes,
      })
      continue
    }
    throw Object.assign(new Error(`没有 gui=${name} 的驱动（可选：${['mock', ...Object.keys(GUI_TARGETS)].join(', ')}）`), { code: 'NO_DRIVER' })
  }
  return out
}

export { workbuddyId }
