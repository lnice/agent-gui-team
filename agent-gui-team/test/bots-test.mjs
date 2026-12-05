/**
 * Bot 名单：解析、人设优先级、点名不到要报错、schema 里整块可写。
 *
 *   node test/bots-test.mjs
 */
import assert from 'node:assert/strict'
import { Config } from '../plugin.js'
import { readBots, personaFor } from '../src/host.js'

const cfg = Config({
  identity: '默认执行员',
  prompt: '默认提示词',
  reviewIdentity: '默认验收员',
  reviewPrompt: '默认验收标准',
  bots: [
    { id: 'ppt', name: 'PPT 专家', identity: 'PPT 排版执行员', prompt: '只做版式，不改文案', reviewIdentity: '版式验收员', reviewPrompt: '页页对齐', formats: ['pptx'] },
    { id: 'excel', name: '表格员', identity: '数据整理员', prompt: '公式可复核', formats: ['xlsx'] },
  ],
})

// 1. 名单能读出来，字段缺省补空
const bots = readBots(cfg)
assert.equal(bots.length, 2)
assert.equal(bots[0].name, 'PPT 专家')
assert.equal(bots[1].reviewPrompt, '')
assert.deepEqual(bots[0].formats, ['pptx'])

// 2. 点名 bot：id 和名字都能命中
assert.equal(personaFor(cfg, { bot: 'ppt' }).identity, 'PPT 排版执行员')
assert.equal(personaFor(cfg, { bot: 'PPT 专家' }).prompt, '只做版式，不改文案')

// 3. 不点名 → 全局默认
assert.equal(personaFor(cfg, {}).identity, '默认执行员')

// 4. 调用参数覆盖 Bot 身份，但提示词仍用 Bot 的
const over = personaFor(cfg, { bot: 'ppt', identity: '临时角色' })
assert.equal(over.identity, '临时角色')
assert.equal(over.prompt, '只做版式，不改文案')

// 5. 审查视角取 review* 字段，缺省回落到全局默认
assert.equal(personaFor(cfg, { bot: 'ppt', scope: 'review' }).identity, '版式验收员')
assert.equal(personaFor(cfg, { bot: 'excel', scope: 'review' }).identity, '默认验收员')

// 6. 点名不存在的 Bot：明确报错，并把可选项列出来
assert.throws(() => personaFor(cfg, { bot: '不存在' }), err => {
  assert.equal(err.code, 'NO_BOT')
  assert.match(err.message, /PPT 专家/)
  return true
})

// 6.5 没点名时用聊天界面里选中的 activeBot；绑定的通道能读出来
const withActive = Config({
  activeBot: 'excel',
  bots: [{ id: 'excel', name: '表格员', identity: '数据整理员', channelId: 'ch-02' }],
})
assert.equal(personaFor(withActive, {}).identity, '数据整理员')
assert.equal(readBots(withActive)[0].channelId, 'ch-02')
// 显式点名仍然压过 activeBot
assert.equal(personaFor(cfg, { bot: 'ppt' }).identity, 'PPT 排版执行员')
// activeBot 指向一个已删除的 Bot 时也要报错，而不是悄悄用默认人设
assert.throws(() => personaFor(Config({ activeBot: 'ghost', bots: [] }), {}), /没有这个 Bot/)

// 7. 空配置不炸
assert.deepEqual(readBots(Config({})), [])
assert.equal(personaFor(Config({}), {}).identity, '')

// 8. schema 上 bots 整块是 volatile —— 设置页才能整表增删改
assert.equal(Config.dict.bots.meta.volatile, true)
assert.equal(Config.dict.bots.type, 'array')

console.log('Bot 名单：解析、id/名字命中、参数覆盖、审查视角、NO_BOT 报错、空配置、volatile 可写——全通过。')
