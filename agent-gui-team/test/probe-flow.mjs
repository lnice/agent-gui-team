import { connectPage } from '../src/drivers/cdp.js'
const page = await connectPage()
const s = await page.evaluate(`(() => {
  const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length)
  const flow = [...document.querySelectorAll('.cr-document__virtual-flow')].find(vis)
  const kids = flow ? [...flow.children].map((c, i) => ({
    i, cls: (c.className||'').toString().slice(0,90), role: c.getAttribute('role')||'',
    n: c.children.length,
    head: (c.innerText||'').replace(/\s+/g,' ').slice(0,70),
    tail: (c.innerText||'').replace(/\s+/g,' ').slice(-70),
  })) : []
  return { count: kids.length, kids }
})()`)
console.log(JSON.stringify(s, null, 2))
page.close()
