// The button inside a sign-in field and its menu (docs/passwords.md "AutoFill in Chrome"): our mark and a
// chevron, at the right end of the username, password and code field; a click opens the logins right below the
// field, a pick works like the prompt's. It stays after the prompt was closed. Like the prompt (prompt.js) it lives in
// a closed shadow root in the top layer, so the page can neither read nor style it, nothing is put into the page's own
// form, and only the person's real input (isTrusted) acts. content.js says which fields and which logins.
;(() => {
  if (globalThis.__dsAfField) return
  const ui = globalThis.__dsAfPrompt
  if (!ui) return
  const { T, BASE, el, mark, glyph, line, lens, rowsInto, trusted } = ui.parts

  const W = 38 // the button
  const H = 22
  const GAP = 10 // to the field's right end
  const CSS = `
:host { all: initial; position: fixed !important; inset: 0 auto auto 0 !important; z-index: 2147483646 !important; margin: 0 !important; padding: 0 !important; border: 0 !important; background: transparent !important; overflow: visible !important; width: 0 !important; height: 0 !important; max-width: none !important; max-height: none !important; color-scheme: light dark; }
${BASE}
.b { all: unset; position: fixed; display: grid; place-items: center; width: ${W + 8}px; height: ${H + 9}px; cursor: pointer; }
.b[hidden], .m[hidden] { display: none; }
.b span { display: flex; align-items: center; justify-content: space-between; width: ${W}px; height: ${H}px; padding: 0 6px 0 3px; box-sizing: border-box; border-radius: 7px; background: #fff; border: 1px solid #d4d4d8; color: #52525b; }
.b.dark span { background: #27272a; border-color: #52525b; color: #d4d4d8; }
.b:hover span, .b[aria-expanded=true] span { background: #f4f4f5; color: #09090b; }
.b.dark:hover span, .b.dark[aria-expanded=true] span { background: #3f3f46; color: #fff; }
.b .chev { width: 8px; height: 8px; flex: none; }
.b[aria-expanded=true] .chev { transform: rotate(180deg); }
.b .mark { width: 16px; height: 16px; margin: 0; flex: none; }
.m { position: fixed; background: var(--bg); border-radius: 12px; box-shadow: 0 0 0 1px var(--edge), 0 10px 28px rgba(20, 22, 30, .2); overflow: hidden; animation: open .12s ease-out; }
.m .list { max-height: 260px; }
.m .all { all: unset; display: flex; align-items: center; gap: 10px; width: 100%; box-sizing: border-box; padding: 10px 16px 11px; border-top: 1px solid var(--line); color: var(--mut); font-size: 13px; cursor: pointer; }
.m .all svg { width: 14px; height: 14px; flex: none; }
.m .all:hover, .m .all:focus { background: var(--soft); color: var(--fg); }
@keyframes open { from { opacity: 0; transform: translateY(-4px); } to { opacity: 1; transform: none; } }
@media (prefers-reduced-motion: reduce) { .m { animation: none; } }
`

  let host = null
  let root = null
  let menu = null // {field, box, q}
  let args = null // {fields, rows, site, busy(), allowed(), onPick, onAll, onOpen}
  let marks = [] // {field, b}
  let timer = null
  let frame = 0
  let back = 0

  function mount() {
    if (host?.isConnected) return
    if (!host) {
      host = document.createElement('dreamshift-autofill-field')
      root = host.attachShadow({ mode: 'closed' })
      const style = el('style')
      style.textContent = CSS
      root.append(style)
      host.setAttribute('popover', 'manual')
    }
    document.documentElement.append(host)
    try { host.showPopover() } catch { /* no Popover API: the fixed position and z-index above */ }
  }

  /** Shows the button in `fields`; the same fields again only take the new rows. */
  function attach(a) {
    const same = args && a.fields.length === args.fields.length && a.fields.every((f, i) => f === args.fields[i])
    args = a
    if (same && host?.isConnected) { if (menu) fill(); place(); return }
    clear()
    args = a
    if (!a.fields.length) return
    mount()
    marks = a.fields.map((field) => {
      const b = el('button', 'b')
      b.hidden = true
      const pill = el('span')
      const chev = glyph('0 0 10 10', line('M1.5 3.2L5 6.8l3.5-3.6', 1.7))
      chev.setAttribute('class', 'chev')
      pill.append(mark(), chev)
      b.append(pill)
      b.title = T('Show logins')
      b.setAttribute('aria-label', T('Show logins'))
      b.setAttribute('aria-haspopup', 'listbox')
      b.setAttribute('aria-expanded', 'false')
      // The page's Tab order stays as it is; ↓ in the field opens the same menu.
      b.tabIndex = -1
      // The field keeps the focus (a page may close its form when the field loses it).
      b.addEventListener('mousedown', (e) => e.preventDefault())
      b.addEventListener('click', (e) => { if (trusted(e)) menu?.field === field ? close() : void open(field) })
      root.append(b)
      return { field, b }
    })
    place()
    timer = setInterval(() => { if (document.visibilityState === 'visible') place() }, 300)
    addEventListener('scroll', soon, true)
    addEventListener('resize', soon)
  }
  const soon = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; place() }) }

  // The prompt opened over a field, or left it: the buttons follow at once.
  ui.parts.changed = () => { if (args) soon() }

  function clear() {
    clearInterval(timer)
    removeEventListener('scroll', soon, true)
    removeEventListener('resize', soon)
    menu = null
    marks = []
    args = null
    if (host) { try { host.hidePopover() } catch {} host.remove() }
    host = null
    root = null
    back = 0
  }

  /** Is the field dark at its place? The first painted background from the field up. */
  function dark(field) {
    for (let e = field, i = 0; e && i < 30; e = e.parentElement || e.getRootNode?.().host, i++) {
      const m = /rgba?\(([\d.]+)[, ]+([\d.]+)[, ]+([\d.]+)(?:[,/ ]+([\d.]+))?/.exec(getComputedStyle(e).backgroundColor)
      if (m && (m[4] === undefined || Number(m[4]) > 0.5)) return 0.299 * m[1] + 0.587 * m[2] + 0.114 * m[3] < 110
    }
    return false
  }

  /** Where the button goes in the field, or null (too small, scrolled away, covered by something else of the page).
   *  A control the site has there itself (show the password, clear) keeps its place: ours goes left of it. */
  function spot(field) {
    if (!field.isConnected) return null
    const r = field.getBoundingClientRect()
    if (r.width < 110 || r.height < 18) return null
    const y = r.top + r.height / 2
    let right = r.right - GAP
    const from = field.getRootNode?.()
    for (let i = 0; i < 4; i++) {
      const x = right - W / 2
      if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) return null
      let taken = null
      for (const px of [right - 3, x, right - W + 3]) {
        // Under the open prompt or its list: not through it.
        if (document.elementsFromPoint(px, y).some((e) => e.nodeName === 'DREAMSHIFT-AUTOFILL')) return null
        const top = (from?.elementsFromPoint?.(px, y) || []).find((e) => e !== host)
        if (!top || top === field || top.contains(field)) continue
        // Something of the field's own box (its label, its icon), or something that covers the field.
        let near = field
        for (let k = 0; k < 4 && near.parentElement; k++) near = near.parentElement
        if (!near.contains(top)) return null
        const c = (top.closest('button, a, [role=button]') || top.closest('svg') || top).getBoundingClientRect()
        if (c.width > 2 && c.width < Math.min(90, r.width / 2) && c.left > r.left + r.width / 2) { taken = c; break }
      }
      if (!taken) return { left: right - W - 4, top: y - (H + 9) / 2 }
      right = taken.left - 4
      if (right - W < r.left + r.width / 3) return null
    }
    return null
  }

  function place() {
    if (!args) return
    // A page that rebuilt itself dropped the host: it comes back, not in a loop.
    if (!host?.isConnected) { if (back++ > 5) return clear(); mount() }
    for (const m of marks) {
      const s = ui.shown() === 'busy' || args.busy?.() ? null : spot(m.field)
      m.b.hidden = !s
      m.b.setAttribute('aria-expanded', String(menu?.field === m.field))
      if (!s) { if (menu?.field === m.field) close(); continue }
      m.b.style.left = `${Math.round(s.left)}px`
      m.b.style.top = `${Math.round(s.top * 2) / 2}px`
      m.b.classList.toggle('dark', dark(m.field))
    }
    if (menu) placeMenu()
  }
  function placeMenu() {
    const r = menu.field.getBoundingClientRect()
    const w = Math.min(Math.max(r.width, 250), 420, innerWidth - 16)
    const box = menu.box
    box.style.width = `${w}px`
    box.style.left = `${Math.max(8, Math.min(r.left, innerWidth - w - 8))}px`
    const h = box.offsetHeight
    const below = innerHeight - r.bottom
    box.style.top = `${below < h + 10 && r.top > below ? Math.max(8, r.top - h - 5) : r.bottom + 5}px`
  }

  /** The rows that match what the person types into the field (never a password). */
  function matching() {
    const q = menu.q.trim().toLowerCase()
    return q ? args.rows.filter((r) => [r.user, r.title].some((v) => String(v || '').toLowerCase().includes(q))) : args.rows
  }
  async function open(field, first = false) {
    if (!args) return
    close()
    const mine = args
    if (args.allowed && !(await args.allowed())) { if (args === mine) clear(); return }
    if (args !== mine || menu || !field.isConnected) return
    args.onOpen?.()
    const box = el('div', 'm')
    box.setAttribute('role', 'dialog')
    box.setAttribute('aria-label', T('Show logins'))
    box.lang = T.lang || 'en'
    box.addEventListener('mousedown', (e) => e.preventDefault())
    box.addEventListener('keydown', onKey, true)
    menu = { field, box, q: '' }
    root.append(box)
    fill()
    place()
    if (first) box.querySelector('button')?.focus({ preventScroll: true })
  }
  function fill() {
    const { box } = menu
    box.textContent = ''
    const list = el('div', 'list')
    list.setAttribute('role', 'listbox')
    rowsInto(list, matching(), { onPick: (r) => { const f = args.onPick; close(); f(r) } })
    if (!args.rows.length) list.append(el('div', 'empty', T('No login for {site}', { site: args.site })))
    const all = el('button', 'all')
    all.append(lens(), el('span', '', T('Search all logins…')))
    all.addEventListener('click', (e) => { if (trusted(e)) { const f = args.onAll; close(); f() } })
    box.append(list, all)
  }
  function close(focus = false) {
    if (!menu) return
    const { field, box } = menu
    menu = null
    box.remove()
    for (const m of marks) m.b.setAttribute('aria-expanded', 'false')
    if (focus) field.focus({ preventScroll: true })
  }

  function onKey(e) {
    if (!trusted(e) || !menu) return
    e.stopPropagation()
    if (e.key === 'Escape') { e.preventDefault(); close(true); return }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const all = [...menu.box.querySelectorAll('button')]
    const i = all.indexOf(root.activeElement) + (e.key === 'ArrowDown' ? 1 : -1)
    if (i < 0) menu.field.focus({ preventScroll: true })
    else all[Math.min(i, all.length - 1)]?.focus()
  }

  // The field's own keys and clicks: ↓ opens the menu and goes into it, Esc closes it, typing narrows it, a click into
  // the field opens it when no prompt shows, a click or focus elsewhere closes it.
  const at = (e) => { const t = e.composedPath?.()[0]; return marks.find((m) => m.field === t) }
  addEventListener('keydown', (e) => {
    if (!args || !trusted(e) || isOurs(e)) return
    const m = at(e)
    if (!m || m.b.hidden) return
    if (e.key === 'ArrowDown' && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
      e.preventDefault()
      e.stopImmediatePropagation()
      if (menu) menu.box.querySelector('button')?.focus({ preventScroll: true })
      else void open(m.field, true)
    } else if (e.key === 'Escape' && menu) {
      e.preventDefault()
      e.stopImmediatePropagation()
      close()
    }
  }, true)
  addEventListener('input', (e) => {
    if (!menu || !trusted(e) || e.composedPath?.()[0] !== menu.field) return
    if (menu.field.type === 'password') return close()
    menu.q = menu.field.value
    if (menu.q && !matching().length) return close()
    fill()
    placeMenu()
  }, true)
  addEventListener('mousedown', (e) => {
    if (!args || !trusted(e) || isOurs(e)) return
    const m = at(e)
    if (m && !m.b.hidden && !ui.shown() && !m.field.value) { if (menu?.field !== m.field) void open(m.field) } else close()
  }, true)
  addEventListener('focusin', (e) => { if (menu && !isOurs(e) && e.composedPath?.()[0] !== menu.field) close() }, true)

  const isOurs = (e) => !!host && e.composedPath?.().includes(host)

  globalThis.__dsAfField = { attach, clear, close, isOurs, shown: () => marks.some((m) => !m.b.hidden) }
})()
