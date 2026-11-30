/**
 * Device Intelligence pipeline di produzione — Ollenya 18.3
 * ==========================================================
 * Compone i pezzi in un singolo entry point `runDeviceIntelligenceTurn()`
 * che sostituisce il flusso `voiceStreamConverse()` legacy per i client DI.
 *
 * Flow:
 *   1. STT locale (expo-speech-recognition, on-device verified)
 *      + snapshot acustico (bridge nativo)
 *   2. Lettura ricordi pertinenti (recallImproved da SQLCipher)
 *   3. Lettura preferenze utente (readUserPreferences da SQLCipher)
 *   4. analyzeLocal → intent + style + hints
 *   5. Packet device_only costruito con prepare() del kit (budget token
 *      enforced)
 *   6. openDeviceStream → /api/device/converse-ws (WS)
 *   7. Callbacks progressivi (testo + audio) propagati all'UI
 *
 * Nessuna chiamata rete per memoria. Nessun audio originale uploadato.
 * Logging aggregato (contatori), zero contenuto.
 */
import type {MemoryStore} from '../../lib/localMemory/memoryStore';
import {prepare, type Packet, type Voice} from './core';
import {createBaselineTokenizer} from './adapters/baselineTokenizer';
import {createSqlcipherLocalStore} from './adapters/sqlcipherLocalStore';
import {openDeviceStream, type DeviceStreamCallbacks} from './adapters/deviceStreamClient';
import {runOfflineSttSession, type RunSttMode, type SttResult, type SttStopController} from './adapters/runSttSession';
import {analyzeLocal, type ConversationTurn} from './localIntelligence';
import {readUserPreferences, recallImproved} from './userPreferencesStore';
import {deviceCounters} from './counters';
import {loadContinuity, type Continuity} from './conversationHistory';
import type {HistoryTurn} from '../../lib/localMemory/memoryStore';

export interface DIRunArgs {
  mode: RunSttMode;
  account: string;
  memoryStore: MemoryStore;
  recentTurns?: ConversationTurn[];
  ephemeral?: boolean;
  /** Se true usa questo testo invece di avviare STT (es. input digitato). */
  textOverride?: string;
  /**
   * Handle per stop esterno: necessario in PTT per segnalare il
   * rilascio del dito. Il turno popola `stopController.stop` con un
   * riferimento alla sessione STT viva.
   */
  stopController?: SttStopController;
  callbacks: DeviceStreamCallbacks & {
    onSttFinal?: (text: string, acoustic?: any) => void;
    onPacketReady?: (packet: Packet, meta: {memories: number; preferencesUsed: boolean; intent: string}) => void;
    onSttUnavailable?: (reason: string) => void;
  };
  /** Timeout totale della fase STT (ms). Default 45s. */
  sttTimeoutMs?: number;
  /** RC15: modalità scritta → il server non sintetizza la voce. */
  textOnly?: boolean;
  /** RC15: modalità registrata nella cronologia locale. */
  historyMode?: 'text' | 'ptt' | 'hands-free';
}

export async function runDeviceIntelligenceTurn(args: DIRunArgs): Promise<void> {
  const t0 = Date.now();
  // ---------------------- 1. STT (locale, on-device) ----------------------
  let sttResult: SttResult;
  if (args.textOverride && args.textOverride.trim()) {
    sttResult = {
      text: args.textOverride.trim(),
      acoustic: undefined,
      acousticAvailable: false,
      onDeviceConfirmed: true,
    };
  } else {
    try {
      sttResult = await runOfflineSttSession(args.mode, args.stopController);
    } catch (e: any) {
      const msg = String(e?.message || e);
      // === OLLENYA 18.3-rc6 — classificazione errori STT =====================
      // `no_speech` è una condizione NORMALE (utente ha premuto senza
      // parlare, oppure recognizer ha terminato senza final). NON è
      // indisponibilità del modulo e NON deve innescare il backoff
      // 60s né disabilitare HF. Il turno termina senza risposta.
      const isNoSpeech = /no[-_\s]?speech|no final|stt stopped|cancelled/i.test(msg);
      if (isNoSpeech) {
        args.callbacks.onSttFinal?.('', undefined);
        args.callbacks.onClose?.(`no_speech: ${msg}`);
        return;
      }
      args.callbacks.onSttUnavailable?.(msg);
      args.callbacks.onError?.(msg);
      return;
    }
    // === OLLENYA 18.3-rc6 — final vuoto post-stop = no_speech valido ========
    // runOfflineSttSession può tornare `text===''` quando lo stopController
    // chiude il recognizer prima che arrivi final (press-out molto veloce).
    // Trattiamo come no_speech normale: niente turn verso il server.
    if (!sttResult.text || !sttResult.text.trim()) {
      args.callbacks.onSttFinal?.('', sttResult.acoustic);
      args.callbacks.onClose?.('no_speech: empty final');
      return;
    }
  }
  args.callbacks.onSttFinal?.(sttResult.text, sttResult.acoustic);

  // ---------------------- 2-3. Memoria + preferenze ----------------------
  const store = createSqlcipherLocalStore({
    store: args.memoryStore,
    account: args.account,
    isEphemeral: () => !!args.ephemeral,
  });
  let memories: string[] = [];
  let preferences = await readUserPreferences(args.memoryStore);
  if (!args.ephemeral) {
    try {
      const allFacts = await args.memoryStore.list();
      memories = recallImproved(allFacts, sttResult.text, {
        maxFacts: 6,
        maxBytes: 3500,
        ephemeral: false,
      });
    } catch {
      memories = [];
    }
  }
  // RC15 — continuità: cronologia SQLCipher (sopravvive al riavvio) +
  // frasi pertinenti di settimane/mesi fa, scelte sul telefono.
  let continuity: Continuity = {recent: [], lines: []};
  if (!args.ephemeral) {
    try { continuity = await loadContinuity(args.memoryStore, sttResult.text); } catch {}
  }
  const recentTurns = continuity.recent.length ? continuity.recent : args.recentTurns;

  // ---------------------- 4. analyzeLocal potenziato ----------------------
  const voice: Voice = {};
  if (sttResult.acoustic) {
    for (const k of ['pitchHz', 'wordsPerMinute', 'pauseMs', 'relativeVolume'] as const) {
      const v = (sttResult.acoustic as any)[k];
      if (typeof v === 'number' && Number.isFinite(v)) voice[k] = v;
    }
  }
  const analysis = analyzeLocal(sttResult.text, voice, {
    recentTurns,
    relevantMemories: memories,
    userPreferences: {
      tono: preferences.tono,
      lunghezzaPreferita: preferences.lunghezzaPreferita,
      stile: preferences.stile,
    },
  });

  // ---------------------- 5. Packet costruito con prepare() ----------------------
  // Nota: usiamo direttamente prepare() del kit SOLO per rispettare il
  // budget token; però ci sovrapponiamo per injectare `context` (memorie)
  // e `intent`/`style` del nostro classificatore (il baseline è troppo
  // lessicale).
  const tokenizer = createBaselineTokenizer();
  const baselinePacket = await prepare(sttResult.text, voice, store, tokenizer);
  const packet: Packet = {
    ...baselinePacket,
    // override: ricordi strutturati (max 5) + continuità (max 3), max 8 totali
    context: [...memories.slice(0, 8 - Math.min(3, continuity.lines.length)), ...continuity.lines.slice(-3)].slice(0, 8),
    intent: analysis.intent,              // override: classificatore potenziato
    style: analysis.style,                // override: istruzioni espressive
  };

  args.callbacks.onPacketReady?.(packet, {
    memories: memories.length,
    preferencesUsed: true,
    intent: analysis.intent,
  });

  // Aggiorna contatori con metriche locali (memory_reads = store.stats.reads)
  deviceCounters.recordTurn({
    memory_reads: store.stats.reads,
    memory_writes: 0,
    memory_bytes_written: 0,
    audio_upload_bytes: 0,
  });

  // ---------------------- 6-7. Stream WS /device/converse-ws ----------------------
  const userTs = Date.now();
  const persistTurn = async (assistantText: string) => {
    if (args.ephemeral) return;
    try {
      const mode = args.historyMode ?? (args.mode === 'hf' ? 'hands-free' : 'ptt');
      const turns: HistoryTurn[] = [{ts: userTs, role: 'user', mode, text: sttResult.text}];
      if (assistantText.trim()) turns.push({ts: Math.max(Date.now(), userTs + 1), role: 'assistant', mode, text: assistantText});
      const bytes = await args.memoryStore.appendTurns(turns);
      deviceCounters.recordWrites(turns.length, bytes);
    } catch (e) {
      console.warn(`[OLLENYA_DI_MEMORY] history write failed: ${e}`);
    }
  };

  await new Promise<void>((resolve) => {
    const session = openDeviceStream(packet, {
      onTextDelta: args.callbacks.onTextDelta,
      onTextFinal: async (text, usage) => {
        const latency = Date.now() - t0;
        deviceCounters.recordTurn({
          input_tokens: usage.input_tokens,
          output_tokens: usage.output_tokens,
          latency_ms: latency,
        });
        args.callbacks.onTextFinal?.(text, usage);
        await persistTurn(text);
        try {
          const snap = deviceCounters.snapshot();
          const lat = deviceCounters.latencyStats();
          // Linea diagnostica unica per turno: audio_upload=0, scritture
          // locali reali (cronologia SQLCipher), token + latenza.
          console.log(
            `[OLLENYA_DI_METRICS] turn=${snap.turns} ` +
            `in_tok=${usage.input_tokens || 0} out_tok=${usage.output_tokens || 0} ` +
            `latency_ms=${latency} audio_upload_bytes=${snap.audio_upload_bytes} ` +
            `memory_writes=${snap.memory_writes} memory_bytes_written=${snap.memory_bytes_written} ` +
            `memory_reads=${snap.memory_reads} context=${packet.context.length} ` +
            `p50=${lat.p50_ms} p95=${lat.p95_ms}`
          );
        } catch {}
      },
      onAudioChunk: args.callbacks.onAudioChunk,
      onAudioEnd: args.callbacks.onAudioEnd,
      onError: (m) => { args.callbacks.onError?.(m); resolve(); },
      onClose: (r) => { args.callbacks.onClose?.(r); resolve(); },
    }, {textOnly: !!args.textOnly});
    // Se chiuso subito (es. token scaduto) risolviamo comunque
    setTimeout(() => { if (session.closed) resolve(); }, 100);
  });
}
