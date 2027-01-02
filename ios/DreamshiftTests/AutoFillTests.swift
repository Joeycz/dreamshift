import XCTest
@testable import Dreamshift

/// What the AutoFill list and the keyboard bar show (PasswordShared.swift, docs/passwords.md "On the phone").
final class AutoFillTests: XCTestCase {
    private func item(_ title: String, urls: [String] = [], hosts: [String] = [], user: String? = nil) -> PwItem {
        var it = PwItem(id: "i1", kind: "login", title: title, urls: urls, hosts: hosts, folder: nil, last4: nil, exp: nil, updatedAt: 0, archived: false, versions: 0, fields: [:])
        it.user = user
        return it
    }

    /// The keyboard bar never offers the bare title: an unknown username reads "<title> · <vault>".
    func testIdentityNamesTheAccountNeverTheBareTitle() {
        var e = PwShared.Entry(host: "accounts.google.com", user: "", record: "personal/i1", title: "Google", vaultName: "Personal", password: true, code: true)
        XCTAssertEqual(e.shown, "Google · Personal")
        XCTAssertEqual(e.codeLabel, "Google · Personal")
        e.user = "sam@example.com"
        XCTAssertEqual(e.shown, "sam@example.com")
        XCTAssertEqual(e.codeLabel, "Google · sam@example.com")
    }

    /// A login with a password, a username and a code; the boxes are made up (nothing here opens them).
    private func login(_ urls: [String], rules: [String: String]? = nil, id: String = "i1", otp: Bool = true) -> PwItem {
        var it = item("Example", urls: urls, hosts: urls.map { PwShared.hostOf($0) })
        it.id = id
        it.urlRules = rules
        for f in ["username", "password"] + (otp ? ["otp"] : []) { it.fields[f] = PwSealed(v: 2, epk: "e", box: "box-\(f)", kid: "k") }
        return it
    }

    private func passkey(_ rpId: String) -> PwItem {
        var it = item(rpId, urls: ["https://\(rpId)"], hosts: [rpId])
        it.kind = "passkey"
        it.fields = ["passkey": PwSealed(v: 2, epk: "e", box: "b", kid: "k")]
        return it
    }

    private let values = ["username": "sam@example.com", "password": "pw-1", "otp": "code-1"]

    private func grant(_ it: PwItem, site: String?, at: Double = 1000, boot: String? = "b1") -> PwShared.FillGrant? {
        PwShared.newGrant(sid: "s1", vault: "v", item: it, site: site, fields: values, at: at, boot: boot)
    }

    /// A grant is for a registrable domain: the email page and the password page of one sign-in share it. Where
    /// subdomains belong to different people, each host stands alone; another port is another site.
    func testSiteKey() {
        XCTAssertEqual(PwShared.siteKey("accounts.example.com"), "example.com")
        XCTAssertEqual(PwShared.siteKey("https://login.example.com/signin?x=1"), "example.com")
        XCTAssertEqual(PwShared.siteKey("www.example.co.uk"), "example.co.uk")
        XCTAssertEqual(PwShared.siteKey("https://app.example.com:8443/"), "example.com:8443")
        XCTAssertEqual(PwShared.siteKey("192.168.1.1"), "192.168.1.1")
        XCTAssertEqual(PwShared.siteKey("http://192.168.1.1:8080/login"), "192.168.1.1:8080")
        XCTAssertEqual(PwShared.siteKey("https://one.wordpress.com/wp-login.php"), "one.wordpress.com")
        XCTAssertEqual(PwShared.siteKey("two.wordpress.com"), "two.wordpress.com")
        XCTAssertEqual(PwShared.siteKey("https://one.sharepoint.com:8443"), "one.sharepoint.com:8443")
        XCTAssertEqual(PwShared.siteKey("www.wordpress.com"), "wordpress.com")
        for h in ["wordpress.com", "www.wordpress.com", "one.wordpress.com", "a.b.zendesk.com"] { XCTAssertTrue(PwMatch.isOnUserContentDomain(h), h) }
        for h in ["example.com", "one.example.com", "notwordpress.com"] { XCTAssertFalse(PwMatch.isOnUserContentDomain(h), h) }
    }

    /// A grant is kept and used only for the request's own site. A request without a service identifier has no grant
    /// site (never the login's own host), so a second such request, from any app, asks for Face ID again.
    func testNoGrantWithoutTheRequestsSite() {
        let it = login(["https://example.com"])
        for none in [nil, "", "   "] as [String?] {
            XCTAssertNil(PwShared.grantSite(it, site: none))
            XCTAssertNil(grant(it, site: none))
        }
        XCTAssertEqual(PwShared.grantSite(it, site: "https://accounts.example.com/login"), "example.com")
        XCTAssertNil(PwShared.grantSite(passkey("example.com"), site: "example.com"), "a passkey always asks")
    }

    /// One approval covers the pages of one sign-in, for that login only.
    func testGrantCoversOneLoginOnOneSite() throws {
        let it = login(["https://example.com"])
        let g = try XCTUnwrap(grant(it, site: "https://accounts.example.com/login"))
        XCTAssertTrue(PwShared.grantFits(g, vault: "v", item: it, site: "www.example.com"))
        XCTAssertFalse(PwShared.grantFits(g, vault: "v", item: it, site: nil))
        XCTAssertFalse(PwShared.grantFits(g, vault: "v", item: it, site: "example.org"))
        XCTAssertFalse(PwShared.grantFits(g, vault: "other", item: it, site: "example.com"))
        XCTAssertFalse(PwShared.grantFits(g, vault: "v", item: login(["https://example.com"], id: "i2"), site: "example.com"))
        var changed = it
        changed.fields["password"]?.box = "newer"
        XCTAssertFalse(PwShared.grantFits(g, vault: "v", item: changed, site: "example.com"), "a changed password is not filled from the old approval")
    }

    /// Hosts of one user-content domain never share a grant, whichever of them the login is for.
    func testUserContentHostsShareNoGrant() throws {
        let one = login(["https://one.wordpress.com"])
        let g = try XCTUnwrap(grant(one, site: "https://one.wordpress.com/wp-login.php"))
        XCTAssertTrue(PwShared.grantFits(g, vault: "v", item: one, site: "one.wordpress.com"))
        XCTAssertFalse(PwShared.grantFits(g, vault: "v", item: one, site: "two.wordpress.com"))
        XCTAssertFalse(PwShared.grantFits(g, vault: "v", item: one, site: "wordpress.com"))
        let root = login(["https://wordpress.com"])
        let r = try XCTUnwrap(grant(root, site: "wordpress.com"))
        XCTAssertFalse(PwShared.grantFits(r, vault: "v", item: root, site: "two.wordpress.com"))
    }

    /// "Allow Once" on another site, and a site the login's rules leave out: nothing is kept, so a code asks again.
    func testNoGrantOnASiteTheLoginIsNotFor() throws {
        XCTAssertNil(grant(login(["https://example.com"]), site: "example.org"))
        let exact = login(["https://a.example.com"], rules: ["https://a.example.com": "exact"])
        let g = try XCTUnwrap(grant(exact, site: "a.example.com"))
        XCTAssertFalse(PwShared.grantFits(g, vault: "v", item: exact, site: "b.example.com"), "the same domain, but the rule is this host only")
        XCTAssertNil(grant(exact, site: "b.example.com"))
        let never = login(["https://example.com", "https://b.example.com"], rules: ["https://b.example.com": "never"])
        XCTAssertNotNil(grant(never, site: "example.com"))
        XCTAssertNil(grant(never, site: "b.example.com"))
    }

    /// A suggestion above the keyboard names the login's own host, maybe not the page's: no fill without Face ID where
    /// the difference counts.
    func testSuggestionUsesNoGrantWhereThePageIsUnknown() {
        XCTAssertTrue(PwShared.barSiteHolds(login(["https://example.com"]), site: "example.com"))
        XCTAssertFalse(PwShared.barSiteHolds(login(["https://example.com"]), site: nil))
        XCTAssertFalse(PwShared.barSiteHolds(login(["https://one.wordpress.com"]), site: "one.wordpress.com"))
        XCTAssertFalse(PwShared.barSiteHolds(login(["https://wordpress.com"]), site: "wordpress.com"))
        XCTAssertFalse(PwShared.barSiteHolds(login(["https://a.example.com", "https://example.com"], rules: ["https://a.example.com": "exact"]), site: "example.com"))
        XCTAssertFalse(PwShared.barSiteHolds(login(["https://a.example.com", "https://example.com"], rules: ["https://a.example.com": "never"]), site: "example.com"))
    }

    /// The 90 s of a fill grant run on the monotonic clock of one boot: a wall-clock change does not touch them, a
    /// restart or a clock reading before the grant ends it. Without a boot id there is no grant at all.
    func testGrantWindowIsMonotonic() {
        XCTAssertTrue(PwShared.grantHolds(at: 1000, boot: "b1", now: 1000, nowBoot: "b1"))
        XCTAssertTrue(PwShared.grantHolds(at: 1000, boot: "b1", now: 1089.9, nowBoot: "b1"))
        XCTAssertFalse(PwShared.grantHolds(at: 1000, boot: "b1", now: 1090.1, nowBoot: "b1"))
        XCTAssertFalse(PwShared.grantHolds(at: 1000, boot: "b1", now: 999, nowBoot: "b1"))
        XCTAssertFalse(PwShared.grantHolds(at: 1000, boot: "b1", now: 1010, nowBoot: "b2"))
        XCTAssertFalse(PwShared.grantHolds(at: nil, boot: "b1", now: 1010, nowBoot: "b1"))
        XCTAssertFalse(PwShared.grantHolds(at: 5, boot: nil, now: 50, nowBoot: nil), "two unknown boots are not the same one")
        XCTAssertFalse(PwShared.grantHolds(at: 5, boot: "", now: 50, nowBoot: ""))
        XCTAssertFalse(PwShared.grantHolds(at: 5, boot: "b1", now: 50, nowBoot: nil))
        XCTAssertNil(grant(login(["https://example.com"]), site: "example.com", boot: nil))
        XCTAssertNil(grant(login(["https://example.com"]), site: "example.com", boot: ""))
        let a = PwShared.monotonicNow(), b = PwShared.monotonicNow()
        XCTAssertGreaterThan(a, 0)
        XCTAssertGreaterThanOrEqual(b, a)
        XCTAssertEqual(PwShared.bootSession(), PwShared.bootSession())
    }

    /// What the purge keeps (`currentGrant` deletes everything `liveGrant` does not give back): only a grant that still
    /// runs, of this boot and this server. It holds the one login's values, never a vault token.
    func testPurgeKeepsOnlyARunningGrant() throws {
        let it = login(["https://example.com"])
        let d = try JSONEncoder().encode(try XCTUnwrap(PwShared.newGrant(sid: "s1", vault: "v", item: it, site: "example.com", fields: values.merging(["notes": "n"]) { $1 }, at: 1000, boot: "b1")))
        XCTAssertEqual(PwShared.liveGrant(d, now: 1050, nowBoot: "b1", sid: "s1")?.fields, values)
        XCTAssertNil(PwShared.liveGrant(d, now: 1091, nowBoot: "b1", sid: "s1"), "over")
        XCTAssertNil(PwShared.liveGrant(d, now: 1050, nowBoot: "b2", sid: "s1"), "restarted")
        XCTAssertNil(PwShared.liveGrant(d, now: 1050, nowBoot: nil, sid: "s1"), "the boot cannot be read")
        XCTAssertNil(PwShared.liveGrant(d, now: 1050, nowBoot: "b1", sid: "s2"), "another server")
        XCTAssertNil(PwShared.liveGrant(nil, now: 1050, nowBoot: "b1", sid: "s1"))
        let old = Data(#"{"sid":"s1","vault":"v","item":"i1","site":"example.com","token":"t","until":9999999999,"at":1000,"boot":"b1"}"#.utf8)
        XCTAssertNil(PwShared.liveGrant(old, now: 1050, nowBoot: "b1", sid: "s1"), "a grant with a vault token goes")
    }

    /// A page that asks for a passkey of its parent domain: the password counts for the page only, the passkey for the
    /// relying party only.
    func testPasskeyPageScoresLoginsByThePage() {
        let page = ["https://two.wordpress.com/login"], rp = "wordpress.com"
        XCTAssertEqual(PwShared.score(login(["https://wordpress.com"]), sites: page, rpId: rp), 0)
        XCTAssertEqual(PwShared.score(login(["https://two.wordpress.com"]), sites: page, rpId: rp), 3)
        XCTAssertEqual(PwShared.score(passkey("wordpress.com"), sites: page, rpId: rp), 3)
        XCTAssertEqual(PwShared.score(passkey("two.wordpress.com"), sites: page, rpId: rp), 0)
        XCTAssertEqual(PwShared.score(passkey("example.com"), sites: ["example.com"], rpId: nil), 0)
        // No page named: no login is a match, so each asks first.
        XCTAssertEqual(PwShared.score(login(["https://wordpress.com"]), sites: [], rpId: rp), 0)
        XCTAssertEqual(PwShared.matchedSite(login(["https://example.com"]), in: ["example.org", "a.example.com", "example.com"]), "example.com")
        XCTAssertNil(PwShared.matchedSite(login(["https://example.com"]), in: ["example.org"]))
    }

    /// The code is copied with the password only on the login's own site, and only when the login has one.
    func testCopiesTheCodeOnlyOnTheLoginsSite() {
        let it = login(["https://example.com"])
        XCTAssertTrue(PwShared.copiesCode(it, site: "accounts.example.com", pageKnown: true))
        XCTAssertTrue(PwShared.copiesCode(it, site: "example.com", pageKnown: false))
        XCTAssertFalse(PwShared.copiesCode(it, site: "example.org", pageKnown: true))
        XCTAssertFalse(PwShared.copiesCode(it, site: nil, pageKnown: true))
        XCTAssertFalse(PwShared.copiesCode(login(["https://example.com"], otp: false), site: "example.com", pageKnown: true))
        let blog = login(["https://one.wordpress.com"])
        XCTAssertTrue(PwShared.copiesCode(blog, site: "one.wordpress.com", pageKnown: true))
        XCTAssertFalse(PwShared.copiesCode(blog, site: "one.wordpress.com", pageKnown: false))
    }

    /// iOS gets no host the person set to "exact" or "never".
    func testPublishedHosts() {
        let it = login(["https://a.example.com", "https://b.example.com/login", "https://c.example.com"], rules: ["https://a.example.com": "exact", "https://c.example.com": "never"])
        XCTAssertEqual(PwShared.publishedHosts(it), ["b.example.com"])
        XCTAssertEqual(PwShared.publishedHosts(item("x", hosts: ["example.com"])), ["example.com"])
        let both = login(["https://example.com/a", "https://example.com/b"], rules: ["https://example.com/a": "never"])
        XCTAssertEqual(PwShared.publishedHosts(both).filter { $0 == "example.com" }, [], "never wins on its host")
    }

    /// "Always Allow" queues the new address alone, and it joins the login's list as the server has it when the save goes.
    func testLinkAddsOneWebsiteToTheNewestList() throws {
        let old = login(["https://example.com", "https://old.example.net"])
        let vault = PwVault(slug: "v", name: "V", level: "free", publicKey: "", keep: nil, from: nil, items: [old])
        let page = PwPage(person: "p", vaults: [vault])
        let l = try XCTUnwrap(PwShared.linked(page, vault: "v", itemId: "i1", site: "https://shop.example.org/login"))
        XCTAssertEqual(l.item.urls, ["https://example.com", "https://old.example.net", "https://shop.example.org"])
        XCTAssertEqual(l.page.vaults[0].items[0].hosts.last, "shop.example.org")
        XCTAssertNotNil(PwShared.grantSite(l.item, site: "shop.example.org"), "now a site of this login")
        XCTAssertNil(l.save["urls"])
        XCTAssertEqual(l.save[PwShared.addUrlField] as? String, "https://shop.example.org")

        // The web changed the list meanwhile: its change stays.
        var newest = page
        newest.vaults[0].items[0].urls = ["https://new.example.net"]
        newest.vaults[0].items[0].hosts = ["new.example.net"]
        let body = try XCTUnwrap(PwShared.withNewestUrls(l.save, newest: newest))
        XCTAssertEqual(body["urls"] as? [String], ["https://new.example.net", "https://shop.example.org"])
        XCTAssertNil(body[PwShared.addUrlField])
        XCTAssertEqual(body["id"] as? String, "i1")

        // Nothing left to send: there already, set to "never" there, a full list, or the login is gone.
        XCTAssertNil(PwShared.withNewestUrls(l.save, newest: l.page))
        newest.vaults[0].items[0] = login(["https://shop.example.org/x"], rules: ["https://shop.example.org/x": "never"])
        XCTAssertNil(PwShared.withNewestUrls(l.save, newest: newest))
        newest.vaults[0].items[0] = login((0 ..< PwShared.maxUrls).map { "https://s\($0).example.net" })
        XCTAssertNil(PwShared.withNewestUrls(l.save, newest: newest))
        newest.vaults[0].items = []
        XCTAssertNil(PwShared.withNewestUrls(l.save, newest: newest))
        // A save that also holds a value goes on without the address; one without an address is not touched.
        var value = l.save
        value["fields"] = ["password": ["v": 2]]
        XCTAssertNotNil(PwShared.withNewestUrls(value, newest: newest)?["fields"])
        XCTAssertEqual(PwShared.withNewestUrls(["id": "x", "urls": ["https://example.com"]], newest: newest)?["urls"] as? [String], ["https://example.com"])
    }

    /// "Always Allow" is offered only where the link would work.
    func testCanLink() {
        XCTAssertTrue(PwShared.canLink(login(["https://example.com"]), site: "example.org"))
        XCTAssertFalse(PwShared.canLink(login(["https://example.org/a"], rules: ["https://example.org/a": "never"]), site: "example.org"))
        XCTAssertFalse(PwShared.canLink(login(["https://example.com"]), site: ""))
        // A private address and a port are kept as opened, so the saved address fits the page again.
        XCTAssertEqual(PwSave.url(for: "http://192.168.1.1/login"), "http://192.168.1.1")
        XCTAssertEqual(PwSave.url(for: "https://app.example.com:8443/x"), "https://app.example.com:8443")
        XCTAssertEqual(PwSave.url(for: "http://www.example.com/login"), "https://example.com")
        XCTAssertTrue(PwShared.canLink(login(["https://example.com"]), site: "http://192.168.1.1:8080/login"))
    }

    /// The row's title and site come from the item's addresses (its hosts when it has none).
    func testRowTitleAndSite() {
        XCTAssertEqual(PwShared.displayTitle(item("accounts.google.com", urls: ["https://accounts.google.com/"])), "Google")
        XCTAssertEqual(PwShared.displayTitle(item("accounts.google.com", hosts: ["accounts.google.com"])), "Google")
        XCTAssertEqual(PwShared.displayTitle(item("Google · Work", urls: ["https://accounts.google.com"])), "Google · Work")
        XCTAssertEqual(PwShared.siteLabel(item("x", urls: ["https://accounts.google.com"])), "google.com")
    }

    /// The username known without opening anything: the kept one first, else a free vault's from the server.
    func testKnownUser() {
        let it = item("Google", user: "lee.family@example.com")
        XCTAssertEqual(PwShared.knownUser(it, vault: "v", users: [:]), "lee.family@example.com")
        XCTAssertEqual(PwShared.knownUser(it, vault: "v", users: ["v/i1": "sam@example.com"]), "sam@example.com")
        XCTAssertEqual(PwShared.knownUser(it, vault: "v", users: ["v/i1": ""]), "lee.family@example.com")
        XCTAssertNil(PwShared.knownUser(item("Google", user: ""), vault: "v", users: [:]))
    }

    /// A free vault's `user` from the server decodes; a page without it (an older server) still does.
    func testPageWithAndWithoutUser() throws {
        let json = #"{"person":"p","vaults":[{"slug":"v","name":"V","level":"free","publicKey":"k","items":[{"id":"a","kind":"login","title":"T","urls":[],"hosts":[],"updatedAt":0,"archived":false,"fields":{},"user":"u@example.com"},{"id":"b","kind":"login","title":"T","urls":[],"hosts":[],"updatedAt":0,"archived":false,"fields":{}}]}]}"#
        let page = try JSONDecoder().decode(PwPage.self, from: Data(json.utf8))
        XCTAssertEqual(page.vaults[0].items.map(\.user), ["u@example.com", nil])
    }
}
