/** RC18.1 — protezione da crash nativo del modello semantico (marcatore su disco). */
import {checkNativeGuard, __setGuardStorage, SEMANTIC_VARIANT} from '../semantic/semanticModel';

let disk: string | null = null;
__setGuardStorage({get: async () => disk, put: async v => { disk = v; }});
let pass = 0, fail = 0;
const ok = (c: boolean, m: string) => { if (c) pass++; else { fail++; console.log('FAIL', m); } };

(async () => {
  ok(await checkNativeGuard(), 'primo avvio: percorso consentito');
  // crash durante caricamento/prova (marcatore rimasto) → disattivato subito
  disk = JSON.stringify({variant: SEMANTIC_VARIANT, pending: 'load'});
  ok(!(await checkNativeGuard()), 'crash in load → disattivato');
  ok(JSON.parse(disk!).disabled === true, 'disattivazione persistita');
  ok(!(await checkNativeGuard()), 'avvii successivi: resta disattivato (percorso nativo mai riavviato)');
  // crash in inferenza: un episodio tollerato, il secondo disattiva
  disk = JSON.stringify({variant: SEMANTIC_VARIANT, pending: 'infer'});
  ok(await checkNativeGuard(), 'primo crash in inferenza → un nuovo tentativo');
  disk = JSON.stringify({...JSON.parse(disk!), pending: 'infer'});
  ok(!(await checkNativeGuard()), 'secondo crash in inferenza → disattivato');
  // variante diversa (es. vecchio marcatore Core ML) non blocca XNNPACK
  disk = JSON.stringify({variant: 'paraphrase/coreml_int8', disabled: true});
  ok(await checkNativeGuard(), 'blocco di altra variante non eredita');
  // marcatore pulito → nessun blocco
  disk = JSON.stringify({variant: SEMANTIC_VARIANT, pending: null});
  ok(await checkNativeGuard(), 'nessun crash → consentito');
  console.log(`[OLLENYA_RC18_1_GUARD] pass=${pass} fail=${fail}`);
  process.exit(fail ? 1 : 0);
})();
