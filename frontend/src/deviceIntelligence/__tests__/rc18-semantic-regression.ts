/** RC18 — indice semantico locale (embedder finto deterministico: verifica il cablaggio, non la qualità del modello). */
import {DatabaseSync} from 'node:sqlite';
import {MemoryStore, type MemoryDatabase} from '../../../lib/localMemory/memoryStore';
import {indexSemanticPending, semanticRecall, resetSemanticCache} from '../semantic/semanticIndex';
import {quantize, similarity, EMBED_DIM} from '../semantic/semanticModel';
import {buildKnowledgeContext} from '../knowledgeContext';

let pass = 0, fail = 0;
const check = (n: string, ok: boolean, info: unknown = '') => { if (ok) pass++; else { fail++; console.error('FAIL', n, JSON.stringify(info).slice(0, 500)); } };
function db(): MemoryDatabase {
  const d = new DatabaseSync(':memory:');
  const self: MemoryDatabase = {
    execAsync: async s => { d.exec(s); },
    getAllAsync: async <T>(s: string, ...a: (string | number)[]) => d.prepare(s).all(...a as any) as T[],
    runAsync: async (s, ...a) => d.prepare(s).run(...a as any),
    withExclusiveTransactionAsync: async task => { d.exec('BEGIN IMMEDIATE'); try { await task(self); d.exec('COMMIT'); } catch (e) { d.exec('ROLLBACK'); throw e; } },
  };
  return self;
}
// "Significato" simulato: concetti condivisi tra parole diverse.
const CONCEPTS: [RegExp, number][] = [[/ufficio|capo|responsabil|collegh|lavor/i, 1], [/teso|tension|litig|critica|problem/i, 2], [/moto|motor|ducati/i, 3], [/figli|bambin/i, 4]];
const fakeEmbed = async (t: string) => {
  const v = new Float32Array(EMBED_DIM);
  for (const [re, i] of CONCEPTS) if (re.test(t)) v[i] = 1;
  v[0] = 0.05;
  return quantize(v);
};
const DAY = 86_400_000;
(async () => {
  const store = new MemoryStore(db(), 's@x.it');
  await store.init();
  const now = Date.now();
  await store.appendTurns([{ts: now - 300 * DAY, role: 'user', mode: 'ptt', text: 'In ufficio il clima è teso, il responsabile mi critica davanti a tutti'}]);
  await store.appendTurns([{ts: now - 200 * DAY, role: 'user', mode: 'ptt', text: 'Ho portato la Ducati dal meccanico'}]);
  await store.appendTurns([{ts: now - 100 * DAY, role: 'user', mode: 'ptt:incerto', text: 'litigio col capo forse'}]);
  await store.applyApprovedChanges([{key: 'family.figlia', value: 'Ha una bambina di 4 anni', expectedRevision: 0, kind: 'set', confirmed: true}] as any);
  let n = 0, k;
  while ((k = await indexSemanticPending(store, 2, fakeEmbed)) > 0) n += k;
  check('vettorizza archivio esistente + ricordi (esclusa frase incerta)', n === 3, n);
  check('vettore compresso 384 byte', (await store.allEmbeddings()).every(r => r.vec.byteLength === EMBED_DIM));
  const hits = await semanticRecall(store, 'Come vanno le tensioni con il mio superiore?', {embed: fakeEmbed, beforeTs: now});
  check('collega per significato (superiore/tensioni ↔ responsabile/teso)', hits.turns.some(t => /responsabile/.test(t.text)), hits);
  check('non porta frasi non pertinenti', !hits.turns.some(t => /Ducati/.test(t.text)), hits);
  check('frase a bassa confidenza mai recuperata', !hits.turns.some(t => /forse/.test(t.text)));
  const kc = await buildKnowledgeContext(store, 'Come vanno le tensioni con il mio superiore?', 'conversation', {now, semantic: hits});
  check('contesto: riga di collegamento o tema col ricordo', /responsabile mi critica/.test(kc.lines.join(' ')), kc.lines);
  // persistenza: dopo "riavvio" (cache svuotata) i vettori ci sono ancora
  resetSemanticCache();
  const h2 = await semanticRecall(store, 'problemi in ufficio', {embed: fakeEmbed});
  check('vettori persistenti nel database', h2.turns.length >= 1, h2);
  // ricordo aggiornato → nuovo vettore per la nuova revisione
  await store.applyApprovedChanges([{key: 'family.figlia', value: 'Ha una bambina di 5 anni', expectedRevision: 1, kind: 'set', confirmed: true}] as any);
  check('ricordo aggiornato rivettorizzato', (await indexSemanticPending(store, 5, fakeEmbed)) === 1);
  check('modello non pronto → nessun risultato (fallback)', (await semanticRecall(store, 'ufficio', {embed: async () => null})).turns.length === 0);
  check('similarità identica ≈ 1', Math.abs(similarity(await fakeEmbed('moto'), await fakeEmbed('ducati')) - 1) < 0.02);
  await store.eraseAccount();
  check('cancellazione: vettori eliminati', (await store.allEmbeddings()).length === 0);
  console.log(`[OLLENYA_RC18_SEMANTIC] pass=${pass} fail=${fail}`);
  process.exit(fail ? 1 : 0);
})();
