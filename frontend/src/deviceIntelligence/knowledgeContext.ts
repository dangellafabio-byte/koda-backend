/**
 * Conoscenza della persona → contesto minimo — Ollenya RC17
 * ==========================================================
 * Tutto sul telefono. Dalla memoria SQLCipher (ricordi strutturati, loro
 * storia, archivio integrale indicizzato per argomento) compone al massimo
 * 8 righe compatte da inviare al modello remoto:
 *  - recupero per ARGOMENTO: ogni tema chiesto ha il suo spazio (nessun
 *    tema monopolizza il contesto), con date → passato e presente distinti;
 *  - per le richieste di quadro/riflessione usa i temi più ricorrenti di
 *    tutta la storia dell'utente (anche di anni fa);
 *  - fatti dichiarati e frasi testuali dell'utente sono etichettati come
 *    tali: le interpretazioni restano al modello, dichiarate come ipotesi.
 * Il budget è fisso: la memoria locale può crescere senza far crescere i
 * token trasmessi.
 */
import type {MemoryStore, HistoryTurn, FactEvent} from '../../lib/localMemory/memoryStore';
import type {Fact} from '../../lib/localMemory/memoryCore';
import {detectTopics, topicLabel, RELATED, norm} from './topics';
import type {SemanticHits} from './semantic/semanticIndex';

const BROAD = new Set(['personal_reflection', 'overall_summary', 'temporal_evolution', 'multi_topic_recall']);
const KEY_TOPIC: [RegExp, string][] = [
  [/^family\.(figli|figlio|figlia|figlie|bambin)/, 'figli'],
  [/^family\.(compagn|moglie|marito|fidanzat|ragazz)/, 'partner'],
  [/^family\./, 'famiglia'],
  [/^work\./, 'lavoro'],
  [/^pet\./, 'animali'],
  [/^(likes|dislikes|hobby)\./, 'passioni'],
  [/^home\./, 'casa'],
];

export type KnowledgeMeta = {topics: string[]; candidates: number; selected: number; excluded: number; bytes: number; indexed: number};

const clip = (s: string, n: number) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
};
function when(ts: number, now: number): string {
  const days = Math.floor((now - ts) / 86_400_000);
  if (days < 1) return 'oggi';
  if (days === 1) return 'ieri';
  if (days < 14) return `${days} giorni fa`;
  const d = new Date(ts);
  return `${d.getDate()}/${d.getMonth() + 1}/${d.getFullYear()}`;
}
function factTopics(f: Fact): string[] {
  const out = new Set<string>();
  for (const [re, t] of KEY_TOPIC) if (re.test(f.key)) { out.add(t); break; }
  for (const t of detectTopics(f.value)) out.add(t);
  return [...out];
}
const bytes = (s: string) => new TextEncoder().encode(s).length;

export async function buildKnowledgeContext(
  store: MemoryStore,
  text: string,
  intent: string,
  opts: {now?: number; excludeAfterTs?: number; semantic?: SemanticHits} = {},
): Promise<{lines: string[]; meta: KnowledgeMeta}> {
  const now = opts.now ?? Date.now();
  let indexed = 0;
  try { indexed = await store.indexPending(2000); } catch {}
  const broad = BROAD.has(intent);
  const budget = broad ? 4600 : 2300;

  let topics = detectTopics(text);
  const facts = (await store.list()).filter(f => !f.deleted && !f.key.startsWith('pref:') && !f.key.startsWith('turn:'));
  let history: FactEvent[] = [];
  try { history = await store.factHistory(); } catch {}
  const firstSeen = new Map<string, number>();
  const prevValue = new Map<string, FactEvent>();
  for (const h of history) {
    if (!firstSeen.has(h.key)) firstSeen.set(h.key, h.ts);
  }
  for (const f of facts) {
    const evs = history.filter(h => h.key === f.key);
    if (evs.length >= 2 && evs[evs.length - 2].value !== f.value) prevValue.set(f.key, evs[evs.length - 2]);
  }

  const wholePerson = intent === 'personal_reflection' || intent === 'overall_summary' || (intent === 'temporal_evolution' && !topics.length);
  {
    // Quadro complessivo: i temi più ricorrenti di TUTTA la storia.
    if (wholePerson) {
      try {
        const counts = await store.topicCounts();
        for (const c of counts) if (!topics.includes(c.topic) && c.topic !== 'tempo') topics.push(c.topic);
      } catch {}
      for (const f of facts) for (const t of factTopics(f)) if (!topics.includes(t)) topics.push(t);
    }
  }
  // Temi correlati (famiglia → figli/compagna; lavoro → responsabile).
  const expanded = [...topics];
  if (topics.length < 2 || wholePerson) for (const t of topics) for (const r of RELATED[t] || []) if (!expanded.includes(r) && expanded.length < 7) expanded.push(r);
  const maxTopics = broad ? 6 : 4;
  const cap = Math.max(maxTopics, Math.min(topics.length, 6));
  const chosen = [...topics.slice(0, cap), ...expanded.filter(x => !topics.includes(x))].slice(0, cap);

  const lines: string[] = [];
  let candidates = 0, excluded = 0;
  const usedFacts = new Set<string>();
  const usedTurns = new Set<string>();

  // Profilo di base (nome, età, città, lavoro) per le richieste ampie.
  const core = facts.filter(f => /^(identity|home|work)\./.test(f.key));
  if (broad && core.length) {
    lines.push(`Fatti dichiarati dall'utente: ${core.map(f => clip(f.value, 80)).join('; ')}`);
    core.forEach(f => usedFacts.add(f.key));
  }

  const perTopic = Math.floor((budget - lines.reduce((a, l) => a + bytes(l), 0)) / Math.max(1, chosen.length));
  const excludeAfter = opts.excludeAfterTs ?? now;
  const sem = opts.semantic;
  const hasSem = !!sem && (sem.turns.length > 0 || sem.facts.length > 0);
  const maxLines = hasSem ? 5 : 6;
  for (const t of chosen) {
    if (lines.length >= maxLines) break;
    const parts: string[] = [];
    const tf = facts.filter(f => !usedFacts.has(f.key) && factTopics(f).includes(t));
    candidates += tf.length;
    for (const f of tf.slice(0, 4)) {
      const prev = prevValue.get(f.key);
      const since = firstSeen.get(f.key);
      parts.push(prev
        ? `fatto aggiornato: prima «${clip(prev.value, 70)}» (fino al ${when(prev.ts, now)}), ora «${clip(f.value, 90)}»`
        : `fatto dichiarato${since ? ` (${when(since, now)})` : ''}: ${clip(f.value, 110)}`);
      usedFacts.add(f.key);
    }
    let turns: HistoryTurn[] = [];
    try {
      const recent = await store.userTurnsByTopic(t, broad ? 3 : 3, false, excludeAfter);
      const oldest = await store.userTurnsByTopic(t, 1, true, excludeAfter);
      turns = [...oldest, ...recent.reverse()];
    } catch {}
    candidates += turns.length;
    const seen = new Set<string>();
    for (const h of turns.sort((a, b) => a.ts - b.ts)) {
      const k = `${h.ts}`;
      const nk = norm(h.text).replace(/[0-9]+/g, '#').slice(0, 60);
      if (usedTurns.has(k) || seen.has(nk)) { excluded++; continue; }
      seen.add(nk); usedTurns.add(k);
      parts.push(`detto dall'utente ${when(h.ts, now)}: «${clip(h.text, broad ? 150 : 170)}»`);
    }
    if (!parts.length) continue;
    let line = `Tema ${topicLabel(t)} — ${parts.join(' | ')}`;
    while (bytes(line) > perTopic && parts.length > 1) { parts.splice(parts.length > 2 ? 1 : 0, 1); excluded++; line = `Tema ${topicLabel(t)} — ${parts.join(' | ')}`; }
    if (bytes(line) > perTopic) line = clip(line, Math.max(120, perTopic));
    lines.push(line);
  }
  // RC18 — collegamenti PER SIGNIFICATO (modello semantico sul telefono):
  // frasi e ricordi vicini nel senso anche senza parole in comune.
  if (hasSem) {
    const parts: string[] = [];
    for (const h of sem!.facts) {
      const f = facts.find(x => x.key === h.key);
      if (!f || usedFacts.has(f.key)) continue;
      usedFacts.add(f.key);
      parts.push(`fatto dichiarato: ${clip(f.value, 100)}`);
    }
    for (const h of [...sem!.turns].sort((a, b) => a.ts - b.ts)) {
      if (usedTurns.has(`${h.ts}`)) continue;
      usedTurns.add(`${h.ts}`);
      parts.push(`detto dall'utente ${when(h.ts, now)}: «${clip(h.text, 150)}»`);
    }
    candidates += sem!.turns.length + sem!.facts.length;
    if (parts.length) {
      let line = `Collegati per significato — ${parts.slice(0, 5).join(' | ')}`;
      if (bytes(line) > 1100) line = clip(line, 1100);
      lines.push(line);
    }
  }
  const selected = lines.length;
  return {lines, meta: {topics: chosen, candidates, selected, excluded, bytes: lines.reduce((a, l) => a + bytes(l), 0), indexed}};
}
