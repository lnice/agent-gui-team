/**
 * 浏览器侧：只占一个地方——聊天输入框上方的 Bot 条。
 *
 * 交互对齐 ds-bot 的"打开就是聊天、Bot 在聊天里管"：
 *   - 收起时：Bot 下拉（选中即生效）+ 「管理」
 *   - 展开时：直接改这个 Bot 的名字 / id / 绑定的手 / 身份 / 提示词 / 审查人设，
 *     能新增、能删除；没选 Bot 时改的是默认人设。
 *
 * 设置里不再有独立分区。读写走 ctx.configForms（Host settings 服务），
 * bots 数组与 activeBot 都是 volatile，保存即生效、不重启插件。
 * 打包形态：DSH 客户端模块系统的 lazy-CJS factory，手写，不引打包器。
 */
window.__ModuleLoader__.load({
  id: 'agent-gui-team',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useMemo, useCallback } = React

    const NS = 'agent-gui-team'

    const DEFAULT_FIELDS = [
      { key: 'identity', label: '默认执行身份', kind: 'text', hint: '没选 Bot 时用，一句话角色名' },
      { key: 'prompt', label: '默认前置提示词', kind: 'area', rows: 4, hint: '每单都原样带上的行为准则' },
      { key: 'reviewIdentity', label: '默认审查身份', kind: 'text', hint: '验收时的角色名' },
      { key: 'reviewPrompt', label: '默认审查提示词', kind: 'area', rows: 3, hint: '验收标准' },
    ]

    const BOT_FIELDS = [
      { key: 'name', label: '名字', kind: 'text', hint: '派活时点的称呼' },
      { key: 'id', label: 'id', kind: 'text', mono: true, hint: '内部短标识，别重复' },
      { key: 'channelId', label: '绑定的手（通道）', kind: 'text', mono: true, hint: '填通道 id（如 ch-01）；留空 = 任意空闲通道' },
      { key: 'identity', label: '身份', kind: 'text', hint: '一句话角色名，进投递正文第一行' },
      { key: 'prompt', label: '提示词', kind: 'area', rows: 4, hint: '硬规矩、禁止项、交付偏好' },
      { key: 'reviewIdentity', label: '审查身份', kind: 'area', rows: 1, hint: '留空沿用默认' },
      { key: 'reviewPrompt', label: '审查提示词', kind: 'area', rows: 3, hint: '留空沿用默认' },
      { key: 'formats', label: '格式', kind: 'list', hint: '逗号分隔，留空 = 不限。例：pptx, pdf' },
    ]

    const S = {
      dock: {
        border: '1px solid rgba(127,127,127,0.22)', borderRadius: 10, margin: '0 0 6px',
        padding: '6px 8px', fontSize: 12.5, background: 'transparent',
      },
      row: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
      title: { fontSize: 11.5, opacity: 0.6 },
      select: {
        padding: '5px 8px', fontSize: 12.5, fontFamily: 'inherit', color: 'inherit',
        background: 'transparent', border: '1px solid rgba(127,127,127,0.32)', borderRadius: 8, outline: 'none',
      },
      panel: { marginTop: 8, paddingTop: 10, borderTop: '1px solid rgba(127,127,127,0.18)', maxHeight: 440, overflowY: 'auto' },
      field: { marginBottom: 10 },
      label: { display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 },
      hint: { display: 'block', fontSize: 11, lineHeight: '16px', opacity: 0.55, marginBottom: 4 },
      input: {
        width: '100%', boxSizing: 'border-box', padding: '6px 9px', fontSize: 12.5, lineHeight: '18px',
        fontFamily: 'inherit', color: 'inherit', background: 'transparent',
        border: '1px solid rgba(127,127,127,0.3)', borderRadius: 8, outline: 'none', resize: 'vertical',
      },
      mono: { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' },
      grid2: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 },
      button: {
        padding: '5px 12px', fontSize: 12, fontFamily: 'inherit', cursor: 'pointer',
        borderRadius: 8, border: '1px solid rgba(127,127,127,0.32)', background: 'transparent', color: 'inherit',
      },
      msg: { fontSize: 11.5, opacity: 0.7 },
      sub: { fontSize: 11.5, lineHeight: '17px', opacity: 0.55, margin: '0 0 8px' },
    }

    const asStr = v => (typeof v === 'string' ? v : '')
    const asList = v => (Array.isArray(v) ? v : [])

    function normalizeBots(raw) {
      return asList(raw).map((b, i) => ({
        id: asStr(b && b.id) || `bot-${i + 1}`,
        name: asStr(b && b.name) || `Bot ${i + 1}`,
        identity: asStr(b && b.identity),
        prompt: asStr(b && b.prompt),
        reviewIdentity: asStr(b && b.reviewIdentity),
        reviewPrompt: asStr(b && b.reviewPrompt),
        formats: asList(b && b.formats).map(String),
        channelId: asStr(b && b.channelId),
      }))
    }

    const emptyBot = n => ({
      id: `bot-${n}`, name: `新 Bot ${n}`, identity: '', prompt: '',
      reviewIdentity: '', reviewPrompt: '', formats: [], channelId: '',
    })

    function useForm(form) {
      const [snap, setSnap] = useState(() => form.getSnapshot())
      useEffect(() => form.subscribe(() => setSnap(form.getSnapshot())), [form])
      return snap
    }

    /** 配置 → 可编辑草稿；改动算成一组 path op */
    function useDoc(form) {
      const snap = useForm(form)
      const stored = snap.value || {}
      const storedBots = normalizeBots(stored.bots)
      const sig = JSON.stringify([stored.identity, stored.prompt, stored.reviewIdentity, stored.reviewPrompt, storedBots, asStr(stored.activeBot)])

      const [draft, setDraft] = useState(null)
      useEffect(() => {
        if (snap.status !== 'ready') return
        setDraft({
          defaults: {
            identity: asStr(stored.identity), prompt: asStr(stored.prompt),
            reviewIdentity: asStr(stored.reviewIdentity), reviewPrompt: asStr(stored.reviewPrompt),
          },
          bots: storedBots,
        })
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [snap.status, sig])

      const view = draft || {
        defaults: { identity: '', prompt: '', reviewIdentity: '', reviewPrompt: '' },
        bots: storedBots,
      }

      const ops = useMemo(() => {
        const list = []
        for (const f of DEFAULT_FIELDS) {
          if (view.defaults[f.key] !== asStr(stored[f.key])) list.push({ op: 'set', path: [f.key], value: view.defaults[f.key] })
        }
        if (JSON.stringify(view.bots) !== JSON.stringify(storedBots)) list.push({ op: 'set', path: ['bots'], value: view.bots })
        return list
      }, [view, sig])

      const save = useCallback(async () => (ops.length ? form.mutate(ops) : null), [ops, form])

      return { snap, stored, storedBots, view, setDraft, ops, save, active: asStr(stored.activeBot) }
    }

    function Field(props) {
      const { f, value, disabled, onChange } = props
      const common = { style: f.mono ? { ...S.input, ...S.mono } : S.input, disabled }
      return h('div', { style: S.field },
        h('label', { style: S.label }, f.label),
        f.hint ? h('span', { style: S.hint }, f.hint) : null,
        f.kind === 'area'
          ? h('textarea', { ...common, rows: f.rows || 3, value, onChange: e => onChange(e.target.value) })
          : h('input', {
            ...common,
            value: f.kind === 'list' ? asList(value).join(', ') : value,
            onChange: e => onChange(f.kind === 'list' ? e.target.value.split(/[,，\s]+/).filter(Boolean) : e.target.value),
          }),
      )
    }

    /** 聊天输入框上方：Bot 条 + 就地管理 */
    function ComposerBar(props) {
      const form = props.form
      const doc = useDoc(form)
      const [open, setOpen] = useState(false)
      const [busy, setBusy] = useState(false)
      const [msg, setMsg] = useState('')
      const view = doc.view
      const disabled = doc.snap.status !== 'ready' || !doc.snap.writable

      const idx = view.bots.findIndex(b => b.id === doc.active || b.name === doc.active)
      const selected = idx >= 0 ? view.bots[idx] : null

      const choose = async value => {
        setMsg('')
        try {
          await form.set('activeBot', value)
        } catch {
          setMsg('切换失败')
        }
      }

      const patchBot = (key, v) => {
        setMsg('')
        if (idx < 0) return
        doc.setDraft(d => {
          const base = d || view
          return { ...base, bots: base.bots.map((b, i) => (i === idx ? { ...b, [key]: v } : b)) }
        })
      }
      const patchDefault = (key, v) => {
        setMsg('')
        doc.setDraft(d => {
          const base = d || view
          return { ...base, defaults: { ...base.defaults, [key]: v } }
        })
      }

      const onSave = async () => {
        setBusy(true)
        setMsg('')
        try {
          const ok = await doc.save()
          setMsg(ok === null ? '没有改动' : ok ? '已保存，下一单生效' : '保存被拒绝（看下 id 是否重复）')
        } catch (err) {
          setMsg(`保存失败：${err && err.message ? err.message : err}`)
        } finally {
          setBusy(false)
        }
      }

      const addBot = async () => {
        const n = view.bots.length + 1
        const bot = emptyBot(n)
        doc.setDraft(d => {
          const base = d || view
          return { ...base, bots: [...base.bots, bot] }
        })
        setOpen(true)
        setMsg('填好名字和提示词，点保存')
        // 新 Bot 先切过去，避免改完发现改的不是它
        try { await form.set('activeBot', bot.id) } catch {}
      }

      const removeBot = async () => {
        if (idx < 0) return
        doc.setDraft(d => {
          const base = d || view
          return { ...base, bots: base.bots.filter((_, i) => i !== idx) }
        })
        setMsg('已从草稿移除，点保存生效')
        try { await form.set('activeBot', '') } catch {}
      }

      return h('div', { style: S.dock },
        h('div', { style: S.row },
          h('span', { style: S.title }, 'Bot'),
          h('select', {
            style: S.select, value: doc.active, disabled,
            onChange: e => choose(e.target.value),
          },
          h('option', { value: '' }, '默认人设'),
          view.bots.map(b => h('option', { key: b.id, value: b.id }, `${b.name}${b.channelId ? ` · ${b.channelId}` : ''}`)),
          ),
          selected && selected.identity
            ? h('span', { style: { fontSize: 11, opacity: 0.5 } }, selected.identity)
            : null,
          h('span', { style: { flex: '1 1 auto' } }),
          h('button', { style: S.button, disabled, onClick: () => setOpen(o => !o) }, open ? '收起' : '管理'),
        ),

        open ? h('div', { style: S.panel },
          h('p', { style: S.sub },
            selected
              ? `正在改「${selected.name}」这个 Bot。它的身份和提示词只在这一单里生效。`
              : '没选 Bot，下面是默认人设（所有没点名的派活都用它）。'),

          selected
            ? [
              h('div', { key: 'grid', style: S.grid2 },
                BOT_FIELDS.filter(f => f.kind !== 'area' && f.key !== 'channelId').map(f =>
                  h(Field, { key: f.key, f, value: selected[f.key], disabled, onChange: v => patchBot(f.key, v) })),
              ),
              BOT_FIELDS.filter(f => f.key === 'channelId').map(f =>
                h(Field, { key: f.key, f, value: selected[f.key], disabled, onChange: v => patchBot(f.key, v) })),
              BOT_FIELDS.filter(f => f.kind === 'area').map(f =>
                h(Field, { key: f.key, f, value: selected[f.key], disabled, onChange: v => patchBot(f.key, v) })),
            ]
            : DEFAULT_FIELDS.map(f =>
              h(Field, { key: f.key, f, value: view.defaults[f.key], disabled, onChange: v => patchDefault(f.key, v) })),

          h('div', { style: { ...S.row, marginTop: 10 } },
            h('button', {
              style: { ...S.button, opacity: busy || !doc.ops.length ? 0.5 : 1 },
              disabled: busy || !doc.ops.length || !doc.snap.writable,
              onClick: onSave,
            }, busy ? '保存中…' : doc.ops.length ? `保存 ${doc.ops.length} 项` : '保存'),
            h('button', { style: S.button, disabled, onClick: addBot }, '+ 新增 Bot'),
            selected ? h('button', { style: S.button, disabled, onClick: removeBot }, '删除这个 Bot') : null,
            h('span', { style: S.msg }, msg || (doc.snap.writable ? '' : '只读')),
          ),
        ) : null,
      )
    }

    return {
      inject: ['slots', 'configForms'],
      apply(ctx) {
        const form = ctx.configForms.get(NS)
        const Bar = () => h(ComposerBar, { form })
        ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock', id: 'agent-gui-team-bots', order: 5,
        }, Bar))
      },
    }
  },
})
