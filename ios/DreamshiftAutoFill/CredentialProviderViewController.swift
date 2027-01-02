import AuthenticationServices
import CryptoKit
import LocalAuthentication
import SwiftUI

/// Dreamshift as an iOS password manager (AutoFill credential provider, docs/passwords.md "On the phone"). It reads the
/// vaults the app last saw (PwShared: sealed fields only, no network) and opens the one login picked with Face ID:
/// this phone's Secure Enclave key opens the vault's keep copy, its key the username, password or one-time code.
/// Nothing is cached in the clear. It fills passwords, verification codes (iOS 18+, `ProvidesOneTimeCodes`) and text
/// from the AutoFill menu (iOS 18+, `ProvidesTextToInsert`), and from iOS 26.2 saves new logins (SaveView). It is a
/// passkey provider too (`ProvidesPasskeys`, docs/passwords.md "Passkeys"): a site's new passkey is made and sealed
/// here (RegisterView), and a sign-in opens the passkey with Face ID and signs here (Passkeys.swift).
///
/// One unlock per sign-in: after a fill with Face ID the same login on the same site fills again without a prompt for
/// 90 s (PwShared.FillGrant: the email page, the password page, the code page), also straight from the keyboard bar
/// (`provideCredentialWithoutUserInteraction`), except where the bar's suggestion does not say which site the page is
/// (PwShared.barSiteHolds). A login picked on another site than its own asks every time. Every Face ID here also keeps the usernames of the vaults it opens
/// (PwShared.rememberUsers), so the list and the bar name each account; each fill is queued for the server's last use.
///
/// A fill never closes the sheet on a failure: the list stays with the reason on top (`FillModel.error`), so a
/// cancelled Face ID or a vault that does not open here can be seen and tried again. Face ID starts only once the
/// sheet is on screen (`viewDidAppear`): asked earlier, iOS refuses it and the sheet closed at once.
final class CredentialProviderViewController: ASCredentialProviderViewController {
    private var host: UIHostingController<AnyView>?
    private let model = FillModel()
    private var onScreen = false
    private var queued: (() -> Void)?
    /// The passkey sign-in iOS asks for: the site (checked by iOS against the page), the client data hash to sign
    /// and the passkeys the site allows (empty: any of its own).
    private struct PasskeyAsk { var rpId: String; var clientDataHash: Data; var allowed: [Data] }
    private var passkeyAsk: PasskeyAsk?
    /// Whether iOS named the page itself (a list). A suggestion above the keyboard names only the login's own site.
    private var pageKnown = true

    override init(nibName nibNameOrNil: String?, bundle nibBundleOrNil: Bundle?) {
        super.init(nibName: nibNameOrNil, bundle: nibBundleOrNil)
        PwShared.purgeGrant()
    }

    required init?(coder: NSCoder) {
        super.init(coder: coder)
        PwShared.purgeGrant()
    }

    // MARK: Lists

    override func prepareCredentialList(for serviceIdentifiers: [ASCredentialServiceIdentifier]) {
        show(.password, sites: serviceIdentifiers.map(\.identifier))
    }

    /// iOS 17+ asks this way when the page could also take a passkey: Dreamshift offers the site's passkeys and its
    /// passwords. The passkeys are those of the relying party, the passwords those of the page (PwShared.score).
    override func prepareCredentialList(for serviceIdentifiers: [ASCredentialServiceIdentifier], requestParameters: ASPasskeyCredentialRequestParameters) {
        passkeyAsk = PasskeyAsk(rpId: requestParameters.relyingPartyIdentifier, clientDataHash: requestParameters.clientDataHash, allowed: requestParameters.allowedCredentials)
        show(.passkey, sites: serviceIdentifiers.map(\.identifier))
    }

    @available(iOS 18.0, *)
    override func prepareOneTimeCodeCredentialList(for serviceIdentifiers: [ASCredentialServiceIdentifier]) {
        show(.code, sites: serviceIdentifiers.map(\.identifier))
    }

    /// Long-press a field › AutoFill › Passwords: pick a login, then its username, password or code to insert.
    @available(iOS 18.0, *)
    override func prepareInterfaceForUserChoosingTextToInsert() {
        show(.text, sites: [])
    }

    override func prepareInterfaceForExtensionConfiguration() {
        show(.configure, sites: [])
    }

    // MARK: A suggestion above the keyboard

    /// A tap on a suggestion above the keyboard. Within a sign-in's grant (the same login on the same site, 90 s after
    /// a Face ID fill) the password or code fills at once; otherwise iOS opens the sheet and Face ID asks.
    override func provideCredentialWithoutUserInteraction(for credentialRequest: ASCredentialRequest) {
        var isCode = false
        if #available(iOS 18.0, *) { isCode = credentialRequest.type == .oneTimeCode }
        let identity = credentialRequest.credentialIdentity
        let site = identity.serviceIdentifier.identifier
        let parts = (identity.recordIdentifier ?? "").split(separator: "/").map(String.init)
        guard credentialRequest.type == .password || isCode, parts.count == 2,
              let page = PwShared.page(), let v = page.vaults.first(where: { $0.slug == parts[0] }), let it = v.items.first(where: { $0.id == parts[1] }),
              PwShared.barSiteHolds(it, site: site), let grant = PwShared.useGrant(vault: v.slug, item: it, site: site) else {
            if credentialRequest.type != .passkeyAssertion { PwShared.dropGrant() }
            return needsUserInteraction()
        }
        if isCode {
            guard let otp = grant.fields["otp"], let code = try? PwTotp.code(otp) else { return needsUserInteraction() }
            PwShared.recordUse(record: "\(v.slug)/\(it.id)", site: site)
            if #available(iOS 18.0, *) { extensionContext.completeOneTimeCodeRequest(using: ASOneTimeCodeCredential(code: code), completionHandler: nil) }
        } else {
            guard let password = grant.fields["password"] else { return needsUserInteraction() }
            PwShared.recordUse(record: "\(v.slug)/\(it.id)", site: site)
            extensionContext.completeRequest(withSelectedCredential: ASPasswordCredential(user: grant.fields["username"] ?? "", password: password), completionHandler: nil)
        }
    }

    private func needsUserInteraction() {
        extensionContext.cancelRequest(withError: NSError(domain: ASExtensionErrorDomain, code: ASExtensionError.userInteractionRequired.rawValue))
    }

    override func prepareInterfaceToProvideCredential(for credentialRequest: ASCredentialRequest) {
        let identity = credentialRequest.credentialIdentity
        var mode = AutoFillMode.password
        if #available(iOS 18.0, *), credentialRequest.type == .oneTimeCode { mode = .code }
        else if credentialRequest.type == .passkeyAssertion, let r = credentialRequest as? ASPasskeyCredentialRequest, let pk = r.credentialIdentity as? ASPasskeyCredentialIdentity {
            passkeyAsk = PasskeyAsk(rpId: pk.relyingPartyIdentifier, clientDataHash: r.clientDataHash, allowed: [pk.credentialID])
            mode = .passkey
        } else if credentialRequest.type != .password {
            extensionContext.cancelRequest(withError: NSError(domain: ASExtensionErrorDomain, code: ASExtensionError.credentialIdentityNotFound.rawValue))
            return
        }
        pageKnown = false
        // A passkey's suggestion names its relying party (`passkeyAsk`), never a page a password could be for.
        let sites = mode == .passkey ? [] : [identity.serviceIdentifier.identifier]
        let parts = (identity.recordIdentifier ?? "").split(separator: "/").map(String.init)
        guard parts.count == 2 else {
            model.error = tr("That saved login could not be matched. Pick one from the list.")
            show(mode, sites: sites)
            return
        }
        model.quickFill = true
        show(mode, sites: sites)
        whenOnScreen { [weak self] in Task { @MainActor in await self?.fill(mode, vault: parts[0], item: parts[1], sites: sites) } }
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        onScreen = true
        let q = queued
        queued = nil
        q?()
    }

    private func whenOnScreen(_ f: @escaping () -> Void) {
        if onScreen { f() } else { queued = f }
    }

    // MARK: A new passkey

    // A site asks for a new passkey and the person picked Dreamshift: the sheet shows the site, the account and the
    // vault; Save asks Face ID, makes the key here, seals it to the vault and answers iOS. The sealed item waits on
    // the phone (PwShared.pending) until it reaches the server, and signs in at once from the phone's copy.
    override func prepareInterface(forPasskeyRegistration registrationRequest: ASCredentialRequest) {
        guard let r = registrationRequest as? ASPasskeyCredentialRequest, let id = r.credentialIdentity as? ASPasskeyCredentialIdentity else { return cancel() }
        guard r.supportedAlgorithms.isEmpty || r.supportedAlgorithms.contains(.ES256) else {
            extensionContext.cancelRequest(withError: NSError(domain: ASExtensionErrorDomain, code: ASExtensionError.failed.rawValue, userInfo: [NSLocalizedDescriptionKey: PwWebAuthn.Failure.unsupported.localizedDescription]))
            return
        }
        let rp = id.relyingPartyIdentifier
        let v = RegisterView(page: PwShared.page(), rpId: rp, user: id.userName, save: { [weak self] slug in
            await self?.register(vault: slug, rpId: rp, user: id.userName, userHandle: id.userHandle, clientDataHash: r.clientDataHash)
        }, cancel: { [weak self] in self?.cancel() })
        mount(AnyView(v))
    }

    @MainActor private func register(vault slug: String, rpId: String, user: String, userHandle: Data, clientDataHash: Data) async -> String? {
        guard let page = PwShared.page(), let v = page.vaults.first(where: { $0.slug == slug }) else { return tr("This vault is not on this phone yet. Open Dreamshift once.") }
        let ctx = LAContext()
        ctx.touchIDAuthenticationAllowableReuseDuration = 10
        do { try await ctx.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: tr("Save a passkey for {site} to {vault}", ["site": rpId, "vault": v.name])) } catch { return nil }
        do {
            let pk = PwPasskey.make(rpId: rpId, userName: user, userHandle: userHandle)
            let reg = try PwWebAuthn.register(pk)
            let body = try PwPasskeySave.body(person: page.person, vault: v, passkey: pk)
            PwShared.addLocally(body, user: user, passkey: pk)
            PwShared.queue(body)
            extensionContext.completeRegistrationRequest(using: ASPasskeyRegistrationCredential(relyingParty: pk.rpId, clientDataHash: clientDataHash, credentialID: pk.credentialIdData, attestationObject: reg.attestationObject), completionHandler: nil)
            return nil
        } catch { return error.localizedDescription }
    }

    // MARK: Saving (iOS 26.2+)

    // iOS hands over a login typed into Safari or an app. Saving needs the person: the sheet shows the login and the
    // vault, Face ID approves, then the fields are sealed here to the vault's key.
    @available(iOS 26.2, *)
    override func performWithoutUserInteractionIfPossible(savePasswordRequest: ASSavePasswordRequest) {
        // A generated password filled into a form not sent yet: no question now, the save after the form comes next.
        let code: ASExtensionError.Code = savePasswordRequest.event == .generatedPasswordFilled ? .userCanceled : .userInteractionRequired
        extensionContext.cancelRequest(withError: NSError(domain: ASExtensionErrorDomain, code: code.rawValue))
    }

    @available(iOS 26.2, *)
    override func prepareInterface(for savePasswordRequest: ASSavePasswordRequest) {
        let site = savePasswordRequest.serviceIdentifier.identifier
        let c = savePasswordRequest.credential
        let v = SaveView(page: PwShared.page(), site: site, title: savePasswordRequest.title ?? PwShared.hostOf(site), user: c.user, password: c.password, save: { [weak self] slug, title, user in
            await self?.save(vault: slug, site: site, title: title, user: user, password: c.password)
        }, cancel: { [weak self] in self?.cancel() })
        mount(AnyView(v))
    }

    /// Face ID, then the sealed save: a login already in that vault for the site and username gets the new password.
    @available(iOS 26.2, *)
    @MainActor private func save(vault slug: String, site: String, title: String, user: String, password: String) async -> String? {
        guard let page = PwShared.page(), let v = page.vaults.first(where: { $0.slug == slug }) else { return tr("This vault is not on this phone yet. Open Dreamshift once.") }
        let ctx = LAContext()
        ctx.touchIDAuthenticationAllowableReuseDuration = 10
        do { try await ctx.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: tr("Save {name} to {vault}", ["name": title.isEmpty ? user : title, "vault": v.name])) } catch { return nil }
        do {
            var existing: PwItem?
            if v.keep != nil, let blob = PwShared.keyBlob(), let token = try? PwCrypto.openKeep(v, person: page.person, blob: blob, context: ctx),
               let key = try? PwCrypto.key(fromToken: token, person: page.person, vault: v) {
                let open = { (it: PwItem, f: String) in it.fields[f].flatMap { try? PwCrypto.open($0, key: key, person: page.person, vault: v.slug, item: it.id, field: f) } }
                existing = PwSave.existing(v, site: site, user: user) { open($0, "username") }
                if let e = existing, open(e, "password") == password { extensionContext.completeSavePasswordRequest(completionHandler: nil); return nil }
            }
            let body = try PwSave.body(person: page.person, vault: v, title: title, url: PwSave.url(for: site), user: user, password: password, existing: existing)
            PwShared.addLocally(body, user: user)
            PwShared.queue(body)
            extensionContext.completeSavePasswordRequest(completionHandler: nil)
            return nil
        } catch { return error.localizedDescription }
    }

    // MARK: The sheet

    /// The hosting view is pinned to the sheet with constraints: iOS may size the sheet after this call, and a frame
    /// copied from a still empty view left the sheet blank.
    private func mount(_ root: AnyView) {
        let h = UIHostingController(rootView: root)
        host?.willMove(toParent: nil)
        host?.view.removeFromSuperview()
        host?.removeFromParent()
        addChild(h)
        h.view.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(h.view)
        NSLayoutConstraint.activate([
            h.view.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            h.view.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            h.view.topAnchor.constraint(equalTo: view.topAnchor),
            h.view.bottomAnchor.constraint(equalTo: view.bottomAnchor),
        ])
        h.didMove(toParent: self)
        host = h
    }

    private func show(_ mode: AutoFillMode, sites: [String]) {
        let page = PwShared.page()
        let rpId = mode == .passkey ? passkeyAsk?.rpId : nil
        let v = PickView(model: model, page: page, sites: sites, rpId: rpId, mode: mode, codes: mode == .code ? Self.grantedCodes(page, sites: sites) : [:], pick: { [weak self] slug, id, link in
            Task { @MainActor in await self?.fill(mode, vault: slug, item: id, sites: sites, link: link) }
        }, saveAndFill: { [weak self] slug, title, user, password in
            await self?.createAndFill(vault: slug, site: sites.first ?? rpId ?? "", title: title, user: user, password: password)
        }, insert: { [weak self] text in
            if #available(iOS 18.0, *) { self?.extensionContext.completeRequest(withTextToInsert: text, completionHandler: nil) }
        }, cancel: { [weak self] in
            if mode == .configure { self?.extensionContext.completeExtensionConfigurationRequest() } else { self?.cancel() }
        })
        mount(AnyView(v))
    }

    @MainActor private func createAndFill(vault slug: String, site: String, title: String, user: String, password: String) async -> String? {
        guard let page = PwShared.page(), let v = page.vaults.first(where: { $0.slug == slug }) else {
            return tr("This vault is not on this phone yet. Open Dreamshift once.")
        }
        let ctx = LAContext()
        ctx.touchIDAuthenticationAllowableReuseDuration = 10
        do {
            try await ctx.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: tr("Save & fill {name}", ["name": title.isEmpty ? user : title]))
        } catch { return nil }
        do {
            let body = try PwSave.body(person: page.person, vault: v, title: title, url: PwSave.url(for: site), user: user, password: password)
            PwShared.addLocally(body, user: user)
            PwShared.queue(body)
            if let id = body["id"] as? String { PwShared.recordUse(record: "\(slug)/\(id)", site: site) }
            extensionContext.completeRequest(withSelectedCredential: ASPasswordCredential(user: user, password: password), completionHandler: nil)
            return nil
        } catch {
            return error.localizedDescription
        }
    }

    /// The live code of the login this sign-in unlocked (its grant) for the code list, so it shows and fills without a
    /// second Face ID. Empty without a grant for this site.
    private static func grantedCodes(_ page: PwPage?, sites: [String]) -> [String: PwTotp.Spec] {
        guard let page, let g = PwShared.currentGrant(), let v = page.vaults.first(where: { $0.slug == g.vault }),
              let it = v.items.first(where: { $0.id == g.item }), PwShared.grantFits(g, vault: v.slug, item: it, site: PwShared.matchedSite(it, in: sites)),
              let otp = g.fields["otp"], let spec = try? PwTotp.spec(otp) else { return [:] }
        return ["\(v.slug)/\(it.id)": spec]
    }

    private func cancel() {
        extensionContext.cancelRequest(withError: NSError(domain: ASExtensionErrorDomain, code: ASExtensionError.userCanceled.rawValue))
    }

    // MARK: Filling

    /// What Face ID says before a fill: the login and, when iOS named the page or the person picked a login of another
    /// site, where it goes. A suggestion above the keyboard names only the login's own site, so that is not claimed.
    private func reason(_ it: PwItem, mode: AutoFillMode, site: String?, matches: Bool) -> String {
        if it.kind == "passkey" { return tr("Sign in to {site}", ["site": it.hosts.first ?? it.title]) }
        let name = PwShared.displayTitle(it)
        guard mode != .text, pageKnown || !matches, let host = site.map({ PwShared.hostOf($0) }), !host.isEmpty else { return tr("Fill {name}", ["name": name]) }
        return mode == .code ? tr("Fill the code of {name} on {site}", ["name": name, "site": host]) : tr("Fill {name} on {site}", ["name": name, "site": host])
    }

    /// Opens one login (or passkey) and answers iOS with it. `sites`: as iOS named them. `link`: the person chose Always
    /// Allow for a login of another site; the site is added to the login only once it was approved and opened.
    @MainActor private func fill(_ mode: AutoFillMode, vault slug: String, item id: String, sites: [String] = [], link: Bool = false) async {
        guard !model.busy else { return }
        guard let page = PwShared.page(), let blob = PwShared.keyBlob(),
              let v = page.vaults.first(where: { $0.slug == slug }), let it = v.items.first(where: { $0.id == id }) else {
            model.quickFill = false
            model.error = tr("This login is not on this phone yet. Open Dreamshift › Settings › Passwords and keys › Your vaults once.")
            return
        }
        model.busy = true
        defer { model.busy = false }
        let rec = "\(v.slug)/\(it.id)"
        let matched = PwShared.matchedSite(it, in: sites)
        let site = matched ?? sites.first
        // The site of a use (ranking only) may fall back to the login's own host; a grant never does (grantSite).
        let usedSite = site ?? it.hosts.first
        // One unlock per sign-in: a password or code of the login this sign-in already unlocked, on the same site, within
        // its 90 s. Only the request's own site counts, and only when the login fits it: a request without a service
        // identifier and a login picked on another site neither use nor keep a grant, so they always ask. So does a
        // suggestion above the keyboard that does not tell which site the page is. Passkeys (their signature says the
        // person was verified) and text to insert always ask.
        let mayUse = mode != .text && (pageKnown || PwShared.barSiteHolds(it, site: site))
        let grant = mayUse ? PwShared.useGrant(vault: v.slug, item: it, site: site) : nil
        if grant == nil { PwShared.dropGrant() }
        let ctx = LAContext()
        var opened: P256.KeyAgreement.PrivateKey?
        if grant == nil {
            ctx.touchIDAuthenticationAllowableReuseDuration = 10
            do {
                try await ctx.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason(it, mode: mode, site: site ?? passkeyAsk?.rpId, matches: matched != nil))
            } catch let e as LAError where [.userCancel, .systemCancel, .appCancel].contains(e.code) {
                model.quickFill = false
                return // the list stays; pick again or Cancel
            } catch {
                model.quickFill = false
                model.error = error.localizedDescription
                return
            }
            do {
                opened = try PwCrypto.key(fromToken: PwCrypto.openKeep(v, person: page.person, blob: blob, context: ctx), person: page.person, vault: v)
            } catch {
                model.quickFill = false
                model.error = error.localizedDescription
                return
            }
        }
        let key = opened
        do {
            let open = { (f: String) throws -> String? in
                guard let key else { return grant?.fields[f] }
                return try it.fields[f].map { try PwCrypto.open($0, key: key, person: page.person, vault: v.slug, item: it.id, field: f) }
            }
            // After a Face ID: the usernames of every vault this unlock opens, for the list and the keyboard bar
            // (only those not kept yet, so a fill stays quick). Returns whether it published the keyboard bar again.
            let rememberUsers = { (page: PwPage) -> Bool in
                guard let key else { return false }
                let knownUsers = PwShared.users(), knownPasskeys = PwShared.cachedPasskeys()
                var keys = PwShared.openKeys(page: page, blob: blob, context: ctx) { other in
                    other.slug != v.slug && PwShared.lacksUsers(other, users: knownUsers, passkeys: knownPasskeys)
                }
                keys[v.slug] = key
                return PwShared.rememberUsers(page: page, keys: keys, all: false)
            }
            // The password or code is open and goes to iOS next: only now an "Always Allow" is saved and a Face ID keeps
            // its grant for the next step of this sign-in (none on a site that is still not the login's).
            let filled = { (noted: Bool) -> Void in
                let linked = link ? site.flatMap { PwShared.linkSite(vault: v.slug, itemId: it.id, site: $0) } : nil
                PwShared.recordUse(record: rec, site: usedSite)
                if key != nil {
                    var fields: [String: String] = [:]
                    for f in PwShared.fillFields { fields[f] = (try? open(f)) ?? nil }
                    PwShared.keepGrant(vault: v.slug, item: linked?.item ?? it, site: site, fields: fields)
                }
                let now = linked?.page ?? page
                if !rememberUsers(now) && (noted || linked != nil) { PwShared.publishFromPage(now) }
            }
            if it.kind == "passkey" {
                guard let ask = passkeyAsk, let raw = try open("passkey") else { model.quickFill = false; model.error = tr("This site did not ask for a passkey."); return }
                let pk = try PwPasskey.parse(raw)
                let a = try PwWebAuthn.assert(pk, rpId: ask.rpId, clientDataHash: ask.clientDataHash, allowed: ask.allowed)
                PwShared.recordUse(record: rec, site: ask.rpId)
                _ = rememberUsers(page)
                extensionContext.completeAssertionRequest(using: ASPasskeyAssertionCredential(userHandle: pk.userHandleData, relyingParty: pk.rpId, signature: a.signature, clientDataHash: ask.clientDataHash, authenticatorData: a.authenticatorData, credentialID: pk.credentialIdData), completionHandler: nil)
                return
            }
            switch mode {
            case .password, .passkey:
                guard let password = try open("password") else { model.quickFill = false; model.error = tr("“{name}” has no password.", ["name": PwShared.displayTitle(it)]); return }
                let user = try open("username") ?? ""
                // The login's current code goes to the clipboard for the next page of this sign-in: this phone only, 90 s.
                // Only on the login's own site (copiesCode), also not on one just linked to it.
                if PwShared.copiesCode(it, site: site, pageKnown: pageKnown), let otp = try? open("otp"), let code = try? PwTotp.code(otp), !code.isEmpty {
                    UIPasteboard.general.setItems([[UIPasteboard.typeAutomatic: code]], options: [.localOnly: true, .expirationDate: Date().addingTimeInterval(90)])
                }
                filled(PwShared.noteUser(record: rec, user: user))
                extensionContext.completeRequest(withSelectedCredential: ASPasswordCredential(user: user, password: password), completionHandler: nil)
            case .code:
                guard let otp = try open("otp") else { model.quickFill = false; model.error = tr("“{name}” has no one-time code.", ["name": PwShared.displayTitle(it)]); return }
                let code = try PwTotp.code(otp)
                filled(false)
                if #available(iOS 18.0, *) { extensionContext.completeOneTimeCodeRequest(using: ASOneTimeCodeCredential(code: code), completionHandler: nil) }
            case .text:
                var choices: [FillModel.Choice] = []
                if let u = try open("username"), !u.isEmpty { choices.append(.init(label: tr("Username"), text: u, shown: u)) }
                if let p = try open("password"), !p.isEmpty { choices.append(.init(label: tr("Password"), text: p, shown: String(repeating: "•", count: min(p.count, 12)))) }
                if let o = try open("otp"), let c = try? PwTotp.code(o) { choices.append(.init(label: tr("One-time code"), text: c, shown: c)) }
                _ = rememberUsers(page)
                if choices.isEmpty { model.error = tr("“{name}” has nothing to insert.", ["name": PwShared.displayTitle(it)]) } else { model.error = nil; model.choices = (PwShared.displayTitle(it), choices) }
            case .configure:
                break
            }
        } catch {
            if grant != nil { PwShared.dropGrant() }
            model.quickFill = false
            model.error = error.localizedDescription
        }
    }
}

@MainActor final class FillModel: ObservableObject {
    struct Choice: Identifiable { var label: String; var text: String; var shown: String; var id: String { label } }
    @Published var error: String?
    @Published var busy = false
    @Published var quickFill = false
    @Published var choices: (title: String, list: [Choice])?
}

/// The sheet iOS shows: the list (AutoFillList, shared with the app's demo) with Cancel, "+" New login, the question
/// before a login of another site fills, and the choice of what to insert (text mode).
struct PickView: View {
    @ObservedObject var model: FillModel
    let page: PwPage?
    let sites: [String]
    /// The relying party when the page asks for a passkey (AutoFillList).
    let rpId: String?
    let mode: AutoFillMode
    /// Live codes the list may show (code mode: the login this sign-in unlocked, its grant).
    var codes: [String: PwTotp.Spec] = [:]
    /// The vault, the item and whether its site is to be linked once the fill succeeded (Always Allow).
    let pick: (String, String, Bool) -> Void
    let saveAndFill: (String, String, String, String) async -> String?
    let insert: (String) -> Void
    let cancel: () -> Void
    @State private var creating = false
    @State private var mismatchRow: AutoFillRow?
    /// Usernames and last-used timestamps kept from the app and previous fills.
    private let users = PwShared.users()
    private let used = PwShared.lastUsed()
    private let usedSites = PwShared.lastUsedSites()

    private var primarySiteKey: String? { (sites.first ?? rpId).map { PwShared.hostOf($0) }.flatMap { $0.isEmpty ? nil : $0 } }

    var body: some View {
        NavigationStack {
            Group {
                if model.quickFill {
                    VStack(spacing: 12) {
                        ShimmerMark()
                        Text(tr("Unlocking…")).font(.subheadline).foregroundStyle(.secondary)
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else if let c = model.choices {
                    choose(c.title, c.list)
                } else {
                    AutoFillList(page: page, sites: sites, rpId: rpId, mode: mode, users: users, used: used, usedSites: usedSites, codes: codes, error: model.error, busy: model.busy) { r in
                        // A password or a code for a site that is not the login's: ask first.
                        if r.score == 0 && primarySiteKey != nil && (mode == .password || mode == .passkey || mode == .code) && r.item.kind == "login" {
                            mismatchRow = r
                        } else {
                            pick(r.vault.slug, r.item.id, false)
                        }
                    }
                }
            }
            .navigationTitle(mode == .code ? tr("Verification code") : "Dreamshift")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(mode == .configure ? tr("Done") : tr("Cancel"), action: cancel) }
                if model.busy && !model.quickFill {
                    ToolbarItem(placement: .confirmationAction) { ShimmerMark() }
                } else if !model.quickFill && (mode == .password || mode == .passkey) && (page?.vaults.isEmpty == false) {
                    ToolbarItem(placement: .confirmationAction) {
                        Button { creating = true } label: { Image(systemName: "plus") }
                            .accessibilityLabel(tr("New login"))
                    }
                }
            }
            .sheet(isPresented: $creating) {
                CreateAndFillView(page: page, site: sites.first ?? rpId ?? "", saveAndFill: saveAndFill, cancel: { creating = false })
            }
            .confirmationDialog(
                mismatchRow.map { question($0) } ?? "",
                isPresented: Binding(get: { mismatchRow != nil }, set: { if !$0 { mismatchRow = nil } }),
                titleVisibility: .visible
            ) {
                if let r = mismatchRow {
                    if canLink(r) {
                        Button(tr("Always Allow")) {
                            mismatchRow = nil
                            pick(r.vault.slug, r.item.id, true)
                        }
                    }
                    Button(tr("Allow Once")) {
                        mismatchRow = nil
                        pick(r.vault.slug, r.item.id, false)
                    }
                }
                Button(tr("Cancel"), role: .cancel) { mismatchRow = nil }
            } message: {
                Text(mismatchRow.map { warning($0) } ?? "")
            }
        }
    }

    /// The question before a login fills on a site that is not its own, and what it says below.
    private func question(_ r: AutoFillRow) -> String {
        let words: [String: Any] = ["name": r.title, "site": primarySiteKey ?? ""]
        return mode == .code ? tr("Fill the code of “{name}” on {site}?", words) : tr("Fill “{name}” on {site}?", words)
    }

    private func warning(_ r: AutoFillRow) -> String {
        let text = tr("This login is not saved for this site. Go on only if you trust the site.")
        return canLink(r) ? text + " " + tr("Always Allow links this site to the login so it appears above the keyboard next time.") : text
    }

    private func canLink(_ r: AutoFillRow) -> Bool { sites.first.map { PwShared.canLink(r.item, site: $0) } ?? false }

    private func choose(_ title: String, _ list: [FillModel.Choice]) -> some View {
        List {
            Section(title) {
                ForEach(list) { c in
                    Button { insert(c.text) } label: {
                        LabeledContent(c.label) { Text(c.shown).font(.body.monospaced()) }
                    }
                }
            }
            Section { Button(tr("Back to the list")) { model.choices = nil } }
        }
    }
}

/// "Save to Dreamshift": the login iOS hands over, its title and username, and the vault. Save asks for Face ID.
struct SaveView: View {
    let page: PwPage?
    let site: String
    @State var title: String
    @State var user: String
    let password: String
    let save: (String, String, String) async -> String?
    let cancel: () -> Void
    @State private var vault = ""
    @State private var show = false
    @State private var busy = false
    @State private var error: String?

    init(page: PwPage?, site: String, title: String, user: String, password: String, save: @escaping (String, String, String) async -> String?, cancel: @escaping () -> Void) {
        self.page = page
        self.site = site
        _title = State(initialValue: title)
        _user = State(initialValue: user)
        self.password = password
        self.save = save
        self.cancel = cancel
        _vault = State(initialValue: page.flatMap { PwSave.suggested($0, site: site)?.slug } ?? "")
    }

    var body: some View {
        NavigationStack {
            Form {
                if let page, !page.vaults.isEmpty {
                    Section {
                        LabeledContent(tr("Website"), value: PwShared.hostOf(site))
                        TextField(tr("Title"), text: $title)
                        TextField(tr("Username"), text: $user).textInputAutocapitalization(.never).autocorrectionDisabled()
                        HStack {
                            Text(tr("Password"))
                            Spacer()
                            Text(show ? password : String(repeating: "•", count: min(password.count, 12))).foregroundStyle(.secondary).font(.body.monospaced())
                            Button(show ? tr("Hide") : tr("Show")) { show.toggle() }.buttonStyle(.borderless)
                        }
                    }
                    Section {
                        Picker(tr("Vault"), selection: $vault) { ForEach(page.vaults) { Text($0.name).tag($0.slug) } }
                    } footer: {
                        if page.vaults.first(where: { $0.slug == vault })?.keep == nil { Text(tr("This vault does not open on this phone, so the login is added as a new one.")) }
                        else { Text(tr("Sealed on this phone to the vault's key. A login already there for this site and username gets the new password.")) }
                    }
                    if let error { Section { Text(error).foregroundStyle(.red) } }
                } else {
                    Section { Text(tr("Open Dreamshift › Settings › Passwords and keys › Your vaults once, then save again.")).foregroundStyle(.secondary) }
                }
            }
            .navigationTitle(tr("Save to Dreamshift"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(tr("Not now"), action: cancel) }
                ToolbarItem(placement: .confirmationAction) {
                    Button(tr("Save")) {
                        busy = true
                        Task { error = await save(vault, title, user); busy = false }
                    }.disabled(vault.isEmpty || page == nil).busy(busy)
                }
            }
        }
    }
}

/// "Save passkey to Dreamshift": the site, the account and the vault (only vaults this phone opens, so the passkey signs
/// in here). Save asks for Face ID, then the key is made and sealed on this phone.
struct RegisterView: View {
    let page: PwPage?
    let rpId: String
    let user: String
    let save: (String) async -> String?
    let cancel: () -> Void
    @State private var vault = ""
    @State private var busy = false
    @State private var error: String?

    init(page: PwPage?, rpId: String, user: String, save: @escaping (String) async -> String?, cancel: @escaping () -> Void) {
        self.page = page
        self.rpId = rpId
        self.user = user
        self.save = save
        self.cancel = cancel
        _vault = State(initialValue: page.flatMap { PwPasskeySave.suggested($0, rpId: rpId)?.slug } ?? "")
    }

    var body: some View {
        NavigationStack {
            Form {
                if let page, !PwPasskeySave.vaults(page).isEmpty {
                    Section {
                        LabeledContent(tr("Website"), value: rpId)
                        LabeledContent(tr("Account"), value: user)
                    }
                    Section {
                        Picker(tr("Vault"), selection: $vault) { ForEach(PwPasskeySave.vaults(page)) { Text($0.name).tag($0.slug) } }
                    } footer: { Text(tr("The passkey is made and sealed on this phone to the vault's key. Signing in with it asks for Face ID each time. Agents never use it.")) }
                    if let error { Section { Text(error).foregroundStyle(.red) } }
                } else {
                    Section { Text(tr("Open Dreamshift › Settings › Passwords and keys › Your vaults once with Face ID, then try again.")).foregroundStyle(.secondary) }
                }
            }
            .navigationTitle(tr("Save passkey"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(tr("Cancel"), action: cancel) }
                ToolbarItem(placement: .confirmationAction) {
                    Button(tr("Save")) {
                        busy = true
                        Task { error = await save(vault); busy = false }
                    }.disabled(vault.isEmpty).busy(busy)
                }
            }
        }
    }
}

/// "+ New login" inside the AutoFill sheet: enter username + generate or type password -> "Save & Fill".
struct CreateAndFillView: View {
    let page: PwPage?
    let site: String
    let saveAndFill: (String, String, String, String) async -> String?
    let cancel: () -> Void
    @State private var title: String
    @State private var user = ""
    @State private var password: String
    @State private var vault: String
    @State private var show = true
    @State private var busy = false
    @State private var error: String?

    init(page: PwPage?, site: String, saveAndFill: @escaping (String, String, String, String) async -> String?, cancel: @escaping () -> Void) {
        self.page = page
        self.site = site
        self.saveAndFill = saveAndFill
        self.cancel = cancel
        _title = State(initialValue: PwShared.hostOf(site))
        _password = State(initialValue: PwSave.generatePassword())
        _vault = State(initialValue: page.flatMap { PwSave.suggested($0, site: site)?.slug } ?? "")
    }

    var body: some View {
        NavigationStack {
            Form {
                if let page, !page.vaults.isEmpty {
                    Section {
                        if !site.isEmpty { LabeledContent(tr("Website"), value: PwShared.hostOf(site)) }
                        TextField(tr("Title"), text: $title)
                        TextField(tr("Username"), text: $user).textInputAutocapitalization(.never).autocorrectionDisabled()
                        HStack {
                            if show {
                                TextField(tr("Password"), text: $password).font(.body.monospaced()).textInputAutocapitalization(.never).autocorrectionDisabled()
                            } else {
                                SecureField(tr("Password"), text: $password).font(.body.monospaced())
                            }
                            Button { password = PwSave.generatePassword() } label: { Image(systemName: "arrow.clockwise") }
                                .buttonStyle(.borderless)
                                .accessibilityLabel(tr("Create a new password"))
                            Button(show ? tr("Hide") : tr("Show")) { show.toggle() }.buttonStyle(.borderless)
                        }
                    }
                    Section {
                        Picker(tr("Vault"), selection: $vault) { ForEach(page.vaults) { Text($0.name).tag($0.slug) } }
                    }
                    if let error { Section { Text(error).foregroundStyle(.red) } }
                } else {
                    Section { Text(tr("Open Dreamshift › Settings › Passwords and keys › Your vaults once, then try again.")).foregroundStyle(.secondary) }
                }
            }
            .navigationTitle(tr("New login"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(tr("Cancel"), action: cancel) }
                ToolbarItem(placement: .confirmationAction) {
                    Button(tr("Save & Fill")) {
                        busy = true
                        Task { error = await saveAndFill(vault, title, user, password); busy = false }
                    }.disabled(vault.isEmpty || password.isEmpty).busy(busy)
                }
            }
        }
    }
}
