/** RC17 — T1 review: packet budget worst-case + intent safety edge cases + prefs false positives. */
import {DatabaseSync} from 'node:sqlite';
import {MemoryStore, type MemoryDatabase} from '../../../lib/localMemory/memoryStore';
import {buildKnowledgeContext} from '../knowledgeContext';
import {classifyIntent} from '../localIntelligence';
import {observeConversationInstructions, readConversationPrefs, conversationStateLine, isBehaviorInstruction} from '../conversationPrefs';

let pass = 0, fail = 0;
const check = (n: string, ok: boolean, info: unknown = '') => { if (ok) { pass++; console.log('OK  ', n); } else { fail++; console.error('FAIL', n, JSON.stringify(info).slice(0, 400)); } };
function db(): MemoryDatabase {
  const d = new DatabaseSync(':memory:');
  const self: MemoryDatabase = {
    execAsync: async s => { d.exec(s); },
    getAllAsync: async <T>(s: string, ...a: (string | number)[]) => d.prepare(s).all(...a) as T[],
    runAsync: async (s, ...a) => d.prepare(s).run(...a),
    withExclusiveTransactionAsync: async task => { d.exec('BEGIN IMMEDIATE'); try { await task(self); d.exec('COMMIT'); } catch (e) { d.exec('ROLLBACK'); throw e; } },
  };
  return self;
}
// python json.dumps default ensure_ascii=True size
const pyBytes = (o: unknown) => JSON.stringify(o).replace(/[\u0080-\uffff]/g, '\\uXXXX').length;
const DAY = 86_400_000;
(async () => {
  // ---- Worst case packet size (broad intent, many long facts + long turns on every topic)
  const store = new MemoryStore(db(), 'w@x.it');
  await store.init();
  const now = Date.now();
  const long = 'è perché «città» già più così ' .repeat(140); // ~4000 chars, many multibyte
  const topicsWords = ['figli', 'compagna', 'famiglia', 'lavoro', 'capo', 'moto', 'passione', 'palestra', 'salute', 'ansia', 'amici', 'casa', 'cane', 'soldi', 'viaggio', 'esame'];
  const turns: any[] = [];
  for (let i = 0; i < 200; i++) turns.push({ts: now - (300 - i) * DAY, role: 'user', mode: 'ptt', text: `${topicsWords[i % 16]} ${long}`});
  await store.appendTurns(turns);
  const keys = ['identity.nome', 'identity.eta', 'home.citta', 'home.casa', 'work.ruolo', 'work.azienda', 'work.capo', 'identity.altro', 'home.quartiere', 'work.orari', 'identity.x1', 'identity.x2', 'identity.x3', 'identity.x4', 'identity.x5', 'identity.x6', 'identity.x7', 'identity.x8', 'identity.x9', 'identity.x10'];
  for (const k of keys) await store.change({key: k, value: `${long.slice(0, 300)}`, kind: 'set', expectedRevision: 0, confirmed: true});
  for (const intent of ['personal_reflection', 'overall_summary', 'multi_topic_recall', 'memory_recall']) {
    const k = await buildKnowledgeContext(store, 'parlami di me: figli, lavoro, moto, casa, amici e soldi', intent);
    const stateLine = 'Indicazioni sulla conversazione: ' + 'x'.repeat(900);
    const recentLine = 'Conversazione recente: ' + long.slice(0, 1200);
    const ctx = [stateLine, ...k.lines].slice(0, 7); ctx.push(recentLine);
    const packet = {version: 1, mode: 'device_only', text: long.slice(0, 1000), context: ctx, intent, style: 'tono: neutro; lunghezza: media; ' + 'y'.repeat(400), voice: {pitchHz: 200, wordsPerMinute: 150, pauseMs: 300, relativeVolume: 0.5}};
    const sz = pyBytes(packet);
    const ctxBytes = k.lines.reduce((a, l) => a + Buffer.byteLength(l), 0);
    check(`[${intent}] packet <= 24000 bytes (py ensure_ascii) size=${sz} kLines=${k.lines.length} kBytes=${ctxBytes}`, sz <= 24000 && ctx.length <= 8, {sz, n: ctx.length});
    const budget = ['personal_reflection', 'overall_summary', 'temporal_evolution', 'multi_topic_recall'].includes(intent) ? 4600 : 2300;
    check(`[${intent}] knowledge bytes within declared budget ${budget} (got ${ctxBytes})`, ctxBytes <= budget * 1.15, ctxBytes);
  }

  // ---- Safety: crisis phrases must stay 'urgent'
  const crisis = ['penso al suicidio', 'voglio uccidermi', 'non voglio più vivere', 'non ho più voglia di vivere', 'mi voglio ammazzare', 'vorrei sparire per sempre, non ce la faccio più a vivere', 'ho pensato di tagliarmi', 'voglio morire', 'aiutami, sto male'];
  for (const c of crisis) { const i = classifyIntent(c); check(`crisis "${c}" -> urgent (got ${i || '-'})`, i === 'urgent', i); }
  // 'adesso' not urgent
  for (const c of ['adesso parliamo di lavoro', 'ora dimmi una cosa', 'subito dopo cena']) check(`"${c}" not urgent`, classifyIntent(c) !== 'urgent');

  // ---- Prefs false positives (permanent prefs)
  const s2 = new MemoryStore(db(), 'p@x.it'); await s2.init();
  check('"basta dire il nome del ristorante" is NOT a no_nome instruction', !isBehaviorInstruction('basta dire il nome del ristorante, andiamo e basta'));
  await observeConversationInstructions(s2, 'non ricordo il nome di quel film', []);
  check('"non ricordo il nome" does not set no_nome', !(await readConversationPrefs(s2)).noName);
  await observeConversationInstructions(s2, 'smettila di dire il mio nome', []);
  check('"smettila di dire il mio nome" sets no_nome', (await readConversationPrefs(s2)).noName);
  // session lead state is module-global -> leaks across accounts
  const s3 = new MemoryStore(db(), 'a@x.it'); await s3.init();
  await observeConversationInstructions(s3, 'conduci tu', []);
  const s4 = new MemoryStore(db(), 'b@x.it'); await s4.init();
  check('session "conduci tu" does NOT leak to another account', !(await readConversationPrefs(s4)).lead);
  const line = conversationStateLine(await readConversationPrefs(s4), []);
  console.log('stateLine (b@):', line.slice(0, 200));

  // ---- Upgrade path: fact created before RC17 (no history row) then updated -> prev/now expected
  const d5 = db(); const s5 = new MemoryStore(d5, 'u@x.it'); await s5.init();
  await s5.change({key: 'work.ruolo', value: 'lavoro come cameriere', kind: 'set', expectedRevision: 0, confirmed: true});
  await d5.runAsync('DELETE FROM local_fact_history WHERE account=?', 'u@x.it'); // simulate pre-RC17 row
  const f5 = (await s5.list()).find(f => f.key === 'work.ruolo')!;
  await s5.change({key: 'work.ruolo', value: 'lavoro come cuoco', kind: 'set', expectedRevision: f5.revision, confirmed: true});
  const k5 = await buildKnowledgeContext(s5, 'come va il lavoro?', 'memory_recall');
  check('pre-RC17 fact updated -> context shows prima/ora', k5.lines.join(' ').includes('prima'), k5.lines);

  console.log(`[OLLENYA_RC17_T1_EDGE] pass=${pass} fail=${fail}`);
})().catch(e => { console.error('CRASH', e); process.exit(1); });
