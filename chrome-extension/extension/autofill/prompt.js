// The sign-in prompt at the top centre of the page (docs/passwords.md "AutoFill in Chrome"): a card with our mark,
// the login's title and account, "Sign in" and ✕, and a tab "More logins ⌄" joined to it below, which opens a searchable list.
// A closed shadow root in the browser's top layer (Popover API), its own styles from `all: initial`, so the page can
// neither style it nor read it. Only the person's real input (isTrusted) acts. The page never gets a password here: the
// rows hold titles, usernames and sites, and a pick goes to the extension's service worker (content.js). The button in
// the fields and its menu (field.js) take their looks and rows from here (`parts`); the words are in texts.js.
;(() => {
  if (globalThis.__dsAfPrompt) return
  const T = globalThis.__dsAfT || ((s) => s)

  // Colours (design/tokens.json) and rows, shared with field.js.
  const BASE = `
* { box-sizing: border-box; }
.w, .m { --fg: #09090b; --mut: #52525b; --ter: #71717a; --line: #e4e4e7; --bg: #fff; --soft: #f4f4f5; --sel: #f4f4f5; --act: #18181b; --on: #fafafa; --warn: #b45309; --edge: rgba(9, 9, 11, .10);
  font: 400 14px/1.3 Geist, -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, system-ui, sans-serif; color: var(--fg); -webkit-font-smoothing: antialiased; text-align: left; }
@media (prefers-color-scheme: dark) { .w, .m { --fg: #fafafa; --mut: #a1a1aa; --ter: #8b8b94; --line: #27272a; --bg: #18181b; --soft: #27272a; --sel: #27272a; --act: #fafafa; --on: #18181b; --warn: #f59e0b; --edge: rgba(255, 255, 255, .14); } }
button { font: inherit; color: inherit; cursor: pointer; }
.list { max-height: 312px; overflow: auto; padding: 6px; scrollbar-width: thin; }
.sec { font-size: 12px; color: var(--ter); padding: 8px 10px 4px; }
.r { all: unset; display: flex; gap: 11px; align-items: center; padding: 7px 10px; width: 100%; box-sizing: border-box; cursor: pointer; border-radius: 8px; }
.r.on, .r:hover, .r:focus { background: var(--sel); }
.t { flex: 1; min-width: 0; }
.l1, .l2 { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.l1 { font-weight: 500; }
.l2 { font-size: 12.5px; color: var(--mut); direction: ltr; }
.ico { width: 32px; height: 32px; border-radius: 8px; flex: none; display: grid; place-items: center; font-weight: 600; font-size: 15px; color: #fff; position: relative; }
.ico.pic { background: #fff; box-shadow: inset 0 0 0 1px rgba(0, 0, 0, .1); }
.ico canvas { width: 20px; height: 20px; display: block; }
.ico .star { position: absolute; right: -4px; bottom: -4px; width: 15px; height: 15px; color: #f5b301; }
.empty { padding: 10px 10px 12px; color: var(--mut); font-size: 13px; }
`

  const CSS = `
:host { all: initial; position: fixed !important; inset: 12px auto auto 50% !important; transform: translateX(-50%) !important; z-index: 2147483647 !important; margin: 0 !important; padding: 0 !important; border: 0 !important; background: transparent !important; overflow: visible !important; width: auto !important; height: auto !important; max-width: none !important; max-height: none !important; color-scheme: light dark; }
${BASE}
/* One soft shadow around the card and its tab together. */
.w { filter: drop-shadow(0 1px 1px rgba(20, 22, 30, .10)) drop-shadow(0 6px 12px rgba(20, 22, 30, .15)); width: 388px; max-width: calc(100vw - 24px); animation: in .22s cubic-bezier(.2, .9, .3, 1.1); }
@media (prefers-reduced-motion: reduce) { .w { animation: fade .12s linear; } }
@keyframes in { from { opacity: 0; transform: translateY(-14px); } to { opacity: 1; transform: none; } }
@keyframes fade { from { opacity: 0; } to { opacity: 1; } }
/* A redraw of the open prompt (the list opens, the next step starts) does not slide in again. */
.w.still { animation: none; }
/* The card: one hairline, the app's soft corners, the action in the app's own ink. */
.pill { position: relative; z-index: 2; min-height: 60px; border-radius: 20px; background: var(--bg); display: flex; align-items: center; padding: 10px 11px 10px 13px; box-shadow: 0 0 0 1px var(--edge); }
.pill.tap { cursor: pointer; }
.note.pill { box-shadow: 0 0 0 1.5px var(--warn); }
.mark { width: 36px; height: 36px; flex: none; margin-right: 12px; }
.pill .l1 { font-size: 14.5px; line-height: 19px; font-weight: 600; }
.pill .l2 { font-size: 13px; line-height: 17px; }
.note .l1, .note .l2 { white-space: normal; overflow: visible; }
.go { display: inline-flex; align-items: center; gap: 7px; flex: none; margin-left: 12px; height: 34px; padding: 0 13px 0 11px; background: var(--act); border: 0; border-radius: 11px; color: var(--on); font-size: 13.5px; font-weight: 600; white-space: nowrap; outline: none; }
.go svg { width: 14px; height: 14px; flex: none; }
.pill.tap:hover .go { opacity: .88; }
.x { display: grid; place-items: center; flex: none; width: 30px; height: 30px; margin-left: 4px; padding: 0; background: none; border: 0; border-radius: 8px; color: var(--ter); outline: none; }
.x svg { width: 10px; height: 10px; }
.x:hover { background: var(--soft); color: var(--fg); }
/* Focus starts on "Sign in" without a ring (Return works at once); Tab shows where it goes. */
.keys .go:focus, .keys .x:focus, .keys .tab:focus { outline: 2px solid var(--ter); outline-offset: 2px; }
/* The tab below it, one shape with the card: it covers the card's line where they meet, and the line runs on along its
   curved shoulders (the two svg pieces) and its bottom. */
.tab { display: flex; width: max-content; max-width: 100%; height: 28px; margin: 0 auto; padding: 0; background: none; border: 0; border-radius: 10px; position: relative; z-index: 3; color: var(--mut); font-size: 12.5px; font-weight: 500; outline: none; }
.tab > svg { width: 30px; height: 29px; flex: none; overflow: visible; }
.tab > svg:last-child { transform: scaleX(-1); }
.tab .in { display: flex; align-items: center; gap: 6px; height: 28px; padding: 0 2px 3px; margin: 0 -.5px; background: var(--bg); box-shadow: 0 1px 0 var(--edge); min-width: 0; white-space: nowrap; }
.tab .in svg { width: 10px; height: 10px; flex: none; }
button.tab.open .in svg { transform: rotate(180deg); }
button.tab:hover { color: var(--fg); }
.dd { margin-top: 8px; background: var(--bg); border-radius: 16px; box-shadow: 0 0 0 1px var(--edge); overflow: hidden; }
.sh { display: flex; gap: 9px; align-items: center; padding: 11px 16px; border-bottom: 1px solid var(--line); color: var(--ter); }
.sh svg { width: 14px; height: 14px; flex: none; }
.sh input { all: unset; flex: 1; font: inherit; color: var(--fg); min-width: 0; }
.sh input::placeholder { color: var(--ter); }
.live { background: none; color: var(--mut); padding: 0 4px; font-weight: 500; cursor: default; }
.shim { background: linear-gradient(90deg, currentColor 35%, transparent 50%, currentColor 65%) 100% 0 / 300% 100%; background-clip: text; -webkit-background-clip: text; -webkit-text-fill-color: transparent; animation: shim 1.6s linear infinite; }
@keyframes shim { to { background-position: 0 0; } }
@media (prefers-reduced-motion: reduce) { .shim { animation: none; background: none; -webkit-text-fill-color: currentColor; } }
.steps span.now { color: var(--fg); font-weight: 600; }
.steps span.done { color: var(--fg); font-weight: 400; }
`

  let host = null
  let root = null
  let state = null
  const PALETTE = ['#4f46e5', '#0891b2', '#16a34a', '#ca8a04', '#dc2626', '#9333ea', '#0d9488', '#ea580c', '#475569']
  const colorOf = (s) => { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return PALETTE[h % PALETTE.length] }
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e }
  /** An SVG from a nested list [tag, attributes, ...children]: no innerHTML, which a page's Trusted Types may refuse. */
  function draw([tag, attrs = {}, ...kids]) {
    const e = document.createElementNS('http://www.w3.org/2000/svg', tag)
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v)
    for (const k of kids) e.append(draw(k))
    return e
  }
  const line = (d, w = 2.6) => ['path', { d, fill: 'none', stroke: 'currentColor', 'stroke-width': w, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }]
  const glyph = (box, ...kids) => draw(['svg', { viewBox: box, 'aria-hidden': 'true' }, ...kids])
  const cross = () => glyph('0 0 12 12', line('M1.6 1.6l8.8 8.8M10.4 1.6l-8.8 8.8', 2.3))
  const down = () => glyph('0 0 12 12', line('M1.8 4l4.2 4.2L10.2 4', 2.2))
  const lens = () => glyph('0 0 16 16', ['circle', { cx: 7, cy: 7, r: 5, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8 }], line('M11 11l3.6 3.6', 1.8))
  const star = () => { const g = glyph('0 0 16 16', ['path', { d: 'M8 .9l2.1 4.5 4.9.6-3.6 3.4.9 4.9L8 11.9l-4.3 2.4.9-4.9L1 6l4.9-.6z', fill: 'currentColor', stroke: 'var(--bg)', 'stroke-width': 1.4 }]); g.setAttribute('class', 'star'); return g }
  /** A key. */
  const key = () => glyph('0 0 16 16', ['circle', { cx: 5.2, cy: 10.8, r: 3.4, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8 }], line('M7.7 8.3L14 2M11.2 4.8l2.3 2.3', 1.8))
  /** Our mark, the app's icon (kit/assets/logo.svg: the dark planet before its sun, in the rounded square). */
  function mark() {
    const s = draw(['svg', { viewBox: '0 0 100 100', 'aria-hidden': 'true' },
      ['defs', {},
        ['clipPath', { id: 'c' }, ['rect', { width: 100, height: 100, rx: 24 }]],
        ['radialGradient', { id: 'g', cx: '68%', cy: '28%', r: '92%' }, ['stop', { offset: '0', 'stop-color': '#fff5c4' }], ['stop', { offset: '.18', 'stop-color': '#ffc24d' }], ['stop', { offset: '.44', 'stop-color': '#f56e1e' }], ['stop', { offset: '.74', 'stop-color': '#ba3410' }], ['stop', { offset: '1', 'stop-color': '#4a1109' }]]],
      ['g', { 'clip-path': 'url(#c)' },
        ['rect', { width: 100, height: 100, fill: 'url(#g)' }],
        ['circle', { cx: 33, cy: 77, r: 48, fill: '#090b12', stroke: '#ffa436', 'stroke-width': 2 }]]])
    s.setAttribute('class', 'mark')
    return s
  }
  /** The tab's left shoulder; the right one is its mirror image. The line is the curve alone. */
  const shoulder = () => glyph('0 0 30 29',
    ['path', { d: 'M0 0C9 0 12.5 5 15.5 13.5C18.5 22.5 21 28 30 28V0z', fill: 'var(--bg)' }],
    ['path', { d: 'M0 .5C9 .5 12 5.5 15 14C18 23 21 28.5 30 28.5', fill: 'none', stroke: 'var(--edge)', 'stroke-width': 1 }])
  function tabOf(tag, ...inner) {
    const tab = el(tag, 'tab')
    const box = el('span', 'in')
    box.append(...inner)
    tab.append(shoulder(), box, shoulder())
    return tab
  }
  function crossButton(label, act) {
    const x = el('button', 'x')
    x.append(cross())
    x.title = `${label} (Esc)`
    x.setAttribute('aria-label', label)
    x.addEventListener('click', (e) => { if (trusted(e)) { e.stopPropagation(); act() } })
    return x
  }
  /** A new drawing in place of the last one; only the first one slides in. */
  function panel(role) {
    let was = false
    for (const n of [...root.children]) if (n.tagName !== 'STYLE') { was = true; n.remove() }
    const w = el('div', was ? 'w still' : 'w')
    w.setAttribute('role', role)
    w.lang = T.lang || 'en'
    w.addEventListener('keydown', (e) => { if (e.key === 'Tab') w.classList.add('keys') }, true)
    return w
  }

  function mount() {
    if (host?.isConnected) return
    host = document.createElement('dreamshift-autofill')
    root = host.attachShadow({ mode: 'closed' })
    const style = el('style')
    style.textContent = CSS
    root.append(style)
    // The top layer: above the page's own dialogs and anything with a z-index.
    host.setAttribute('popover', 'manual')
    document.documentElement.append(host)
    try { host.showPopover() } catch { /* no Popover API: the fixed position and z-index above */ }
    // A page that removes or hides it gets it back once (not in a loop).
    let back = 0
    new MutationObserver(() => {
      if (!state || host.isConnected || back++ > 3) return
      document.documentElement.append(host)
      try { host.showPopover() } catch {}
    }).observe(document.documentElement, { childList: true })
  }
  const trusted = (e) => e.isTrusted === true

  // The website logos the service worker found in Chrome's own store (worker.js `icons`), by row. A canvas, not an
  // <img>: a page's Content Security Policy has no say in it.
  const pics = new Map() // 'vault/id' -> ImageBitmap, or the time it was last asked for without one
  const idOf = (r) => `${r.vault}/${r.id}`
  function paint(box, bmp) {
    const c = el('canvas')
    c.width = c.height = 40
    const g = c.getContext('2d')
    g.imageSmoothingQuality = 'high'
    g.drawImage(bmp, 0, 0, 40, 40)
    box.firstChild?.nodeType === 3 && box.firstChild.remove()
    box.style.background = ''
    box.classList.add('pic')
    box.prepend(c)
  }
  /** Puts the logos into the letter tiles `boxes` (row id -> tile); a site without one keeps its letter. */
  async function logos(boxes) {
    const ids = [...boxes.keys()].filter((id) => !(pics.get(id) instanceof ImageBitmap) && !(Date.now() - pics.get(id) < 3000))
    if (!ids.length || !parts.askIcons) return
    for (const id of ids) pics.set(id, Date.now())
    const got = await parts.askIcons(ids).catch(() => ({}))
    await Promise.all(ids.map(async (id) => {
      if (typeof got[id] !== 'string') return
      try {
        const bmp = await createImageBitmap(new Blob([Uint8Array.from(atob(got[id]), (c) => c.charCodeAt(0))], { type: 'image/png' }))
        pics.set(id, bmp)
        // The list may have been drawn again meanwhile: the tile that shows now.
        const box = shownTiles.get(id)
        if (box && !box.classList.contains('pic')) paint(box, bmp)
      } catch { /* no picture: the letter stays */ }
    }))
  }
  let shownTiles = new Map()

  function icon(row) {
    const box = el('div', 'ico')
    box.style.background = colorOf(row.site || row.title)
    box.textContent = (row.title || row.site || '?').trim().charAt(0).toUpperCase()
    const bmp = pics.get(idOf(row))
    if (bmp instanceof ImageBitmap) paint(box, bmp)
    if (row.favorite) box.append(star())
    return box
  }
  /** Title and account. Without an account (a protected vault before its first unlock here), or where another row
   *  reads the same, the vault's name tells which login it is. */
  function lines(row, among = []) {
    const t = el('div', 't')
    t.append(el('div', 'l1', row.title || row.site))
    const twin = among.some((r) => r !== row && r.title === row.title && r.user === row.user)
    const sub = [row.user, !row.user || twin ? row.vaultName : ''].filter(Boolean).join(' · ')
    if (sub) t.append(el('div', 'l2', sub))
    return t
  }
  /** The rows of a list with their section names; `onPick(row)` on a click. */
  function rowsInto(box, rows, { sel = -1, sectionOf, onPick }) {
    box.textContent = ''
    let section = ''
    const tiles = new Map()
    rows.forEach((r, i) => {
      const sec = sectionOf?.(r) || ''
      if (sec !== section) { box.append(el('div', 'sec', sec)); section = sec }
      const b = el('button', `r${i === sel ? ' on' : ''}`)
      b.setAttribute('role', 'option')
      b.setAttribute('aria-selected', String(i === sel))
      const tile = icon(r)
      tiles.set(idOf(r), tile)
      b.append(tile, lines(r, rows))
      b.addEventListener('click', (e) => { if (trusted(e)) onPick(r) })
      box.append(b)
    })
    shownTiles = tiles
    void logos(tiles)
  }

  /**
   * Shows the prompt. `rows` ranked (the first is offered), `site` the registrable domain, `mode` 'login' or 'code'.
   * `onPick(row)` runs on Sign in / a pick, `onClose()` on ✕ or Esc, `onSearch(q)` resolves more rows (all logins);
   * `open`: with the list and its search open (the field menu's "Search all logins…").
   */
  function show({ rows, site, mode = 'login', onPick, onClose, onSearch, focus = true, open = false }) {
    mount()
    state = { rows, site, mode, onPick, onClose, onSearch, open, sel: 0, q: '', found: null }
    render()
    if (focus && !open) setTimeout(() => root?.querySelector('.go')?.focus({ preventScroll: true }), 30)
  }

  function render() {
    const s = state
    const w = panel('dialog')
    w.setAttribute('aria-label', T('Dreamshift sign-in'))
    const first = s.rows[0]
    if (first) {
      const pill = el('div', 'pill tap')
      const go = el('button', 'go')
      go.append(key(), el('span', '', T(s.mode === 'code' ? 'Fill code' : 'Sign in')))
      go.title = `${go.textContent} (Return)`
      // The whole card signs in, not only the word.
      pill.addEventListener('click', (e) => { if (trusted(e)) s.onPick(first) })
      pill.append(mark(), lines(first, s.rows), go, crossButton(T('Close'), close))
      w.append(pill)
    }
    // The tab stays where it is and closes the list again (without a login of this site there is no card to go back to:
    // the list has its own ✕).
    if (first) {
      const tab = tabOf('button', el('span', '', T('More logins')), down())
      tab.classList.toggle('open', s.open)
      tab.title = `${T('More logins')} (${s.open ? 'Esc' : '↓'})`
      tab.setAttribute('aria-expanded', String(s.open))
      tab.addEventListener('click', (e) => { if (trusted(e)) { if (state.open) closeList(); else openList() } })
      w.append(tab)
    }
    if (s.open) w.append(list())
    w.addEventListener('keydown', onKey, true)
    root.append(w)
    parts.changed?.()
  }

  function visibleRows() {
    const s = state
    const q = s.q.trim().toLowerCase()
    const base = s.found && q ? s.found : s.rows
    const hit = (r) => !q || [r.title, r.user, r.site, r.vaultName].some((v) => String(v || '').toLowerCase().includes(q))
    return base.filter(hit)
  }

  function list() {
    const s = state
    const dd = el('div', 'dd')
    const sh = el('div', 'sh')
    const inp = el('input')
    inp.placeholder = T('Search')
    inp.setAttribute('aria-label', T('Search logins'))
    inp.value = s.q
    inp.addEventListener('input', (e) => {
      if (!trusted(e)) return
      s.q = inp.value
      s.sel = 0
      fill(box)
      if (s.onSearch && s.q.trim().length >= 2) {
        const q = s.q
        void s.onSearch(q).then((more) => { if (state === s && s.q === q) { s.found = more; fill(box) } }).catch(() => {})
      }
    })
    sh.append(lens(), inp)
    if (!s.rows.length) sh.append(crossButton(T('Close'), close))
    const box = el('div', 'list')
    box.setAttribute('role', 'listbox')
    dd.append(sh, box)
    fill(box)
    setTimeout(() => inp.focus({ preventScroll: true }), 0)
    return dd
  }

  function fill(box) {
    const s = state
    const rows = visibleRows()
    const q = s.q.trim()
    rowsInto(box, rows, {
      sel: s.sel,
      onPick: s.onPick,
      sectionOf: (r) => (q ? T('Found') : r.suggested ? T(s.mode === 'code' ? 'One-time codes for {site}' : 'Suggestions for {site}', { site: s.site }) : T('All logins')),
    })
    if (!rows.length) box.append(el('div', 'empty', s.rows.length || q ? T('No logins found') : T('No login for {site}', { site: s.site })))
  }

  function openList() {
    state.open = true
    render()
  }
  /** Back to the card alone; `focus`: the keys go back to "Sign in". */
  function closeList(focus = true) {
    const s = state
    if (!s?.open) return
    if (!s.rows.length) return close()
    s.open = false
    s.q = ''
    s.found = null
    s.sel = 0
    render()
    if (focus) root.querySelector('.go')?.focus({ preventScroll: true })
  }
  // A click into the page closes the open list, like any menu.
  addEventListener('mousedown', (e) => { if (trusted(e) && state?.open && !isOurs(e)) closeList(false) }, true)
  function close() {
    const s = state
    hide()
    s?.onClose?.()
  }

  function onKey(e) {
    if (!trusted(e) || !state) return
    const s = state
    e.stopPropagation()
    if (e.key === 'Escape') {
      e.preventDefault()
      if (s.open) closeList(); else close()
      return
    }
    if (!s.open) {
      if (e.key === 'ArrowDown') { e.preventDefault(); openList() }
      return
    }
    const rows = visibleRows()
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      s.sel = Math.max(0, Math.min(rows.length - 1, s.sel + (e.key === 'ArrowDown' ? 1 : -1)))
      fill(root.querySelector('.list'))
      root.querySelector('.r.on')?.scrollIntoView({ block: 'nearest' })
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (rows[s.sel]) s.onPick(rows[s.sel])
    }
  }

  /** While a sign-in runs: the login, what happens now, and in the tab the steps (Email, Password, Code). ✕ stops it. */
  function busy({ row, text, steps = [], now = '', onStop }) {
    mount()
    state = { rows: [row], busy: true, onClose: onStop, args: { row, text, steps, now, onStop } }
    const w = panel('status')
    const pill = el('div', 'pill')
    pill.append(mark(), lines(row))
    const word = el('span', 'shim', T(text))
    if (steps.length) {
      const go = el('span', 'go live')
      go.append(word)
      pill.append(go)
    }
    pill.append(crossButton(T('Stop'), close))
    w.append(pill)
    if (steps.length) {
      const at = steps.indexOf(now)
      const parts = []
      steps.forEach((x, i) => {
        parts.push(el('span', i < at ? 'done' : i === at ? 'now' : '', `${i < at ? '✓ ' : ''}${T(x)}`))
        if (i < steps.length - 1) parts.push(el('span', '', '›'))
      })
      const tab = tabOf('div', ...parts)
      tab.classList.add('steps')
      w.append(tab)
    } else w.append(tabOf('div', word))
    w.addEventListener('keydown', (e) => { if (trusted(e) && e.key === 'Escape') close() }, true)
    root.append(w)
  }

  /** The page moved on to the next step while the sign-in runs (the value is still on its way): that step shows now
   *  (the names of steps.js `stepName`). */
  const STEP = { username: 'Email', password: 'Password', otp: 'Code', login: 'Sign in' }
  function advance(kind) {
    const a = state?.busy && state.args
    const now = STEP[kind]
    if (!a || !now || !a.steps.includes(now) || a.now === now) return
    busy({ ...a, now, text: kind === 'otp' ? 'Entering code…' : 'Signing in…' })
  }

  /** A short message ("Go to the sign-in page to continue"), with ✕; goes by itself after `ms`. */
  function notice({ title, detail = '', ms = 12_000 }) {
    mount()
    state = { rows: [], notice: true }
    const w = panel('alert')
    const pill = el('div', 'pill note')
    const t = el('div', 't')
    t.append(el('div', 'l1', T(title)))
    if (detail) t.append(el('div', 'l2', T(detail)))
    pill.append(mark(), t, crossButton(T('Close'), hide))
    w.append(pill)
    root.append(w)
    const mine = state
    setTimeout(() => { if (state === mine) hide() }, ms)
  }

  function hide() {
    state = null
    if (host) { try { host.hidePopover() } catch {} host.remove() }
    host = null
    root = null
    parts.changed?.()
  }

  const shown = () => (state ? (state.busy ? 'busy' : state.notice ? 'notice' : 'prompt') : '')
  /** Whether an event came from inside the prompt (the page's own keys and clicks stop a running sign-in, ours not). */
  const isOurs = (e) => !!host && e.composedPath?.().includes(host)

  /** What field.js draws with; it sets `changed`, called when the prompt opens, grows or goes. */
  const parts = { T, BASE, el, mark, glyph, line, lens, rowsInto, trusted }

  globalThis.__dsAfPrompt = { show, busy, advance, notice, hide, shown, isOurs, parts }
})()
