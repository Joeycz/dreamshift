// The words of AutoFill in the page (prompt.js, field.js) in the browser's language: English, German, Spanish and
// French, the languages of Dreamshift itself (web/i18n). The English sentence is the key, as in web/i18n.ts and
// electron/i18n.cjs, so the service worker (steps.js, worker.js) and the desktop app send English and the page shows
// the person's own. A sentence without an entry stays English. Tested in server/chromeautofill.test.ts.
;(() => {
  if (globalThis.__dsAfT) return

  // English: [German, Spanish, French]
  const WORDS = {
    'Sign in': ['Anmelden', 'Iniciar sesión', 'Se connecter'],
    'Fill code': ['Code ausfüllen', 'Rellenar código', 'Remplir le code'],
    'More logins': ['Weitere Logins', 'Más cuentas', 'Autres identifiants'],
    Close: ['Schließen', 'Cerrar', 'Fermer'],
    Stop: ['Stoppen', 'Detener', 'Arrêter'],
    Search: ['Suchen', 'Buscar', 'Rechercher'],
    'Search all logins…': ['Alle Logins durchsuchen …', 'Buscar en todas las cuentas…', 'Rechercher dans tous les identifiants…'],
    'Search logins': ['Logins durchsuchen', 'Buscar cuentas', 'Rechercher des identifiants'],
    'Show logins': ['Logins anzeigen', 'Mostrar cuentas', 'Afficher les identifiants'],
    'No logins found': ['Keine Logins gefunden', 'No se encontraron cuentas', 'Aucun identifiant trouvé'],
    'No login for {site}': ['Kein Login für {site}', 'Ninguna cuenta para {site}', 'Aucun identifiant pour {site}'],
    Found: ['Gefunden', 'Resultados', 'Résultats'],
    'All logins': ['Alle Logins', 'Todas las cuentas', 'Tous les identifiants'],
    'Suggestions for {site}': ['Vorschläge für {site}', 'Sugerencias para {site}', 'Suggestions pour {site}'],
    'One-time codes for {site}': ['Einmalcodes für {site}', 'Códigos de un solo uso para {site}', 'Codes à usage unique pour {site}'],
    'Dreamshift sign-in': ['Dreamshift-Anmeldung', 'Inicio de sesión con Dreamshift', 'Connexion avec Dreamshift'],
    // While a sign-in runs
    'Confirm on this computer…': ['Auf diesem Computer bestätigen …', 'Confirma en este ordenador…', 'Confirmez sur cet ordinateur…'],
    'Signing in…': ['Anmeldung …', 'Iniciando…', 'Connexion…'],
    'Entering code…': ['Code wird eingegeben …', 'Introduciendo código…', 'Saisie du code…'],
    Email: ['E-Mail', 'Correo', 'E-mail'],
    Password: ['Passwort', 'Contraseña', 'Mot de passe'],
    Code: ['Code', 'Código', 'Code'],
    // Notices
    'Go to the sign-in page to continue': ['Zum Fortfahren zur Anmeldeseite gehen', 'Ve a la página de inicio de sesión para continuar', 'Allez à la page de connexion pour continuer'],
    'Not signed in': ['Nicht angemeldet', 'No se inició sesión', 'Connexion non effectuée'],
    'Filled, not sent': ['Ausgefüllt, nicht gesendet', 'Rellenado, no enviado', 'Rempli, pas envoyé'],
    'Enter this code yourself': ['Diesen Code selbst eingeben', 'Introduce este código a mano', 'Saisissez ce code vous-même'],
    'Open the Dreamshift desktop app on this computer.': ['Öffne die Dreamshift-Desktop-App auf diesem Computer.', 'Abre la app de escritorio de Dreamshift en este ordenador.', 'Ouvrez l’app de bureau Dreamshift sur cet ordinateur.'],
    'This form sends to another site. Check the page, then sign in yourself.': ['Dieses Formular sendet an eine andere Website. Prüfe die Seite und melde dich dann selbst an.', 'Este formulario envía a otro sitio. Revisa la página e inicia sesión a mano.', 'Ce formulaire envoie vers un autre site. Vérifiez la page, puis connectez-vous vous-même.'],
    'This page asks for the password to confirm something, not to sign in. Check it, then send it yourself.': ['Diese Seite fragt das Passwort ab, um etwas zu bestätigen, nicht zum Anmelden. Prüfe sie und sende dann selbst.', 'Esta página pide la contraseña para confirmar algo, no para iniciar sesión. Revísala y envíala a mano.', 'Cette page demande le mot de passe pour confirmer une action, pas pour se connecter. Vérifiez-la, puis envoyez vous-même.'],
    'No sign-in button for this step. Check the page, then continue yourself.': ['Für diesen Schritt gibt es keine Anmeldetaste. Prüfe die Seite und mach dann selbst weiter.', 'No hay botón de inicio de sesión en este paso. Revisa la página y continúa a mano.', 'Pas de bouton de connexion à cette étape. Vérifiez la page, puis continuez vous-même.'],
    'The page asks for a code sent by SMS or email. Dreamshift fills only codes from an authenticator app.': ['Die Seite fragt nach einem Code per SMS oder E-Mail. Dreamshift füllt nur Codes aus einer Authenticator-App aus.', 'La página pide un código enviado por SMS o correo. Dreamshift solo rellena códigos de una app de autenticación.', 'La page demande un code envoyé par SMS ou e-mail. Dreamshift ne remplit que les codes d’une app d’authentification.'],
    'The site did not take the code.': ['Die Website hat den Code nicht angenommen.', 'El sitio no aceptó el código.', 'Le site n’a pas accepté le code.'],
    'The site asked again: check the page.': ['Die Website hat noch einmal gefragt: Prüfe die Seite.', 'El sitio volvió a preguntar: revisa la página.', 'Le site a redemandé : vérifiez la page.'],
    'The site went back to the first step.': ['Die Website ist zum ersten Schritt zurückgegangen.', 'El sitio volvió al primer paso.', 'Le site est revenu à la première étape.'],
    'The site asks for the password again.': ['Die Website fragt noch einmal nach dem Passwort.', 'El sitio pide la contraseña otra vez.', 'Le site redemande le mot de passe.'],
    'This login has no verification code in Dreamshift: enter the code yourself.': ['Dieser Login hat in Dreamshift keinen Bestätigungscode: Gib den Code selbst ein.', 'Esta cuenta no tiene código de verificación en Dreamshift: introdúcelo a mano.', 'Cet identifiant n’a pas de code de vérification dans Dreamshift : saisissez-le vous-même.'],
    'The site asks for a code that did not come from an authenticator app: enter it yourself.': ['Die Website fragt nach einem Code, der nicht aus einer Authenticator-App kommt: Gib ihn selbst ein.', 'El sitio pide un código que no viene de una app de autenticación: introdúcelo a mano.', 'Le site demande un code qui ne vient pas d’une app d’authentification : saisissez-le vous-même.'],
    'The page shows {shown}, not {user}.': ['Die Seite zeigt {shown}, nicht {user}.', 'La página muestra {shown}, no {user}.', 'La page affiche {shown}, pas {user}.'],
  }
  const LANGS = ['de', 'es', 'fr']
  const langOf = (l) => LANGS.indexOf(String(l || '').toLowerCase().split(/[-_]/)[0])
  let at = -1
  try { at = langOf(globalThis.chrome?.i18n?.getUILanguage?.() || globalThis.navigator?.language) } catch { /* English */ }
  const put = (s, vars) => (vars ? s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : s)

  /** The sentence in the browser's language; `{name}` marks are filled from `vars`. `lang` only for the tests. */
  function t(key, vars, lang) {
    const i = lang === undefined ? at : langOf(lang)
    if (i < 0) return put(key, vars)
    const w = Object.hasOwn(WORDS, key) ? WORDS[key] : null
    if (w) return put(w[i], vars)
    // The one sentence the service worker sends with names in it (steps.js).
    const m = /^The page shows (\S+), not (\S+)\.$/.exec(key)
    if (m) return put(WORDS['The page shows {shown}, not {user}.'][i], { shown: m[1], user: m[2] })
    return put(key, vars)
  }
  t.lang = at < 0 ? 'en' : LANGS[at]
  t.words = WORDS
  globalThis.__dsAfT = t
})()
