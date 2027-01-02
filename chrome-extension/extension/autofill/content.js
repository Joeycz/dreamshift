// AutoFill in the person's own Chrome, the page's end (docs/passwords.md "AutoFill in Chrome"). It looks at the page
// (detect.js), tells the service worker what the page asks for, and does what it answers: show the prompt
// (prompt.js) and the button in the fields (field.js), fill the step it was given and send it, or show a short notice. The service worker keeps the sign-in of
// each tab (background.js, `af`): which login, which step, for 2 minutes on the same site; the values come from the
// Dreamshift desktop app on this computer after the person's Touch ID, Windows Hello or confirmation, and only to the
// frame that asked.
//
// Where it runs: the top frame, and a frame of the top page's own origin (a sign-in form in a same-origin iframe);
// https only, http only on localhost or a private address of the person's own network; never an opaque origin.
;(() => {
  if (globalThis.__dsAfContent) return
  globalThis.__dsAfContent = true
  const af = globalThis.__dsAf
  const ui = globalThis.__dsAfPrompt
  const button = globalThis.__dsAfField
  if (!af || !ui || !button || typeof chrome === 'undefined' || !chrome.runtime?.id) return

  let top = true
  try { top = window.top === window } catch { top = false }
  if (!top) {
    try { if (window.top.location.origin !== location.origin) return } catch { return }
  }
  // `self.origin`, not `location.origin`: a page served with a sandbox (content of others under this address) has its
  // site's URL but an opaque origin.
  if (self.origin === 'null' || location.origin === 'null') return
  if (!(location.protocol === 'https:' || (location.protocol === 'http:' && af.isOwnAddress(location.hostname)))) return

  let last = ''
  let scans = 0
  let flow = false // the service worker runs a sign-in in this tab: the person's own keys and clicks stop it
  let closedHere = false // the person closed the prompt on this page: not again until the page changes
  let lastUrl = location.href
  let working = false
  let againLeft = 8

  // When this document (the tab's, also from a frame) began: an agent that was in it since then may have left a script.
  let born = 0
  try { born = window.top.performance.timeOrigin } catch {}
  const ask = (msg) => new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage({ type: 'af', ...msg, born }, (r) => { void chrome.runtime.lastError; resolve(r || null) })
    } catch { resolve(null) }
  })

  // Also on a page with nothing to fill: a page an agent was in counts as gone once another one is here (background.js).
  if (top) void ask({ op: 'here' })

  ui.parts.askIcons = async (ids) => (await ask({ op: 'icons', ids }))?.icons || {}

  const signature = (s) => [s.kind, s.user ? 'u' : '', s.pass ? 'p' : '', s.otp.length, s.authenticator ? 'a' : '', s.account, location.pathname].join('|')

  /** The button in this step's fields (field.js) with the logins the service worker named; none where there is
   *  nothing to offer, and none while a sign-in runs by itself. */
  function fields(s, r) {
    // A split code has one box per digit, too small for a button: the prompt offers it.
    const at = s.split ? [] : [s.user, s.pass, ...s.otp].filter(Boolean)
    const opts = { site: r.site, mode: s.kind === 'otp' ? 'code' : 'login' }
    button.attach({
      fields: at,
      rows: r.rows || [],
      site: r.site,
      onPick: (row) => void pick(row),
      // Hidden while a sign-in runs by itself.
      busy: () => flow || working,
      // The service worker says whether this tab is still the person's own (not one an agent drives now).
      allowed: async () => !!(await ask({ op: 'open' }))?.ok,
      // The menu takes the prompt's place: it does not come back on this page by itself.
      onOpen: () => { closedHere = true; if (ui.shown()) ui.hide() },
      onAll: () => prompt({ rows: r.rows || [], ...opts, open: true }),
    })
  }
  function prompt(o) {
    ui.show({
      ...o,
      onPick: (row) => void pick(row),
      onClose: () => { closedHere = true; void ask({ op: 'closed' }) },
      onSearch: async (q) => (await ask({ op: 'search', q }))?.rows || [],
    })
  }

  async function check() {
    if (working || scans > 400) return
    if (location.href !== lastUrl) { lastUrl = location.href; closedHere = false }
    const s = af.scan(document)
    const sig = signature(s)
    if (sig === last) return
    last = sig
    scans++
    if (!s.kind || s.kind === 'signup' || s.kind === 'change') {
      if (ui.shown() === 'prompt') ui.hide()
      button.clear()
      // Nothing to fill here: after the last step, or once the sign-in ended, the status line goes (it stayed on
      // "Signing in…" over Microsoft's "Stay signed in?" and Google's next page).
      if (!s.kind && flow) {
        void ask({ op: 'page', kind: null }).then((r) => {
          if (!r?.flow) flow = false
          if ((!r?.flow || r.done) && ui.shown() === 'busy') ui.hide()
        })
      }
      return
    }
    if (flow && ui.shown() === 'busy') ui.advance(s.kind)
    const r = await ask({ op: 'page', kind: s.kind, account: s.account, authenticator: s.authenticator, split: s.split, top })
    await act(r, s)
  }

  async function act(r, s) {
    if (!r) return
    flow = !!r.flow
    // No login for this site: the button still leads to the search over all of them.
    if (r.act === 'none' && r.field) fields(s, r)
    if (r.act === 'prompt') {
      if (!r.rows?.length) return
      fields(s, r)
      if (!closedHere) prompt({ rows: r.rows, site: r.site, mode: r.mode, focus: !typedYet })
    } else if (r.act === 'fill') {
      await fill(r, s)
    } else if (r.act === 'notice') {
      ui.notice({ title: r.title, detail: r.detail || '' })
    } else if (r.act === 'busy') {
      ui.busy({ row: r.row, text: r.text, steps: r.steps || [], now: r.now || '', onStop: () => void ask({ op: 'stop' }) })
    } else if (r.act === 'hide') {
      ui.hide()
    }
    // The page has not moved on yet: ask again in a moment even if it does not change.
    if (r.again && againLeft-- > 0) setTimeout(() => { last = ''; void check() }, r.again)
  }

  async function pick(row) {
    const s = af.scan(document)
    if (!s.kind || s.kind === 'signup' || s.kind === 'change') return ui.hide()
    button.close()
    ui.busy({ row, text: 'Confirm on this computer…', steps: [], onStop: () => void ask({ op: 'stop' }) })
    const r = await ask({ op: 'pick', vault: row.vault, id: row.id, kind: s.kind, account: s.account, authenticator: s.authenticator, split: s.split, top })
    if (!r || r.act !== 'fill') { if (r) await act(r, s); else ui.hide(); return }
    await fill(r, af.scan(document))
  }

  /** Puts the values the service worker gave into this step's fields, then sends the step when it said so. */
  async function fill(r, s) {
    const v = r.values || {}
    working = true
    let field = null
    try {
      if ((s.kind === 'login' || s.kind === 'password') && v.password) {
        if (s.kind === 'login' && s.user && v.username && s.user.value !== v.username) af.put(s.user, v.username)
        af.put(s.pass, v.password)
        field = s.pass
      } else if (s.kind === 'username' && v.username) {
        af.put(s.user, v.username)
        field = s.user
      } else if (s.kind === 'otp' && v.code) {
        af.putCode(s.otp, v.code)
        field = s.otp[s.otp.length - 1]
      }
      if (!field) { ui.hide(); return }
      if (r.busy) ui.busy({ row: r.busy.row, text: r.busy.text, steps: r.busy.steps || [], now: r.busy.now || '', onStop: () => void ask({ op: 'stop' }) })
      else ui.hide()
      let sent = 'no'
      if (r.submit) sent = await af.send(field, r.site)
      await ask({ op: 'did', kind: s.kind, sent })
      if (sent === 'elsewhere') ui.notice({ title: 'Filled, not sent', detail: 'This form sends to another site. Check the page, then sign in yourself.' })
      else if (sent === 'notsignin') ui.notice({ title: 'Filled, not sent', detail: 'This page asks for the password to confirm something, not to sign in. Check it, then send it yourself.' })
      else if (sent === 'none' && r.submit) ui.notice({ title: 'Filled, not sent', detail: 'No sign-in button for this step. Check the page, then continue yourself.' })
      else if (!r.submit) ui.hide()
    } finally {
      working = false
      last = ''
      // The next step can come without a new page (Google, Microsoft): look again soon.
      setTimeout(() => void check(), 400)
    }
  }

  // The person's own typing or clicking in the page ends an automatic sign-in (it never fights the person).
  let typedYet = false
  const mine = (e) => e.isTrusted && !ui.isOurs(e) && !button.isOurs(e)
  addEventListener('keydown', (e) => {
    if (!mine(e)) return
    const t = e.composedPath?.()[0]
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) typedYet = true
    if (flow && !working) { flow = false; void ask({ op: 'stop' }) }
  }, true)
  addEventListener('mousedown', (e) => {
    if (!mine(e) || !flow || working) return
    const t = e.composedPath?.()[0]
    if (t && t.closest?.('button, a, input, select, [role=button], label')) { flow = false; void ask({ op: 'stop' }) }
  }, true)

  // Look again when the page changes (single-page sign-ins), with a short pause so a page that builds itself is
  // read once, not on every change.
  let timer = null
  const soon = (ms = 250) => { clearTimeout(timer); timer = setTimeout(() => void check(), ms) }
  new MutationObserver((list) => {
    const ours = (n) => n.nodeName === 'DREAMSHIFT-AUTOFILL' || n.nodeName === 'DREAMSHIFT-AUTOFILL-FIELD'
    if (list.every((m) => m.type === 'childList' && [...m.addedNodes, ...m.removedNodes].every(ours))) return
    soon()
  }).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class', 'hidden', 'type', 'aria-hidden', 'disabled'] })
  addEventListener('focusin', () => soon(50), true)
  addEventListener('pageshow', () => { last = ''; soon(50) })
  setInterval(() => { if (location.href !== lastUrl) { last = ''; soon(50) } }, 500)
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { last = ''; soon(50) } })
  soon(document.readyState === 'complete' ? 50 : 300)
})()
