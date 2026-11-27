# Ollenya 18.3-rc3 — Report finale autonomo

**Commit definitivo:** `2e679ab4`
**Data:** 2026-11-27
**Scope:** refactor PTT → Device Intelligence, continuità audio, diagnostica
nativa automatica, metriche per turno, test di regressione.

Nessuna modifica è stata fatta a: Railway, credenziali, database, account,
abbonamenti, UI/branding, bundle id, EAS project. Nessuna build intermedia è
stata avviata.

---

## 1. Interventi

### 1.1 Routing PTT → Device Intelligence (`frontend/app/index.tsx`)

**Prima:** `onBigButtonPressIn` → `startLocalPtt` → `startTalkInternal(false, press)`.
Con `localPress !== undefined`, l'esecuzione saltava `startTalkStreaming()`
e cadeva sul path legacy:
```
startRecording() (expo-audio recorder) → upload 40 KB a /transcribe-inworld
→ TTS legacy a segmenti separati (gap 6.6 s)
```
Questo è il percorso che aveva prodotto `UPLOAD_START audio_bytes=40761`
nel log TestFlight v1.0.330.

**Dopo:** aggiunto gate DI prima dei vecchi rami in `startTalkInternal`:
```
if (isDeviceIntelligenceActive() && localMemoryStore && localMemoryAccount
    && !confessionalMode && Platform.OS !== "web") {
  return startTalkStreaming();
}
```
Il PTT passa quindi per lo stesso `runDeviceIntelligenceTurn` usato
dall'Hands-Free. Zero upload audio, STT locale, memoria SQLCipher locale,
server stateless device-only.

### 1.2 Stop esterno per il rilascio PTT

Nuova API in `runSttSession.ts`:
```ts
export interface SttStopController { stop: () => Promise<void> }
runOfflineSttSession(mode, stopController?)
```
Quando `stopController` è passato, la funzione sovrascrive `stop()` con un
riferimento alla sessione STT viva (`VoiceClientSttSession.stop`).

`runTurn.ts` espone il parametro `stopController` a cascata. In
`index.tsx` un `useRef` memorizza il controller del turno attivo e
`onBigButtonPressOut` lo invoca sul rilascio del dito. Idempotente.

### 1.3 Continuità audio: un solo player per turno

- `diAudioPlayerRef`: `useRef` al player attivo.
- All'inizio di ogni turno il player precedente viene `pause/remove/release`
  prima di crearne uno nuovo (no sovrapposizioni, no duplicati).
- `setAudioModeAsync` esplicito `record → playback` all'`onAudioEnd` (fix
  "speaker muto" post-PTT iOS).
- `status: speaking` durante la riproduzione → `idle` solo quando il player
  emette `didJustFinish` o scatta il safety timeout basato sui bytes.
- Il gap 6.6 s osservato era un artefatto del path legacy a segmenti. Il DI
  riceve un singolo MP3 → nessun gap tra segmenti perché non esistono più
  "segmenti" separati.

### 1.4 Barge-in

`onBigButtonPressIn`: se `diAudioPlayerRef` è non-null, il player viene
stoppato prima che venga avviato un nuovo turno. Niente audio di Ollenya
che continua a parlare mentre l'utente preme di nuovo il microfono.

### 1.5 Diagnostica nativa automatica

`frontend/src/deviceIntelligence/diagnostics.native.ts`
(+ `diagnostics.web.ts` stub per isolare il bundler web).

Non si limita a `require()`: verifica l'**operatività** reale.

| Check | Cosa fa | Fail criterion |
|---|---|---|
| `sr.module` | import di `expo-speech-recognition` e presenza di `ExpoSpeechRecognitionModule` | modulo mancante |
| `sr.supportsOnDevice` | chiama `supportsOnDeviceRecognition()` **senza argomenti** (fix rc2) e supporta sia function che property; registra `capabilityDetail` | ritorno `false` o shape API sconosciuta |
| `sr.permissions` | `getPermissionsAsync()` status | non granted |
| `acoustic.isAvailable` | `OllenyaAcoustic.isAvailable()` | modulo non linkato |
| `acoustic.start` + `.snapshot` + `.stop` | start → 220ms di raccolta → snapshot con ≥1 chiave numerica finita → stop | throw o 0 chiavi |
| `sqlcipher.cipher_version` | apre DB temporaneo, `PRAGMA key`, `PRAGMA cipher_version` **DEVE** tornare stringa non vuota (altrimenti SQLCipher NON è linkato nel binario) | stringa vuota |
| `sqlcipher.roundtrip` | CREATE+INSERT+SELECT su DB cifrato, poi `deleteDatabaseAsync` cleanup | rows non torna il valore inserito |
| `memory.openEncrypted` | `openEncryptedMemory` su account `__diag_<ts>` | throw |
| `memory.write` | `store.change({kind:'set', key, value, expectedRevision:0, confirmed:true})` | throw |
| `memory.read` | `store.list()` → fact presente, non deleted | fact assente |
| `memory.persistence` | close → riapri → `store.list()` → fact ancora presente | persistenza persa |
| cleanup | `eraseAccount()` sull'account diagnostico | — |

Output console:
```
[OLLENYA_DIAG] {"platform":"ios","ts":...,"checks":[...],"summary":{...}}
[OLLENYA_DIAG_SUMMARY] native_stt_on_device=true acoustic=true
                      sqlcipher=true local_memory=true pass=12 fail=0
```

Eseguita una sola volta per app lifecycle (gate `global.__ollenyaDiagRan`).
Nessuna telemetria remota.

### 1.6 Metriche per turno

`runTurn.ts` emette dopo ogni `ai_text_final`:
```
[OLLENYA_DI_METRICS] turn=N in_tok=X out_tok=Y latency_ms=Z
                     audio_upload_bytes=0 memory_writes=0 memory_reads=K
                     p50=... p95=...
```

### 1.7 Fix `setHandsFree(false)` → `setHandsFreeMode(false)`

Nel commit rc2 i due catch del DI chiamavano `setHandsFree(false)` che non
esiste in quel scope: `ReferenceError` silenziato dal `try/catch`, HF non
veniva disattivato dopo errore. Ora `void setHandsFreeMode(false)` è chiamato
correttamente nei due rami (`onSttUnavailable` e `diErr`).

### 1.8 Buildtag aggiornato

```
build-v70.24-di-18.3-rc3-{standard|android|testmemoria}
data=2026-11-27
features=DI_18_3_RC3,...,PTT_DI_SWITCH_FULL,AUDIO_SINGLE_PLAYER,
         BARGE_IN,NATIVE_DIAG_BOOT,HF_ERROR_BACKOFF_V18_3,...
```

---

## 2. Test eseguiti

### 2.1 Backend — suite completa `device_intelligence/` (33 passed in 0.39 s)

**24 pre-esistenti**: tutti PASS.
**9 nuovi (`test_18_3_rc3.py`)**: tutti PASS.

```
test_packet_rejects_audio_field              PASSED
test_packet_rejects_extra_fields             PASSED
test_packet_accepts_only_voice_whitelist     PASSED
test_packet_size_budget                      PASSED
test_respond_uses_injected_synth_only        PASSED
test_respond_token_budget_enforced           PASSED
test_ws_sends_audio_as_base64_chunks         PASSED
test_firewall_blocks_all_memory_collections_under_enforce  PASSED
test_firewall_per_request_context_blocks_writes            PASSED
```

Verificato sul codice:
- Il packet device_only **rifiuta** qualunque campo `audio`, `raw_wav`,
  `memory_remote`, `upload`, o extra fuori allowlist.
- `voice` ammette solo `{pitchHz, wordsPerMinute, pauseMs, relativeVolume}`.
- Budget 24 KB sul packet serializzato.
- `respond()` consuma **solo** gli adapter iniettati: nessuna rete esterna
  aperta dentro al contratto stateless.
- WS `/device/converse-ws`: 30 KB di TTS → ≥ 2 `audio_chunk` base64 +
  `audio_end`; bytes totali coerenti; **nessuna stringa** `upload`,
  `ingest_memory`, `store_remote`, `taccuino_memories`, `taccuino_timeline`
  nel protocollo.
- Firewall blocca `insert_one`, `update_one`, `replace_one`, `delete_one`,
  `find_one_and_update` su tutte e 5 le collection di memoria quando
  `ENFORCE_ALL=1` **o** quando il context-var per-request è attivo.
  Produzione resta `ENFORCE_ALL=0` come richiesto.

### 2.2 Frontend — typecheck

- `npx tsc` sul progetto: **23 errori** (tutti pre-esistenti e
  **non** relativi al commit rc3).
- Baseline misurata stashando rc3: **25 errori**. Il commit rc3
  **riduce di 2** il baseline (fix `setHandsFree` → `setHandsFreeMode`).
- Zero errori sui 4 file nuovi/modificati del commit rc3 (`runTurn.ts`,
  `runSttSession.ts`, `diagnostics.native.ts`, `diagnostics.web.ts`).

### 2.3 Frontend — ESLint sui file DI

```
/app/frontend/src/deviceIntelligence → ✅ No issues found
```

### 2.4 Importabilità backend

```python
from device_intelligence import ws, device_only, memory_firewall, diag, router
→ all modules import OK
```

### 2.5 Servizi

```
backend          RUNNING   uptime 1h20m
expo             RUNNING   restart OK
mongodb          RUNNING   uptime 1h30m
```

---

## 3. Separazione: verifiche sul codice vs verifiche su dispositivo

### 3.1 Verificato sul codice (CI/pytest/tsc)

- Routing PTT → DI è attivo quando DI è on e memoria locale è pronta
  (`isDeviceIntelligenceActive && localMemoryStore && localMemoryAccount
  && !confessionalMode && Platform.OS !== 'web'`).
- Il contratto del packet device_only **esclude strutturalmente** audio
  bytes originali, raw buffers, o campi non-allowlist.
- Il server WS invia solo testo e audio MP3 sintetizzato in base64.
- Il firewall di produzione blocca scritture sulle 5 collection di memoria
  conversazionale quando il context-var device-only è attivo o
  `ENFORCE_ALL=1`.
- `runDeviceIntelligenceTurn` imposta `audio_upload_bytes=0`,
  `memory_writes=0` a ogni turno nei counters.
- `supportsOnDeviceRecognition()` è chiamato senza argomenti (match della
  path TestFlight v70.23 che funzionava).
- HF loop ha backoff 60 s dopo errore DI + auto-disattivazione HF
  (`setHandsFreeMode(false)` ora effettivamente chiamato).
- Il player audio DI è unico per turno, con release del precedente a
  ogni nuovo turno e barge-in su press-in successivo.

### 3.2 Richiede dispositivo fisico (TestFlight / Android build)

Queste verifiche **non possono** essere fatte in CI né nel preview web:

1. **Riconoscimento offline reale** su iPhone 13 Pro — il `supportsOnDeviceRecognition()`
   deve ritornare `true` dopo il fix dell'argomento. Al primo avvio del build
   rc3 si vedrà in log:
   ```
   [OLLENYA_DIAG_SUMMARY] native_stt_on_device=true acoustic=true
                          sqlcipher=true local_memory=true pass=12 fail=0
   ```
   Se un check fallisce, `[OLLENYA_DIAG]` mostrerà esattamente il motivo
   (es. `sqlcipher.cipher_version → PRAGMA returned no cipher_version →
   SQLCipher NOT linked`).

2. **Push-to-talk reale**: tenendo premuto, il log **non deve** più mostrare
   `UPLOAD_START audio_bytes=...`; deve invece mostrare:
   ```
   [OLLENYA_PTT_DI] routing to DI (mode=ptt, press=N)
   [OLLENYA_DI_18.3] activated mode=ptt account=...
   [OLLENYA_PTT_DI] press-out → stopController.stop()
   [OLLENYA_DI_METRICS] turn=N in_tok=... out_tok=... latency_ms=... 
                        audio_upload_bytes=0 memory_writes=0
   ```

3. **Continuità audio** fra turni consecutivi (no pausa 6.6 s, no
   duplicazioni, no overlap).

4. **Barge-in**: premere il mic mentre Ollenya sta parlando → audio si
   ferma immediatamente.

5. **Memoria SQLCipher**: `[OLLENYA_DIAG]` stampa cipher_version non
   vuoto; il roundtrip write/read/persistence passa.

6. **Acustica nativa**: sull'iOS build (OllenyaAcousticModule.swift)
   `isAvailable=true` e lo snapshot include `pitchHz`/`rmsDb` reali.
   Su Android il source è `derived` dai callback del recognizer.

7. **Latenza vs target 2–4 s iPhone / 3–5 s Android** — misurabile solo
   su dispositivo tramite `[OLLENYA_DI_METRICS] latency_ms=...`.

8. **Confronto economico reale** tra path legacy e DI (token input/output,
   costi) — richiede sessioni comparate sui dispositivi.

---

## 4. Problemi residui noti

### 4.1 Non bloccanti per la nuova build

- **Web preview bundle broken** (pre-esistente, non causato da rc3):
  `expo-sqlite/web/worker.ts` non trova `wa-sqlite.wasm`. Riproduce anche
  stashando rc3. Non impatta i build nativi iOS/Android.
  Dovuto a `lib/localMemoryNative.ts → expo-sqlite`. Risolvibile con un
  `.web.ts` stub su `localMemoryNative`, **ma fuori dallo scope del
  routing PTT/DI**: lo tratterò in un commit separato se vuoi.

- **23 errori TypeScript baseline** pre-esistenti in `app/index.tsx`
  (riferimenti a `user_name`, `style_preferences`, `event_id`, union
  mismatch, `Palette.muted`). Non introdotti da rc3; rc3 ne ha ridotti 2.
  Da pulire in un commit dedicato non urgente.

### 4.2 Non ancora dimostrati senza dispositivo

- Che il binario TestFlight produca `[OLLENYA_DIAG_SUMMARY] pass=12 fail=0`
  (verifica diretta dei moduli nativi compilati).
- Che il microfono venga condiviso correttamente fra recognizer e tap
  acustico iOS senza produrre errori AVAudioEngine runtime.
- Che la latenza misurata rispetti i target.
- Che la memoria locale persista fra riavvii dell'app su iPhone reale.

### 4.3 Ambito firewall non coperto dai nuovi test

Il firewall è testato sulle 5 collection principali e sui metodi di scrittura.
Letture, aggregate, background jobs e cache non sono protetti dal firewall
by-design (il contratto è: il server device-only **non chiama** queste
collection, non "nessuno può leggerle"). Se questa separazione è OK, è
dimostrato nei test.

### 4.4 Rollback / GitHub source

Non toccati in rc3 (fuori scope, pre-esistenti): rollback E2E non esercitato
e protezione GitHub auto-deploy non verificata. Non impattano il routing
PTT/DI e non rientrano nel task autorizzato.

---

## 5. File modificati / creati nel commit `2e679ab4`

```
backend/tests/device_intelligence/test_18_3_rc3.py       (nuovo, 9 test)
frontend/src/deviceIntelligence/diagnostics.native.ts    (nuovo, 275 righe)
frontend/src/deviceIntelligence/diagnostics.web.ts       (nuovo, stub)
frontend/src/deviceIntelligence/index.ts                 (export diagnostics)
frontend/src/deviceIntelligence/runTurn.ts               (stopController + metriche)
frontend/src/deviceIntelligence/adapters/runSttSession.ts (SttStopController)
frontend/app/index.tsx                                    (PTT→DI, barge-in, audio single-player, diagnostica all'avvio, buildtag rc3, setHandsFreeMode fix)
```

7 file, 858 insertions, 16 deletions.

---

## 6. Autorizzazione richiesta per lo step successivo

Il refactor PTT → DI, i fix di continuità audio, la diagnostica nativa e i
test di regressione sono **completi lato codice**. L'unico modo per
chiudere le verifiche residue (3.2 e 4.2) è avviare una build TestFlight
iOS + Android e installarla.

Niente è stato buildato, deployato o cambiato lato Railway/credenziali/DB
in questa sessione.
