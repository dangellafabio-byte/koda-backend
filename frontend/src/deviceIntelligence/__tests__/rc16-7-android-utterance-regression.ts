/** RC16.7 — AndroidUtterance: speechstart senza parole nuove non blocca più l'invio. */
import {AndroidUtterance} from '../../../lib/androidUtterance';

let pass = 0, fail = 0;
const check = (n: string, ok: boolean) => { if (ok) pass++; else { fail++; console.error('FAIL', n); } };
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));

(async () => {
  // 1. final + speechstart (rumore) → invio dopo il silenzio
  let sent: string | null = null;
  let u = new AndroidUtterance(t => { sent = t; }, 100, {autoEndpoint: true});
  u.result('Prova numero uno.', true);
  await wait(50);
  u.speechStarted();
  await wait(160);
  check('speechstart non blocca invio', sent === 'Prova numero uno.');
  u.cancel();

  // 1b. speechstart ripetuti per rumore (ogni 60ms) non rimandano l'invio
  sent = null;
  u = new AndroidUtterance(t => { sent = t; }, 150, {autoEndpoint: true});
  u.result('Prova numero 5.', true);
  const noise = setInterval(() => u.speechStarted(), 60);
  await wait(260);
  clearInterval(noise);
  check('rumore continuo non blocca', sent === 'Prova numero 5.');
  u.cancel();

  // 2. speechstart + nuove parole → una sola frase completa
  sent = null;
  u = new AndroidUtterance(t => { sent = t; }, 100, {autoEndpoint: true});
  u.result('Mi senti', true);
  u.speechStarted();
  await wait(40);
  u.result('bene?', false);
  await wait(40);
  check('non invia a metà', sent === null);
  u.result('bene?', true);
  await wait(150);
  check('frase unita', sent === 'Mi senti bene?');
  u.cancel();

  // 3. fine servizio subito dopo un FINALE in HF → invia
  sent = null;
  u = new AndroidUtterance(t => { sent = t; }, 3000, {autoEndpoint: true});
  u.result('Prova numero due.', true);
  check('end dopo final → inviata', u.serviceEnded() === true && sent === 'Prova numero due.');

  // 4. fine servizio su parziale → non inventa la frase
  sent = null;
  u = new AndroidUtterance(t => { sent = t; }, 3000, {autoEndpoint: true});
  u.result('Prova num', false);
  check('end su parziale → niente', u.serviceEnded() === false && sent === null);

  // 5. PTT (autoEndpoint=false): speechstart non arma timer, end non invia
  sent = null;
  u = new AndroidUtterance(t => { sent = t; }, 3000, {autoEndpoint: false});
  u.result('Ciao', true);
  u.speechStarted();
  await wait(100);
  check('PTT: nessun invio automatico', sent === null);
  check('PTT: end non invia', u.serviceEnded() === false && sent === null);

  console.log(`[OLLENYA_RC16_7_ANDROID_UTTERANCE] pass=${pass} fail=${fail}`);
  process.exit(fail ? 1 : 0);
})();
