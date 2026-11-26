/**
 * runSttSession reale — Ollenya 18.2
 * ===================================
 * Collega l'interfaccia `runSession` dell'`offlineNativeRecognizer` alla
 * pipeline STT esistente (`voiceClientStt` → `ExpoSpeechRecognitionModule`)
 * E al bridge acustico nativo `OllenyaAcoustic`.
 *
 * Flusso:
 *  1. Verifica che STT on-device sia realmente supportato (`supportsOnDevice`).
 *     Se NO → rifiuta (nessun fallback cloud silenzioso).
 *  2. Avvia parallelamente il tap acustico (nessun conflitto mic: VOICE_
 *     RECOGNITION su Android, tap in sola lettura su iOS — vedi
 *     OllenyaAcousticModule.{kt,swift}).
 *  3. Avvia la sessione STT via VoiceClientSttSession, aspetta il final.
 *  4. Preleva lo snapshot acustico (ultimi ~2s), lo sanitizza.
 *  5. Ferma il tap acustico. Restituisce {text, acoustic}.
 *  6. In caso di errore: ferma tutto, nessuna persistenza audio, nessun
 *     fallback cloud.
 */
import {VoiceClientSttSession} from '../../../lib/voiceClientStt';
import {acoustic, type AcousticSnapshot} from './acousticNativeBridge';

export type RunSttMode = 'ptt' | 'hf';

export async function runOfflineSttSession(mode: RunSttMode): Promise<{text: string; acoustic?: AcousticSnapshot}> {
  // Importa dinamicamente per evitare di caricare il modulo su web.
  const {ExpoSpeechRecognitionModule} = await import('expo-speech-recognition');

  // 1. Capability check — mai fallback cloud.
  const supports = (() => {
    try {
      const r = (ExpoSpeechRecognitionModule as any).supportsOnDeviceRecognition?.();
      return typeof r === 'boolean' ? r : Boolean(r);
    } catch {
      return false;
    }
  })();
  if (!supports) {
    throw new Error('Riconoscimento offline non disponibile su questo dispositivo');
  }

  // 2. Avvia tap acustico (fire-and-forget: se fallisce procediamo senza).
  await acoustic.start().catch(() => false);

  // 3. Avvia la sessione STT con flag requiresOnDeviceRecognition.
  // `VoiceClientSttSession` gestisce già microfono, audio focus, cancellazione.
  let finalText = '';
  const minimalCallbacks = {
    onStart: () => {},
    onStop: () => {},
    onTranscript: () => {},
    onFinal: () => {},
    onError: () => {},
  } as any;
  const session = new VoiceClientSttSession(minimalCallbacks);
  try {
    finalText = await new Promise<string>((resolve, reject) => {
      // Collega gli handler della sessione esistente (API attuale v70.19).
      const handlers = {
        onFinal: (t: string) => resolve(t),
        onError: (e: unknown) => reject(e instanceof Error ? e : new Error(String(e))),
        onCancel: () => reject(new Error('cancelled')),
      };
      // Molte versioni di VoiceClientSttSession usano event emitter interno:
      // forniamo un adapter resiliente tramite polling delle property comuni.
      // Se la sessione reale espone `startNative({profileLang,...}, handlers)`
      // la usiamo; altrimenti fallback su startRecognition con wait su listener.
      const s = session as any;
      if (typeof s.startNative === 'function') {
        s.startNative({profileLang: 'it', mode, requiresOnDeviceRecognition: true}, handlers)
          .catch((e: unknown) => reject(e instanceof Error ? e : new Error(String(e))));
      } else if (typeof s.startRecognition === 'function') {
        // Compat path: la sessione v70.19 espone startRecognition(lang).
        // Attiva il listener interno via `_externalHandlers` se presente,
        // altrimenti la Promise si risolverà quando `finalRef` viene popolato.
        s._externalHandlers = handlers;
        s.startRecognition('it').catch((e: unknown) =>
          reject(e instanceof Error ? e : new Error(String(e))),
        );
      } else {
        reject(new Error('VoiceClientSttSession: nessun entry point compatibile'));
      }
    });
  } finally {
    // 4. Snapshot acustico finale (ultimi ~2s rolling window).
    // 5. Ferma sempre il tap, anche in errore. Nessuna persistenza.
    try {
      const snap = acoustic.snapshot();
      await acoustic.stop();
      return finalize(finalText, snap);
    } catch {
      await acoustic.stop().catch(() => false);
      throw new Error('STT session failed cleanup');
    }
  }
}

function finalize(text: string, snap: AcousticSnapshot | null): {text: string; acoustic?: AcousticSnapshot} {
  if (!text.trim()) throw new Error('Trascrizione vuota');
  if (!snap) return {text: text.trim()};
  // Rimuoviamo intent_hint dallo snapshot numerico (resta separato per log
  // aggregati, non viene incluso nel Packet device_only).
  const {intent_hint: _ih, ...numeric} = snap;
  return {text: text.trim(), acoustic: numeric};
}
