/**
 * 点击落点校验。
 *
 * 合成点击（CDP 的 Input.dispatchMouseEvent）不保证落在想要的元素上：
 * GUI 弹一个订阅页、活动公告、新手引导，整个页面就被盖住了。坐标还在原来
 * 位置，点下去命中的却是那层遮罩，于是"发送"静默失败、驱动继续空等，
 * 看起来就是"GUI 里的任务没反应"。
 *
 * 这里只回答一个问题：这个坐标上最上面压着什么？返回空串表示落点就是可点元素。
 */
export async function blockerAt(page, box) {
  if (!box || typeof box.x !== 'number' || typeof box.y !== 'number') return ''
  try {
    return await page.evaluate(`(() => {
      const el = document.elementFromPoint(${Math.round(box.x)}, ${Math.round(box.y)});
      if (!el) return '落点处没有元素';
      const clickable = el.closest('button,[role="button"],a[href],input,textarea,select,[contenteditable="true"]');
      if (clickable) return '';
      const text = String(el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 60);
      return text || el.tagName.toLowerCase();
    })()`)
  } catch {
    return ''
  }
}

/** 把遮挡情况拼成一句能直接看懂的报错信息 */
export const blockedMessage = (gui, blocker, action = '消息没发出去') =>
  blocker
    ? `${gui} 的界面被弹层挡住了，${action}：落点上是「${blocker}」，不是按钮。先在 GUI 里关掉它再重试。`
    : `${gui} ${action}（点了发送没有反应）`
