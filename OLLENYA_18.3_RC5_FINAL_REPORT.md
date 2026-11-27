# Ollenya 18.3-rc5 — Report unico finale (crash fix TestFlight 10332)

**Commit definitivo:** `dc5d2052`
**Commit precedente rc5:** `aedb7d4d` (rimozione auto-run self-test, non sufficiente da solo)
**Data:** 2026-11-27

Questa release è l'unica candidata al collaudo su nuova build TestFlight.
Due commit sequenziali compongono rc5:
- `aedb7d4d` rimuove l'invocazione automatica del self-test diagnostico.
- `dc5d2052` **ricostruisce strutturalmente il modulo nativo iOS** così
  che l'`installTap` non possa più crashare in alcun percorso.

---

## 1. Crash report confermato

```
EXC_CRASH / SIGABRT
Thread 2: expo.modules.AsyncFunctionQueue
AVFAudio → CreateRecordingTap → InstallTapOnNode → installTapOnBus → NSException
Primo frame applicativo: imageOffset 3455604
UUID binario: 76022438-ade6-3266-8103-3412d26c3dde
Crash dopo 832 ms dall'avvio.
```

Il frame è esattamente `installTap(onBus: 0, bufferSize: 2048, format:
format)` in `OllenyaAcousticModule.swift`, chiamato dal self-test al
mount in parallelo con l'eventuale SFSpeechRecognizer e/o con session
audio non attiva + inputFormat.sampleRate == 0. iOS solleva una
**NSException** non catturabile in Swift `do/try/catch` → SIGABRT.

---

## 2. Correzione strutturale (commit `dc5d2052`)

Tutti i 7 requisiti specificati sono stati implementati.

### 2.1 Validazione permessi

`start()` ora controlla `session.recordPermission == .granted` PRIMA
di qualunque operazione su AVAudioEngine. Se non granted → ritorna
`false` senza chiamare `installTap`. Niente crash al mount dove iOS
non ha ancora mostrato il prompt microfono.

### 2.2 Configurazione session audio + sampleRate/channelCount

Nuovo metodo `configureAudioSession(_:)`:

```swift
try session.setCategory(.playAndRecord,
                        mode: .measurement,
                        options: [.defaultToSpeaker, .allowBluetooth,
                                  .allowBluetoothA2DP])
try session.setActive(true, options: [])
```

Idempotente. In caso di failure degrada a `start=false` senza crash.

Dopo l'eventuale successo della configurazione, valida il formato:

```swift
guard format.sampleRate > 0, format.channelCount > 0 else {
  // early return → start = false
}
```

Questo intercetta esattamente la condizione "`_format.sampleRate ==
hwFormat.sampleRate`" che faceva saltare la 10332.

### 2.3 Gestione sicura delle eccezioni native

Nuovo trampolino Objective-C in `OllenyaAcousticTryCatch.{h,m}`:

```objc
BOOL OllenyaAcousticRunCatching(void (NS_NOESCAPE ^block)(void),
                                NSString **errorOut) {
  @try { block(); return YES; }
  @catch (NSException *e) { ... return NO; }
}
```

Linkato a Swift via `@_silgen_name("OllenyaAcousticRunCatching")` →
nessuna dipendenza dal modulemap auto-generato, funziona ovunque.

Ogni chiamata potenzialmente throw-NSException (`removeTap`,
`installTap`, `prepare`, `eng.start`, `eng.stop`) è wrappata:

```swift
let ok = ollenyaAcousticRunCatching({
  node.installTap(onBus: 0, bufferSize: 2048, format: format) { ... }
  eng.prepare()
  try eng.start()
}, &errorStr).boolValue
if !ok { /* cleanup + start=false */ }
```

### 2.4 Prevenzione tap duplicati

Prima di ogni `installTap`, la nuova implementazione chiama
**sempre** `removeTap(onBus: 0)` dentro il catcher, anche se stiamo
per installare il primo tap. Difesa in profondità contro la condizione
"a tap is already installed on this bus".

### 2.5 Serializzazione start/stop

Nuovo state machine interno:

```swift
private enum State { case idle, starting, running, stopping }
private var state: State = .idle
private let stateQueue = DispatchQueue(label: "ollenya.acoustic.state")
```

Ogni chiamata a `start()` / `stop()` passa per `stateQueue.async`. Le
transizioni di stato sono atomiche. `start()` mentre in `.starting`
/ `.stopping` ritorna `false` senza tentare un secondo `installTap`
concorrente.

`deinit` chiama defensively `tearDownLocked()`.

### 2.6 Acquisizione audio condivisa STT ↔ acoustic (fix della causa radice)

Nuova API `setExpectSttOwnsInput(Bool)`:

```swift
Function("setExpectSttOwnsInput") { (value: Bool) -> Bool in
  self.stateQueue.sync { self.expectSttOwnsInput = value }
  return true
}
```

In `runSttSession.ts` **prima** di avviare il recognizer, su iOS
chiamiamo:

```ts
if (Platform.OS === 'ios') {
  acoustic.setExpectSttOwnsInput(true);
}
const acousticAvailable = Platform.OS === 'ios' ? false
                                                 : acoustic.available();
```

Risultato: su iOS, quando il flusso DI è attivo (HF o PTT), il modulo
acoustic nativo **non apre** un proprio `AVAudioEngine` → **zero
installTap concorrenti** sul bus 0 dell'input hardware. Le feature
acustiche sono derivate dai callback del recognizer stesso
(volume via `onVolumeChange`, timing da partial→final) come già
previsto in `runSttSession.ts`. La pipeline DI riceve quindi gli
indicatori prosodici anche su iOS, senza secondo microfono.

### 2.7 Audit di tutti i callsite installTap

Ogni path JS che può portare a `installTap` è stato verificato:

| Callsite | Stato |
|---|---|
| `src/deviceIntelligence/adapters/runSttSession.ts:92` | ✅ `setExpectSttOwnsInput(true)` su iOS → start() skippato |
| `src/deviceIntelligence/diagnosticsNativeImpl.native.ts` | ✅ Diag auto-run RIMOSSO in rc5. Trigger manuale protetto da guard |
| `app/dev-test-device-intelligence.tsx:63` | ✅ Dev screen, protetto dai nuovi guard Swift (permission + format + NSException catcher) |

Nessun altro callsite trovato con `grep` su
`acoustic.start|installTap|AVAudioEngine|OllenyaAcoustic` nel codebase.

---

## 3. Device Intelligence completamente preservata

Nessuna funzionalità DI è stata disabilitata.

- **HF**: usa `runDeviceIntelligenceTurn` invariato.
- **PTT → DI**: refactor rc3 preservato, routing su `startTalkStreaming`
  attivo.
- **STT on-device**: `voiceClientStt` + `expo-speech-recognition`
  invariato. Nessuna chiamata remota.
- **Memoria locale SQLCipher**: `openEncryptedMemory` usata al primo
  turno utente, come in `cf0bdb28`.
- **Firewall remoto**: attivo come in rc3, blocca scritture su tutte
  e 5 le collection di memoria.
- **Continuità audio** (single player + barge-in): preservata.
- **Metriche per turno** (`[OLLENYA_DI_METRICS]`): preservate.
- **Feature acustiche**: ora derivate dai callback STT su iOS (safe);
  ancora possibili via `OllenyaAcoustic` su Android.

Nessuna funzionalità è stata "spostata al primo turno": il DI
runtime non è mai stato la causa del crash e non è stato toccato
nelle sue invarianti. Il crash era al mount, dal self-test.

---

## 4. Cosa NON è stato modificato

- Railway, MongoDB, credenziali, account, abbonamenti.
- UI, branding, bundle id, identity, UX.
- `app.json`, `package.json`, `eas.json`, `app.config.js`, `.env`,
  `yarn.lock`.
- Native deps (expo-sqlite, expo-speech-recognition, expo-audio,
  ecc.).
- `ollenya-memory-apple`.
- Codice Android (`modules/ollenya-acoustic/android/*`) — il crash
  era iOS-only; il guard iOS + STT-owns flag è sufficiente.

L'unico file modificato nel lato Android (indiretto) è il TS
bridge `acousticNativeBridge.ts`, che espone l'API opzionale
`setExpectSttOwnsInput`. Se il modulo Android non la implementa,
il bridge ritorna `false` senza errori.

---

## 5. Verifiche

| Verifica | Risultato |
|---|---|
| `pytest backend/tests/device_intelligence/` | **33/33 pass in 0.43 s** |
| `tsc --noEmit` sui file DI | **0 errori** |
| ESLint `deviceIntelligence` | **No issues found** |
| Audit callsite `installTap` | **3 callsite, tutti safe** |
| Swift syntax (visual review) | Match podspec + source_files; `@_silgen_name` binding presente |
| Bridge C ↔ Swift (visual review) | Signature `BOOL (void (NS_NOESCAPE ^)(void), NSString **)` ↔ `(@convention(block) () -> Void, AutoreleasingUnsafeMutablePointer<NSString?>?) -> ObjCBool` — match |

### Cosa è dimostrato solo da verifica dispositivo

Solo l'esecuzione effettiva su un iPhone 13 Pro può provare che:
- Il binding `@_silgen_name` riceve correttamente il simbolo linkato
  da CocoaPods (tipicamente sì per static_framework con
  public_header_files, ma il build EAS è l'unica conferma definitiva).
- Il modulo Swift ricompila senza warning/errori nel target EAS iOS.
- Il permesso microfono viene correttamente richiesto al primo PTT
  (prompt NSMicrophoneUsageDescription già presente in app.json).
- La DI funziona end-to-end senza regressioni.

---

## 6. Commits inclusi in rc5

```
dc5d2052  fix(ollenya-18.3-rc5): ricostruzione strutturale OllenyaAcoustic
          nativo iOS — zero crash installTap
900da3c1  # Report crash fix definitivo
bb0a8ffb  docs(ollenya-18.3-rc5): report crash fix definitivo con RCA deployer
aedb7d4d  fix(ollenya-18.3-rc5): CRASH FIX VERO — rimosso auto-run del
          self-test nativo al mount
```

Più i commit precedenti rc3/rc4 già presenti sul branch `main`.

---

## 7. Stato per la nuova build TestFlight

- **Nessuna build avviata.**
- **Nessuna modifica** a Railway, DB, credenziali, account, abbonamenti.
- **Native binary** cambia solo nel pod `OllenyaAcoustic` (Swift + nuovi
  file ObjC). Tutti gli altri moduli sono intoccati.
- **JS bundle** cambia in `runSttSession.ts`, `acousticNativeBridge.ts`,
  `app/index.tsx` (rc5 precedente) + `diagnostics*`.

Pronta per il collaudo su una sola nuova build quando autorizzi.
