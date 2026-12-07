/**
 * 驱动模块的加载体检。
 *
 * 起因：给 14 个驱动批量加「审批挂起时别判结束」时，补丁脚本用一个 \n 锚点去匹配
 * CRLF 的文件，结果 import 一条都没插进去——而 `node --check` 只查语法，
 * 查不出 "approvalBusy is not defined"，于是直到真机上跑任务才炸。
 *
 * 所以这里做两件事：
 *   ① 每个驱动都能被真正 import（模块加载层面的错，比如循环依赖、导出名拼错）
 *   ② 源码里用到的跨模块符号，确实出现在 import 列表里（静态可见的那类）
 */
import assert from 'node:assert'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const dir = path.join(here, '..', 'src', 'drivers')
const files = fs.readdirSync(dir).filter(f => f.endsWith('-chat.js')).sort()

/** 从这些模块引入的符号，用到就必须导入 */
const GUARDED = ['approvalBusy', 'startApprovalWatch', 'probeApproval', 'clickApprovalOption', 'blockerAt', 'blockedMessage']

let checked = 0
for (const file of files) {
  const full = path.join(dir, file)
  const src = fs.readFileSync(full, 'utf8')
  const name = file.replace(/\.js$/, '')

  // ① 能加载，且交出一个工厂函数（各驱动的导出名不统一：createChatGui / createDoubaoChat…）
  const mod = await import(pathToFileURL(full).href)
  const factories = Object.entries(mod).filter(([k, v]) => /^create[A-Z]\w*$/.test(k) && typeof v === 'function')
  assert.ok(factories.length > 0, `${file} 应当导出一个 create*Chat 工厂函数，实际导出：${Object.keys(mod).join(', ')}`)

  // ② 用到的跨模块符号必须真的导入
  for (const sym of GUARDED) {
    const used = new RegExp(`[^\\w.]${sym}\\s*[,(]`).test(src)
    if (!used) continue
    const imported = new RegExp(`import[^\\n]*\\{[^}]*\\b${sym}\\b[^}]*\\}[^\\n]*from\\s+['"][^'"]+['"]`).test(src)
    assert.ok(imported, `${file} 用了 ${sym} 却没有 import —— 运行时才会报 ReferenceError`)
  }

  checked += 1
}

assert.ok(files.length >= 14, `应当至少 14 份驱动，实际 ${files.length}`)
console.log(`驱动加载体检：${checked} 份全部可加载，跨模块符号的导入齐全。`)
