/** 只读探针：消息区结构 + 会话卡片结构，给"取回复正文"和"切会话"定选择器。 */
import { connectPage } from '../src/drivers/cdp.js'

const page = await connectPage()
const s = await page.evaluate(`(() => {
  const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length)
  const cls = el => (el.className || '').toString()
  const doc = [...document.querySelectorAll('.cr-document')].find(vis)
  const kids = doc ? [...doc.children].map((c, i) => ({
    i, tag: c.tagName.toLowerCase(), cls: cls(c).slice(0, 80),
    role: c.getAttribute('role') || '',
    text: (c.innerText || '').replace(/\\s+/g, ' ').slice(0, 120),
    n: c.children.length,
  })) : []
  // 再往下一层，看看有没有「用户/助手」区分的稳定特征
  const deep = doc ? [...doc.children].slice(-3).map(c => [...c.children].map(g => ({
    tag: g.tagName.toLowerCase(), cls: cls(g).slice(0, 60),
    text: (g.innerText || '').replace(/\\s+/g, ' ').slice(0, 80),
  }))) : []
  const cards = [...document.querySelectorAll('.cb-agent-card')].filter(vis).slice(0, 3).map(c => ({
    label: (c.getAttribute('aria-label') || '').slice(0, 60),
    cls: cls(c).slice(0, 100),
    text: (c.innerText || '').replace(/\\s+/g, ' ').slice(0, 60),
  }))
  return { kids, deep, cards }
})()`)
console.log(JSON.stringify(s, null, 2))
page.close()
