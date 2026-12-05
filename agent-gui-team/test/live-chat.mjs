/**
 * 真机：开一张新会话，问一句废话，看回复正文能不能干净地取回来。
 *   node test/live-chat.mjs
 */
import { createChatGui } from '../src/drivers/workbuddy-chat.js'

const gui = createChatGui({ port: 9222, replyTimeoutMs: 3 * 60_000 })
const t0 = Date.now()
console.log('新建会话…')
await gui.newConversation()
console.log('投递…')
const res = await gui.ask('只回一句话：通道已就绪。不要做别的事，不要写文件。')
console.log(JSON.stringify({
  会话: res.conversationLabel,
  字数: res.text.length,
  回复: res.text.slice(0, 300),
  分钟: Number(res.minutes.toFixed(2)),
  总耗时秒: Math.round((Date.now() - t0) / 1000),
}, null, 2))
gui.close()
