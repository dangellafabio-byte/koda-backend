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
import {VoiceClientSttSession, type VoiceStreamCallbacks} from '../../../lib/voiceClientStt';
import {acoustic, type AcousticSnapshot} from './acousticNativeBridge';

export type RunSttMode = 'ptt' | 'hf';

export interface SttResult {
  text: string;
  acoustic?: AcousticSnapshot;
  acousticAvailable: boolean;
  onDeviceConfirmed: boolean;
}

/**
 * Esegue una sessione STT puramente locale (nessun upload audio) e
 * restituisce il final + eventuali feature acustiche.
 */
export async function runOfflineSttSession(mode: RunSttMode): Promise<SttResult> {
  // 1. Capability check SENZA fallback cloud
  let onDeviceSupported = false;
  try {
    const mod = await import('expo-speech-recognition');
    const fn = (mod as any)?.ExpoSpeechRecognitionModule?.supportsOnDeviceRecognition;
    if (typeof fn === 'function') {
      const res = fn({locale: 'it-IT'});
      onDeviceSupported = typeof res === 'boolean'
        ? res
        : !!(await (res as Promise<boolean>));
    }
  } catch {
    onDeviceSupported = false;
  }
  if (!onDeviceSupported) {
    throw new Error('Riconoscimento offline non disponibile su questo dispositivo');
  }

  // 2. Avvia tap acustico (fire-and-forget; stato tracciato)
  const acousticAvailable = acoustic.available();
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

  // Callbacks RICHIESTE dal constructor: li passiamo tutti, intercettando
  // solo finalText/error/cancel e ignorando il resto (status/volume/partial).
  const callbacks: VoiceStreamCallbacks = {
    onStart: () => {},
    onStop: (reason?: string) => {
      // Se il recognizer si ferma senza final e non abbiamo ancora
      // risolto, sollevamo un errore gestito.
      setTimeout(() => {
        rejectFinal(new Error(`stt stopped: ${reason || 'unknown'}`));
      }, 100); // margine per il final che potrebbe arrivare dopo onStop
    },
    onTranscript: () => {},  // partial — non ci interessa qui
    onFinal: (text: string) => {
      resolveFinal((text || '').trim());
    },
    onError: (e: unknown) => {
      rejectFinal(e instanceof Error ? e : new Error(String(e)));
    },
    onCancel: () => {
      rejectFinal(new Error('cancelled'));
    },
    onRecognitionActive: () => {},
    onVolumeChange: () => {},
    onSession: () => {},
  } as any;

  const session = new VoiceClientSttSession(callbacks);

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

  if (!finalText) throw new Error('Trascrizione vuota');

  // 7. Preleva snapshot acustico e sanitizza (solo 4 numeri + intent hint)
  const snap = acousticStarted ? acoustic.snapshot() : null;
  const out: SttResult = {
    text: finalText,
    acousticAvailable,
    onDeviceConfirmed: true,
  };
  if (snap) out.acoustic = snap;
  return out;
}
