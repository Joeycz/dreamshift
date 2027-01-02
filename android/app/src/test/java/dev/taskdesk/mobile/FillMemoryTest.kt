package dev.taskdesk.mobile

import android.text.InputType
import dev.taskdesk.mobile.autofill.Fields
import dev.taskdesk.mobile.autofill.FillMemory
import dev.taskdesk.mobile.autofill.Place
import dev.taskdesk.mobile.vault.PwItem
import dev.taskdesk.mobile.vault.PwRef
import dev.taskdesk.mobile.vault.PwVault
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** One fingerprint per sign-in, the login picked on a site, code pages and the picker row's words (FillMemory). */
class FillMemoryTest {
    @After fun clear() = FillMemory.clear()

    private val chrome = "com.android.chrome"
    private val item = PwItem("g1", title = "Example", urls = listOf("https://example.com/"))
    private fun page(host: String) = Place(host, chrome)
    private fun ref(i: PwItem, score: Int, vault: String = "personal") = PwRef(PwVault(vault, vault), i, score)

    @Test
    fun aSiteIsARegistrableDomainOrAnApp() {
        assertEquals("example.com", page("accounts.example.com").site(item))
        assertEquals("example.co.uk", page("login.example.co.uk").site(item))
        assertEquals("androidapp://com.example.app", Place(null, "com.Example.App").site(item))
        // An app named like a site is not that site.
        assertNotEquals(page("example.app").site(item), Place(null, "example.app").site(item))
        assertNull(Place(" ", null).site(item))
    }

    @Test
    fun hostsOfUserContentAreSitesOfTheirOwn() {
        for (parent in listOf("wordpress.com", "sharepoint.com", "zendesk.com")) {
            assertEquals("alice.$parent", page("alice.$parent").site(item))
            assertNotEquals(page("alice.$parent").site(item), page("mallory.$parent").site(item))
            assertNotEquals(page(parent).site(item), page("mallory.$parent").site(item))
        }
        // With a port only the same host and port is the same site.
        assertEquals("shop.example.com:8443", page("shop.example.com:8443").site(item))
        assertNotEquals(page("a.example.co.uk:8443").site(item), page("b.example.co.uk:8443").site(item))
        assertEquals("192.168.1.10:8006", page("192.168.1.10:8006").site(item))
    }

    @Test
    fun aGrantOnOneUserContentHostDoesNotReachTheNext() {
        val t0 = 1_000L
        FillMemory.record(page("alice.wordpress.com"), "personal", item, t0, unlocked = true)
        assertTrue(FillMemory.canSkip(FillMemory.last, page("alice.wordpress.com").site(item), "personal", "g1", t0 + 1))
        assertFalse(FillMemory.canSkip(FillMemory.last, page("mallory.wordpress.com").site(item), "personal", "g1", t0 + 1))
        assertNull(FillMemory.recent(FillMemory.last?.pick, listOf(ref(item, 0)), page("mallory.wordpress.com"), t0 + 1))
        assertEquals("g1", FillMemory.recent(FillMemory.last?.pick, listOf(ref(item, 0)), page("alice.wordpress.com"), t0 + 1)?.item?.id)
    }

    @Test
    fun aRuleKeepsALoginToItsHost() {
        val t0 = 1_000L
        for (rule in listOf("exact", "never")) {
            val strict = item.copy(urlRules = mapOf("https://example.com/" to rule))
            assertEquals("login.example.com", page("login.example.com").site(strict))
            assertEquals("www.example.com", page("www.example.com").site(strict))
            FillMemory.record(page("login.example.com"), "personal", strict, t0, unlocked = true)
            assertTrue(FillMemory.canSkip(FillMemory.last, page("login.example.com").site(strict), "personal", "g1", t0 + 1))
            assertFalse(FillMemory.canSkip(FillMemory.last, page("shop.example.com").site(strict), "personal", "g1", t0 + 1))
            assertNull(FillMemory.recent(FillMemory.last?.pick, listOf(ref(strict, 0)), page("shop.example.com"), t0 + 1))
        }
        assertEquals("example.com", page("login.example.com").site(item.copy(urlRules = mapOf("https://example.com/" to "anywhere"))))
    }

    @Test
    fun aWebPageWithAnUntrustedAddressIsNoSite() {
        // A browser without an address, one on no list, an app that shows a page: no grant, no memory, no link.
        for (p in listOf(Place(null, chrome), Place(null, "com.example.browser", web = true), Place("", chrome))) {
            assertNull(p.host)
            assertNull(p.site(item))
            FillMemory.record(p, "personal", item, 1_000, unlocked = true)
            assertNull(FillMemory.last)
            assertFalse(FillMemory.canSkip(FillMemory.Last(FillMemory.Pick("x", "x", "personal", "g1", 1_000), 1_000), p.site(item), "personal", "g1", 1_001))
            assertNull(FillMemory.recent(FillMemory.Pick("x", "x", "personal", "g1", 1_000), listOf(ref(item, 3)), p, 1_001))
        }
    }

    @Test
    fun theFillGoesOnlyToTheAppItWasMadeFor() {
        assertTrue(FillMemory.mayReceive("com.example.app", "com.example.app"))
        assertFalse(FillMemory.mayReceive("com.example.other", "com.example.app"))
        assertFalse(FillMemory.mayReceive(null, "com.example.app"))
        assertFalse(FillMemory.mayReceive("com.example.app", null))
        assertFalse(FillMemory.mayReceive(null, null))
        assertFalse(FillMemory.mayReceive("", ""))
    }

    @Test
    fun onlyOurOwnDueClipIsCleared() {
        assertTrue(FillMemory.clearClip(FillMemory.CLIP_LABEL, FillMemory.CLIP_MS))
        assertFalse(FillMemory.clearClip(FillMemory.CLIP_LABEL, FillMemory.CLIP_MS - 1)) // a newer code of ours
        assertFalse(FillMemory.clearClip("something else", FillMemory.CLIP_MS * 2))
        assertFalse(FillMemory.clearClip(null, FillMemory.CLIP_MS * 2))
    }

    @Test
    fun oneFingerprintPerSignIn() {
        val t0 = 1_000_000L
        val first = page("accounts.example.com")
        val next = page("signin.example.com")
        val site = next.site(item)
        FillMemory.record(first, "personal", item, t0, unlocked = true)
        val last = FillMemory.last
        // The password page 20 s later, on another host of the site: the same login.
        assertTrue(FillMemory.canSkip(last, site, "personal", "g1", t0 + 20_000))
        // Another login, another site, or after the window: a new prompt.
        assertFalse(FillMemory.canSkip(last, site, "personal", "g2", t0 + 20_000))
        assertFalse(FillMemory.canSkip(last, site, "work", "g1", t0 + 20_000))
        assertFalse(FillMemory.canSkip(last, "example.org", "personal", "g1", t0 + 20_000))
        assertFalse(FillMemory.canSkip(last, site, "personal", "g1", t0 + FillMemory.HOLD_MS + 1))
        assertFalse(FillMemory.canSkip(null, site, "personal", "g1", t0))
        assertFalse(FillMemory.canSkip(last, null, "personal", "g1", t0))
        // A fill without a prompt keeps the window's start and the host that was approved: no chain past 90 s.
        FillMemory.record(next, "personal", item, t0 + 60_000, unlocked = false)
        assertEquals(t0, FillMemory.last!!.unlockedAt)
        assertEquals(t0 + 60_000, FillMemory.last!!.pick.at)
        assertEquals("accounts.example.com", FillMemory.last!!.pick.host)
        assertFalse(FillMemory.canSkip(FillMemory.last, site, "personal", "g1", t0 + 100_000))
        // A fill of another login without a prompt cannot happen; it leaves the memory as it was.
        FillMemory.record(next, "personal", item.copy(id = "g2"), t0 + 61_000, unlocked = false)
        assertEquals("g1", FillMemory.last!!.pick.item)
    }

    @Test
    fun theLoginPickedComesFirstForTwoMinutes() {
        val t0 = 5_000_000L
        val work = PwItem("gw", title = "Example · Work")
        val a = ref(PwItem("ga", title = "Example"), 3)
        val b = ref(work, 3, "work")
        val c = ref(PwItem("gh", title = "Other"), 0)
        val here = page("accounts.example.com")
        val next = page("signin.example.com")
        FillMemory.record(here, "work", work, t0, unlocked = true)
        val pick = FillMemory.last?.pick
        assertEquals(b, FillMemory.recent(pick, listOf(a, b, c), next, t0 + 60_000))
        assertNull(FillMemory.recent(pick, listOf(a, b, c), next, t0 + FillMemory.REMEMBER_MS + 1))
        assertNull(FillMemory.recent(pick, listOf(a, b, c), next, t0 - 1))
        assertNull(FillMemory.recent(pick, listOf(a, b, c), page("example.org"), t0 + 1_000))
        assertNull(FillMemory.recent(pick, listOf(a, c), next, t0 + 1_000))
        assertNull(FillMemory.recent(null, listOf(a, b, c), next, t0))
        assertEquals(listOf("gw", "ga", "gh"), FillMemory.first(listOf(a, b, c), b).map { it.item.id })
        assertEquals(listOf("ga", "gw", "gh"), FillMemory.first(listOf(a, b, c), null).map { it.item.id })
        // A login that does not fit the site (Allow Once) comes first only on the exact host it was approved for.
        FillMemory.record(here, "personal", c.item, t0, unlocked = true)
        assertEquals(c, FillMemory.recent(FillMemory.last?.pick, listOf(a, c), here, t0 + 1_000))
        assertNull(FillMemory.recent(FillMemory.last?.pick, listOf(a, c), next, t0 + 1_000))
        assertEquals(listOf("gh", "ga"), FillMemory.first(listOf(a), c).map { it.item.id })
    }

    @Test
    fun codePages() {
        assertTrue(FillMemory.codeOnly(user = false, password = false, otp = true))
        assertFalse(FillMemory.codeOnly(user = true, password = false, otp = true))
        assertFalse(FillMemory.codeOnly(user = false, password = true, otp = true))
        assertFalse(FillMemory.codeOnly(user = false, password = false, otp = false))
        val text = InputType.TYPE_CLASS_TEXT
        // Google's 2-Step Verification field (name="totpPin") and plain "PIN" fields are code fields; words with "pin"
        // inside them are not.
        assertEquals(Fields.Kind.OTP, Fields.kindOf(emptyList(), mapOf("type" to "tel", "name" to "totpPin", "id" to "totpPin"), text, ""))
        assertEquals(Fields.Kind.OTP, Fields.kindOf(emptyList(), emptyMap(), text, "Enter PIN"))
        assertEquals(Fields.Kind.OTP, Fields.kindOf(emptyList(), emptyMap(), text, "pin_code"))
        assertEquals(Fields.Kind.NONE, Fields.kindOf(emptyList(), emptyMap(), text, "shipping_note"))
        assertEquals(Fields.Kind.NONE, Fields.kindOf(emptyList(), emptyMap(), text, "spinner"))
    }

    @Test
    fun codeWordsAreWholeWords() {
        val text = InputType.TYPE_CLASS_TEXT
        fun kind(words: String, type: Int = text, html: Map<String, String> = emptyMap()) = Fields.kindOf(emptyList(), html, type, words)
        val notCodes = listOf(
            "Instance URL", "instanceUrl", "INSTANCE", "Ask assistant", "Important notes", "Standort", "Kontostand", "Verify email address",
            "Distance", "Understanding", "Substance", "footprint", "hotplate", "screenshotPath", "Verify phone number", "One-time donation",
            "author code", "Discount code", "Security code", "item_a2fa91", "Comfact",
        )
        for (w in notCodes) assertNotEquals(w, Fields.Kind.OTP, kind(w))
        for (w in listOf("Instance URL", "Ask assistant", "Important notes", "Standort", "Kontostand", "hotel", "Remember this", "Automobile"))
            assertEquals(w, Fields.Kind.NONE, kind(w))
        // An email field is never a code field, whatever its label says.
        val email = text or InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS
        for (w in listOf("Verify email address", "otp_email", "Email for your verification code")) assertEquals(w, Fields.Kind.USERNAME, kind(w, email))
        assertEquals(Fields.Kind.USERNAME, kind("Verify email address", html = mapOf("type" to "email")))
        assertEquals(Fields.Kind.NONE, Fields.kindOf(listOf("footprint"), emptyMap(), text, ""))
        val codes = listOf(
            "TAN", "TAN eingeben", "smsTAN", "mTAN", "pushTAN", "sms_tan", "TAN-Nummer", "otp", "OTP", "et_otp1", "otpCode", "otpcode", "inputotp", "totpPin", "mfa_code",
            "2FA", "2fa-code", "2faCode", "one-time code", "oneTimeCode", "One-time passcode", "One-time security code", "verification-code", "verificationCode", "Verification code",
            "Verify your code", "verify_code", "authcode", "authentication code", "Bestätigungscode", "Einmalcode", "PIN-Code", "smsPin", "6-digit code",
        )
        for (w in codes) assertEquals(w, Fields.Kind.OTP, kind(w))
        for (w in listOf("phone", "phoneNumber", "tel", "Telefon", "mobile_number", "Member ID", "Kontonummer", "Konto")) assertEquals(w, Fields.Kind.USERNAME, kind(w))
    }

    @Test
    fun pincodeIsAPostalCodeUnlessAnotherHintSaysCode() {
        val text = InputType.TYPE_CLASS_TEXT
        fun kind(words: String, html: Map<String, String> = emptyMap(), hints: List<String> = emptyList()) = Fields.kindOf(hints, html, text, words)
        for (w in listOf("pincode", "Pincode", "PINCODE", "pinCode", "delivery_pincode", "Enter your pincode")) assertEquals(w, Fields.Kind.NONE, kind(w))
        assertEquals(Fields.Kind.NONE, kind("", mapOf("name" to "pincode", "id" to "shipping-pincode")))
        assertEquals(Fields.Kind.OTP, kind("", mapOf("name" to "pincode", "autocomplete" to "one-time-code")))
        assertEquals(Fields.Kind.OTP, kind("pincode Enter the verification code"))
        assertEquals(Fields.Kind.OTP, kind("otp_pincode"))
        assertEquals(Fields.Kind.OTP, kind("pincode", hints = listOf("smsOTPCode")))
        assertEquals(Fields.Kind.OTP, kind("PIN"))
    }

    @Test
    fun theCodeIsCopiedOnlyForTheLoginsOwnSite() {
        val g = PwItem("g", urls = listOf("https://example.com", "androidapp://com.example.app"), hosts = listOf("example.com"))
        assertTrue(FillMemory.copiesCode(g, Place("login.example.com", "com.android.chrome")))
        assertTrue(FillMemory.copiesCode(g, Place(null, "com.example.app")))
        assertFalse(FillMemory.copiesCode(g, Place("example.net", "com.android.chrome")))
        assertFalse(FillMemory.copiesCode(g, Place(null, "com.example.other")))
        assertFalse(FillMemory.copiesCode(g, Place(null, "com.example.app", web = true))) // any page shown in the app
        assertFalse(FillMemory.copiesCode(g, Place(null, "com.android.chrome")))
    }

    @Test
    fun rowWords() {
        val g = PwItem("g", title = "accounts.google.com", urls = listOf("https://accounts.google.com/"), has = listOf("otp", "password", "username"))
        assertEquals("google.com · Family", FillMemory.caption(g, "Family"))
        assertEquals("Family", FillMemory.caption(PwItem("a", urls = listOf("androidapp://com.example.app")), "Family"))
        assertEquals(listOf("2FA", "Passkey"), FillMemory.badges(g, passkey = true))
        assertEquals(emptyList<String>(), FillMemory.badges(PwItem("n"), passkey = false))
        assertEquals("sam.lee@gmail.com", FillMemory.middle("sam.lee@gmail.com", 30)) // private-scan: allow example data of the demo
        val cut = FillMemory.middle("samuel.lee.longname@northwind-industries.dev", 20) // private-scan: allow example address of the test
        assertEquals(20, cut.length)
        assertTrue(cut.startsWith("samuel.lee") && cut.endsWith("ries.dev") && "…" in cut)
    }
}
