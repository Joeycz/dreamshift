package dev.taskdesk.mobile.autofill

import android.app.PendingIntent
import android.app.slice.Slice
import android.app.slice.SliceSpec
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.CancellationSignal
import android.service.autofill.AutofillService
import android.service.autofill.Dataset
import android.service.autofill.FillCallback
import android.service.autofill.FillRequest
import android.service.autofill.FillResponse
import android.service.autofill.InlinePresentation
import android.service.autofill.SaveCallback
import android.service.autofill.SaveInfo
import android.service.autofill.SaveRequest
import android.widget.inline.InlinePresentationSpec
import dev.taskdesk.mobile.tr
import dev.taskdesk.mobile.vault.Passwords
import dev.taskdesk.mobile.vault.PwMatch
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import java.security.MessageDigest

/**
 * Dreamshift as the phone's autofill service (docs/passwords.md, "On the phone"). It answers from the phone's copy of
 * the vaults at once, without the network and without opening anything: the logins that fit the page (a known
 * browser's address) or the app (`androidapp://` in the login), plus "Pick a Dreamshift login". Each suggestion is
 * locked; choosing it opens FillActivity, which asks for the approval and only then opens the vault and fills. A
 * screen with a password field also offers to save what was typed (SaveActivity).
 */
class TaskdeskAutofill : AutofillService() {
    override fun onFillRequest(request: FillRequest, cancellationSignal: CancellationSignal, callback: FillCallback) {
        val structure = request.fillContexts.lastOrNull()?.structure ?: return callback.onSuccess(null)
        PwMatch.init(this) // the browsers list, before trusted()
        val f = trusted(Fields.parse(structure))
        // Never into Dreamshift itself, and nothing without fields or without vaults this phone can open.
        if (!f.fillable || f.pkg == null || f.pkg == packageName || !Passwords.usable()) return callback.onSuccess(null)
        Passwords.load(this)
        // Quietly refresh stale cache in the background without blocking this fill response.
        if (Passwords.cacheAgeMs() > 5 * 60_000L) {
            val appCtx = applicationContext
            CoroutineScope(Dispatchers.IO).launch {
                Passwords.api(appCtx)?.let { a -> runCatching { Passwords.refresh(appCtx, a) } }
            }
        }
        val vaults = Passwords.list.value?.vaults.orEmpty()
        if (vaults.isEmpty()) return callback.onSuccess(null)
        val domain = PwMatch.trustedDomain(f.pkg, f.webDomain)
        val target = domain ?: FillActivity.appLabel(this, f.pkg)
        // A web page whose address we do not trust (also a browser on no list): every fill asks, nothing is remembered.
        val web = f.untrustedWeb || (domain == null && (PwMatch.isBrowser(f.pkg) || FillActivity.opensAnyPage(this, f.pkg)))
        val r = FillResponse.Builder()
        var saving = false
        // Offer to save what is typed into a password field (including SPA / view-invisible transitions).
        if (f.password.isNotEmpty()) {
            val save = SaveInfo.Builder(SaveInfo.SAVE_DATA_TYPE_PASSWORD or (if (f.username.isNotEmpty()) SaveInfo.SAVE_DATA_TYPE_USERNAME else 0), f.password.toTypedArray())
            if (f.username.isNotEmpty()) save.setOptionalIds(f.username.toTypedArray())
            save.setFlags(SaveInfo.FLAG_SAVE_ON_ALL_VIEWS_INVISIBLE)
            r.setSaveInfo(save.build())
            saving = true
        } else if (f.username.isNotEmpty() && !f.codeOnly && Build.VERSION.SDK_INT >= 29) {
            // A username-only page (a sign-in's first step): keep it for the password page's save, which then has both.
            r.setSaveInfo(SaveInfo.Builder(SaveInfo.SAVE_DATA_TYPE_USERNAME, f.username.toTypedArray()).setFlags(SaveInfo.FLAG_DELAY_SAVE).build())
            saving = true
        }
        if (vaults.none { it.keep != null }) return callback.onSuccess(if (saving) r.build() else null)
        val inlineReq = if (Build.VERSION.SDK_INT >= 30) request.inlineSuggestionsRequest else null
        val specs = if (Build.VERSION.SDK_INT >= 30) inlineReq?.inlinePresentationSpecs.orEmpty() else emptyList()
        val maxInline = if (Build.VERSION.SDK_INT >= 30 && inlineReq != null && inlineReq.maxSuggestionCount > 0) inlineReq.maxSuggestionCount else 10
        val maxItems = (maxInline - 1).coerceIn(1, 20)
        // The login picked on this site in the last 2 minutes (this process, or this session's client state) goes first.
        val host = PwMatch.trustedHost(f.pkg, f.webDomain)
        val place = Place(host, f.pkg, web)
        val all = Passwords.logins(f.pkg, host).filter { !f.codeOnly || "otp" in it.item.has }
        val now = FillMemory.now()
        val picked = listOfNotNull(FillMemory.last?.pick, FillActivity.pickOf(request.clientState)).firstOrNull { FillMemory.recent(it, all, place, now) != null }
        val matches = FillMemory.first(all.filter { it.score > 0 }, FillMemory.recent(picked, all, place, now)).take(maxItems)
        if (picked != null) r.setClientState(FillActivity.stateOf(picked))
        matches.forEachIndexed { n, m ->
            val title = PwMatch.displayTitle(m.item.title, m.item.urls)
            val user = m.item.user?.takeIf { it.isNotEmpty() }
            val caption = (listOf(FillMemory.caption(m.item, m.vault.name)) + (if (f.codeOnly) listOf(tr("One-time code")) else FillMemory.badges(m.item, Passwords.hasPasskey(m.vault.slug, m.item)))).filter { it.isNotEmpty() }.joinToString(" · ")
            val row = FillActivity.row(this, title, user ?: "", caption, m.item.favorite)
            @Suppress("DEPRECATION")
            val d = Dataset.Builder(row)
            val inline = if (Build.VERSION.SDK_INT >= 30 && specs.isNotEmpty()) inlineChip(specs[n.coerceAtMost(specs.lastIndex)], title, user ?: m.vault.name) else null
            @Suppress("DEPRECATION")
            f.all.forEach { id ->
                if (Build.VERSION.SDK_INT >= 30 && inline != null) d.setValue(id, null, row, inline)
                else d.setValue(id, null)
            }
            d.setAuthentication(FillActivity.autofill(this, f, target, m, n, web).intentSender)
            r.addDataset(d.build())
        }
        val openTitle = tr("Open Dreamshift")
        val openSub = if (f.codeOnly) tr("One-time codes") else target.ifBlank { tr("Pick a login") }
        val openRow = FillActivity.row(this, openTitle, openSub, "", false)
        @Suppress("DEPRECATION")
        val pick = Dataset.Builder(openRow)
        val pickInline = if (Build.VERSION.SDK_INT >= 30 && specs.isNotEmpty()) inlineChip(specs[matches.size.coerceAtMost(specs.lastIndex)], openTitle, openSub) else null
        @Suppress("DEPRECATION")
        f.all.forEach { id ->
            if (Build.VERSION.SDK_INT >= 30 && pickInline != null) pick.setValue(id, null, openRow, pickInline)
            else pick.setValue(id, null)
        }
        pick.setAuthentication(FillActivity.autofill(this, f, target, null, 99, web).intentSender)
        r.addDataset(pick.build())
        callback.onSuccess(r.build())
    }

    /** Builds an Android 11+ (Gboard) inline suggestion chip using the standard androidx.autofill.inline.ui.version:v1 Slice contract. */
    private fun inlineChip(spec: InlinePresentationSpec, title: String, subtitle: String?): InlinePresentation? {
        if (Build.VERSION.SDK_INT < 30) return null
        return runCatching {
            val attribution = PendingIntent.getActivity(this, 0, Intent(), PendingIntent.FLAG_IMMUTABLE)
            @Suppress("DEPRECATION")
            val slice = Slice.Builder(Uri.parse("inline.slice"), SliceSpec("androidx.autofill.inline.ui.version:v1", 1))
                .addAction(attribution, Slice.Builder(Uri.parse("inline.slice"), SliceSpec("androidx.autofill.inline.ui.version:v1", 1)).addHints(listOf("inline_attribution")).build(), null)
                .addText(title, null, listOf("inline_title"))
                .apply { if (!subtitle.isNullOrBlank()) addText(subtitle, null, listOf("inline_subtitle")) }
                .build()
            InlinePresentation(slice, spec, false)
        }.getOrNull()
    }

    /**
     * The person tapped Save in the system's sheet: SaveActivity shows the login and the vault, asks for the approval,
     * seals the fields here and sends them (docs/passwords.md, "Saving from other apps"). Nothing is stored before that.
     */
    override fun onSaveRequest(request: SaveRequest, callback: SaveCallback) {
        PwMatch.init(this)
        val screens = request.fillContexts.map { trusted(Fields.parse(it.structure)) }
        val last = screens.lastOrNull()
        val login = Fields.loginOf(screens.map { it.typedUser to it.typedPassword })
        if (last == null || login == null || last.pkg == packageName) return callback.onSuccess()
        callback.onSuccess(SaveActivity.autofill(this, last.pkg, last.webDomain, login.first, login.second, web = last.untrustedWeb).intentSender)
    }

    /**
     * The page's address only from a browser signed with its own key (PwMatch.signedBrowser): an app that took a
     * browser's package name keeps its fields, but no site's logins fit it and the approval names the app, not a site
     * (Fields.untrustedWeb, also for an app that shows a web page).
     */
    private fun trusted(f: Fields): Fields =
        if (f.webDomain == null || PwMatch.signedBrowser(f.pkg, certsOf(f.pkg), PwMatch.privileged)) f else f.copy(webDomain = null, untrustedWeb = true)

    /** The app's signing certificates as SHA-256 ("AB:CD:…"), empty when they cannot be read. */
    private fun certsOf(pkg: String?): List<String> = runCatching {
        val pm = packageManager
        val info = if (Build.VERSION.SDK_INT >= 33) pm.getPackageInfo(pkg!!, PackageManager.PackageInfoFlags.of(PackageManager.GET_SIGNING_CERTIFICATES.toLong()))
            else @Suppress("DEPRECATION") pm.getPackageInfo(pkg!!, PackageManager.GET_SIGNING_CERTIFICATES) // i18n-ignore: annotation
        val s = info.signingInfo ?: return emptyList()
        val sigs = if (s.hasMultipleSigners()) s.apkContentsSigners else s.signingCertificateHistory
        sigs.map { sig -> MessageDigest.getInstance("SHA-256").digest(sig.toByteArray()).joinToString(":") { "%02X".format(it) } }
    }.getOrDefault(emptyList())
}
