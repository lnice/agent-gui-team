/**
 * 只读探针：连上 WorkBuddy 页面，把「驱动需要的四件事」逐项问清楚。
 * 不点击、不输入、不建会话，纯读取。
 *
 *   node test/probe-workbuddy.mjs
 */
import { connectPage, version } from '../src/drivers/cdp.js'

const q = s => JSON.stringify(s)
const log = (k, v) => console.log(`${k.padEnd(26)} ${typeof v === 'string' ? v : JSON.stringify(v)}`)

const v = await version()
log('browser', v.Browser)
log('userAgent', v['User-Agent'])

const page = await connectPage()
if (!page) {
  console.log('没找到页面 target')
  process.exit(1)
}
log('target.title', page.target.title)
log('target.url', String(page.target.url).slice(0, 90))

const info = await page.evaluate(`(() => {
  const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const send = [...document.querySelectorAll('button')]
    .filter(b => /发送|Send/.test(b.getAttribute('aria-label') || '') || /发送|Send/.test(b.textContent || ''))
    .map(b => ({ label: b.getAttribute('aria-label'), text: (b.textContent || '').trim().slice(0, 20), disabled: b.disabled, visible: vis(b) }));

  const editables = [...document.querySelectorAll('[contenteditable="true"], textarea')]
    .map(el => ({
      tag: el.tagName.toLowerCase(),
      cls: String(el.className).slice(0, 60),
      slate: !!el.closest('[data-slate-editor]') || el.hasAttribute('data-slate-editor'),
      placeholder: el.getAttribute('data-placeholder') || el.getAttribute('placeholder') || null,
      visible: vis(el),
      ariaLabel: el.getAttribute('aria-label'),
    }))
    .filter(e => e.visible);

  const docs = [...document.querySelectorAll('.cr-document')].map(el => ({
    cls: String(el.className).slice(0, 60), visible: vis(el), chars: (el.innerText || '').length
  }));

  return {
    title: document.title,
    path: location.hash || location.pathname,
    sendButtons: send,
    editables,
    crDocuments: docs,
    bodyTextLen: (document.body.innerText || '').length,
    bodyHead: (document.body.innerText || '').replace(/\\n{2,}/g, '\\n').slice(0, 600),
  };
})()`)

log('sendButtons', info.sendButtons)
log('editables', info.editables)
log('cr-documents', info.crDocuments)
log('bodyTextLen', info.bodyTextLen)
console.log('\n--- 页面可见文字（前 600 字）---')
console.log(info.bodyHead)

page.close()
