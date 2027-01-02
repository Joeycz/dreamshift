// AutoFill in the person's own Chrome, the server's part (docs/passwords.md "AutoFill in Chrome"): the logins of one
// page for the desktop app on the person's computer (electron/autofill.cjs), which opens them there. The server sends
// what it may: titles, sites, the usernames of free vaults (it opens those anyway, like `phoneVaultsOf`), and for each
// login its sealed fields with this computer's own `keep` box of the vault. Nothing here is readable without that
// computer's key and the person's yes on it; a protected vault's username stays sealed too.
//
// Ranking: shared/passwords/pwmatch.cases.json through server/pwmatch.ts (exact host, subdomain, same registrable
// domain; favorites, last use), the rows the phones show (displayTitle, siteLabel, vault). A login an agent made or
// changed (`agentSet`, pwstore.ts) is never ranked first while the person has another one for the page, and the
// extension never sends it by itself (worker.js): an agent's login could be someone else's account on the real site.
// The server gets the page's origin only (scheme, host, port; worker.js and autofill.cjs cut the rest).
import { createHmac, timingSafeEqual } from 'node:crypto';
import { displayTitle, rankMatches, registrableDomain, parseEndpoint, siteLabel } from './pwmatch.ts';
import { onItemsMoved, phoneVaultsOf, storedVaults } from './pwstore.ts';
import { getSettings, saveSettings } from './settings.ts';
import type { Sealed } from './sealed.ts';

// A login the person set to "Don't sign in automatically" stays so in another vault, also when an agent moves it.
onItemsMoved((person, ids) => {
  try {
    const had = getSettings(person || null).noAutoSignIn;
    const more = had.map((id) => ids.get(id)).filter((id): id is string => !!id);
    if (more.length) saveSettings({ noAutoSignIn: [...new Set([...more, ...had])].slice(0, 5000) }, person || null);
  } catch (e) {
    // The move is written already: it must not stop half way for this.
    console.error(`[passwords] ${person}: "Don't sign in automatically" did not follow a moved login: ${String(e)}`);
  }
});

export const SUGGEST_MAX = 20;
export const FOUND_MAX = 50;

export type AutofillRow = {
  vault: string;
  vaultName: string;
  level: string;
  id: string;
  title: string;
  user: string | null;
  site: string;
  otp: boolean;
  passkey: boolean;
  favorite: boolean;
  noAuto: boolean;
  /** An agent set its values (login_change, or an agent's new item): never first, never sent by itself. */
  agentSet: boolean;
  suggested: boolean;
  publicKey: string;
  fields: Partial<Record<'username' | 'password' | 'otp', Sealed>>;
  keep: Sealed | null;
};

/** The best row is never one an agent set while the person has another one for the page: the first of the person's own
 *  moves to the top, the rest keep their order. Pure. */
export function notAgentFirst<T extends { agentSet: boolean }>(rows: T[]): T[] {
  if (!rows.length || !rows[0].agentSet) return rows;
  const i = rows.findIndex((r) => !r.agentSet);
  if (i <= 0) return rows;
  return [rows[i], ...rows.slice(0, i), ...rows.slice(i + 1)];
}

/** The page's site as a person reads it ("google.com" for accounts.google.com; the host for localhost or an IP). */
export function pageSite(url: string): string {
  const ep = parseEndpoint(url);
  if (!ep) return '';
  return registrableDomain(ep.host) ?? ep.host;
}

/**
 * The rows for `url`: the logins for this site (ranked, at most 20, `suggested`), plus those whose title, site or
 * username has `q` (at most 50), plus `item` (one login the person picked from a search). `kid` names the asking
 * computer's key: its `keep` box of each vault goes along, no other device's.
 */
export function autofillRows(person: string, url: string, opts: { kid?: string | null; q?: string; item?: { vault: string; id: string } | null } = {}) {
  const ep = parseEndpoint(url);
  if (!ep) throw new Error('No page address.');
  const s = getSettings(person || null);
  const off = new Set(s.noAutoSignIn);
  const stored = new Map(storedVaults(person).map((v) => [v.slug, v]));
  type Cand = { id: string; title: string; urls: string[]; hosts: string[]; favorite: boolean; lastUsedAt: number | undefined; username?: string; urlRules?: Record<string, 'anywhere' | 'exact' | 'never'>; row: Omit<AutofillRow, 'suggested'> };
  const all: Cand[] = [];
  for (const v of phoneVaultsOf(person)) {
    const sv = stored.get(v.slug);
    const keep = (opts.kid && sv?.keepComputers?.find((b) => b.kid === opts.kid)) || null;
    const byAgent = new Set((sv?.items ?? []).filter((i) => i.agentSet).map((i) => i.id));
    for (const i of v.items as Array<(typeof v.items)[number] & { user?: string }>) {
      if (i.archived || i.kind !== 'login') continue;
      const f = i.fields as Partial<Record<string, Sealed>>;
      if (!f.password && !f.username && !f.otp) continue;
      all.push({
        id: i.id,
        title: i.title,
        urls: i.urls,
        hosts: i.hosts,
        favorite: !!i.favorite,
        lastUsedAt: i.lastUsedAt ?? undefined,
        username: i.user,
        urlRules: (i.urlRules ?? undefined) as Cand['urlRules'],
        row: {
          vault: v.slug,
          vaultName: v.name,
          level: v.level,
          id: i.id,
          title: displayTitle(i.title, i.urls),
          user: typeof i.user === 'string' && i.user ? i.user : null,
          site: siteLabel(i.urls),
          otp: !!f.otp,
          passkey: false,
          favorite: !!i.favorite,
          noAuto: off.has(i.id),
          agentSet: byAgent.has(i.id),
          publicKey: v.publicKey,
          fields: { ...(f.username ? { username: f.username } : {}), ...(f.password ? { password: f.password } : {}), ...(f.otp ? { otp: f.otp } : {}) },
          keep,
        },
      });
    }
  }
  // The person's own computer: localhost and private addresses count (urlMatch's allowLocal), exact host and port only.
  const ranked = rankMatches(all, url, { allowLocal: true, limit: SUGGEST_MAX });
  const rows: AutofillRow[] = notAgentFirst(ranked.map((r) => ({ ...r.item.row, suggested: true })));
  const seen = new Set(rows.map((r) => `${r.vault}/${r.id}`));
  const q = (opts.q ?? '').trim().toLowerCase();
  if (q) {
    const hits = all
      .filter((c) => !seen.has(`${c.row.vault}/${c.id}`) && [c.row.title, c.title, c.row.site, c.username ?? '', ...c.hosts].some((x) => x.toLowerCase().includes(q)))
      .sort((a, b) => Number(b.favorite) - Number(a.favorite) || (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0) || a.row.title.localeCompare(b.row.title))
      .slice(0, FOUND_MAX);
    for (const c of hits) {
      rows.push({ ...c.row, suggested: false });
      seen.add(`${c.row.vault}/${c.id}`);
    }
  }
  if (opts.item && !seen.has(`${opts.item.vault}/${opts.item.id}`)) {
    const c = all.find((x) => x.row.vault === opts.item!.vault && x.id === opts.item!.id);
    if (c) rows.push({ ...c.row, suggested: false });
  }
  return { person, site: pageSite(url), autoSignIn: s.autoSignIn, rows };
}

/** Only the page's origin (scheme://host:port) of an address; '' for anything else. */
export function originOnly(url: string): string {
  try {
    const u = new URL(String(url));
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.origin : '';
  } catch {
    return '';
  }
}

/**
 * The sealed usernames of every live login of one vault (`{users: slug}`): the desktop app opens them right after the
 * person's yes opened that vault there, and keeps them in its own device-only cache (electron/autofillusers.cjs), so
 * the picker names each account of a protected vault before the next unlock. Sealed to the vault's key like every
 * field; the server reads nothing. An unknown vault: an empty list.
 */
export function autofillUsers(person: string, slug: string) {
  const v = phoneVaultsOf(person).find((x) => x.slug === slug);
  if (!v) return { vault: slug, publicKey: null, users: [] as Array<{ id: string; username: Sealed }> };
  const users: Array<{ id: string; username: Sealed }> = [];
  for (const i of v.items) {
    const f = i.fields as Partial<Record<string, Sealed>>;
    if (i.archived || i.kind !== 'login' || !f.username) continue;
    users.push({ id: i.id, username: f.username });
  }
  return { vault: v.slug, publicKey: v.publicKey, users };
}

/** The extension's answer to the desktop app's nonce: HMAC-SHA256 with the person's bridge token over the nonce and
 *  the relay's address (chrome-extension/extension/autofill/worker.js autofillProof; electron/autofill.cjs). */
export function autofillProof(token: string, nonce: string, hostPort: string): string {
  return createHmac('sha256', token).update(`taskdesk-autofill-v1|${nonce}|${hostPort}`).digest('hex');
}
/** The answer to the extension's own nonce (`cnonce`), which only the holder of the token makes: the extension checks it
 *  (worker.js autofillCounter), so a program on the app's port while the app was closed cannot pass for the app. */
export function autofillCounter(token: string, cnonce: string, nonce: string, hostPort: string): string {
  return createHmac('sha256', token).update(`taskdesk-autofill-app-v1|${cnonce}|${nonce}|${hostPort}`).digest('hex');
}
/** A short tag of the bridge token (not the token): the desktop app ends its AutoFill sessions when it changes. */
export function bridgeTag(token: string | null): string | null {
  return token ? createHmac('sha256', token).update('taskdesk-autofill-tag-v1').digest('hex').slice(0, 16) : null;
}
/** The route's answer to `chrome-proof`: {ok}, and with a good proof the token's tag and, for a `cnonce`, the counter. */
export function chromeProofAnswer(token: string | null, body: { nonce?: unknown; proof?: unknown; port?: unknown; cnonce?: unknown }) {
  const ok = checkAutofillProof(token, body.nonce, body.proof, body.port);
  if (!ok || !token) return { ok: false };
  const cnonce = typeof body.cnonce === 'string' && /^[0-9a-f]{32,64}$/.test(body.cnonce) ? body.cnonce : null;
  return { ok: true, bridge: bridgeTag(token), ...(cnonce ? { counter: autofillCounter(token, cnonce, body.nonce as string, `127.0.0.1:${Number(body.port)}`) } : {}) };
}
export function checkAutofillProof(token: string | null, nonce: unknown, proof: unknown, port: unknown): boolean {
  if (!token || typeof nonce !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(nonce) || typeof proof !== 'string' || !/^[0-9a-f]{64}$/.test(proof)) return false;
  const p = Number(port);
  if (!Number.isInteger(p) || p < 1024 || p > 65535) return false;
  const want = Buffer.from(autofillProof(token, nonce, `127.0.0.1:${p}`));
  const got = Buffer.from(proof);
  return want.length === got.length && timingSafeEqual(want, got);
}
