/**
 * Device Intelligence — Entry point unico.
 * ==========================================
 * Esporta il `core` del kit 18.1 + i quattro adapter concreti + i
 * contatori metrici. L'host (app/index.tsx o un wrapper futuro) crea
 * un'istanza chiamando `createDeviceIntelligence()`.
 *
 * Importante — NON attiva nulla automaticamente:
 *  - La pipeline WS streaming HF/PTT esistente rimane invariata.
 *  - Il kit entra in gioco SOLO quando il chiamante invoca
 *    `turn()` su questa istanza.
 *  - Il routing verso `/api/device/respond` richiede che l'endpoint
 *    FastAPI sia abilitato (flag `OLLENYA_DEVICE_ONLY_ENABLED=1`).
 */
import {MemoryStore} from '../../lib/localMemory/memoryStore';
import {prepare, turn, recognize, rank, analyze} from './core';
import type {LocalStore, NativeRecognizer, Packet, Tokenizer, Transport, Voice} from './core';
import {createSqlcipherLocalStore} from './adapters/sqlcipherLocalStore';
import {createBaselineTokenizer} from './adapters/baselineTokenizer';
import {createOfflineNativeRecognizer} from './adapters/offlineNativeRecognizer';
import {createDeviceTransport} from './adapters/deviceTransport';
import {deviceCounters} from './counters';

export {prepare, turn, recognize, rank, analyze, deviceCounters};
export type {LocalStore, NativeRecognizer, Packet, Tokenizer, Transport, Voice};
export {acoustic} from './adapters/acousticNativeBridge';
export {runOfflineSttSession} from './adapters/runSttSession';

export interface DeviceIntelligence {
  readonly store: LocalStore;
  readonly tokenizer: Tokenizer;
  readonly recognizer: NativeRecognizer;
  readonly transport: Transport;
  prepare(text: string, voice: Voice, budget?: number): Promise<Packet>;
  turn(text: string, voice: Voice): Promise<{text: string; audio?: unknown}>;
  recognize(mode: 'ptt' | 'hf'): Promise<{text: string; voice: Voice}>;
}

export function createDeviceIntelligence(args: {
  memoryStore: MemoryStore;
  account: string;
  isEphemeral?: () => boolean;
  runSttSession?: (mode: 'ptt' | 'hf') => Promise<{
    text: string;
    acoustic?: {pitchHz?: number; wordsPerMinute?: number; pauseMs?: number; relativeVolume?: number};
  }>;
  transportTimeoutMs?: number;
}): DeviceIntelligence {
  const store = createSqlcipherLocalStore({
    store: args.memoryStore,
    account: args.account,
    isEphemeral: args.isEphemeral,
  });
  const tokenizer = createBaselineTokenizer();
  const recognizer = createOfflineNativeRecognizer({runSession: args.runSttSession});
  const transport = createDeviceTransport({
    timeoutMs: args.transportTimeoutMs,
    onBillable: ({input_tokens, output_tokens, cost_usd}) => {
      deviceCounters.recordTurn({input_tokens, output_tokens, cost_usd});
    },
  });

  return {
    store,
    tokenizer,
    recognizer,
    transport,
    async prepare(text, voice, budget) {
      const t0 = Date.now();
      const p = await prepare(text, voice, store, tokenizer, budget);
      const dt = Date.now() - t0;
      // Metriche memoria lette (reads già tracciati in sqlcipherLocalStore)
      deviceCounters.recordTurn({
        memory_reads: store.stats.reads,
        latency_ms: dt,
        audio_upload_bytes: 0, // zero audio originale trasmesso
      });
      return p;
    },
    async turn(text, voice) {
      return turn(text, voice, store, tokenizer, transport);
    },
    async recognize(mode) {
      return recognize(recognizer, mode);
    },
  };
}
