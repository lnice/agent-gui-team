/**
 * 驱动登记表：新增一个 GUI 只要在这里加一行（M4 的 manifest 机制还没做，先用这张表）。
 */
import { createMockGui } from './mock.js'
import { createWorkBuddyGui, id as workbuddyId } from './workbuddy.js'

/** 按 gui 名建驱动实例；同一个通道复用同一个实例，避免重复建 CDP 连接 */
export function createDrivers(names, options = {}) {
  const out = {}
  for (const name of names) {
    if (name === workbuddyId) out[name] = createWorkBuddyGui({ maxTaskMinutes: options.maxTaskMinutes })
    else if (name === 'mock') out[name] = createMockGui(options.mock)
    else throw Object.assign(new Error(`没有 gui=${name} 的驱动`), { code: 'NO_DRIVER' })
  }
  return out
}

export { workbuddyId }
