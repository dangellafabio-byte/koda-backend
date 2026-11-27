# Ollenya 18.3-rc6 — Fix PTT stabilità + classificazione no_speech

**Commit:** `756df116`
**Data:** 2026-11-27

## Bug riprodotto

Test utente controllato iPhone reale — app riavviata, HF OFF, dito
premuto per 5s sull'orb PTT. Log:

```
press-in:         -18.034
STT start:        -17.898   (+136ms)
recognizer ready: -17.728   (+306ms)
press-out:        -17.507   (+527ms)  ← dito ancora fisicamente premuto
stop / buffered_chars=0 / no_speech
di_backoff 60s              ← errato: no_speech non è errore STT
```

## Due cause distinte, due fix strutturali

### Causa #1 — press-out spurio a 527ms

`iosPttGestureActive` era un `useState`. Nel `pressIn` chiamavamo
`setIosPttGestureActive(true)` → React re-renderizzava il parent
`<ScrollView horizontal pagingEnabled>`. Al re-render le prop
`scrollEnabled` e `canCancelContentTouches` cambiavano valore.
iOS `UIScrollView` reagiva **cancellando** le touch in corso
(`touchesCancelled`) → il `<Pressable>` dell'orb riceveva
`onResponderTerminate` → iOS emetteva un `onPressOut` **sintetico**
~500ms dopo il pressIn, pur con dito fermo sull'orb.

**Fix:**

- `iosPttGestureActive` → `useRef` (zero re-render).
- Prop ScrollView **costanti**:
  ```jsx
  scrollEnabled={true}
  canCancelContentTouches={false}
  delaysContentTouches={false}
  ```
  La ScrollView non ruba più la gesture al Pressable. Lo swipe della
  pagina funziona comunque tramite aree vuote (non sopra l'orb).
- `delayLongPress` del Pressable: `500` in HF, **`999999` in PTT**
  (long-press neutralizzato). Evita l'interferenza di
  `Pressability.onLongPress` con l'hold.
- `onLongPress` → `undefined` in PTT mode.

### Causa #2 — no_speech trattato come errore STT

`runSttSession.ts` → `onError/onCancel/onStop(100ms)` scatenavano
`rejectFinal` → `runTurn.ts` catturava e chiamava `onSttUnavailable`
→ `index.tsx` impostava `_ollenyaDiLastErrorMs = Date.now()` +
`setHandsFreeMode(false)`. Classificazione errata.

**Fix strutturale (livelli in cascata):**

1. `runSttSession.ts`
   - `onStop`: timeout 100ms → **2000ms** + risolve con stringa vuota
     invece di reject.
   - `onError`: regex `/no[-_\s]?speech|no final|speech recognition failed/i`
     → `resolveFinal('')` invece di reject.
   - `onCancel` → `resolveFinal('')`.
   - `Trascrizione vuota` non è più un throw: ritorna
     `SttResult` con `text: ''` e `acousticSource: 'none'`.
   - `stopController.stop()` idempotente (`stopIssued` flag) con attesa
     controllata del final dopo lo stop (2s dedicati, requested).

2. `runTurn.ts`
   - Distingue `no_speech` con la stessa regex.
   - Early-return con `onSttFinal('')` + `onClose('no_speech:…')`
     invece di `onSttUnavailable` + `onError`.
   - Il turno termina silenziosamente. Zero backoff, zero HF-disable,
     zero chiamata al server.

3. `app/index.tsx` — defense in depth (impossibile per design rc6 ma
   difende contro regressioni future):
   - `onSttUnavailable` / `onError` / outer-catch del DI pipeline
     hanno tutti il check regex `no_speech` → return immediato senza
     set `_ollenyaDiLastErrorMs` e senza `setHandsFreeMode(false)`.

### Guard addizionale: press-out < 250ms = cancellation

Aggiunto `pttPressInAtRef` (timestamp pressIn) e `PTT_MIN_HOLD_MS = 250`.
Se `press-out` arriva entro **250ms** dal `press-in` → **IGNORATO**
(log `press-out IGNORED after Xms — likely gesture cancellation, not
user release`). La registrazione prosegue finché arriva un pressOut
legittimo oltre la soglia.

La soglia 250ms è conservativa: non blocca press-out legittimi a
527ms, 1s, 5s, 10s. Blocca solo cancellation chiarissime (0-200ms)
che non sono mai user-intent.

## Test di regressione

`frontend/src/deviceIntelligence/__tests__/rc6-regression.ts` →
**23/23 pass** (`npx tsx` nella root frontend).

- 10 classificazioni `no_speech` (tutte true)
- 6 classificazioni unavailable (tutte false)
- 7 scenari hold:
  - cancellation @ 50ms, 200ms → `spurious` (press-out bloccato)
  - threshold @ 250ms → legitimate
  - press-out @ 527ms, 1s, 5s, 10s → legitimate

Backend `pytest tests/device_intelligence/` → **33/33 pass in 0.40 s**.
`tsc --noEmit` su DI → **0 errori**.
ESLint `deviceIntelligence` → **No issues found**.

## Verifica che richiede dispositivo reale

Confermabili solo su iPhone 13 Pro con nuova build TestFlight:

1. Tenere il dito premuto 5s / 10s → log mostra `press-in` ma **nessun**
   `press-out` prematuro, `[OLLENYA_DI_METRICS]` riporta turn completato.
2. Rilascio volontario del dito → `press-out after Xms (threshold
   250ms) → stopping`, STT invia final, Ollenya risponde.
3. Press-out entro 250ms (gesture cancellation iOS) → log
   `press-out IGNORED after Xms`, recording continua.
4. Hold senza parlare → no_speech silenzioso, zero banner errore,
   zero backoff, zero HF-disable.
5. STT realmente indisponibile (caso iPotetico) → banner di errore
   + backoff 60s + HF-disable come previsto.

## Preservato integralmente

- Device Intelligence (HF + PTT → DI) completa.
- SQLCipher memoria locale cifrata.
- Hands-Free toggle.
- Privacy locale: zero upload audio, zero scritture memoria remota.
- Protezioni anti-crash native OllenyaAcoustic rc5 (permission gate,
  session config, format validation, NSException trampoline, state
  machine, `setExpectSttOwnsInput` per co-abitazione STT).
- Diag manual-only (`globalThis.ollenyaRunDiag`).

## Non modificato

Railway, MongoDB, credenziali, account, abbonamenti, UI, bundle id,
`app.json`, `package.json`, `yarn.lock`, `eas.json`, `.env`,
`app.config.js`, native deps, codice Swift/ObjC/Kotlin. Il binario
nativo iOS resta identico a rc5 (`dc5d2052`).

## Stato

- Nessuna build avviata.
- 4 file modificati (`app/index.tsx`, `runSttSession.ts`, `runTurn.ts`,
  nuovo `__tests__/rc6-regression.ts`).
- Servizi locali RUNNING.

Pronta per la tua nuova build TestFlight.
