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
import {detectTopics} from './topics';
import {isSemanticReady} from './semantic/semanticModel';
import {semanticRecall, startSemanticBackfill, type SemanticHits} from './semantic/semanticIndex';
import {buildKnowledgeContext, type KnowledgeMeta} from './knowledgeContext';
import {observeConversationInstructions, readConversationPrefs, conversationStateLine, isBehaviorInstruction, isTopicChange, isLeadRequest} from './conversationPrefs';

/** Sotto questa confidenza (se fornita dal sistema) la frase non crea ricordi. */
export const LOW_CONFIDENCE = 0.3;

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
    onPacketReady?: (packet: Packet, meta: {memories: number; preferencesUsed: boolean; intent: string; lowConfidence?: boolean}) => void;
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

  // RC17 — il messaggio definitivo dell'utente si salva SUBITO, prima e
  // indipendentemente dalla risposta remota (rete giù, app chiusa, voce
  // interrotta). La risposta si aggiunge dopo, se arriva.
  const userTs = Date.now();
  // RC17.1 — trascrizione a bassa affidabilità: si salva nella cronologia
  // (marcata ":incerto"), ma NON diventa ricordo permanente né entra
  // nell'indice per argomento; Ollenya chiede conferma con naturalezza.
  const conf = sttResult.confidence;
  const lowConfidence = !args.textOverride && typeof conf === 'number' && conf > 0 && conf < LOW_CONFIDENCE;
  const histMode = (args.historyMode ?? (args.mode === 'hf' ? 'hands-free' : 'ptt')) + (lowConfidence ? ':incerto' : '');
  if (!args.ephemeral) {
    try {
      const b = await args.memoryStore.appendTurns([{ts: userTs, role: 'user', mode: histMode, text: sttResult.text}]);
      deviceCounters.recordWrites(1, b);
    } catch (e) {
      console.warn(`[OLLENYA_DI_MEMORY] user turn write failed: ${e}`);
    }
  }



  // RC17 — istruzioni sul modo di conversare (applicate subito e salvate
  // sul telefono) + stato del dialogo (temi trattati, domande già fatte).
  const recentList = recentTurns || [];
  let convChanges: string[] = [];
  if (!args.ephemeral && !lowConfidence) {
    try {
      convChanges = await observeConversationInstructions(args.memoryStore, sttResult.text, recentList.filter(r => r.role === 'user').map(r => r.text));
    } catch {}
  }
  const convPrefs = await readConversationPrefs(args.ephemeral ? null : args.memoryStore);
  const queryTopics = detectTopics(sttResult.text);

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
    flags: {
      behavior: isBehaviorInstruction(sttResult.text),
      topicChange: isTopicChange(sttResult.text),
      lead: isLeadRequest(sttResult.text),
      topicCount: queryTopics.length,
    },
  });

  // RC17 — conoscenza della persona: recupero per argomento su TUTTO
  // l'archivio indicizzato + ricordi strutturati con la loro storia.
  let knowledge: {lines: string[]; meta: KnowledgeMeta} = {lines: [], meta: {topics: [], candidates: 0, selected: 0, excluded: 0, bytes: 0, indexed: 0}};
  if (!args.ephemeral) {
    // RC18: recupero per significato (se il modello locale è pronto).
    let semantic: SemanticHits | undefined;
    if (!lowConfidence && isSemanticReady()) {
      const t0s = Date.now();
      try { semantic = await semanticRecall(args.memoryStore, sttResult.text, {beforeTs: userTs}); } catch {}
      console.log(`[OLLENYA_SEMANTIC] recall turns=${semantic?.turns.length ?? 0} facts=${semantic?.facts.length ?? 0} ms=${Date.now() - t0s}`);
    }
    try { knowledge = await buildKnowledgeContext(args.memoryStore, sttResult.text, analysis.intent, {excludeAfterTs: userTs, semantic}); } catch (e) {
      console.warn(`[OLLENYA_DI_KNOWLEDGE] failed: ${e}`);
    }
  }

  // ---------------------- 5. Packet costruito con prepare() ----------------------
  // Nota: usiamo direttamente prepare() del kit SOLO per rispettare il
  // budget token; però ci sovrapponiamo per injectare `context` (memorie)
  // e `intent`/`style` del nostro classificatore (il baseline è troppo
  // lessicale).
  const tokenizer = createBaselineTokenizer();
  const baselinePacket = await prepare(sttResult.text, voice, store, tokenizer);
  // Composizione (max 8 righe, budget fisso): indicazioni conversazione →
  // temi (conoscenza) → ricordi generici se mancano i temi → filo recente.
  const stateLine = conversationStateLine(convPrefs, recentList);
  const recentLine = continuity.lines.find(l => l.startsWith('Conversazione recente')) || '';
  const pastLines = continuity.lines.filter(l => !l.startsWith('Conversazione recente'));
  const ctx: string[] = [];
  if (stateLine) ctx.push(stateLine);
  ctx.push(...knowledge.lines);
  if (!knowledge.lines.length) ctx.push(...memories.slice(0, 4));
  // Continuità con sessioni precedenti: aggiunta se c'è posto e non duplica.
  const joined = ctx.join(' ');
  for (const l of pastLines.slice(0, 2)) {
    const quote = (l.match(/«(.{0,60})/) || [])[1] || l;
    if (ctx.length < 7 && !joined.includes(quote)) ctx.push(l);
  }
  const context = ctx.slice(0, recentLine ? 7 : 8);
  if (recentLine) context.push(recentLine);
  const packet: Packet = {
    ...baselinePacket,
    context,
    intent: analysis.intent,              // override: classificatore potenziato
    style: lowConfidence
      ? `${analysis.style}; trascrizione vocale incerta: se il senso non è chiaro, chiedi conferma con naturalezza invece di dare per certo ciò che hai capito`
      : analysis.style,
  };
  const ctxBytes = context.reduce((a, l) => a + new TextEncoder().encode(l).length, 0);
  console.log(
    `[OLLENYA_DI_KNOWLEDGE] intent=${analysis.intent} topics=${knowledge.meta.topics.join(',') || '-'} ` +
    `candidates=${knowledge.meta.candidates} selected=${knowledge.meta.selected} excluded=${knowledge.meta.excluded} ` +
    `facts_generic=${knowledge.lines.length ? 0 : Math.min(4, memories.length)} context_items=${context.length} context_bytes=${ctxBytes} ` +
    `indexed_now=${knowledge.meta.indexed} prefs=${[convPrefs.noName && 'no_nome', convPrefs.variedQuestions && 'domande_varie', convPrefs.lead && 'conduci'].filter(Boolean).join(',') || '-'} ` +
    `instr=${convChanges.join(',') || '-'}`
  );

  args.callbacks.onPacketReady?.(packet, {
    memories: knowledge.meta.selected || memories.length,
    preferencesUsed: true,
    intent: analysis.intent,
    lowConfidence,
  });
  if (lowConfidence) console.log(`[OLLENYA_DI_STT] confidenza bassa (${conf}) → niente ricordi permanenti da questa frase`);

  // Aggiorna contatori con metriche locali (memory_reads = store.stats.reads)
  deviceCounters.recordTurn({
    memory_reads: store.stats.reads,
    memory_writes: 0,
    memory_bytes_written: 0,
    audio_upload_bytes: 0,
  });

  // ---------------------- 6-7. Stream WS /device/converse-ws ----------------------
  const persistTurn = async (assistantText: string) => {
    if (args.ephemeral || !assistantText.trim()) return;
    try {
      const turns: HistoryTurn[] = [{ts: Math.max(Date.now(), userTs + 1), role: 'assistant', mode: histMode, text: assistantText}];
      const bytes = await args.memoryStore.appendTurns(turns);
      deviceCounters.recordWrites(turns.length, bytes);
    } catch (e) {
      console.warn(`[OLLENYA_DI_MEMORY] history write failed: ${e}`);
    }
  };

  // RC17: una risposta interrotta a metà resta nella cronologia (marcata).
  let finalized = false;
  let partial = '';
  const savePartial = async () => {
    if (finalized || !partial.trim()) return;
    finalized = true;
    await persistTurn(partial.trim() + ' …');
  };
  await new Promise<void>((resolve) => {
    const session = openDeviceStream(packet, {
      onTextDelta: (d: string) => { partial += d; args.callbacks.onTextDelta?.(d); },
      onTextFinal: async (text, usage) => {
        finalized = true;
        const latency = Date.now() - t0;
        deviceCounters.recordTurn({
          input_tokens: usage.input_tokens,
          output_tokens: usage.output_tokens,
          latency_ms: latency,
        });
        args.callbacks.onTextFinal?.(text, usage);
        await persistTurn(text);
        if (!args.ephemeral) startSemanticBackfill(args.memoryStore);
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
      onError: (m) => { void savePartial(); args.callbacks.onError?.(m); resolve(); },
      onClose: (r) => { void savePartial(); args.callbacks.onClose?.(r); resolve(); },
    }, {textOnly: !!args.textOnly});
    // Se chiuso subito (es. token scaduto) risolviamo comunque
    setTimeout(() => { if (session.closed) resolve(); }, 100);
  });
}
