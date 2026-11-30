/**
 * OLLENYA RC15 — memoria locale: cronologia, continuità, ricordi espliciti,
 * modalità scritta text_only, contatore memory_writes reale.
 * SQLite reale (node:sqlite) al posto di SQLCipher: verifica la logica,
 * NON la cifratura (quella va verificata sul telefono).
 * Run: npx tsx src/deviceIntelligence/__tests__/rc15-memory-regression.ts
 */
import {DatabaseSync} from 'node:sqlite';
import {MemoryStore, type MemoryDatabase} from '../../../lib/localMemory/memoryStore';
import {loadContinuity} from '../conversationHistory';
import {stageProfile} from '../../../lib/localMemory/memoryProfile';
import {localItalianEngine} from '../../../lib/localMemory/memoryLocalItalian';
import {deviceCounters} from '../counters';

let pass = 0, fail = 0;
const check = (name: string, ok: boolean, info = '') => { if (ok) pass++; else { fail++; console.error(`FAIL ${name} ${info}`); } };

function db(): MemoryDatabase {
  const d = new DatabaseSync(':memory:');
  const self: MemoryDatabase = {
    execAsync: async s => { d.exec(s); },
    getAllAsync: async <T>(s: string, ...a: (string | number)[]) => d.prepare(s).all(...a) as T[],
    runAsync: async (s, ...a) => d.prepare(s).run(...a),
    withExclusiveTransactionAsync: async task => {
      d.exec('BEGIN IMMEDIATE');
      try { await task(self); d.exec('COMMIT'); } catch (e) { d.exec('ROLLBACK'); throw e; }
    },
  };
  return self;
}

(async () => {
  const store = new MemoryStore(db(), 'fabio@example.it');
  await store.init();
  await store.init(); // idempotente (riavvio app)

  const DAY = 86_400_000, now = Date.now();
  // 1. Cronologia separata dai fatti
  const b1 = await store.appendTurns([
    {ts: now - 60 * DAY, role: 'user', mode: 'ptt', text: 'Mia sorella Giulia si sposa a giugno, sono agitata per il discorso'},
    {ts: now - 60 * DAY + 1, role: 'assistant', mode: 'ptt', text: 'Forse sei preoccupata di non trovare le parole.'},
    {ts: now - 30 * DAY, role: 'user', mode: 'text', text: 'Oggi ho cucinato la lasagna'},
  ]);
  check('appendTurns bytes>0', b1 > 0);
  check('facts restano vuoti', (await store.list()).length === 0);
  for (let i = 0; i < 6; i++) await store.appendTurns([{ts: now - 1000 + i, role: i % 2 ? 'assistant' : 'user', mode: 'hands-free', text: `turno recente ${i}`}]);
  const recent = await store.recentTurns(6);
  check('recentTurns 6 in ordine', recent.length === 6 && recent[0].text === 'turno recente 0' && recent[5].text === 'turno recente 5');

  // 2. Continuità: frase pertinente di 2 mesi fa, solo frasi dell'utente
  const c = await loadContinuity(store, 'Come posso preparare il discorso per il matrimonio di Giulia?', now);
  const pastLine = c.lines.find(l => l.startsWith("Detto dall'utente"));
  check('recupero lungo periodo', !!pastLine && pastLine.includes('Giulia'), JSON.stringify(c.lines));
  check('mai risposte del modello come ricordo', !c.lines.some(l => l.includes('Forse sei preoccupata')));
  check('filo recente presente', c.lines.some(l => l.startsWith('Conversazione recente:')));
  check('non pertinente escluso', !c.lines.some(l => l.includes('lasagna')));
  check('righe minime (<=3)', c.lines.length <= 3);

  // 3. Ricordi espliciti salvati senza conferma; incerti no
  const autoSave = async (text: string) => {
    const facts = await store.list();
    const ch = stageProfile(await localItalianEngine.propose({utterance: text, context: []}), text, facts, false);
    if (ch.length) await store.applyApprovedChanges(ch.map(x => ({...x, confirmed: true})));
    return ch.length;
  };
  check('esplicito salvato', await autoSave('Abito a Torino') === 1);
  check('incerto non salvato', await autoSave('Forse abito a Milano') === 0);
  check('correzione aggiorna', await autoSave('Ora vivo a Bologna') === 1);
  const city = (await store.list()).find(f => f.key === 'home.city');
  check('valore corretto', city?.value === 'Bologna' && city.revision === 2);

  // 4. Contatore reale
  const w0 = deviceCounters.snapshot();
  deviceCounters.recordWrites(2, 120);
  const w1 = deviceCounters.snapshot();
  check('memory_writes reale', w1.memory_writes === w0.memory_writes + 2 && w1.memory_bytes_written === w0.memory_bytes_written + 120 && w1.turns === w0.turns);

  // 5. Cancellazione account elimina anche la cronologia
  await store.eraseAccount();
  check('erase cronologia', (await store.recentTurns(10)).length === 0);
  let blocked = false;
  try { await store.appendTurns([{ts: now, role: 'user', mode: 'ptt', text: 'x'}]); } catch { blocked = true; }
  check('dopo erase niente scritture', blocked);

  // 6. runTurn modalità scritta (WebSocket simulato)
  try {
    const sent: any[] = [];
    class FakeWS {
      onopen: any; onmessage: any; onerror: any; onclose: any;
      constructor(public url: string) { setTimeout(() => this.onopen?.(), 0); }
      send(s: string) {
        sent.push(JSON.parse(s));
        setTimeout(() => {
          this.onmessage?.({data: JSON.stringify({type: 'ai_text_delta', text: 'Ciao '})});
          this.onmessage?.({data: JSON.stringify({type: 'ai_text_final', text: 'Ciao Fabio.', usage: {input_tokens: 10, output_tokens: 4}})});
          setTimeout(() => this.onclose?.({code: 1000}), 5);
        }, 0);
      }
      close() { setTimeout(() => this.onclose?.({code: 1000}), 0); }
    }
    (globalThis as any).WebSocket = FakeWS;
    // Moduli nativi stub: qui si verifica solo la logica JS di runTurn.
    const Module = require('module');
    const stub: any = new Proxy(function () {}, {get: (_t, k) => k === '__esModule' ? false : k === 'default' ? stub : k === 'OS' ? 'ios' : stub, apply: () => stub});
    const origLoad = Module._load;
    Module._load = function (req: string, ...rest: any[]) {
      if (req === 'react-native' || req.startsWith('expo') || req.startsWith('@react-native') || req.startsWith('@sentry')) return stub;
      return origLoad.call(this, req, ...rest);
    };
    const {runDeviceIntelligenceTurn} = require('../runTurn');
    const s2 = new MemoryStore(db(), 'b@example.it');
    await s2.init();
    await s2.appendTurns([{ts: now - 90 * DAY, role: 'user', mode: 'ptt', text: 'Il colloquio da Ferrari mi mette ansia'}]);
    let final = '';
    await runDeviceIntelligenceTurn({
      mode: 'ptt', account: 'b@example.it', memoryStore: s2, textOverride: 'Domani ho il colloquio da Ferrari',
      textOnly: true, historyMode: 'text', callbacks: {onTextFinal: t => { final = t; }},
    });
    await new Promise(r => setTimeout(r, 30));
    const p = sent[0];
    check('text_only inviato', p?.text_only === true && p?.mode === 'device_only');
    check('nessun audio nel packet', !('audio' in (p || {})));
    check('contesto lungo periodo nel packet', Array.isArray(p?.context) && p.context.some((l: string) => l.includes('Ferrari')), JSON.stringify(p?.context));
    check('risposta ricevuta', final === 'Ciao Fabio.');
    const h = await s2.recentTurns(5);
    check('turno salvato con modo text', h.length === 3 && h[1].mode === 'text' && h[2].role === 'assistant' && h[2].text === 'Ciao Fabio.', JSON.stringify(h));
  } catch (e) {
    fail++; console.error('FAIL runTurn import/esecuzione', e);
  }

  console.log(`[OLLENYA_RC15_MEMORY_REGRESSION] pass=${pass} fail=${fail}`);
  process.exit(fail ? 1 : 0);
})();
