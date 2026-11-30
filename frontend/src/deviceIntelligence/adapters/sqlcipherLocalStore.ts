/**
 * SQLCipher LocalStore adapter — Ollenya 18.1 Device Intelligence
 * ================================================================
 * Collega l'interfaccia `LocalStore` del kit (device/core.ts) al provider
 * SQLCipher 17D.17 già presente in `lib/localMemory/memoryStore.ts`.
 *
 * REGOLE CHIAVE (vincolate dal KIT_README.md del pacchetto 18.1):
 *  - NO secondo database: usiamo lo stesso `MemoryStore` del provider
 *    esistente (una riga per `account`, PRAGMA cipher_version verificato
 *    in `memoryEncryptedDb.openEncryptedMemory`).
 *  - La ricerca lessicale `rank()` del kit resta BASELINE: deleghiamo
 *    il recupero semantico al `recall()` di `memoryRetrieval.ts` quando
 *    disponibile (fallback lessicale solo se recall non applicabile).
 *  - Nessun salvataggio di audio. Nessuna scrittura remota.
 *  - `append` scrive turno come `Change` di tipo `chat_turn` → entra nel
 *    pipeline `memoryDispatch` (osservazione locale) solo se il chiamante
 *    lo autorizza esplicitamente; qui NON forziamo né inferiamo fatti.
 */
import type {LocalStore, Memory} from '../core';
import {MemoryStore} from '../../../lib/localMemory/memoryStore';
import {recall} from '../../../lib/localMemory/memoryRetrieval';
import type {Fact, Change} from '../../../lib/localMemory/memoryCore';

const TURN_KEY_PREFIX = 'turn:';
const MAX_SEARCH_POOL = 200;
const TOPICS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\b(?:famiglia|familiari|parenti|figli[aeo]?|bambin[aio]|compagn[ao]|moglie|marito|fidanzat[ao]|sorell[ae]|fratell[io]|mamma|madre|pap[aà]|padre|genitori|nonn[aio]|suocer[ao])\b/u, 'family.'],
  [/\b(?:lavoro|lavori|mestiere|professione|ufficio)\b/u, 'work.'],
  [/\b(?:cane|gatt[ao]|animal[ei]|cagnolin[ao])\b/u, 'pet.'],
  [/\b(?:mi piace|piacciono|gusti|preferisco|passioni|hobby)\b/u, 'likes.'],
  [/\b(?:come mi chiamo|il mio nome|quanti anni ho|chi sono)\b/u, 'identity.'],
  [/\b(?:dove abito|dove vivo|casa mia|la mia citt[aà])\b/u, 'home.'],
];

function factToMemory(fact: Fact): Memory {
  return {
    id: fact.key,
    text: fact.value,
    updatedAt: typeof fact.revision === 'number' ? fact.revision : Date.now(),
  };
}

/**
 * Costruisce un LocalStore conforme al kit sopra l'istanza esistente di
 * `MemoryStore`. Prende anche un `ephemeralTurn` opzionale: se true, il
 * turno NON viene persistito (modalità confessional/sealed).
 */
export function createSqlcipherLocalStore(args: {
  store: MemoryStore;
  account: string;
  isEphemeral?: () => boolean;
}): LocalStore & {
  /** Statistiche grezze per i contatori (nessun contenuto esposto). */
  readonly stats: {reads: number; writes: number; bytesWritten: number};
} {
  const stats = {reads: 0, writes: 0, bytesWritten: 0};
  const store = args.store;

  return {
    async search(query: string, limit: number): Promise<Memory[]> {
      stats.reads += 1;
      const facts = await store.list();
      // 1) Prova il recupero semantico centrale (motore esistente).
      //    `recall` restituisce una stringa di "Ricordi importanti" già
      //    formattata: la convertiamo in un elenco di Memory estraendo i
      //    fatti referenziati dal pool.
      let selected: Fact[] = [];
      // 0) RC16.3 — richiamo per argomento: "ti ricordi della mia famiglia?"
      //    non condivide parole con "Ha una bambina piccola", ma l'argomento
      //    sì. Si scelgono i ricordi della categoria, più recenti prima.
      const nq = query.toLocaleLowerCase('it');
      const cats = TOPICS.filter(([re]) => re.test(nq)).map(([, prefix]) => prefix);
      if (cats.length) {
        selected = facts
          .filter(f => !f.deleted && cats.some(p => f.key.startsWith(p)))
          .sort((a, b) => b.revision - a.revision)
          .slice(0, limit);
      }
      try {
        const recallText = selected.length >= limit ? '' : recall(facts, query, {
          ephemeral: args.isEphemeral ? args.isEphemeral() : false,
          maxFacts: limit,
          maxBytes: 4000,
        });
        if (recallText) {
          selected = [...selected, ...facts.filter(f => !selected.includes(f) && recallText.includes(f.value))].slice(0, limit);
        }
      } catch {/* fall back to lexical */}
      // 2) Baseline lessicale del kit (rank) sui fatti non già scelti.
      if (selected.length < limit) {
        const remaining = facts
          .filter(f => !selected.includes(f))
          .filter(f => !f.deleted)
          .slice(0, MAX_SEARCH_POOL);
        const q = new Set((query.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []));
        const lex = remaining
          .map(f => ({
            f,
            score: [...(f.value.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [])]
              .filter(w => q.has(w) && w.length > 3).length,
          }))
          .filter(x => x.score > 0)
          .sort((a, b) => b.score - a.score || b.f.revision - a.f.revision)
          .slice(0, limit - selected.length)
          .map(x => x.f);
        selected = [...selected, ...lex];
      }
      return selected.map(factToMemory);
    },

    async append(turn: {user: string; assistant: string}): Promise<void> {
      if (args.isEphemeral && args.isEphemeral()) {
        // Modalità sealed/confessional: nulla viene persistito, nemmeno
        // il turno. Rispettiamo "non alterare dati account".
        return;
      }
      // Appendiamo il turno come fatto deterministico con chiave
      // univoca `turn:<timestamp>`; nessuna inferenza, nessun overwrite.
      // `applyChange` richiede shape {key,value?,expectedRevision,kind,confirmed}
      // e key regex `[a-z0-9][a-z0-9._:-]{0,127}`.
      const now = Date.now();
      const value = JSON.stringify({u: turn.user, a: turn.assistant, t: now});
      const change: Change = {
        key: `${TURN_KEY_PREFIX}${now}`,
        value,
        expectedRevision: 0,
        kind: 'set',
        confirmed: true,
      };
      await store.applyApprovedChanges([change]);
      stats.writes += 1;
      stats.bytesWritten += new TextEncoder().encode(value).length;
    },

    get stats() {
      return stats;
    },
  };
}
