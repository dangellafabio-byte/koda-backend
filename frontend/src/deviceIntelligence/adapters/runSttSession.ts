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
  /** RC17.1: confidenza 0..1 del riconoscitore; null/0 = non fornita. */
  confidence?: number | null;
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
  // RC17.1 — confidenza del riconoscitore (se fornita dal sistema).
  let lastConfidence: number | null = null;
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
    onStop: () => {
      // === OLLENYA 18.3-rc7 — wait-for-final controllato =====================
      // Alcuni path (PTT press-out, HF auto-endpoint) fanno arrivare il
      // final ~fino a 2s DOPO onStop. Diamo 2000ms e, se final non arriva,
      // risolviamo con STRINGA VUOTA invece di rejectare: runTurn.ts
      // interpreta empty come no_speech normale (silent, no backoff,
      // no HF-disable).
      setTimeout(() => {
        try { resolveFinal(''); } catch {}
      }, 2000);
    },
    onTranscript: () => {
      const now = Date.now();
      if (!tFirstPartial) tFirstPartial = now;
      tLastPartial = now;
    },
    // === OLLENYA 18.3-rc7 — path primario del final locale ===================
    // La session invoca `onFinal(text, conf, durMs)` da
    // `dispatchFinalAndReleaseFocus` (voiceClientStt.ts:947) SOLO quando
    // `localTranscriptOnly=true` evita l'apertura della WS Deepgram
    // legacy (voiceClientStt.ts:1067-1070). Questo è il trascritto che
    // il DI usa; nessun upload audio, nessun invio testo al backend
    // legacy — il backend DI riceve il testo tramite il WS Device
    // Intelligence /api/device/converse-ws nel passo successivo del turno.
    onFinal: (text: string, conf?: number | null) => {
      if (typeof conf === 'number' && Number.isFinite(conf)) lastConfidence = conf;
      resolveFinal((text || '').trim());
    },
    // === OLLENYA 18.3-rc7 — path per silenzio / rilascio senza voce =========
    // Con `localTranscriptOnly=true`, quando non c'è trascritto oppure
    // lo stop arriva prima che il recognizer abbia emesso un final, la
    // session chiude via `onDone` (voiceClientStt.ts:1069) oppure via
    // `onError("no_speech")` (voiceClientStt.ts:1064, 1151). Entrambi
    // devono risolvere con '' (no_speech normale).
    onDone: () => {
      try { resolveFinal(''); } catch {}
    },
    onError: (e: unknown) => {
      // === OLLENYA 18.3-rc7 — classificazione estesa ==========================
      // Trattiamo come "no_speech normale" (resolve '') sia gli errori del
      // recognizer nativo (no-speech, no final, speech recognition failed),
      // sia i codici forgiati da `start()` quando riceve il flag
      // `stopRequested=true` prima di completare l'inizializzazione:
      //   - "voice_stream_start_cancelled" → press-out durante
      //     permesso/audio-mode/Fix C2 (rilascio in init).
      //   - "stt stopped" / "cancelled" → stop esplicito.
      // Ogni altro errore (permission, module missing, lang pack) viene
      // propagato come indisponibilità e innesca il backoff HF.
      const msg = String((e as any)?.message || e || '');
      if (/no[-_\s]?speech|no final|speech recognition failed|voice_stream_start_cancelled|stt stopped|cancelled/i.test(msg)) {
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
  const autoEndpoint = mode === 'hf';

  // === OLLENYA 18.3-rc7 — stopController cablato PRIMA di session.start() ====
  // Il press-out può arrivare DURANTE `session.start()` (permesso + audio-mode
  // + Fix C2 Android richiedono ~50-300ms). In RC6 lo stopController veniva
  // esposto dopo la costruzione ma `start()` non era interrompibile → il
  // recognizer partiva comunque dopo il rilascio, lasciando il mic aperto.
  //
  // Fix rc7: la stop esterna:
  //   1. marca `(session as any).stopRequested = true` immediatamente, così
  //      ogni checkpoint di `start()` (voiceClientStt.ts:302, 316, 379, 394,
  //      413, 437) uscirà con `voice_stream_start_cancelled` prima di toccare
  //      l'hardware.
  //   2. invoca `session.stop()` per il caso in cui start() sia già
  //      completato e il recognizer sia attivo (stop reale del mic).
  //   3. è idempotente (seconda chiamata = no-op).
  let stopIssued = false;
  // RC11: rete di sicurezza post-rilascio (non durante la pressione).
  let releaseTimer: ReturnType<typeof setTimeout> | undefined;
  if (stopController) {
    stopController.stop = async () => {
      if (stopIssued) return;
      stopIssued = true;
      releaseTimer = setTimeout(() => {
        console.log('[OLLENYA_PTT_DIAG] final not received 5s after release → empty');
        try { resolveFinal(''); } catch {}
      }, 5_000);
      const s = session as any;
      // (1) Marca stopRequested globale PRIMA di qualunque await.
      try { s.stopRequested = true; } catch {}
      // (2) Stop reale: no-op se session.start() non è ancora arrivato a
      //     ExpoSpeechRecognitionModule.start(); hard-stop del mic nativo
      //     altrimenti. Non blocchiamo il chiamante oltre lo stop.
      try {
        if (typeof s.stop === 'function') {
          await s.stop().catch(() => {});
        }
      } catch {}
      // Il final può ancora arrivare via onFinal → resolveFinal(text); se
      // non arriva entro 2s, `onStop` risolve con '' sopra. onError/onDone
      // di voiceClientStt (riga 1064/1069/1151) chiudono anch'essi con ''.
    };
    // RC11: rilascio arrivato prima del collegamento → applica subito
    // (stopRequested=true prima di start(): il riconoscitore non parte).
    if ((stopController as any).stopPending) {
      console.log('[OLLENYA_PTT_DIAG] release arrived before STT start → cancelling start');
      void stopController.stop();
    }
  }

  // === OLLENYA 18.3-rc7 — percorso di avvio RISOLUTO ========================
  // Chiamiamo l'entry PUBBLICO `start()` di VoiceClientSttSession passando:
  //   - `profileLang: 'it-IT'`
  //   - `autoEndpoint`: HF → true (endpointing adattivo),
  //                     PTT → false (continuous iOS + endpointing manuale).
  //     Questo è il flag che in voiceClientStt.ts:800-805 attiva
  //     `continuous:true` su iOS in PTT, garantendo che SFSpeechRecognizer
  //     NON auto-finalizzi durante le pause del parlato.
  //   - `localTranscriptOnly: true`: evita l'apertura della WS Deepgram
  //     legacy (voiceClientStt.ts:1067) — il DI non deve MAI aprire quel
  //     canale perché il testo viaggia solo sulla WS /api/device/converse-ws
  //     nel passo successivo del turno DI.
  //
  // Il percorso `start()` esegue inoltre:
  //   - permission check (ExpoSpeechRecognitionModule.requestPermissionsAsync)
  //   - audio-mode `allowsRecording=true` + category playAndRecord/measurement
  //   - Android Fix C2 (release AudioFocus pre-STT)
  //   - detect audio route
  //   - startRecognition(lang) con i flag privati corretti
  //
  // In RC6 tutto questo era BYPASSATO (chiamata diretta a `startRecognition`
  // privato): tap a freddo poteva partire con mic muto o senza permesso, e
  // `autoEndpoint` restava al default `true`.
  try {
    const s = session as any;
    if (typeof s.start !== 'function') {
      throw new Error('VoiceClientSttSession: entry point non supportato');
    }
    await s.start({
      profileLang: 'it-IT',
      autoEndpoint,
      localTranscriptOnly: true,
    });
  } catch (e) {
    try {
      if (acousticStarted) await acoustic.stop();
    } catch {}
    // Se lo stop è arrivato in init → voice_stream_start_cancelled.
    // Trattiamo come no_speech normale: resolve('') invece di rethrow.
    const msg = String((e as any)?.message || e || '');
    if (stopIssued || /voice_stream_start_cancelled|cancelled/i.test(msg)) {
      resolveFinal('');
    } else {
      throw e instanceof Error ? e : new Error(msg);
    }
  }

  // 5. Attendi final.
  // HF: timeout di sicurezza 60s (endpoint automatico).
  // PTT (RC11): NESSUN timeout mentre il dito è premuto — l'acquisizione
  // termina solo col rilascio (stopController.stop). Dopo il rilascio
  // attendiamo il final al massimo 5s, poi chiudiamo pulito con ''.
  let finalText = '';
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<string>((_, rej) => {
    if (autoEndpoint) {
      timer = setTimeout(() => rej(new Error('stt_timeout')), 60_000);
    }
  });
  try {
    finalText = await Promise.race([done, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
    if (releaseTimer) clearTimeout(releaseTimer);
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
    confidence: lastConfidence,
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
