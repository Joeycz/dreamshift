package dev.taskdesk.mobile.autofill

import dev.taskdesk.mobile.vault.PwItem
import dev.taskdesk.mobile.vault.PwMatch
import dev.taskdesk.mobile.vault.PwRef

/**
 * Where a fill goes. `domain`: the page's address, only when it is trusted (a browser signed with its own key); `pkg`:
 * the app; `web`: the screen shows a web page whose address is not trusted (a browser on no list or not signed with
 * its key, an app that shows a page). Such a screen can be any site, so it has no [host] and no [site]: no fill grant,
 * no "last login first", no link; every fill there asks.
 */
data class Place(val domain: String?, val pkg: String?, val web: Boolean = false) {
    private val page = domain?.trim()?.lowercase()?.takeIf { it.isNotEmpty() }

    /** The exact page host (PwMatch.hostKey) or the app (`androidapp://<package>`, never equal to a host). */
    val host: String? = when {
        page != null -> PwMatch.hostKey(page)
        web || PwMatch.isBrowser(pkg) -> null
        else -> pkg?.trim()?.lowercase()?.takeIf { it.isNotEmpty() }?.let { "androidapp://$it" }
    }

    /**
     * The site one approval of `item` holds for: a page's registrable domain ("accounts.google.com" → "google.com";
     * PwMatch.siteKey: the full host where anyone publishes), or the app. Only this exact host for a login with an
     * "exact" or "never" rule: its approval must not reach another host.
     */
    fun site(item: PwItem): String? =
        if (page == null || item.urlRules.orEmpty().values.any { it == "exact" || it == "never" }) host else PwMatch.siteKey(page)
}

/**
 * One sign-in across its pages (docs/passwords.md, "On the phone"): the login picked on a site, kept in this process
 * and the fill session's client state only (never on disk). For [REMEMBER_MS] it is ranked first on the next fill
 * request of the same site (email page → password page → code page); for [HOLD_MS] after its fingerprint the same login
 * on the same site fills without a new prompt (FillActivity, with the grant `Passwords.unlockFill` keeps for that login
 * and site, [Place.site]). Plain rules, tested in FillMemoryTest.
 */
object FillMemory {
    /** One fingerprint per sign-in: the same login on the same site fills without a prompt this long after it. */
    const val HOLD_MS = 90_000L
    /** The login picked on a site is ranked first ("last used here") this long. */
    const val REMEMBER_MS = 120_000L
    /** The cache counts as fresh this long: a fill skips its wait for the network. */
    const val FRESH_MS = 60_000L
    /** A one-time code copied by a fill stays in the clipboard at least this long ([clearClip]). */
    const val CLIP_MS = 90_000L
    /** The label of a code this app copied: how it knows its own clip again. */
    const val CLIP_LABEL = "Dreamshift one-time code"  // i18n-ignore: clip label, not shown

    /** The clock of these times: monotonic, so a change of the phone's clock cannot stretch or cut a window. */
    fun now(): Long = android.os.SystemClock.elapsedRealtime()

    /** A login picked at `at` for `site`; `host`: the exact host (or app) the person approved it for. Only ranks. */
    data class Pick(val site: String, val host: String, val vault: String, val item: String, val at: Long)

    /** The last fill: `unlockedAt` is the time of its fingerprint (a fill without a prompt keeps the earlier one). */
    data class Last(val pick: Pick, val unlockedAt: Long)

    @Volatile var last: Last? = null
        private set

    /** May `receiver` (who gets the activity's result) have the fill made for `pkg`? Unknown or another app: no. */
    fun mayReceive(receiver: String?, pkg: String?): Boolean = !receiver.isNullOrEmpty() && receiver == pkg

    /** True when this fill may skip the fingerprint: the same login on the same site inside [HOLD_MS] of its prompt. */
    fun canSkip(last: Last?, site: String?, vault: String, item: String, now: Long): Boolean =
        last != null && site != null && last.pick.site == site && last.pick.vault == vault && last.pick.item == item && now - last.unlockedAt in 0..HOLD_MS

    /**
     * The login of `pick` among `refs` when it goes first here: inside [REMEMBER_MS], on the same site, and it fits this
     * page or app (its score) or was approved for exactly this host. Else null.
     */
    fun recent(pick: Pick?, refs: List<PwRef>, place: Place, now: Long): PwRef? {
        if (pick == null || now - pick.at !in 0..REMEMBER_MS) return null
        val r = refs.firstOrNull { it.vault.slug == pick.vault && it.item.id == pick.item } ?: return null
        return r.takeIf { pick.site == place.site(it.item) && (it.score > 0 || pick.host == place.host) }
    }

    /** After a fill. `unlocked`: it asked for the fingerprint now (else the window keeps its start and its host). */
    fun record(place: Place, vault: String, item: PwItem, now: Long, unlocked: Boolean) {
        val site = place.site(item) ?: return
        val host = place.host ?: return
        if (unlocked) { last = Last(Pick(site, host, vault, item.id, now), now); return }
        val l = last?.takeIf { it.pick.site == site && it.pick.vault == vault && it.pick.item == item.id } ?: return
        last = l.copy(pick = l.pick.copy(at = now))
    }

    fun clear() { last = null }

    /** `refs` with `pick` first (also when it is not among them). */
    fun first(refs: List<PwRef>, pick: PwRef?): List<PwRef> =
        if (pick == null) refs else listOf(pick) + refs.filter { !(it.vault.slug == pick.vault.slug && it.item.id == pick.item.id) }

    /** Is the clip with this label, `ageMs` old, a code this app copied that is due to go? Anything else is the person's. */
    fun clearClip(label: String?, ageMs: Long): Boolean = label == CLIP_LABEL && ageMs >= CLIP_MS

    /** May the code of `item` go to the clipboard after a fill into `place`? Only when the login itself names this site or
     *  app: a login picked for another one (also with Always Allow, before its link) gives it only to the code field. */
    fun copiesCode(item: PwItem, place: Place): Boolean = place.host != null && PwMatch.score(item, place.pkg, place.domain) > 0

    /** A code page (only one-time code fields): it offers only logins with a code. */
    fun codeOnly(user: Boolean, password: Boolean, otp: Boolean): Boolean = otp && !user && !password

    /** The words after a picker row's site and vault: "2FA" for a login with a code, "Passkey" with a passkey. */
    fun badges(item: PwItem, passkey: Boolean): List<String> = listOfNotNull("2FA".takeIf { "otp" in item.has }, "Passkey".takeIf { passkey })  // i18n-ignore: product words

    /** A picker row's line 3: the site, then the vault (always, also with one vault). */
    fun caption(item: PwItem, vaultName: String): String = listOf(PwMatch.siteLabel(item.urls), vaultName).filter { it.isNotEmpty() }.joinToString(" · ")

    /** A long username cut in the middle ("sam.lee.wor…@gmail.com"), so the start and the domain both stay. */
    fun middle(s: String, max: Int): String {
        if (max < 5 || s.length <= max) return s
        val keep = max - 1
        val tail = keep / 2
        return s.take(keep - tail) + "…" + s.takeLast(tail)
    }
}
