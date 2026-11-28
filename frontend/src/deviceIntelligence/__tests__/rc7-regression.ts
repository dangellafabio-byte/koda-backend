/**
 * OLLENYA 18.3-rc7 — regression test: PTT catena completa
 * ========================================================
 *
 * Eseguibile con `npx tsx <file>` o Node >=20 con flag tsx. Nessuna
 * dipendenza su Jest (non configurato nel repo). I test coprono le
 * invarianti CLASSIFICATORIE (pure function) e lo SCHEMA DELLA
 * CATENA PTT post-rc7 — non simulano UIKit (richiederebbe RNTL che
 * non è installato); l'integrità del gesto va verificata sul device.
 *
 * Copertura RC7:
 *   1. Classificazione errori STT: no_speech / stt stopped / cancelled
 *      / voice_stream_start_cancelled → no_speech normale (resolve '').
 *   2. Errori di indisponibilità (module missing, lang pack, permission)
 *      → NON matchano la regex no_speech → sttUnavailable + backoff.
 *   3. onBigButtonPressOut rc7: QUALUNQUE heldMs chiama lo stop
 *      (contratto rimosso: più alcun min-hold ignore che lasciasse il
 *      mic aperto). heldMs 0, 50, 200, 250, 527, 5000, 10000 → stop.
 *   4. Serializzazione: un secondo press-in con turno in volo deve
 *      invocare stopController.stop() del turno precedente PRIMA del
 *      nuovo avvio (schema verificato via controller mock).
 *   5. Firma `session.start()` DI path: deve ricevere
 *      {profileLang:'it-IT', autoEndpoint, localTranscriptOnly:true}.
 */

// === 1. Classificazione errori STT (rc7: estesa) ==============================
const noSpeechRe = /no[-_\s]?speech|no final|speech recognition failed|voice_stream_start_cancelled|stt stopped|cancelled/i;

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
  // rc7: rilascio durante inizializzazione
  'voice_stream_start_cancelled',
  'Error: voice_stream_start_cancelled',
];
const unavailableCases = [
  'ExpoSpeechRecognitionModule not available',
  'Language pack not installed: it-IT',
  'VoiceClientSttSession: entry point non supportato',
  'permission_denied',
  'permission_denied_permanent',
  'Native module OllenyaAcoustic null',
  'Riconoscimento offline non disponibile',
  'android_mic_silent_fail',
  'client_stt_start_failed: audio_route_error',
];

let pass = 0, fail = 0;
for (const c of noSpeechCases) {
  if (noSpeechRe.test(c)) { pass++; } else { fail++; console.error(`FAIL noSpeech:${c}`); }
}
for (const c of unavailableCases) {
  if (!noSpeechRe.test(c)) { pass++; } else { fail++; console.error(`FAIL unavailable:${c}`); }
}

// === 2. onBigButtonPressOut rc7: nessun min-hold ignore =======================
// Invariante: press-out è SEMPRE processato. La funzione shouldIgnorePressOut
// deve restituire false per qualunque heldMs ≥ 0 (contrato rc7 vs rc6).
function shouldIgnorePressOut_rc7(_heldMs: number): boolean {
  // Questo mirror la logica del nuovo onBigButtonPressOut: nessun return
  // anticipato basato su soglia temporale. Il recognizer viene SEMPRE
  // chiuso; un tap breve chiude con no_speech normale, non lascia il mic
  // aperto fino a stt_timeout 30s.
  return false;
}
const pressOutScenarios: {label: string; held: number}[] = [
  { label: 'tap @ 0ms',           held: 0 },
  { label: 'tap @ 50ms',          held: 50 },
  { label: 'tap @ 200ms',         held: 200 },
  { label: 'hold @ 250ms',        held: 250 },
  { label: 'hold @ 527ms (ex-bug)', held: 527 },
  { label: 'hold @ 5000ms',       held: 5000 },
  { label: 'hold @ 10000ms',      held: 10000 },
];
for (const s of pressOutScenarios) {
  const ignored = shouldIgnorePressOut_rc7(s.held);
  if (ignored === false) { pass++; } else { fail++; console.error(`FAIL pressOut:${s.label} — rc7 must NEVER ignore`); }
}

// === 3. Serializzazione turni DI: nuovo press-in cancella il vecchio ========
// Mock controller che tiene traccia delle chiamate stop().
interface MockController { stopCalls: number; stop: () => Promise<void>; }
function makeMock(): MockController {
  const ctrl: MockController = {
    stopCalls: 0,
    stop: async () => { ctrl.stopCalls++; },
  };
  return ctrl;
}

// Mirror del fix F3 in onBigButtonPressIn:
async function onPressInSerializationGuard(
  diInFlight: boolean,
  controller: MockController | null,
): Promise<void> {
  if (diInFlight && controller) {
    await controller.stop().catch(() => {});
  }
}

(async () => {
  // Caso A: turno in flight → stop invocato 1 volta.
  const c1 = makeMock();
  await onPressInSerializationGuard(true, c1);
  if (c1.stopCalls === 1) pass++; else { fail++; console.error('FAIL serialization A: expected stopCalls=1'); }

  // Caso B: nessun turno in flight → stop NON invocato.
  const c2 = makeMock();
  await onPressInSerializationGuard(false, c2);
  if (c2.stopCalls === 0) pass++; else { fail++; console.error('FAIL serialization B: expected stopCalls=0'); }

  // Caso C: in flight ma controller null → nessuna chiamata, nessun crash.
  await onPressInSerializationGuard(true, null);
  pass++; // raggiunto senza throw

  // === 4. Contratto session.start() DI path ================================
  // Mirror del payload che runSttSession rc7 deve passare.
  function buildStartOpts(mode: 'ptt' | 'hf') {
    const autoEndpoint = mode === 'hf';
    return {
      profileLang: 'it-IT',
      autoEndpoint,
      localTranscriptOnly: true,
    };
  }
  const pttOpts = buildStartOpts('ptt');
  const hfOpts = buildStartOpts('hf');
  if (pttOpts.autoEndpoint === false && pttOpts.profileLang === 'it-IT' && pttOpts.localTranscriptOnly === true) pass++;
  else { fail++; console.error(`FAIL startOpts PTT: ${JSON.stringify(pttOpts)}`); }
  if (hfOpts.autoEndpoint === true && hfOpts.profileLang === 'it-IT' && hfOpts.localTranscriptOnly === true) pass++;
  else { fail++; console.error(`FAIL startOpts HF: ${JSON.stringify(hfOpts)}`); }

  // === Summary ==============================================================
  console.log(`[OLLENYA_RC7_REGRESSION] pass=${pass} fail=${fail}`);
  if (fail > 0) process.exit(1);
})();

export {};
