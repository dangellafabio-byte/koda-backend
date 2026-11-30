/**
 * User Preferences locali — Ollenya 18.3
 * =======================================
 * Legge preferenze d'interazione (tono, lunghezza, stile) dal MemoryStore
 * SQLCipher esistente. Zero chiamate rete. Sezione `pref:*`.
 *
 *  pref:tono            → "familiare" | "formale" | "neutro"
 *  pref:lunghezza       → "breve" | "medio" | "esteso"
 *  pref:stile           → libero (es. "tecnico", "emotivo", "equilibrato")
 *  pref:voce_id         → id voce ElevenLabs preferito (ridondante col profilo
 *                         remoto ma locale-first; priorità al profilo auth)
 *
 * Fallback: se la preferenza non è scritta, torna default plausibili.
 */
import type {MemoryStore} from '../../lib/localMemory/memoryStore';
import type {Fact} from '../../lib/localMemory/memoryCore';

export interface UserPreferencesSnapshot {
  tono: string;
  lunghezzaPreferita: string;
  stile: string;
  voce_id?: string;
}

const PREFIX = 'pref:';
const DEFAULTS: UserPreferencesSnapshot = {
  tono: 'naturale',
  lunghezzaPreferita: 'medio',
  stile: 'equilibrato',
};

export async function readUserPreferences(store: MemoryStore): Promise<UserPreferencesSnapshot> {
  try {
    const facts = await store.list();
    const out: UserPreferencesSnapshot = {...DEFAULTS};
    for (const f of facts) {
      if (!f.key.startsWith(PREFIX)) continue;
      if (f.deleted) continue;
      const bare = f.key.slice(PREFIX.length);
      if (bare === 'tono') out.tono = f.value || DEFAULTS.tono;
      else if (bare === 'lunghezza') out.lunghezzaPreferita = f.value || DEFAULTS.lunghezzaPreferita;
      else if (bare === 'stile') out.stile = f.value || DEFAULTS.stile;
      else if (bare === 'voce_id') out.voce_id = f.value;
    }
    return out;
  } catch {
    return {...DEFAULTS};
  }
}

/**
 * Recupero memoria migliorato — Ollenya 18.3
 * Il filtro lessicale originale escludeva fatti pertinenti quando non
 * condividevano token esatti. Introduciamo:
 *  - normalizzazione IT (rimozione accenti, stem-leggero)
 *  - matching parziale (substring 4+ caratteri)
 *  - soglia adattiva su quantità ricordi e budget
 *  - priorità per revisione recente
 */

const IT_STOPWORDS = new Set([
  'il', 'lo', 'la', 'i', 'gli', 'le', 'un', 'una', 'uno',
  'di', 'a', 'da', 'in', 'con', 'su', 'per', 'tra', 'fra',
  'e', 'ed', 'o', 'ma', 'che', 'se', 'come', 'quando',
  'sono', 'è', 'ho', 'hai', 'ha', 'mi', 'ti', 'si', 'ci', 'vi',
  'non', 'più', 'meno', 'anche', 'già', 'ora', 'poi',
]);

export function normalizeIt(s: string): string {
  return s.toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/).filter(w => w.length >= 3 && !IT_STOPWORDS.has(w))
    .join(' ');
}

export function substringScore(query: string, text: string): number {
  if (!query || !text) return 0;
  const qWords = query.split(/\s+/).filter(Boolean);
  if (!qWords.length) return 0;
  let hits = 0;
  for (const w of qWords) {
    if (w.length >= 4 && text.includes(w)) hits++;
    else if (w.length >= 3 && text.split(/\s+/).some(t => t.startsWith(w))) hits += 0.7;
  }
  return hits / qWords.length;
}

export function recallImproved(
  facts: Fact[],
  query: string,
  opts: {maxFacts?: number; maxBytes?: number; ephemeral?: boolean} = {},
): string[] {
  const maxFacts = opts.maxFacts ?? 6;
  const maxBytes = opts.maxBytes ?? 3500;
  if (opts.ephemeral) return []; // sealed mode

  const qNorm = normalizeIt(query);
  if (!qNorm) return [];

  const candidates = facts
    .filter(f => !f.deleted)
    .filter(f => !f.key.startsWith('pref:') && !f.key.startsWith('turn:'))
    .map(f => {
      const vNorm = normalizeIt(f.value);
      const score = substringScore(qNorm, vNorm);
      return {f, score};
    })
    .filter(c => c.score > 0.15)
    .sort((a, b) => b.score - a.score || b.f.revision - a.f.revision);

  const picked: string[] = [];
  let bytes = 0;
  for (const c of candidates) {
    if (picked.length >= maxFacts) break;
    const line = c.f.value;
    const len = new TextEncoder().encode(line).length;
    if (bytes + len > maxBytes) continue;
    picked.push(line);
    bytes += len;
  }
  return picked;
}
