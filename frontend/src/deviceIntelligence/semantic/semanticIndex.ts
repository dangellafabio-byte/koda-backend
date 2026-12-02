/**
 * Indice semantico locale — Ollenya RC18
 * Vettorizza sul telefono, in sottofondo e a piccoli blocchi, TUTTE le frasi
 * dell'utente e i ricordi strutturati (anche precedenti all'aggiornamento).
 * Il recupero per significato collega concetti espressi con parole diverse e
 * si affianca alla ricerca per argomenti (fallback). Le frasi ":incerto"
 * (bassa affidabilità) non vengono mai indicizzate.
 */
import type {MemoryStore} from '../../../lib/localMemory/memoryStore';
import {embedText, isSemanticReady, similarity, EMBED_DIM} from './semanticModel';

type Entry = {kind: string; ref: string; ts: number; vec: Int8Array};
type Embed = (t: string) => Promise<Int8Array | null>;
const cache = new Map<string, Entry[]>();
const acc = (s: MemoryStore) => (s as any).account as string;
const toI8 = (u: Uint8Array) => new Int8Array(u.buffer, u.byteOffset, u.byteLength);

async function load(store: MemoryStore): Promise<Entry[]> {
  let c = cache.get(acc(store));
  if (!c) {
    const rows = await store.allEmbeddings();
    c = rows.filter(r => r.vec && r.vec.byteLength === EMBED_DIM).map(r => ({kind: r.kind, ref: r.ref, ts: r.ts, vec: toI8(new Uint8Array(r.vec))}));
    cache.set(acc(store), c);
  }
  return c;
}
export function resetSemanticCache(store?: MemoryStore) { if (store) cache.delete(acc(store)); else cache.clear(); }

async function put(store: MemoryStore, kind: 'turn' | 'fact', ref: string, ts: number, q: Int8Array) {
  await store.putEmbedding(kind, ref, ts, new Uint8Array(q.buffer, q.byteOffset, q.byteLength));
  const c = await load(store);
  const i = c.findIndex(e => e.kind === kind && e.ref === ref);
  const e = {kind, ref, ts, vec: q};
  if (i >= 0) c[i] = e; else c.push(e);
}

/** Un blocco di indicizzazione. Ritorna quanti elementi ha vettorizzato. */
export async function indexSemanticPending(store: MemoryStore, batch = 16, embed: Embed = embedText): Promise<number> {
  let done = 0;
  const facts = (await store.list()).filter(f => !f.deleted && !f.key.startsWith('pref:'));
  const have = new Set((await load(store)).filter(e => e.kind === 'fact').map(e => e.ref));
  for (const f of facts) {
    if (done >= batch) return done;
    const ref = `${f.key}#${f.revision}`;
    if (have.has(ref)) continue;
    const q = await embed(f.value);
    if (!q) return done;
    await put(store, 'fact', ref, Date.now(), q);
    done++;
  }
  for (const t of await store.turnsWithoutEmbedding(batch - done)) {
    const q = await embed(t.text);
    if (!q) return done;
    await put(store, 'turn', String(t.id), t.ts, q);
    done++;
  }
  return done;
}

let running = false;
/** Vettorizza tutto l'archivio in sottofondo, senza bloccare l'app. */
export function startSemanticBackfill(store: MemoryStore) {
  if (running || !isSemanticReady()) return;
  running = true;
  void (async () => {
    let total = 0;
    try {
      for (;;) {
        const n = await indexSemanticPending(store, 16);
        total += n;
        if (!n) break;
        await new Promise(r => setTimeout(r, 250)); // lascia respirare UI e audio
      }
      if (total) console.log(`[OLLENYA_SEMANTIC] archivio vettorizzato: +${total}`);
    } catch (e) {
      console.warn(`[OLLENYA_SEMANTIC] backfill: ${e}`);
    } finally { running = false; }
  })();
}

export type SemanticHits = {turns: {id: number; ts: number; text: string; score: number}[]; facts: {key: string; score: number}[]};

/** Frasi e ricordi più vicini PER SIGNIFICATO (vuoto se il modello non è pronto). */
export async function semanticRecall(store: MemoryStore, text: string, opts: {k?: number; minScore?: number; beforeTs?: number; embed?: Embed} = {}): Promise<SemanticHits> {
  const q = await (opts.embed || embedText)(text);
  if (!q) return {turns: [], facts: []};
  const k = opts.k ?? 6, min = opts.minScore ?? 0.42, before = opts.beforeTs ?? Number.MAX_SAFE_INTEGER;
  const scored = (await load(store))
    .map(e => ({e, s: similarity(q, e.vec)}))
    .filter(x => x.s >= min && (x.e.kind === 'fact' || x.e.ts < before))
    .sort((a, b) => b.s - a.s);
  const facts = scored.filter(x => x.e.kind === 'fact').slice(0, 4).map(x => ({key: x.e.ref.split('#')[0], score: x.s}));
  const top = scored.filter(x => x.e.kind === 'turn').slice(0, k);
  const rows = await store.turnsByIds(top.map(x => Number(x.e.ref)));
  const byId = new Map(rows.map(r => [r.id, r]));
  const turns = top.flatMap(x => { const r = byId.get(Number(x.e.ref)); return r ? [{id: r.id, ts: r.ts, text: r.text, score: x.s}] : []; });
  return {turns, facts};
}
