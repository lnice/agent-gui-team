/**
 * 按 loader 的方式调插件入口：name / inject / apply + 真实 patch 配置。
 * 这是「装进 profile 后能不能起来」的最后一道离线校验。
 *
 *   node test/entry-check.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { parse } = require('C:/Users/99342/AppData/Local/Programs/DeepSeek Harness/resources/app/dsh/node_modules/yaml/dist/index.js')

const cfg = parse(fs.readFileSync(path.resolve('cordis.patch.yml'), 'utf8'))[0].insert[0].config
const root = path.resolve('.scratch/plugin-entry')
fs.rmSync(root, { recursive: true, force: true })
process.env.AGENT_TEAM_WORKSPACE = root

const mod = await import('../plugin.js')
console.log('name =', mod.name)
console.log('inject =', JSON.stringify(mod.inject))

const tools = {}
await mod.apply({
  tools: { register: t => { tools[t.name] = t } },
  effect: fn => fn(),
  logger: { info: () => {}, warn: console.error },
}, cfg)

console.log('registered =', Object.keys(tools))
const state = JSON.parse(fs.readFileSync(path.join(root, 'state.json'), 'utf8'))
console.log('channels =', JSON.stringify(state.channels, null, 1))
