/**
 * 只读：看看会话卡片怎么读、当前在哪张卡、有没有卡在跑。
 *   node test/probe-chat-list.mjs
 */
import { createChatGui } from '../src/drivers/workbuddy-chat.js'

const gui = createChatGui({ port: 9222 })
const s = await gui.read()
console.log(JSON.stringify({
  cards: s.cards,
  hasNew: s.hasNew,
  hasEditable: s.hasEditable,
  running: s.running,
  chars: s.chars,
  dialogs: s.dialogs,
}, null, 2))
gui.close()
