package dev.taskdesk.mobile.vault

import android.content.Context
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject

/**
 * Hosts where someone other than the site's owner publishes (shared/passwords/related-domains.json `userContent`): a
 * subdomain of wordpress.com, atlassian.net, dropboxusercontent.com, ... other than www. Such a host matches only a
 * login saved for that very host, never the parent's, a sibling's or a related domain's (PwMatch.urlMatch; the same
 * rule as server/pwmatch.ts `isUserContentHost` and ios/Dreamshift/PwMatch.swift, tested by the shared cases).
 */
object UserContent {
    @Volatile private var parents: Set<String>? = null

    fun init(ctx: Context) {
        if (parents != null) return
        runCatching { ctx.assets.open("related-domains.json").bufferedReader().use { parse(it.readText()) } }
            .getOrNull()?.let { parents = it }
    }

    fun parse(raw: String): Set<String> {
        val arr = runCatching { kotlinx.serialization.json.Json.parseToJsonElement(raw).jsonObject["userContent"] as? JsonArray }.getOrNull() ?: return emptySet()
        return arr.mapNotNull { (it as? JsonPrimitive)?.content?.trim()?.lowercase()?.takeIf(String::isNotEmpty) }.toSet()
    }

    private fun parents(): Set<String> {
        parents?.let { return it }
        // Unit tests: the shared file on the classpath (build.gradle.kts adds shared/passwords to the test resources).
        val loaded = runCatching {
            UserContent::class.java.classLoader?.getResourceAsStream("related-domains.json")?.bufferedReader()?.use { parse(it.readText()) }
        }.getOrNull() ?: emptySet()
        parents = loaded
        return loaded
    }

    fun isUserContentHost(host: String): Boolean {
        val h = host.lowercase().trimEnd('.')
        val set = parents()
        var i = h.indexOf('.')
        while (i > 0) {
            val parent = h.substring(i + 1)
            if (parent in set) return h != "www.$parent"
            i = h.indexOf('.', i + 1)
        }
        return false
    }
}
