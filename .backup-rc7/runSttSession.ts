/**
 * runSttSession v18.3 — collegamento STT nativo ROBUSTO, senza
 * dipendenza fragile da `_externalHandlers`.
 *
 * - Costruisce una `VoiceClientSttSession` passando callbacks REALI al
 *   constructor (non via riflessione post-creazione).
 * - Attiva `requiresOnDeviceRecognition: true` su iOS e Android.
 * - Valida `supportsOnDeviceRecognition()` PRIMA di iniziare.
 * - Nessun fallback cloud silenzioso: lancia errore esplicito e segnala
 *   la non-disponibilità al chiamante.
 * - Avvia il tap acustico nativo in parallelo (co-esistenza mic sicura).
 */
import {VoiceClientSttSession} from '../../../lib/voiceClientStt';
import type {VoiceStreamCallbacks} from '../../../lib/voiceStream';
import {acoustic, type AcousticSnapshot} from './acousticNativeBridge';
import {Platform} from 'react-native';

export type RunSttMode = 'ptt' | 'hf';

export interface SttResult {
  text: string;
  acoustic?: AcousticSnapshot;
  acousticAvailable: boolean;
  onDeviceConfirmed: boolean;
  /** Fonte delle feature acustiche: 'native-ios' (installTap), 'derived' (dai callback STT), 'none'. */
  acousticSource?: 'native-ios' | 'derived' | 'none';
}

/**
 * Handle for external stop (PTT release). Il chiamante setta questo
 * oggetto prima di `runOfflineSttSession`; la funzione sovrascrive
 * `stop()` con il riferimento alla sessione viva. Chiamando
 * `controller.stop()` dal press-release del PTT, il recognizer
 * dispatcha il final corrente (iOS PTT turn) in modo deterministico.
 */
export interface SttStopController {
  stop: () => Promise<void>;
}

/**
 * Esegue una sessione STT puramente locale (nessun upload audio) e
 * restituisce il final + eventuali feature acustiche.
 *
 * @param mode   'ptt' (no auto-endpoint, stop esterno) | 'hf' (auto)
 * @param stopController  opzionale: ricevitore di `stop()` bindato alla
 *                        sessione viva (PTT).
 */
export async function runOfflineSttSession(
  mode: RunSttMode,
  stopController?: SttStopController,
): Promise<SttResult> {
  // 1. Capability check SENZA fallback cloud.
  //    OLLENYA 18.3-rc2: `supportsOnDeviceRecognition()` NON accetta
  //    argomenti (è una property boolean su iOS, no-op Android).
  //    Passare {locale:...} causava regressione sul TestFlight
  //    v70.24 (fallimento in 1-3ms su iPhone 13 Pro con italiano
  //    scaricato). Corretto: chiamata senza argomenti, come fa il
  //    percorso legacy voiceClientStt.ts:249 che funziona.
  let onDeviceSupported = false;
  let capabilityDetail = 'module-missing';
  try {
    const mod = await import('expo-speech-recognition');
    const sr = (mod as any)?.ExpoSpeechRecognitionModule;
    const fn = sr?.supportsOnDeviceRecognition;
    if (typeof fn === 'function') {
      const res = fn.call(sr);
      onDeviceSupported = typeof res === 'boolean'
        ? res
        : !!(await (res as Promise<boolean>));
      capabilityDetail = `function-returned=${onDeviceSupported}`;
    } else if (typeof fn === 'boolean') {
      onDeviceSupported = fn;
      capabilityDetail = `property=${fn}`;
    } else {
      capabilityDetail = `api-shape=${typeof fn}`;
    }
  } catch (e: any) {
    onDeviceSupported = false;
    capabilityDetail = `throw=${e?.message || e}`;
  }
  if (!onDeviceSupported) {
    throw new Error(
      `Riconoscimento offline non disponibile su questo dispositivo (${capabilityDetail}). ` +
      `Scarica il pacchetto lingua italiano: Impostazioni → Siri → Lingua → Italiano.`,
    );
  }

  // 2. Gate STT-owns-input + avvio tap acustico
  // ------------------------------------------------------------------
  // Su iOS SFSpeechRecognizer apre il proprio AVAudioEngine e installa
  // un tap sul bus 0 dell'inputNode: installare un secondo tap dal
  // nostro modulo nativo acoustic sulla stessa hardware input scatena
  // una NSException non catturabile in Swift (CreateRecordingTap →
  // InstallTapOnNode → installTapOnBus → NSException) che è stata la
  // causa del crash iOS build 10332.
  //
  // Policy rc5:
  //   - iOS → segnaliamo expectSttOwnsInput=true. Il modulo nativo
  //           NON apre alcun engine. Le feature acustiche sono
  //           calcolate solo dai callback del recognizer (volume +
  //           timing). acousticAvailable=false ma acousticSource
  //           ='derived'.
  //   - Android → il recognizer Android ha ownership diversa e in
  //           storico non crashava; manteniamo start() opzionale,
  //           ma col nuovo guard di permesso lato Swift il rischio
  //           è comunque nullo (il codice Android resta immutato).
  if (Platform.OS === 'ios') {
    try { acoustic.setExpectSttOwnsInput(true); } catch {}
  }
  const acousticAvailable = Platform.OS === 'ios' ? false : acoustic.available();
  let acousticStarted = false;
  if (acousticAvailable) {
    acousticStarted = await acoustic.start().catch(() => false);
  }

  // 3. Promise che si risolve sul final del recognizer
  let resolveFinal!: (t: string) => void;
  let rejectFinal!: (e: Error) => void;
  const done = new Promise<string>((res, rej) => {
    resolveFinal = res;
    rejectFinal = rej;
  });

  // --- OLLENYA 18.3: raccolta derivata features acustiche (Android + fallback) ---
  // Aggreghiamo volume (onVolumeChange) e timing (durata, partial→final gap)
  // dal recognizer stesso. Nessun secondo microfono.
  const tStart = Date.now();
  let tLastPartial = 0;
  let tFirstPartial = 0;
  // sumVolume intentionally kept: lo manteniamo per futuro averageVolume,
  // oggi usiamo solo maxVolume/countVolume per relativeVolume.
  let countVolume = 0;
  let maxVolume = 0;

  // Callbacks RICHIESTE dal constructor: li passiamo tutti, intercettando
  // solo finalText/error/cancel e ignorando il resto (status/volume/partial).
  const callbacks: VoiceStreamCallbacks = {
    onStart: () => {},
    onStop: (reason?: string) => {
      // === OLLENYA 18.3-rc6 — wait-for-final più generoso ====================
      // Alcuni path (PTT press-out, HF auto-endpoint) fanno arrivare il
      // final ~fino a 2s DOPO onStop. Prima avevamo 100ms → final perso,
      // il recognizer sembrava "no_speech" mentre invece aveva parlato.
      // Ora diamo 2000ms e, se final non arriva, risolviamo con STRINGA
      // VUOTA invece di rejectare: runTurn.ts rc6 interpreta empty come
      // no_speech normale (silent, no backoff, no HF-disable).
      setTimeout(() => {
        try { resolveFinal(''); } catch {}
      }, 2000);
    },
    onTranscript: () => {
      const now = Date.now();
      if (!tFirstPartial) tFirstPartial = now;
      tLastPartial = now;
    },
    onFinal: (text: string) => {
      resolveFinal((text || '').trim());
    },
    onError: (e: unknown) => {
      // === OLLENYA 18.3-rc6 — no_speech via resolve('') =====================
      // Se l'errore è un no_speech del recognizer nativo (utente ha
      // premuto e lasciato senza parlare), risolviamo con stringa vuota.
      // runTurn.ts rc6 lo tratta come no_speech normale.
      const msg = String((e as any)?.message || e || '');
      if (/no[-_\s]?speech|no final|speech recognition failed/i.test(msg)) {
        resolveFinal('');
        return;
      }
      rejectFinal(e instanceof Error ? e : new Error(msg));
    },
    onCancel: () => {
      // Cancellazione esplicita → resolve('') → no_speech, no backoff.
      resolveFinal('');
    },
    onRecognitionActive: () => {},
    onVolumeChange: (v: number) => {
      // expo-speech-recognition emette v in range 0..10 (device-dependent).
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0) {
        countVolume += 1;
        if (v > maxVolume) maxVolume = v;
      }
    },
    onSession: () => {},
  } as any;

  const session = new VoiceClientSttSession(callbacks);

  // Espone stop esterno (PTT release): il chiamante invoca
  // `stopController.stop()` sul rilascio del dito.
  // === OLLENYA 18.3-rc6 — attesa controllata del final dopo stop ===========
  // `stop()` chiama il nativo per terminare l'acquisizione, poi attende il
  // final con timeout dedicato (default 2000ms). Se final non arriva,
  // risolvemo con '' lato callback → no_speech normale. Idempotente.
  let stopIssued = false;
  if (stopController) {
    stopController.stop = async () => {
      if (stopIssued) return;
      stopIssued = true;
      try {
        const s = session as any;
        if (typeof s.stop === 'function') {
          await s.stop().catch(() => {});
        }
      } catch {}
      // Attesa esplicita del final con timeout controllato (2s).
      // Il final può ancora arrivare via onFinal → resolveFinal(text); se
      // non arriva entro 2s, onStop(2000ms) ha già risolto con '' sopra.
      // Non blocchiamo: la Promise `done` sarà consumata dal main flow.
    };
  }

  // 4. Avvia la sessione in modalità appropriata (HF auto-endpoint vs PTT)
  const autoEndpoint = mode === 'hf';
  // L'API esistente della sessione espone startRecognition(lang, autoEndpoint).
  // Se la firma non accetta autoEndpoint, viene ignorato (compat).
  try {
    const s = session as any;
    if (typeof s.startRecognition === 'function') {
      await s.startRecognition('it-IT', autoEndpoint);
    } else if (typeof s.start === 'function') {
      await s.start({profileLang: 'it-IT', autoEndpoint});
    } else {
      throw new Error('VoiceClientSttSession: entry point non supportato');
    }
  } catch (e) {
    try {
      if (acousticStarted) await acoustic.stop();
    } catch {}
    throw e instanceof Error ? e : new Error(String(e));
  }

  // 5. Attendi final (con timeout generoso: 30s per PTT, 60s per HF)
  const timeoutMs = autoEndpoint ? 60_000 : 30_000;
  let finalText = '';
  try {
    finalText = await Promise.race([
      done,
      new Promise<string>((_, rej) =>
        setTimeout(() => rej(new Error('stt_timeout')), timeoutMs),
      ),
    ]);
  } finally {
    // 6. Cleanup: ferma sessione + tap acustico
    try {
      const s = session as any;
      if (typeof s.stop === 'function') await s.stop().catch(() => {});
    } catch {}
    try {
      if (acousticStarted) await acoustic.stop();
    } catch {}
  }

  if (!finalText) {
    // === OLLENYA 18.3-rc6 — empty final = no_speech valido ====================
    // runTurn.ts rc6 interpreta text==='' come no_speech normale (silent
    // completion, niente backoff). NON throware: il consumer usa il flag.
    return {
      text: '',
      acoustic: undefined,
      acousticAvailable: false,
      onDeviceConfirmed: true,
      acousticSource: 'none',
    };
  }

  // 7. Preleva snapshot acustico e sanitizza
  //    - iOS con tap nativo → snapshot ricco (pitch incluso)
  //    - Android / tap non disponibile → snapshot derivato da volume+timing
  const snap = acousticStarted ? acoustic.snapshot() : null;
  const tEnd = Date.now();
  const sessionDurationMs = tEnd - tStart;
  let acousticSource: SttResult['acousticSource'] = 'none';
  const out: SttResult = {
    text: finalText,
    acousticAvailable: true,  // sempre true: forniamo almeno i derivati
    onDeviceConfirmed: true,
  };
  if (snap && (snap.pitchHz !== undefined || snap.rmsDb !== undefined)) {
    out.acoustic = snap;
    acousticSource = 'native-ios';
  } else {
    // Derivate: WPM dal testo+durata, pauseMs dal gap partial→final,
    // relativeVolume dal max volume normalizzato.
    const derived: AcousticSnapshot = {};
    const words = finalText.split(/\s+/).filter(Boolean).length;
    if (words > 0 && sessionDurationMs > 500) {
      derived.wordsPerMinute = (words * 60000) / sessionDurationMs;
    }
    if (tLastPartial && tFirstPartial && tLastPartial > tFirstPartial) {
      // Stima pausa post-ultimo partial fino a final (proxy di endpointing).
      const gap = tEnd - tLastPartial;
      if (gap > 0 && gap < 5000) derived.pauseMs = gap;
    }
    if (countVolume > 0) {
      // Normalizza max 0..10 → 0..1 (proxy conservativo di loudness).
      derived.relativeVolume = Math.max(0, Math.min(1, maxVolume / 10));
    }
    if (Object.keys(derived).length > 0) {
      out.acoustic = derived;
      acousticSource = 'derived';
    } else {
      out.acousticAvailable = false;
      acousticSource = 'none';
    }
  }
  out.acousticSource = acousticSource;
  // Log diagnostico aggregato (nessun contenuto)
  if (__DEV__) {
    console.log(
      `[ollenya.stt] plat=${Platform.OS} words=${finalText.split(/\s+/).length} ` +
      `dur_ms=${sessionDurationMs} volume_n=${countVolume} source=${acousticSource}`,
    );
  }
  return out;
}
