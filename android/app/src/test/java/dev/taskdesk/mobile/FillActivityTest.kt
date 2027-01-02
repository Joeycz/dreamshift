package dev.taskdesk.mobile

import android.app.Activity
import android.app.PendingIntent
import android.content.ComponentName
import android.content.Intent
import dev.taskdesk.mobile.autofill.Fields
import dev.taskdesk.mobile.autofill.FillActivity
import dev.taskdesk.mobile.autofill.FillMemory
import dev.taskdesk.mobile.autofill.SaveActivity
import dev.taskdesk.mobile.autofill.TaskdeskCredentials
import dev.taskdesk.mobile.vault.Passwords
import dev.taskdesk.mobile.vault.PwItem
import dev.taskdesk.mobile.vault.PwItems
import dev.taskdesk.mobile.vault.PwRef
import dev.taskdesk.mobile.vault.PwVault
import dev.taskdesk.mobile.vault.PwVaultHead
import kotlinx.coroutines.launch
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * The fill screen gives a login only to the app its request was made for: each request has a PendingIntent of its own
 * with every extra set, and any other (or unknown) receiver is turned away before anything shows. And what the phone
 * keeps per server goes with that server. Robolectric: real Intents, PendingIntents and activities.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
class FillActivityTest {
    private val ctx = RuntimeEnvironment.getApplication()
    private val a = PwRef(PwVault("personal", "Personal"), PwItem("a", title = "A"), 3)
    private val b = PwRef(PwVault("work", "Work"), PwItem("b", title = "B"), 3)
    private fun request(ref: PwRef?, pkg: String? = "com.example.app") = FillActivity.autofill(ctx, Fields(pkg = pkg), "Example", ref, 0, web = false)
    private fun intent(p: PendingIntent): Intent = shadowOf(p).savedIntent

    @After fun clear() { FillMemory.clear(); Passwords.reset() }

    @Test
    fun aLaterRequestLeavesAnEarlierOneAlone() {
        val first = request(a)
        val second = request(b, "com.example.other")
        assertNotEquals(first, second)
        assertNotEquals(intent(first).data, intent(second).data)
        assertEquals("a", intent(first).getStringExtra("item"))
        assertEquals("com.example.app", intent(first).getStringExtra("pkg"))
        // The same for a save (the typed password) and Credential Manager's entries.
        val save = SaveActivity.autofill(ctx, "com.example.app", null, "sam", "one", web = true)
        SaveActivity.autofill(ctx, "com.example.other", null, "sam", "two", web = false)
        assertEquals("one", intent(save).getStringExtra("pass"))
        assertTrue(intent(save).getBooleanExtra("web", false)) // a web page shown in the app: no app address is suggested
        val cred = FillActivity.credential(ctx, "com.example.app", "Example", a, 0, web = false)
        FillActivity.credential(ctx, "com.example.other", "Example", b, 0, web = false)
        assertEquals("a", intent(cred).getStringExtra("item"))
    }

    @Test
    fun theAppCannotAddALoginToARequest() {
        // The app that holds the PendingIntent may hand over extras of its own (Intent.fillIn): they never count.
        val i = Intent(intent(request(null)))
        i.fillIn(Intent().putExtra("vault", "work").putExtra("item", "b").putExtra("demo", true).putExtra("web", false).putExtra("mode", "credential").putExtra("domain", "example.com"), 0)
        assertNull(i.getStringExtra("vault"))
        assertNull(i.getStringExtra("item"))
        assertNull(i.getStringExtra("domain"))
        assertFalse(i.getBooleanExtra("demo", true))
        assertEquals("autofill", i.getStringExtra("mode"))
    }

    private fun screen(p: PendingIntent, caller: String?) = Robolectric.buildActivity(FillActivity::class.java, intent(p)).also { c ->
        caller?.let { shadowOf(c.get()).setCallingActivity(ComponentName(it, "$it.Login")) }
    }

    @Test
    fun onlyTheAppItWasMadeForOpensIt() {
        val turnedAway = listOf(
            screen(request(null), "com.example.other"),
            screen(request(null), null),
            screen(request(null, pkg = null), null),
            // A Credential Manager entry without the system's request.
            screen(FillActivity.credential(ctx, "com.example.app", "Example", null, 0, web = false), "com.example.app"),
        )
        for (c in turnedAway) {
            val x = c.create().get()
            assertTrue(x.isFinishing)
            assertEquals(Activity.RESULT_CANCELED, shadowOf(x).resultCode)
            c.destroy()
        }
        // The right app: only asked, not opened. Its Compose content outside a Compose test rule would keep the main
        // thread busy for every Compose test after it in this JVM.
        assertTrue(screen(request(null), "com.example.app").get().receives())
    }

    @Test
    fun noListForAnAppTheSystemDidNotName() {
        for (pkg in listOf(null, "")) assertTrue(TaskdeskCredentials.actions(ctx, pkg, "this app", web = false).isEmpty())
        assertEquals(1, TaskdeskCredentials.actions(ctx, "com.example.app", "Example", web = false).size)
    }

    @Test
    fun theClientStateKeepsSiteAndTime() {
        val p = FillMemory.Pick("example.com", "login.example.com", "personal", "a", 5_000)
        assertEquals(p, FillActivity.pickOf(FillActivity.stateOf(p)))
        assertNull(FillActivity.pickOf(null))
        assertNull(FillActivity.pickOf(android.os.Bundle().apply { putString("dreamshift.vault", "personal"); putString("dreamshift.item", "a") }))
    }

    private fun use() {
        Passwords.list.value = dev.taskdesk.mobile.vault.PwList(vaults = listOf(PwVault("personal", "Personal", keep = dev.taskdesk.mobile.secure.Sealed(1, "", "", ""))))
        Passwords.items.value = mapOf("personal" to PwItems(PwVaultHead("personal"), listOf(PwItem("a", title = "A"), PwItem("b", title = "B"))))
    }
    private fun age(at: Long) = Passwords::class.java.getDeclaredField("cachedAt").apply { isAccessible = true }.setLong(Passwords, at)

    @Test
    fun anotherServerAndUnpairingForgetUsesAndTheCachesAge() {
        for (leave in listOf<() -> Unit>({ Passwords.reset() }, { Passwords.forget(ctx) })) {
            use()
            Passwords.recordUse(ctx, "personal", "b", "example.com")
            age(System.currentTimeMillis())
            assertEquals(listOf("b", "a"), Passwords.logins("com.android.chrome", "example.com").map { it.item.id })
            assertTrue(Passwords.cacheAgeMs() < 60_000)
            leave()
            assertEquals(Long.MAX_VALUE, Passwords.cacheAgeMs())
            use() // the next server happens to have the same ids: nothing of the last one ranks them
            assertEquals(listOf("a", "b"), Passwords.logins("com.android.chrome", "example.com").map { it.item.id })
            assertEquals(listOf("a", "b"), Passwords.logins(null, null).map { it.item.id })
        }
    }

    @Test
    fun alwaysAllowWaitsOnThePhoneBeforeTheServerAnswers() = kotlinx.coroutines.runBlocking {
        // A server that takes the connection and never answers: the app may end at any moment while it tries.
        java.net.ServerSocket(0, 5, java.net.InetAddress.getByName("127.0.0.1")).use { silent ->
            Passwords.items.value = mapOf("work" to PwItems(PwVaultHead("work", "Work"), listOf(PwItem("b", title = "B", urls = listOf("https://example.org")))))
            val api = dev.taskdesk.mobile.api.Api(Pairing("127.0.0.1", silent.localPort, "t"))
            val sending = launch(kotlinx.coroutines.Dispatchers.IO) { Passwords.linkTarget(ctx, api, "work", "b", null, "com.example.app", web = false) }
            kotlinx.coroutines.withTimeout(5_000) { while (Passwords.pending(ctx).isEmpty()) kotlinx.coroutines.delay(20) }
            assertTrue(sending.isActive)
            assertTrue(Passwords.pending(ctx).single().toString().contains("\"addUrl\":\"androidapp://com.example.app\""))
            sending.cancel()
        }
        Passwords.forget(ctx)
    }
}
