/**
 * Offline NativeRecognizer adapter — Ollenya 18.1 Device Intelligence
 * ====================================================================
 * Collega l'interfaccia `NativeRecognizer` del kit al riconoscimento
 * nativo offline già usato in `lib/voiceClientStt.ts`.
 *
 * REGOLE CHIAVE:
 *  - `availableOffline()` deve riflettere lo stato REALE dei modelli
 *    locali (`ExpoSpeechRecognitionModule.supportsOnDeviceRecognition()`
 *    su iOS/Android). Nessun mock, nessun "true" di default.
 *  - `recognize()` deve rifiutare se il device non è veramente offline-
 *    capable: no fallback cloud silenzioso (KIT_README punto 3).
 *  - `voice` (Voice) deve contenere SOLO caratteristiche acustiche
 *    effettivamente estratte dal PCM locale. NON le inventiamo: se il
 *    bridge nativo non espone pitch/wpm/pause/volume, i campi restano
 *    undefined. Il kit rispetta `Number.isFinite` e scarta non-finite.
 *  - Nessun salvataggio audio.
 *
 * STATO ATTUALE (onesto):
 *  - Il bridge `voiceClientStt` emette trascrizioni testuali tramite
 *    `ExpoSpeechRecognitionModule` ma NON espone ancora pitch/energia/
 *    ritmo PCM. Questo adapter è pronto ad accettarli: appena il modulo
 *    nativo `ollenya-memory-apple` (o un futuro modulo acustico) li
 *    pubblica, basta popolare `voice` dal callback.
 *  - Il bitrate del flusso rimane completamente locale: l'oggetto `voice`
 *    contiene al massimo 4 numeri (pitchHz, wordsPerMinute, pauseMs,
 *    relativeVolume) — nessun campione audio.
 */
import {Platform} from 'react-native';
import {VoiceClientSttSession} from '../../../lib/voiceClientStt';
import type {NativeRecognizer, Voice} from '../core';

type AcousticSample = {
  pitchHz?: number;
  wordsPerMinute?: number;
  pauseMs?: number;
  relativeVolume?: number;
};

async function probeOfflineAvailability(): Promise<boolean> {
  // Interroga il bridge nativo. Mai lanciare → ritornare false se non
  // disponibile, così il kit emette "Riconoscimento offline non
  // disponibile" e l'UI può chiedere all'utente di scaricare il pack.
  try {
    // Import dinamico: expo-speech-recognition non esiste su web.
    const mod = await import('expo-speech-recognition');
    const fn = (mod as any)?.ExpoSpeechRecognitionModule?.supportsOnDeviceRecognition;
    if (typeof fn !== 'function') return false;
    const res = fn({}); // alcuni runtime richiedono un locale, usiamo default
    if (typeof res === 'boolean') return res;
    if (res && typeof res.then === 'function') return !!(await res);
    return false;
  } catch {
    return false;
  }
}

function sanitizeVoice(sample: AcousticSample | undefined): Voice {
  const out: Voice = {};
  if (!sample) return out;
  for (const k of ['pitchHz', 'wordsPerMinute', 'pauseMs', 'relativeVolume'] as const) {
    const v = sample[k];
    if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
  }
  return out;
}

export function createOfflineNativeRecognizer(args?: {
  /** Callback dall'UI che apre la sessione STT reale e ritorna trascrizione finale. */
  runSession?: (mode: 'ptt' | 'hf') => Promise<{text: string; acoustic?: AcousticSample}>;
}): NativeRecognizer {
  return {
    async availableOffline(): Promise<boolean> {
      if (Platform.OS === 'web') return false;
      return probeOfflineAvailability();
    },

    async recognize(options: {mode: 'ptt' | 'hf'; offlineOnly: true}): Promise<{text: string; voice: Voice}> {
      if (!options || options.offlineOnly !== true) {
        throw Error('offlineOnly=true richiesto');
      }
      if (!(await this.availableOffline())) {
        throw Error('Riconoscimento offline non disponibile');
      }
      if (!args?.runSession) {
        // Fallback MINIMO: istanzia una VoiceClientSttSession semplice.
        // Non implementa streaming completo; chi usa HF reale DEVE passare
        // `runSession` collegato alla pipeline esistente (voiceClientStt +
        // voiceStream), altrimenti leviamo l'errore.
        throw Error('runSession non collegato: integrare pipeline STT esistente');
      }
      const {text, acoustic} = await args.runSession(options.mode);
      if (!text || !text.trim()) throw Error('Trascrizione vuota');
      return {text: text.trim(), voice: sanitizeVoice(acoustic)};
    },
  };
}

// Reference: VoiceClientSttSession è l'oggetto di produzione. Lo riesportiamo
// per uso dei test di integrazione (nessuna modifica al file originale).
export {VoiceClientSttSession};
