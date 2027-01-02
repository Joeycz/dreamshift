// AutoFill in the person's own Chrome, the service worker's end (docs/passwords.md "AutoFill in Chrome"). It keeps the
// sign-in of each tab (steps.js) and asks the unlocker for logins and values: the Dreamshift desktop app on this
// computer, on the same loopback port as its Chrome relay (electron/chromerelay.cjs, `/autofill/v1/<op>`, only for this
// extension's origin). The app opens the computer's own copy of the vault there, after Touch ID, Windows Hello or its
// confirmation (electron/autofill.cjs): the server never sees a value of this path, and a value goes only to the frame
// that asked for it.
//
// The app knows this Chrome by the bridge token it was connected with: `hello` gives a nonce, `session` takes
// HMAC(token, "taskdesk-autofill-v1|nonce|127.0.0.1:<port>") and the app has the server check it
// (POST /api/passwords/chrome-proof), so another program on this computer cannot ask the app for logins. And the other
// way round: `session` carries this worker's own nonce (`cnonce`), and only the server that holds the token can answer
// it (`counter`, autofillCounter), so a program that took the app's port while the app was closed gets no page address
// beyond the first and can put no values of its own into a page.
//
// Tabs an agent drives (background.js `agentTab`: the debugger attached, a tab an agent opened or was shared, or one it
// touched in the last minute), and a page an agent was in until it is loaded again, get nothing: no prompt, no list, no fill. An agent could otherwise press the prompt's
// button over the DevTools Protocol and have the person's yes fill a page it controls.
import { decide, justFilled, lastSent, onSite, rankRows, start, stepName, stepped, stepsOf, STUCK } from './steps.js'

const LABEL = 'taskdesk-autofill-v1'
const APP_LABEL = 'taskdesk-autofill-app-v1'
// A page's rescans (the content script looks again as the page changes) share one list; a switch changed in Settings
// counts from the next page on.
const LIST_MS = 5_000
// The app proves itself again after this long; a sign-in (2 minutes) seldom meets it, and then the app asks once more.
const SESSION_MS = 10 * 60_000
// Website logos of the rows, from Chrome's own store of the sites this browser has been on (the `favicon` permission):
// read on this computer, no request to the site or to a logo service, which would learn the person's accounts.
const ICON_ROWS = 40
const ICON_MAX = 64 * 1024

async function hmacHex(token, text) {
  const enc = new TextEncoder()
  const key = await crypto.subtle.importKey('raw', enc.encode(String(token)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(text))
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('')
}
/** The answer to the app's nonce: HMAC-SHA256 with the bridge token, as hex (the server checks the same,
 *  server/pwautofill.ts autofillProof). */
export const autofillProof = (token, nonce, hostPort) => hmacHex(token, `${LABEL}|${nonce}|${hostPort}`)
/** What the real app brings back for this worker's own nonce: only the server, which holds the token, makes it
 *  (server/pwautofill.ts autofillCounter). */
export const autofillCounter = (token, cnonce, nonce, hostPort) => hmacHex(token, `${APP_LABEL}|${cnonce}|${nonce}|${hostPort}`)
/** The page's origin (scheme://host:port), all the app and the server get of its address: never the path or query. */
export function originOf(url) {
  try {
    const u = new URL(String(url))
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.origin : ''
  } catch {
    return ''
  }
}
/** The hosts whose logo stands for a login of `site`, in the order they are tried. `host` is the page's own, used only
 *  when it belongs to that site. */
export function iconHosts(site, host = '') {
  const s = String(site || '').toLowerCase().replace(/:\d+$/, '')
  if (!/^[a-z0-9.-]{1,253}$/.test(s)) return []
  const name = /[a-z]/.test(s) && s.includes('.')
  return [...new Set([...(onSite(host, s) ? [host] : []), s, ...(name ? [`www.${s}`, `accounts.${s}`, `login.${s}`, `app.${s}`] : [])])]
}
/** Chrome's stored logo of a host as PNG bytes; a host it does not know gets its blank one. */
async function storedIcon(host) {
  const r = await fetch(`${chrome.runtime.getURL('/_favicon/')}?pageUrl=${encodeURIComponent(`https://${host}/`)}&size=64`)
  return r.ok ? new Uint8Array(await r.arrayBuffer()) : null
}
const base64 = (bytes) => { let s = ''; for (const b of bytes) s += String.fromCharCode(b); return btoa(s) }
const randomHex = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, '0')).join('')

/** The app's address for AutoFill, from the relay address this Chrome was connected with; '' without a relay (a
 *  Dreamshift service on this computer only, without the desktop app: no unlocker here). */
export function unlockerBase(server) {
  const m = /^ws:\/\/127\.0\.0\.1:(\d{4,5})\/chromebridge\/v2$/.exec(String(server || '').trim())
  return m ? `http://127.0.0.1:${m[1]}/autofill/v1` : ''
}

/**
 * `agentTab(tabId, born)`: whether an agent drives that tab now, did a moment ago, or was in the document that began at
 * `born` (background.js); such a tab gets nothing.
 */
export function createAutofill({ getCfg, now = () => Date.now(), fetchImpl = (...a) => fetch(...a), storage = chrome.storage.session, agentTab = () => false, iconOf = storedIcon }) {
  // Only in memory, and gone with the bridge (bridgeGone): whoever answers on the app's port after that proves itself
  // again before it gets an address or may answer.
  let sid = ''
  let since = 0
  const lists = new Map() // tabId -> {url, at, list}
  const found = new Map() // tabId -> the rows of the last search (a pick from them)
  const icons = new Map() // host -> its logo (base64), only the ones found
  const waiting = new Map() // tabId -> the AbortControllers of its fills (the app may be asking the person)

  async function post(op, body, signal) {
    const cfg = getCfg()
    const base = unlockerBase(cfg.server)
    if (!base || !cfg.token) throw Object.assign(new Error('No desktop app'), { code: 'none' })
    // text/plain: a simple request, so Chrome sends no preflight; the app reads JSON and checks the Origin.
    // Nobody there: the app is closed, and whoever answers next on its port proves itself first (this Chrome may have no
    // bridge that closes: another profile took it over).
    const nobody = (e) => { if (!signal?.aborted) sid = ''; throw e }
    const r = await fetchImpl(`${base}/${op}`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: JSON.stringify({ ...body, ...(sid ? { sid } : {}) }), ...(signal ? { signal } : {}) }).catch(nobody)
    const j = await r.json().catch(() => ({}))
    if (r.status === 401) throw Object.assign(new Error(j.error || 'session'), { code: 'session' })
    if (!r.ok) throw Object.assign(new Error(j.error || `The desktop app answered ${r.status}`), { code: 'app' })
    return j
  }
  async function session() {
    const cfg = getCfg()
    const port = /:(\d+)\//.exec(cfg.server)?.[1]
    const { nonce } = await post('hello', {})
    if (typeof nonce !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(nonce)) throw Object.assign(new Error('The desktop app answered wrong.'), { code: 'app' })
    const hostPort = `127.0.0.1:${port}`
    const proof = await autofillProof(cfg.token, nonce, hostPort)
    const cnonce = randomHex(24)
    const r = await post('session', { nonce, proof, cnonce })
    // Only the real app (through the server that holds the token) can answer our own nonce.
    const want = await autofillCounter(cfg.token, cnonce, nonce, hostPort)
    if (typeof r.counter !== 'string' || r.counter !== want || typeof r.sid !== 'string' || !r.sid) {
      // An app from before the counter-proof answers without one too: the text says to update it, never to go on.
      throw Object.assign(new Error('The program on the desktop app\'s port did not prove it is your Dreamshift desktop app. Update and open the Dreamshift app, then try again.'), { code: 'app' })
    }
    sid = r.sid
    since = now()
  }
  async function call(op, body, signal) {
    if (sid && now() - since > SESSION_MS) sid = ''
    if (!sid) await session()
    try {
      return await post(op, body, signal)
    } catch (e) {
      if (e.code !== 'session') throw e
      sid = ''
      await session()
      return post(op, body, signal)
    }
  }
  /** The logo of one row, or '' (the row keeps its letter). `blank` is Chrome's picture for an unknown site. */
  async function logo(row, host, blank) {
    for (const h of iconHosts(row.site, row.suggested ? host : '')) {
      if (icons.has(h)) return icons.get(h)
      const b = await iconOf(h).catch(() => null)
      if (!b?.length || b.length > ICON_MAX) continue
      const s = base64(b)
      if (s === blank) continue
      if (icons.size > 300) icons.clear()
      icons.set(h, s)
      return s
    }
    return ''
  }
  const giveUp = (tab) => { for (const c of waiting.get(tab) || []) c.abort() }
  /** A fill of a tab: when the tab closes or the person stops it (✕), the app's open question closes too. */
  async function fillCall(tab, body) {
    const c = new AbortController()
    const mine = waiting.get(tab) || new Set()
    waiting.set(tab, mine.add(c))
    try {
      return await call('fill', body, c.signal)
    } catch (e) {
      throw c.signal.aborted ? Object.assign(new Error('Stopped'), { code: 'stopped' }) : e
    } finally {
      mine.delete(c)
      if (!mine.size && waiting.get(tab) === mine) waiting.delete(tab)
    }
  }

  const flowsKey = 'afFlows'
  async function flows() { return (await storage.get(flowsKey))[flowsKey] || {} }
  async function setFlow(tab, f) {
    const all = await flows()
    if (f) all[tab] = f
    else delete all[tab]
    await storage.set({ [flowsKey]: all })
  }

  /** The page's logins (by its origin only: the app and the server never get a path or query). */
  async function listFor(tab, url) {
    const origin = originOf(url)
    const c = lists.get(tab)
    if (c && c.url === origin && now() - c.at < LIST_MS) return c.list
    const list = await call('list', { url: origin })
    lists.set(tab, { url: origin, at: now(), list })
    return list
  }

  const busyOf = (f, kind) => ({ row: f.row, text: kind === 'otp' ? 'Entering code…' : 'Signing in…', steps: stepsOf(f.first, f.otp), now: stepName(kind) })
  const wantOf = (kind) => (kind === 'username' ? 'username' : kind === 'otp' ? 'code' : kind === 'password' ? 'password' : 'login')

  /** One message of a content script. `sender` is Chrome's (its tab, frame and URL), never the page's word. */
  async function onMessage(m, sender) {
    const tab = sender.tab?.id
    if (tab === undefined || !sender.url) return null
    let host = ''
    try { host = new URL(sender.url).hostname.toLowerCase() } catch { return null }
    const origin = originOf(sender.url)
    // Chrome's own word on the page's origin: a sandboxed page has the site's URL but the origin "null".
    if (!origin || sender.origin !== origin) return null
    // An agent's tab (H1): nothing at all, and its sign-in ends.
    const agents = () => agentTab(tab, Number(m.born) || 0)
    if (m.op === 'here') return null // background.js heard it
    if (agents()) {
      lists.delete(tab)
      found.delete(tab)
      await setFlow(tab, null)
      return m.op === 'page' ? { act: 'none' } : m.op === 'search' ? { rows: [] } : null
    }
    const top = sender.frameId === 0
    const all = await flows()
    const f = all[tab] || null
    const t = now()

    if (m.op === 'page') {
      const d = decide(f, { kind: m.kind, host, account: m.account || '', authenticator: !!m.authenticator, top }, t)
      if (d.do === 'end') {
        await setFlow(tab, f ? { ...f, auto: false } : null)
        if (!m.kind) return { act: 'none' }
      }
      // A page with nothing to fill after the last step (Google's next page, Microsoft's "Stay signed in?"): `done`, so
      // the page drops the status line; the flow itself runs on until its time is up.
      if (d.do === 'wait') return { act: 'none', flow: true, ...(d.again ? { again: d.again } : {}), ...(!m.kind && lastSent(f) ? { done: true } : {}) }
      if (d.do === 'stuck') {
        await setFlow(tab, { ...f, auto: false })
        return { act: 'notice', title: STUCK, detail: d.detail }
      }
      if (d.do === 'fill') {
        try {
          const r = await fillCall(tab, { url: origin, tab, vault: f.vault, id: f.id, want: d.want })
          if (agents()) { await setFlow(tab, null); return { act: 'none' } } // an agent got the tab while the person was asked
          return { act: 'fill', values: r.values || {}, submit: true, site: f.site, busy: busyOf(f, m.kind), flow: true }
        } catch (e) {
          await setFlow(tab, { ...f, auto: false })
          if (e.code === 'stopped') return { act: 'none' }
          return { act: 'notice', title: STUCK, detail: e.code === 'none' ? 'Open the Dreamshift desktop app on this computer.' : e.message }
        }
      }
      if (!m.kind || m.kind === 'signup' || m.kind === 'change') return { act: 'none' }
      // Filled but not sent (switched off): the content script looks again right after the fill; the prompt stays away.
      if (justFilled(f, m.kind, sender.url, t)) return { act: 'none' }
      let list
      try { list = await listFor(tab, sender.url) } catch { return { act: 'none' } }
      let rows = (list.rows || []).filter((r) => r.suggested)
      // A code page: only an authenticator's code is ours; a code sent by SMS or email stays the person's.
      if (m.kind === 'otp') rows = m.authenticator ? rows.filter((r) => r.otp) : []
      rows = rankRows(rows, f, host, t)
      // No login for this page: the button in the field still opens the search (`field`), no prompt by itself.
      if (!rows.length) return m.kind === 'otp' ? { act: 'none' } : { act: 'none', field: true, site: list.site }
      return { act: 'prompt', rows, site: list.site, mode: m.kind === 'otp' ? 'code' : 'login' }
    }

    if (m.op === 'search') {
      try {
        const r = await call('list', { url: origin, q: String(m.q || '').slice(0, 100) })
        found.set(tab, r.rows || [])
        return { rows: r.rows || [] }
      } catch { return { rows: [] } }
    }

    // Only for rows this tab was shown: a page can never ask whether the person has been on some site.
    if (m.op === 'icons') {
      const ids = new Set((Array.isArray(m.ids) ? m.ids : []).slice(0, ICON_ROWS).map(String))
      // Chrome stops an idle service worker: then the page's list is asked for again.
      const own = lists.get(tab)?.url === origin ? lists.get(tab).list : await listFor(tab, sender.url).catch(() => null)
      const rows = [...(own?.rows || []).filter((r) => r.suggested), ...(found.get(tab) || [])].filter((r) => ids.has(`${r.vault}/${r.id}`))
      const none = await iconOf('unknown.invalid').catch(() => null)
      if (!rows.length || !none?.length) return { icons: {} }
      const blank = base64(none)
      const got = await Promise.all(rows.map(async (r) => [`${r.vault}/${r.id}`, await logo(r, host, blank)]))
      return { icons: Object.fromEntries(got.filter(([, s]) => s)) }
    }

    if (m.op === 'pick') {
      if (typeof m.vault !== 'string' || typeof m.id !== 'string') return null
      let list
      try { list = await listFor(tab, sender.url) } catch (e) { return { act: 'notice', title: STUCK, detail: e.code === 'none' ? 'Open the Dreamshift desktop app on this computer.' : e.message } }
      let row = (list.rows || []).find((r) => r.vault === m.vault && r.id === m.id)
      if (!row) row = (found.get(tab) || []).find((r) => r.vault === m.vault && r.id === m.id)
      if (!row) return { act: 'hide' }
      if (m.kind === 'otp' && !m.authenticator) return { act: 'notice', title: 'Enter this code yourself', detail: 'The page asks for a code sent by SMS or email. Dreamshift fills only codes from an authenticator app.' }
      // Sent by itself only for a login of this site (`suggested`) that no agent made or changed (`agentSet`): another
      // site's login, picked from the search, and an agent's are only filled, the person sends them.
      const auto = list.autoSignIn !== false && !row.noAuto && top && row.suggested === true && !row.agentSet
      try {
        const r = await fillCall(tab, { url: origin, tab, vault: row.vault, id: row.id, want: wantOf(m.kind), picked: true })
        if (agents()) { await setFlow(tab, null); return { act: 'hide' } }
        const flow = start({ ...row, siteKey: list.site || host, user: r.account || row.user }, { kind: m.kind, host, now: t, auto })
        await setFlow(tab, flow)
        return { act: 'fill', values: r.values || {}, submit: auto, site: flow.site, busy: auto ? busyOf(flow, m.kind) : null, flow: auto }
      } catch (e) {
        if (e.code === 'stopped') return { act: 'hide' }
        return { act: 'notice', title: e.code === 'app' ? 'Not signed in' : STUCK, detail: e.code === 'none' ? 'Open the Dreamshift desktop app on this computer.' : e.message }
      }
    }

    if (m.op === 'did') {
      if (f && onSite(host, f.site)) {
        const g = stepped(f, String(m.kind), String(m.sent), t)
        const sent = m.sent === 'clicked' || m.sent === 'requested'
        await setFlow(tab, sent ? { ...g, held: null } : { ...g, held: { kind: String(m.kind), url: sender.url, at: t } })
      }
      return { ok: true }
    }
    if (m.op === 'stop') {
      giveUp(tab)
      if (f) await setFlow(tab, { ...f, auto: false })
      return { ok: true }
    }
    if (m.op === 'closed' || m.op === 'open') return { ok: true }
    return null
  }

  return {
    onMessage,
    /** The tab is gone: its sign-in too. */
    forgetTab: (tab) => { giveUp(tab); lists.delete(tab); found.delete(tab); void setFlow(tab, null) },
    /** The connection to the app ended: its session too (the app ends its own side as well). */
    bridgeGone: () => { sid = ''; lists.clear(); found.clear() },
    /** Another server or token: the app's session belongs to the old one. */
    reset: () => { sid = ''; lists.clear(); found.clear(); icons.clear(); void storage.remove([flowsKey]) },
  }
}
