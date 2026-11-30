/**
 * Continuità conversazionale locale — Ollenya RC15
 * =================================================
 * La cronologia integrale vive in SQLCipher (tabella `local_turns`),
 * separata dai ricordi strutturati (`local_facts`). Qui si sceglie, sul
 * telefono, il minimo indispensabile da affiancare alla frase corrente:
 *  - un riassunto compatto degli ultimi turni (filo del discorso);
 *  - al massimo 2 frasi PERTINENTI dette dall'utente settimane o mesi fa.
 * Solo frasi dell'utente per il lungo periodo: le risposte del modello non
 * diventano mai "ricordi".
 */
import type {HistoryTurn, MemoryStore} from '../../lib/localMemory/memoryStore';
import {normalizeIt, substringScore} from './userPreferencesStore';
import type {ConversationTurn} from './localIntelligence';

const RECENT_TURNS = 6;
const PAST_SCAN = 2000;
const PAST_MAX = 2;
const PAST_MIN_SCORE = 0.34;
const LINE_MAX = 160;
// Parole di conversazione che non indicano l'argomento ("ciao, ti ricordi…").
const FILLER = new Set(['ciao', 'ricordi', 'ricorda', 'ricordare', 'ricordo', 'sai', 'dimmi', 'parlare', 'parlarti', 'parlato', 'detto', 'ancora', 'volevo', 'vorrei', 'senti', 'guarda', 'allora', 'ollenya', 'cosa', 'qualcosa']);

const clip = (s: string, n = LINE_MAX) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
};

function when(ts: number, now: number): string {
  const days = Math.floor((now - ts) / 86_400_000);
  if (days < 1) return 'oggi';
  if (days === 1) return 'ieri';
  if (days < 14) return `${days} giorni fa`;
  const d = new Date(ts);
  return `il ${d.getDate()}/${d.getMonth() + 1}/${d.getFullYear()}`;
}

export interface Continuity {
  recent: ConversationTurn[];
  /** Righe di contesto da inviare (già minimizzate). */
  lines: string[];
}

export async function loadContinuity(store: MemoryStore, text: string, now = Date.now()): Promise<Continuity> {
  const recentRows = await store.recentTurns(RECENT_TURNS);
  const recent: ConversationTurn[] = recentRows.map(r => ({role: r.role, text: r.text, ts: r.ts}));
  const lines: string[] = [];

  const q = normalizeIt(text).split(/\s+/).filter(w => w && !FILLER.has(w)).join(' ');
  if (q) {
    const before = recentRows.length ? recentRows[0].ts : now;
    const past = await store.pastUserTurns(before, PAST_SCAN);
    const scored = past
      .map((t: HistoryTurn) => ({t, score: substringScore(q, normalizeIt(t.text))}))
      .filter(x => x.score >= PAST_MIN_SCORE)
      .sort((a, b) => b.score - a.score || b.t.ts - a.t.ts)
      .slice(0, PAST_MAX);
    for (const {t} of scored) lines.push(`Detto dall'utente ${when(t.ts, now)}: «${clip(t.text)}»`);
  }

  if (recentRows.length) {
    const thread = recentRows
      .map(r => `${r.role === 'user' ? 'Utente' : 'Ollenya'}: ${clip(r.text, 140)}`)
      .join(' | ');
    lines.push(`Conversazione recente: ${thread}`);
  }
  return {recent, lines};
}
