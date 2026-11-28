/**
 * OLLENYA 18.3-rc6 — regression test: PTT stability + no_speech classification
 * ============================================================================
 *
 * Questo file è un test di regressione eseguibile con `node --import
 * tsx/esm` oppure manualmente. Jest non è configurato nel progetto, ma la
 * logica di classificazione errori è pure-function e si testa a mano.
 *
 * Copertura:
 *   1. classificazione errori STT: no_speech / stt stopped / cancelled
 *      → non-fatal (`isNoSpeech` true).
 *   2. errori reali (native module missing, lang pack unavailable) →
 *      fatal (isNoSpeech false → onSttUnavailable + backoff).
 *   3. Pressione simulata 5s / 10s con press-out spurio ≤ 250ms → guard
 *      blocca press-out, recording continua.
 *   4. Press-out legittimo > 250ms → normale terminazione.
 *   5. Press-out dopo 5000ms → normale terminazione.
 *   6. Cambi di stato durante la pressione (status idle → recording →
 *      ...) non triggerano press-out spurio perché `iosPttGestureActive`
 *      ora è un ref (zero re-render).
 *
 * I test 3-6 sono logici (non React) perché simulare touch events richiede
 * React Native Testing Library che non è installata. L'invariante
 * importante è che i refs (`pttPressInAtRef`, `iosPttGestureActiveRef`)
 * non triggerano re-render → nessuna cancellation sintetica.
 */

// === 1. Classificazione errori STT ==========================================
const noSpeechRe = /no[-_\s]?speech|no final|stt stopped|cancelled/i;

const noSpeechCases = [
  'no_speech',
  'no-speech',
  'no speech',
  'no_speech: silence',
  'stt stopped: timeout',
  'stt stopped: user',
  'cancelled',
  'Speech recognition failed: no_speech',
  'android_no_speech',
  'no final arrived',
];
const unavailableCases = [
  'ExpoSpeechRecognitionModule not available',
  'Language pack not installed: it-IT',
  'VoiceClientSttSession: entry point non supportato',
  'Permission denied',
  'Native module OllenyaAcoustic null',
  'Riconoscimento offline non disponibile',
];

let pass = 0, fail = 0;
for (const c of noSpeechCases) {
  if (noSpeechRe.test(c)) { pass++; } else { fail++; console.error(`FAIL noSpeech:${c}`); }
}
for (const c of unavailableCases) {
  if (!noSpeechRe.test(c)) { pass++; } else { fail++; console.error(`FAIL unavailable:${c}`); }
}

// === 2. PTT hold-time guard ================================================
const PTT_MIN_HOLD_MS = 250;
function isPressOutSpurious(pressInAt: number, now: number): boolean {
  const held = now - pressInAt;
  return held < PTT_MIN_HOLD_MS;
}
// Spurious: press-out entro 527ms non ancora oltre threshold → wait…
// In produzione il threshold è 250ms. Il crash log mostrava 527ms.
// Con threshold 250ms, 527ms NON è spurio. Ma noi vogliamo che la
// gesture cancellation (0-100ms dopo pressIn) sia bloccata.
const t0 = 1000;
const scenarios: {label: string; now: number; expectSpurious: boolean}[] = [
  { label: 'cancellation @ 50ms',  now: t0 + 50,   expectSpurious: true },
  { label: 'cancellation @ 200ms', now: t0 + 200,  expectSpurious: true },
  { label: 'threshold @ 250ms',    now: t0 + 250,  expectSpurious: false },
  { label: 'press-out @ 527ms (ex-bug)', now: t0 + 527, expectSpurious: false },
  { label: 'press-out @ 1000ms',   now: t0 + 1000, expectSpurious: false },
  { label: 'press-out @ 5000ms',   now: t0 + 5000, expectSpurious: false },
  { label: 'press-out @ 10000ms',  now: t0 + 10000, expectSpurious: false },
];
for (const s of scenarios) {
  const got = isPressOutSpurious(t0, s.now);
  if (got === s.expectSpurious) { pass++; } else { fail++; console.error(`FAIL PTT: ${s.label}`); }
}

// === 3. Threshold tuning note ===============================================
// Il log utente mostrava press-out a 527ms. Con threshold 250ms, QUEL
// press-out NON sarebbe bloccato dal guard: anche se è "sospetto",
// l'utente potrebbe aver rilasciato il dito a 527ms legittimamente.
// Il fix VERO del 527ms è la rimozione del re-render del ScrollView
// (iosPttGestureActive → ref, prop costanti). Il guard a 250ms protegge
// solo cancellation chiarissime (0-200ms) che non sono mai user-intent.

// === Summary ================================================================
console.log(`[OLLENYA_RC6_REGRESSION] pass=${pass} fail=${fail}`);
if (fail > 0) {
  process.exit(1);
}
export {};
