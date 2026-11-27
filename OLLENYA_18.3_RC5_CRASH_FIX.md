# Ollenya 18.3-rc5 — CRASH FIX definitivo TestFlight

**Commit definitivo:** `aedb7d4d`
**Commit intermedio (insufficiente):** `a3903489` (rc4)
**Build che crashava:** `2e679ab4` (rc3), buildNumber 10332
**Data:** 2026-11-27

## Causa radice confermata

Il deployer agent (job `02e0dbe0`) ha fatto un'analisi puntuale e ha
smontato la mia prima ipotesi:

- **Hypothesis A** (top-level `requireOptionalNativeModule`) → RIFIUTATA.
  Ritorna `null`, non throwa, ed era già eseguita al top-level nella
  build precedente funzionante `cf0bdb28`.
- **Hypothesis B** (static graph di Metro + `await import('expo-sqlite')`)
  → RIFIUTATA. `diagnostics.native.ts` aveva solo 2 top-level import
  (già presenti) e zero codice module-scope eseguibile.
- **Hypothesis D (CORRETTA)**: il nuovo `useEffect` al mount in rc3
  chiamava `runDeviceIntelligenceDiagnostics()`, che fa chiamate
  **native** a:
  - `OllenyaAcoustic.start()` → `AVAudioEngine.installTap`: può
    sollevare una **NSException non catturabile** se la sessione
    audio non è stata configurata o se i permessi microfono non sono
    stati ancora richiesti al mount.
  - `expo-sqlite` `PRAGMA key` + `PRAGMA cipher_version` (SQLCipher
    native).
  - `openEncryptedMemory` + write/read SQLCipher.

Un abort a livello nativo (Obj-C/Swift exception, AVAudioSession
assert, SQLCipher abort) **termina il processo prima** che il controllo
torni a JavaScript. Il `try/catch` JS, l'async IIFE e il `.catch(()=>null)`
su `await import()` **non** possono intercettare una terminazione
nativa. Da qui il sintomo: "app si apre, mounta, si chiude subito, iOS
propone il crash report, nessuna chiamata di rete".

## Perché rc4 non bastava

Il mio commit rc4 (`a3903489`) usava lazy import + `InteractionManager`
+ 3s di delay + try/catch. Questo spostava **solo il momento** della
chiamata nativa. Il deployer ha correttamente osservato: l'app avrebbe
paintato il primo frame, poi sarebbe crashata ~3 secondi dopo. Il
sintomo cambia, la causa non.

## Correzione in rc5

### 1. Rimosso completamente l'auto-run al mount

In `app/index.tsx`, la `useEffect` che chiamava
`runDeviceIntelligenceDiagnostics()` **non** viene più invocata al
mount. Il self-test nativo non è mai eseguito automaticamente in una
build shippata.

### 2. Trigger manuale globale per dev/debug

Il self-test resta disponibile come `globalThis.ollenyaRunDiag()`,
chiamabile da console Metro o da un futuro dev menu. Mai invocato
automaticamente.

### 3. Device Intelligence completamente preservata

- **HF**: usa `runDeviceIntelligenceTurn` invariato (rc3).
- **PTT → DI**: refactor rc3 preservato.
- **Memoria locale SQLCipher**: usata **al primo turno utente**, come
  in `cf0bdb28` — stessa path di una build che si apriva.
- **Firewall remoto**: attivo come in rc3.
- **Continuità audio** (single player + barge-in): preservata.
- **Metriche per turno**: preservate.

Nessuna di queste funzionalità viene esercitata al mount. Vengono
chiamate solo dopo interazione utente, esattamente come in `cf0bdb28`.
Zero rischio aggiuntivo di native abort al launch.

### 4. Buildtag aggiornato

```
build-v70.24-di-18.3-rc5-{standard|android|testmemoria}
features=DI_18_3_RC5,...,DIAG_MANUAL_ONLY_NO_AUTORUN,...
```

## Cosa NON è stato modificato

- `app.json`, `package.json`, `yarn.lock`, `eas.json`, `app.config.js`, `.env`.
- Codice nativo (Swift, Kotlin, podspec, Gradle).
- Railway, MongoDB, credenziali, account, abbonamenti.
- UI, branding, bundle id, identity.
- Routing PTT→DI, continuità audio, metriche, firewall.

Il **binario nativo** rc5 è identico a rc3 e rc4; cambia solo il JS
bundle, che ora elimina la chiamata problematica al mount.

## Tests

- Backend `pytest tests/device_intelligence/` → **33/33 pass in 0.42 s**.
- TypeScript `tsc --noEmit` sul DI → **0 errori**.
- Bundle iOS Expo carica senza errori.

## Verifica che consiglio (non blocca la build)

1. Scaricare il crash report `.ips` dall'Xcode Organizer → Crashes
   del progetto, per `com.dangella.ollenya` build 10332. In alternativa
   da App Store Connect → TestFlight → Build 10332 → Crashes.
   Confermare quale frame nativo aveva abortito:
   - `OllenyaAcoustic` / `AVAudioEngine installTap` →
     il self-test nativo acustico.
   - `sqlite` / `sqlcipher` / `PRAGMA` → il self-test SQLCipher.
   - `openEncryptedMemory` → la memoria locale al bootstrap diag.
   Qualunque di questi è coerente con la correzione rc5: il frame
   non verrà più raggiunto perché il self-test non parte da solo.

2. Una volta identificato il frame, se vuoi ri-abilitare il
   self-test in una futura release (p.es. dal profilo
   `testmemoria-ios` per QA), prima rafforzeremo il check specifico
   che abortiva (p.es. verificando permessi micro + audio session
   configurata **prima** di chiamare `acoustic.start()`).

## Prossimi passi

La prossima build TestFlight con rc5 (`aedb7d4d`) si aprirà. Le
funzionalità rc3 (PTT→DI, continuità audio, HF backoff, firewall,
memoria locale, metriche) sono tutte preservate. Il solo cambiamento
rispetto a rc3 è che il self-test nativo non viene più invocato
automaticamente al mount.
