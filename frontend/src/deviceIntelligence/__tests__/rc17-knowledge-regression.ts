/** RC17 — conoscenza della persona: argomenti, archivio lungo, intenti, preferenze. */
import {DatabaseSync} from 'node:sqlite';
import {MemoryStore, type MemoryDatabase} from '../../../lib/localMemory/memoryStore';
import {buildKnowledgeContext} from '../knowledgeContext';
import {classifyIntent, analyzeLocal} from '../localIntelligence';
import {detectTopics} from '../topics';
import {observeConversationInstructions, readConversationPrefs, conversationStateLine, isBehaviorInstruction, isTopicChange} from '../conversationPrefs';

let pass = 0, fail = 0;
const check = (n: string, ok: boolean, info: unknown = '') => { if (ok) pass++; else { fail++; console.error('FAIL', n, JSON.stringify(info).slice(0, 600)); } };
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
const DAY = 86_400_000;
(async () => {
  const store = new MemoryStore(db(), 'f@x.it');
  await store.init();
  const now = Date.now();
  // 1 anno fa: moto e capo; poi 3000 frasi di altro; poi lavoro risolto.
  await store.appendTurns([{ts: now - 400 * DAY, role: 'user', mode: 'ptt', text: 'La mia grande passione sono le motociclette, ho una Ducati che non uso da mesi.'}]);
  await store.appendTurns([{ts: now - 390 * DAY, role: 'user', mode: 'ptt', text: 'Con il mio responsabile in ufficio c\'è molta tensione, mi critica sempre davanti a tutti.'}]);
  await store.appendTurns([{ts: now - 380 * DAY, role: 'user', mode: 'ptt', text: 'Mia figlia ha iniziato la scuola materna, è bellissima.'}]);
  await store.appendTurns([{ts: now - 370 * DAY, role: 'user', mode: 'ptt', text: 'La mia compagna lavora molto, ci vediamo poco la sera.'}]);
  const filler: any[] = [];
  for (let i = 0; i < 3000; i++) filler.push({ts: now - 300 * DAY + i * 60_000, role: i % 2 ? 'assistant' : 'user', mode: 'ptt', text: `Oggi ho cucinato la pasta numero ${i}`});
  await store.appendTurns(filler);
  await store.appendTurns([{ts: now - 10 * DAY, role: 'user', mode: 'ptt', text: 'Finalmente col capo abbiamo chiarito, adesso al lavoro va molto meglio.'}]);
  let total = 0, n;
  while ((n = await store.indexPending(400)) > 0) total += n;
  check('indicizzazione incrementale completa', total >= 3005, total);

  // Sinonimi
  check('moto ~ motociclette', detectTopics('come va con le moto?').includes('moto'));
  check('capo ~ responsabile', detectTopics('il mio superiore').includes('capo'));
  check('partner ~ compagna', detectTopics('la mia partner').includes('partner'));

  // Multi-argomento oltre 2000 frasi
  const q = 'Ti ricordi di mia figlia, della mia compagna, delle mie moto e della mia situazione lavorativa?';
  const intent = classifyIntent(q, {topicCount: detectTopics(q).length});
  check('intento multi-argomento', intent === 'multi_topic_recall', intent);
  const k = await buildKnowledgeContext(store, q, intent, {now});
  const all = k.lines.join('\n');
  check('figlia recuperata', /scuola materna/.test(all), k.lines);
  check('compagna recuperata', /compagna lavora/.test(all), k.lines);
  check('moto recuperata (400 giorni fa, oltre 3000 frasi)', /Ducati/.test(all), k.lines);
  check('lavoro: tensione passata E chiarimento recente', /tensione/.test(all) && /chiarito/.test(all), k.lines);
  check('massimo 8 righe e budget', k.lines.length <= 8 && k.meta.bytes < 5000, k.meta);
  check("nessuna frase di riempimento", !/pasta numero/.test(all), k.lines.filter(l=>/pasta/.test(l)));

  // Evoluzione temporale lavoro: date distinte
  const k2 = await buildKnowledgeContext(store, 'Come è cambiata la mia situazione lavorativa?', 'temporal_evolution', {now});
  const lw = k2.lines.find(l => l.includes('lavoro') || l.includes('responsabile')) || '';
  check('evoluzione: due momenti con data', /tensione/.test(k2.lines.join(' ')) && /chiarito/.test(k2.lines.join(' ')), k2.lines);
  void lw;

  // Ricordi strutturati con storia (prima/ora)
  await store.applyApprovedChanges([{key: 'work.role', value: 'impiegato in banca', expectedRevision: 0, kind: 'set', confirmed: true}] as any);
  await new Promise(r => setTimeout(r, 5));
  await store.applyApprovedChanges([{key: 'work.role', value: 'consulente indipendente', expectedRevision: 1, kind: 'set', confirmed: true}] as any);
  const k3 = await buildKnowledgeContext(store, 'parliamo del mio lavoro', 'conversation', {now: Date.now()});
  check('fatto aggiornato: prima e ora', k3.lines.some(l => /prima «impiegato in banca».*ora «consulente indipendente»/.test(l)), k3.lines);

  // Riflessione complessiva: temi da tutta la storia
  const k4 = await buildKnowledgeContext(store, 'Voglio che tu mi dia la tua opinione su di me', 'personal_reflection', {now});
  check('riflessione: copre più temi', k4.meta.topics.length >= 4, k4.meta);

  // Intenti
  const ad = 'Adesso voglio che mi fai un quadro generale della mia persona, voglio che tu mi dia la tua opinione su di me.';
  check('«adesso…quadro della mia persona» NON urgente', analyzeLocal(ad, {}, {}).intent === 'personal_reflection', analyzeLocal(ad, {}, {}).intent);
  check('«Adesso descrivimi come persona» riflessione', classifyIntent('Adesso descrivimi come persona') === 'personal_reflection');
  check('«oggi è successo di nuovo» ricorrenza', classifyIntent('oggi è successo di nuovo') === 'recurrence');
  check('«no, non è più così» correzione', classifyIntent('No, non è più così') === 'fact_correction');
  check('urgenza reale', classifyIntent('aiutami, non respiro') === 'urgent');
  check('«solo una cosa» non è confidenza', analyzeLocal('volevo dirti solo una cosa sul pranzo', {}, {}).intent !== 'confession');
  check('«passiamo oltre» cambio tema', isTopicChange('Va bene, passiamo oltre'));
  check('«non farmi sempre le stesse domande» istruzione', isBehaviorInstruction('Non farmi sempre le stesse domande'));

  // Preferenze di conversazione persistenti
  await observeConversationInstructions(store, 'Per favore non chiamarmi continuamente per nome', []);
  await observeConversationInstructions(store, 'Non farmi sempre le stesse domande, fammi domande su argomenti diversi', []);
  const p = await readConversationPrefs(store);
  check('pref no_nome salvata', p.noName, p);
  check('pref domande varie salvata', p.variedQuestions, p);
  const line = conversationStateLine(p, [{role: 'assistant', text: 'Come sta tua figlia oggi?'}, {role: 'user', text: 'mia figlia sta bene'}]);
  check('stato: niente nome, cambia tema, non smettere di chiedere', /NON usare il nome/.test(line) && /non smettere di fare domande/.test(line) && /figli/.test(line) && /Come sta tua figlia/.test(line), line);
  const other = new MemoryStore(db(), 'x@y.it');
  await other.init();
  const p2 = await readConversationPrefs(other);
  check('altro account: nessuna preferenza', !p2.noName);

  // Backup cifrato v2: ricordi + conversazioni → nuovo telefono
  {
    const {createBackup} = await import('../../../lib/localMemory/memoryBackup');
    const {portableCrypto} = await import('../../../lib/localMemoryPortable');
    const nodeCrypto = await import('node:crypto');
    const key = nodeCrypto.randomBytes(32).toString('base64');
    const pc = portableCrypto(key, async n => new Uint8Array(nodeCrypto.randomBytes(n)));
    const archive = await createBackup('f@x.it', await store.list(), pc, await store.allTurns());
    check('backup cifrato (niente testo in chiaro)', !archive.includes('Ducati'));
    const fresh = new MemoryStore(db(), 'f@x.it');
    await fresh.init();
    await fresh.restoreFreshBackup(archive, pc);
    check('ripristino: conversazioni', (await fresh.countTurns()) === (await store.countTurns()));
    check('ripristino: ricordi', (await fresh.list()).some(f => f.value === 'consulente indipendente'));
    while ((await fresh.indexPending(500)) > 0) { /* reindicizza */ }
    const kr = await buildKnowledgeContext(fresh, 'ti ricordi delle mie moto?', 'memory_recall', {now});
    check('ripristino: moto ritrovata', /Ducati/.test(kr.lines.join(' ')), kr.lines);
    let blocked = false;
    try { await fresh.restoreFreshBackup(archive, pc); } catch { blocked = true; }
    check('ripristino su memoria esistente bloccato', blocked);
  }

  // RC17.1 — conversazioni precedenti all'aggiornamento: indicizzate
  {
    const d = new DatabaseSync(':memory:');
    const raw: MemoryDatabase = {
      execAsync: async s => { d.exec(s); },
      getAllAsync: async <T>(s: string, ...a: (string | number)[]) => d.prepare(s).all(...a) as T[],
      runAsync: async (s, ...a) => d.prepare(s).run(...a),
      withExclusiveTransactionAsync: async task => { d.exec('BEGIN IMMEDIATE'); try { await task(raw); d.exec('COMMIT'); } catch (e) { d.exec('ROLLBACK'); throw e; } },
    };
    // schema RC16 (senza tabelle RC17) con dati già presenti
    d.exec("CREATE TABLE local_facts (account TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, revision INTEGER NOT NULL, deleted INTEGER NOT NULL, PRIMARY KEY(account,key))");
    d.exec("CREATE TABLE local_turns (id INTEGER PRIMARY KEY AUTOINCREMENT, account TEXT NOT NULL, ts INTEGER NOT NULL, role TEXT NOT NULL, mode TEXT NOT NULL, text TEXT NOT NULL)");
    d.prepare("INSERT INTO local_facts VALUES('o@x.it','family.figlia','Ha una figlia di 4 anni',1,0)").run();
    d.prepare("INSERT INTO local_turns(account,ts,role,mode,text) VALUES('o@x.it',?, 'user','ptt','Domenica vado in moto in montagna con gli amici')").run(now - 200 * DAY);
    d.prepare("INSERT INTO local_turns(account,ts,role,mode,text) VALUES('o@x.it',?, 'user','ptt:incerto','la moto rossa del vicino è mia')").run(now - 100 * DAY);
    const old = new MemoryStore(raw, 'o@x.it');
    await old.init();
    check('aggiornamento: ricordi e conversazioni preservati', (await old.list()).length === 1 && (await old.countTurns()) === 2);
    while ((await old.indexPending(1000)) > 0) { /* backfill */ }
    const ko = await buildKnowledgeContext(old, 'ti ricordi delle mie motociclette?', 'memory_recall', {now});
    check('aggiornamento: conversazione pre-RC17 ritrovata', /montagna/.test(ko.lines.join(' ')), ko.lines);
    check('frase a bassa confidenza non indicizzata', !/vicino/.test(ko.lines.join(' ')), ko.lines);
  }

  // Cancellazione totale
  await store.eraseAccount();
  const p3 = await store.factHistory().catch(() => []);
  check('cancellazione: storia ricordi vuota', p3.length === 0);
  console.log(`[OLLENYA_RC17_KNOWLEDGE] pass=${pass} fail=${fail}`);
  process.exit(fail ? 1 : 0);
})();
