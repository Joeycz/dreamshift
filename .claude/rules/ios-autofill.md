---
paths:
  - "ios/DreamshiftAutoFill/**"
  - "ios/Dreamshift/AutoFillList.swift"
  - "ios/Dreamshift/AutoFillDemo.swift"
  - "ios/Dreamshift/PasswordShared.swift"
---

`ios/DreamshiftAutoFill`: the iPhone's AutoFill credential provider extension (Dreamshift's own vaults as the phone's password manager, docs/passwords.md "On the phone"): it reads the vaults the app last saw and opens one login with Face ID.

- The list (`ios/Dreamshift/AutoFillList.swift`, shared with the app's demo `-demoAutofill password|code`, VaultView +
  `AutoFillDemo.swift`, shots `pw-autofill*` in scripts/ios-shots.sh): row = `displayTitle` + star, the username
  (primary colour), `siteLabel` · vault · 2FA / Passkey; code mode: only logins with a code, live code + ring where
  open. `displayTitle`/`siteLabel` are ports of `server/pwmatch.ts` (cases `shared/passwords/pwmatch.cases.json`,
  `PwMatchTests`).
- Usernames: `PwShared.rememberUsers` after every Face ID (extension: only what is missing; app: all), a free vault's
  `user` from the server (`PwItem.user`). Keyboard bar `user` is never the bare title (`Entry.shown`).
- One unlock per sign-in (G2): `PwShared.FillGrant` in the shared Keychain group (`WhenUnlockedThisDeviceOnly`), 90 s, one
  login on one site of the request (`PwShared.grantSite`: the registrable domain; the full host on user-content hosts
  and private addresses; a port is part of it), used by `provideCredentialWithoutUserInteraction`, the list and the code
  list. It holds that login's username, password and code secret, never the vault's token. None without a site in the
  request, for a login that does not match the site (score 0: another site, its website rule) or without a boot id. A
  keyboard suggestion names the login's own host, not the page's: no grant there on user-content hosts or for a login
  with an `exact` or `never` rule, and `exact` websites are not published as identities. Any other request, a changed
  login, a server switch (`switchPage`), unpair (`clear`) or the person's Lock deletes it, an expired one goes at app and
  extension start, on app phase changes and in background refresh; leaving the page or the app (which locks only the page,
  `PwSession.lock`) does not end a live one; never extended. Measured on the monotonic clock of this boot (`at` =
  CLOCK_MONOTONIC, `boot` = kern.bootsessionuuid, `grantHolds`). Passkeys always ask. There is no "ask every time"
  setting; adding one is a settings change on every app.
- Another site's login asks first in every mode, codes too. "Always Allow" queues an `addUrl` only after Face ID and the
  fill; the app merges it into the newest item (never the extension's own URL list). Passwords are scored against the
  page only, passkeys against the rpId only.
- Uses: `PwShared.recordUse` queues `{vault, item, site, at}` (`useq`); the app sends them after the saves
  (`sendUses` in PasswordVaults.swift, `POST /api/vault/passwords/used`).
- Live test (`-f shots=autofill-live` on `.github/workflows/ios.yml`, `scripts/ios-autofill-live.sh` +
  `scripts/ios-autofill-live.mjs`, `ios/DreamshiftUITests/AutoFillLiveTests.swift`): the real app and extension in
  Safari on the simulator against a test instance (free vault, two accounts on accounts.example.com, one with TOTP,
  plus a bank login for the vault's "Move to a protected vault…" hint), paired by `-demoPair`; Face ID by notifyutil
  (`BiometricKit_Sim.pearl.match`); iOS Settings › AutoFill & Passwords; checks the keyboard bar, the lists, the 90 s
  grant (Dreamshift's own Face ID counted in the extension's log, `/extlog`, since iOS 26 asks its own Face ID before
  Safari fills a provider's password), the live code, Face ID again after the 90 s (a second code page,
  `/code-again`: the code is filled first, since Safari sends a code form on by itself) and the switches reaching the
  server. The simulator cannot make a Face ID-guarded Secure Enclave
  key (LocalAuthentication -1020), so `-simEnclave 1` keeps the phone's keys in software there
  (`ios/Dreamshift/DeviceKey.swift`, Debug simulator builds only; Face ID is still asked before each use).
