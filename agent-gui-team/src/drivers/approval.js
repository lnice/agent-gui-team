/**
 * 通用「授权弹窗」探测与点击。
 *
 * 十几个 GUI 的弹窗 DOM 各不相同，但结构上是同一件事：一个浮层 + 几个按钮，
 * 按钮分成「允许」和「拒绝」两派。所以不逐个 GUI 写选择器，而是按语义判断：
 *
 *   1. 可见，且里面有 ≥2 个可点按钮
 *   2. 文本命中审批词（授权 / 权限 / 允许 / Approve / Allow …）
 *   3. 按钮里同时存在 allow 类和 reject 类
 *
 * 三条同时成立才认。只满足前两条的多半是「新建会话会丢失当前对话？」这类普通确认框，
 * 不能当成授权，否则会把正常流程卡住；只有第 3 条要求的"两派按钮"存在，
 * 才说明这是一个要人做取舍的决定。
 *
 * 探测结果给上层（ACP）转发成 ds-bot 的审批卡；用户点完之后，再按同一个索引
 * 把 GUI 里那颗按钮点下去。
 */

const sleep = ms => new Promise(r => setTimeout(r, ms))

/** 页内公共部分：可见判断、文本归一、按钮分类 */
const COMMON = `
  const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const norm = t => String(t || '').replace(/\\s+/g, ' ').trim();
  const txtOf = el => norm(el.innerText || el.textContent || el.getAttribute('aria-label') || el.value || '');
  const btnOf = el => el.closest('button,[role="button"],a[href]') || el;
  // 分类顺序有讲究：「始终允许」含「允许」，所以 always 先判；「取消」优先于「确认」
  const kindOf = t => {
    if (!t) return '';
    if (/始终|总是|永久|不再询问|记住(?:这次|该)|Always|Don.t ask|Persist/i.test(t)) return 'allow_always';
    if (/拒绝|不允许|不同意|取消|否|不要|忽略|Deny|Reject|Cancel|Decline|Skip|Ignore/i.test(t)) return 'reject';
    if (/允许|同意|批准|通过|确认|继续|接受|好的|是|Approve|Allow|Accept|Confirm|Continue|Yes|Grant/i.test(t)) return 'allow_once';
    return '';
  };
  const APPROVE_WORDS = /授权|权限|允许|批准|同意|确认|拒绝|Approve|Allow|Permission|Authorize|Grant|access|编辑|写入|执行/i;
  // 这些浮层明确不是审批框：模型选择器、下拉层、提示气泡
  const NOT_APPROVAL = /model-selector|dropdown|tooltip|toast|notice-bar|notification|command-menu|autocomplete|context-menu/i;
`

/** 找一个"像授权弹窗"的容器，返回它的元素与几何 */
const FIND = `(() => {
  ${COMMON}
  const SEL = '[role="dialog"],[role="alertdialog"],[aria-modal="true"],[class*="modal"],[class*="Modal"],[class*="dialog"],[class*="Dialog"]';
  const cands = [...document.querySelectorAll(SEL)].filter(el => {
    if (!vis(el)) return false;
    const cls = String(el.className || '');
    if (NOT_APPROVAL.test(cls)) return false;
    if (el.closest('[aria-hidden="true"]')) return false;
    const r = el.getBoundingClientRect();
    // 太小的多半是气泡，太大的多半是整个页面
    return r.width >= 200 && r.height >= 80 && r.width * r.height < innerWidth * innerHeight * 0.95;
  });
  const scored = cands.map(el => {
    const buttons = [...el.querySelectorAll('button,[role="button"],a[href]')]
      .filter(b => vis(b) && (b.offsetWidth || b.offsetHeight));
    const labels = buttons.map(b => txtOf(b));
    const kinds = labels.map(kindOf).filter(Boolean);
    const hasAllow = kinds.some(k => k.startsWith('allow'));
    const hasReject = kinds.includes('reject');
    const text = norm(el.innerText || '').slice(0, 400);
    const r = el.getBoundingClientRect();
    let score = 0;
    if (buttons.length >= 2) score += 2;
    if (hasAllow && hasReject) score += 6;
    if (APPROVE_WORDS.test(text)) score += 3;
    // 同类浮层里挑最大的（弹窗一般比气泡大），但别让面积压过语义分
    score += Math.min(2, (r.width * r.height) / (innerWidth * innerHeight) * 4);
    return { el, score, buttons, labels, kinds, text, hasAllow, hasReject, r };
  }).filter(x => x.buttons.length >= 2 && x.hasAllow && x.hasReject && x.score >= 8);

  if (!scored.length) return null;
  scored.sort((a, b) => b.score - a.score);
  const hit = scored[0];
  // 只留真正能点、且能分类的按钮，避免把「关闭 ×」也算成选项
  const options = [];
  hit.buttons.forEach((b, i) => {
    const label = hit.labels[i];
    const kind = hit.kinds[i];
    if (!kind || !label) return;
    const br = b.getBoundingClientRect();
    options.push({
      optionId: 'o' + options.length,
      label: label.slice(0, 40),
      kind,
      x: Math.round(br.x + br.width / 2),
      y: Math.round(br.y + br.height / 2),
    });
  });
  if (!options.some(o => o.kind !== 'reject') || !options.some(o => o.kind === 'reject')) return null;
  return { text: hit.text, options };
})()`

/**
 * 探一次当前有没有授权弹窗。
 * @returns {Promise<null | { text: string, options: Array<{optionId,label,kind,x,y}> }>}
 */
export async function probeApproval(page) {
  try {
    return await page.evaluate(FIND)
  } catch {
    return null
  }
}

/**
 * 点某个选项。因为 DOM 在这 1~2 秒里可能重排过，坐标要重取，所以重新探一次，
 * 按 optionId 对应的位置点。
 */
export async function clickApprovalOption(page, optionId) {
  const now = await probeApproval(page)
  const hit = now?.options?.find(o => o.optionId === optionId)
  if (!hit) return false
  for (const type of ['mousePressed', 'mouseReleased']) {
    await page.send('Input.dispatchMouseEvent', { type, x: hit.x, y: hit.y, button: 'left', clickCount: 1 })
  }
  return true
}

/**
 * 当前是否有审批挂着（GUI 弹窗 → Bot 审批卡 → 等人点）。
 *
 * 驱动的等待循环要读它：弹窗挂起时 GUI 那边的「运行中」状态是不亮的
 * （它在等人，不是在跑），按静默判据两拍就会当成"答完了"提前返回。
 */
let busyCount = 0
export const approvalBusy = () => busyCount > 0

/**
 * ask 期间常驻的监视线程：发现新弹窗就交给 onApproval，等它给出选择再点回 GUI。
 *
 * 之所以放在工厂层统一包，而不是塞进每个驱动的 ask 循环：14 个驱动的轮询节奏
 * 各不相同，逐个改容易漏而且互相覆盖；这里与 ask 并发跑一条独立的轻量探测，
 * 所有 GUI 一次性就都有了。
 *
 * @param {object} chat   会话驱动（要能 raw() 拿到 CDP 页面）
 * @param {Function} onApproval  (info) => Promise<'o0'|'o1'|...|null>   null = 放弃/超时
 */
export function startApprovalWatch(chat, onApproval, { intervalMs = 1_500, log = () => {} } = {}) {
  let stopped = false
  let handling = null
  let lastText = ''

  const loop = async () => {
    while (!stopped) {
      await sleep(intervalMs)
      if (stopped || handling) continue
      let page
      try {
        page = await chat.raw?.()
      } catch {
        continue
      }
      if (!page) continue
      const info = await probeApproval(page)
      if (!info) { lastText = ''; continue }
      // 同一个弹窗只处理一次；上一条还没处理完就别重复上报
      if (info.text === lastText) continue
      lastText = info.text
      handling = (async () => {
        log(`检测到授权弹窗：${info.text.slice(0, 80)}`)
        let pick = null
        busyCount += 1
        try {
          pick = await onApproval(info)
        } catch (error) {
          log(`审批请求失败：${error?.message ?? error}`)
        } finally {
          busyCount = Math.max(0, busyCount - 1)
        }
        // 没得到答复（超时/取消）就点拒绝，绝不让 GUI 无限挂着
        if (!pick || !info.options.some(o => o.optionId === pick)) {
          pick = info.options.find(o => o.kind === 'reject')?.optionId ?? null
          if (pick) log('审批没有答复，按拒绝处理')
        }
        if (!pick) return
        const ok = await clickApprovalOption(page, pick)
        log(`${ok ? '已点击' : '没找到按钮'}：${info.options.find(o => o.optionId === pick)?.label ?? pick}`)
        // 点完给界面一点时间收起，避免下一拍又读到同一个框
        await sleep(1_200)
        lastText = ''
      })().finally(() => { handling = null })
    }
  }

  loop().catch(() => {})
  return { stop() { stopped = true } }
}

export const __test__ = { FIND }
