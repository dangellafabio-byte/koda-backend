/**
 * Acoustic native bridge — Ollenya 18.2
 * =====================================
 * Importa in modo sicuro il modulo nativo `OllenyaAcoustic` (iOS + Android).
 * Nessun campione audio viene mai esposto in JS: SOLO uno snapshot di 5
 * numeri (`pitchHz`, `wordsPerMinute`, `pauseMs`, `relativeVolume`,
 * `rmsDb`) + un `intent_hint` testuale probabilistico.
 *
 * Se il modulo nativo non è presente nel build (Expo Go, web, dev build
 * senza ricompilazione), il bridge ritorna `null` in modo silenzioso: il
 * resto della pipeline continua a funzionare, solo senza arricchimento
 * acustico (il Packet `voice` conterrà `{}`).
 */
import {Platform} from 'react-native';
import {requireOptionalNativeModule} from 'expo';

export interface AcousticSnapshot {
  pitchHz?: number;
  wordsPerMinute?: number;
  pauseMs?: number;
  relativeVolume?: number;
  rmsDb?: number;
  /** Probabilistico, mai usato come certezza emotiva. */
  intent_hint?: string;
}

interface AcousticModule {
  isAvailable(): boolean;
  start(): Promise<boolean>;
  stop(): Promise<boolean>;
  snapshot(): AcousticSnapshot | Record<string, never>;
}

const nativeMod =
  Platform.OS === 'ios' || Platform.OS === 'android'
    ? (requireOptionalNativeModule('OllenyaAcoustic') as AcousticModule | null)
    : null;

export const acoustic = {
  available(): boolean {
    try {
      return !!nativeMod && nativeMod.isAvailable();
    } catch {
      return false;
    }
  },
  async start(): Promise<boolean> {
    if (!nativeMod) return false;
    try {
      return await nativeMod.start();
    } catch {
      return false;
    }
  },
  async stop(): Promise<boolean> {
    if (!nativeMod) return false;
    try {
      return await nativeMod.stop();
    } catch {
      return false;
    }
  },
  snapshot(): AcousticSnapshot | null {
    if (!nativeMod) return null;
    try {
      const s = nativeMod.snapshot() as AcousticSnapshot;
      if (!s || typeof s !== 'object') return null;
      // Sanitizza: solo numeri finiti
      const out: AcousticSnapshot = {};
      for (const k of ['pitchHz', 'wordsPerMinute', 'pauseMs', 'relativeVolume', 'rmsDb'] as const) {
        const v = (s as any)[k];
        if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
      }
      if (typeof s.intent_hint === 'string') out.intent_hint = s.intent_hint;
      return out;
    } catch {
      return null;
    }
  },
};
