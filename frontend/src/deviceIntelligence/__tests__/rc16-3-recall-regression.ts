/** RC16.3 — richiamo per argomento + continuità con domande brevi. */
import {DatabaseSync} from 'node:sqlite';
import {MemoryStore, type MemoryDatabase} from '../../../lib/localMemory/memoryStore';
import {createSqlcipherLocalStore} from '../adapters/sqlcipherLocalStore';
import {loadContinuity} from '../conversationHistory';

let pass = 0, fail = 0;
const check = (n: string, ok: boolean, info: unknown = '') => { if (ok) pass++; else { fail++; console.error('FAIL', n, JSON.stringify(info)); } };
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
(async () => {
  const store = new MemoryStore(db(), 'f@x.it');
  await store.init();
  await store.applyApprovedChanges([
    {key: 'family.bambina', value: 'Ha una bambina piccola', expectedRevision: 0, kind: 'set', confirmed: true},
    {key: 'family.compagna', value: 'Ha una compagna con la quale ho avuto questa bambina', expectedRevision: 0, kind: 'set', confirmed: true},
    {key: 'home.city', value: 'Bergamo', expectedRevision: 0, kind: 'set', confirmed: true},
  ] as any);
  const ls = createSqlcipherLocalStore({store, account: 'f@x.it'});
  const m = await ls.search('Ciao, ti ricordi della mia famiglia?', 5);
  check('famiglia → ricordi famiglia', m.length === 2 && m.every(x => !/Bergamo/.test(x.text)), m);
  const m2 = await ls.search('Come sta mia figlia?', 5);
  check('figlia → famiglia', m2.some(x => /bambina/.test(x.text)), m2);
  const m3 = await ls.search('Che tempo fa oggi?', 5);
  check('domanda neutra → niente', m3.length === 0, m3);

  const now = Date.now();
  await store.appendTurns([{ts: now - 3_600_000, role: 'user', mode: 'hands-free', text: 'Ora volevo parlarti un attimo della mia famiglia. Io ho una bambina piccola.'}]);
  for (let i = 0; i < 6; i++) await store.appendTurns([{ts: now - 1000 + i, role: i % 2 ? 'assistant' : 'user', mode: 'ptt', text: `prova ${i}`}]);
  const c = await loadContinuity(store, 'Ciao, ti ricordi della mia famiglia?', now);
  check('continuità: frase di un\'ora fa sulla famiglia', c.lines.some(l => l.includes('bambina piccola')), c.lines);
  console.log(`[OLLENYA_RC16_3_RECALL] pass=${pass} fail=${fail}`);
  process.exit(fail ? 1 : 0);
})();
