/**
 * 只读探针：WorkBuddy 有没有"多会话"能力。
 * 找三样东西：新建对话入口、会话列表、当前会话标题/切换器。
 *
 *   node test/probe-sessions.mjs
 */
import { connectPage } from '../src/drivers/cdp.js'

const page = await connectPage()
const s = await page.evaluate(`(() => {
  const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length)
  const label = el => (el.getAttribute('aria-label') || el.getAttribute('title') || el.innerText || '').replace(/\\s+/g, ' ').trim()
  const buttons = [...document.querySelectorAll('button,[role="button"]')].filter(vis)
    .map((b, i) => ({ i, label: label(b).slice(0, 40), cls: (b.className || '').toString().slice(0, 60) }))
    .filter(b => b.label)
  // 侧边栏/导航类容器：带"会话/历史/全部"的，或列表语义的
  const navish = [...document.querySelectorAll('[role="navigation"],[role="list"],[role="tree"],aside,nav')].filter(vis)
    .map((n, i) => ({ i, tag: n.tagName.toLowerCase(), role: n.getAttribute('role') || '', cls: (n.className || '').toString().slice(0, 60), text: (n.innerText || '').replace(/\\s+/g, ' ').slice(0, 200), items: n.children.length }))
  const links = [...document.querySelectorAll('a')].filter(vis).map(a => ({ text: label(a).slice(0, 40), href: a.getAttribute('href') || '' })).slice(0, 30)
  const inputs = [...document.querySelectorAll('input,[contenteditable="true"]')].filter(vis)
    .map(el => ({ tag: el.tagName.toLowerCase(), placeholder: el.getAttribute('placeholder') || '', aria: el.getAttribute('aria-label') || '' }))
  return { title: document.title, url: location.href, buttons, navish, links, inputs }
})()`)
console.log(JSON.stringify(s, null, 2))
page.close()
