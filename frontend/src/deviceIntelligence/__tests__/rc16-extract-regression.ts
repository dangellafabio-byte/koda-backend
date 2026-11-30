/** RC16.2 — estrattore italiano locale su frasi reali dei log. */
import {localItalianEngine} from '../../../lib/localMemory/memoryLocalItalian';
import {validateProposals} from '../../../lib/localMemory/memoryEngine';

let pass = 0, fail = 0;
const check = (n: string, ok: boolean, info: unknown = '') => { if (ok) pass++; else { fail++; console.error('FAIL', n, JSON.stringify(info)); } };
const run = async (t: string) => validateProposals(await localItalianEngine.propose({utterance: t, context: []}), t);

(async () => {
  const fam = await run("Ora volevo parlarti un attimo della mia famiglia. Io ho una bambina piccola. Ho una compagna con la quale ho avuto questa bambina e non è nel mio nucleo familiare, ma è come se lo fosse perché abita da un'altra parte la figlia della mia compagna che per me è come se fosse un'altra figlia, perché ormai è come se lo fosse.");
  check('bambina', fam.some(p => p.key === 'family.bambina' && /bambina piccola/.test(p.value)), fam);
  check('compagna', fam.some(p => p.key === 'family.compagna'), fam);
  check('<=8 e validi', fam.length > 0 && fam.length <= 8, fam);
  check('prova numero ignorata', (await run('Ciao, prova numero 22')).length === 0);
  check('ipotesi ignorata', (await run('Forse abito a Milano')).length === 0);
  check('negazione', (await run('Non ho una sorella')).length === 0);
  check('città', (await run('Abito a Torino')).some(p => p.key === 'home.city' && p.value === 'Torino'));
  check('città nel discorso', (await run('Da due anni vivo a Carobbio degli Angeli con la mia famiglia.')).some(p => p.key === 'home.city' && p.value === 'Carobbio degli Angeli'));
  const nm = await run('Mia figlia si chiama Sofia. Mia figlia ha 4 anni.');
  check('nome figlia', nm.some(p => p.key === 'family.figlia.name' && /Sofia/.test(p.value)), nm);
  check('età figlia', nm.some(p => p.key === 'family.figlia.age' && /4 anni/.test(p.value)), nm);
  check('lavoro', (await run('Lavoro come elettricista.')).some(p => p.key === 'work.role' && p.value === 'elettricista'));
  check('gusti', (await run('Mi piace molto la montagna.')).some(p => p.key === 'likes.montagna'));
  check('niente gusto senza articolo', (await run('Io adoro questa ragazza la adoro proprio')).every(p => !p.key.startsWith('likes.')));
  check('cane con nome', (await run('Ho un cane che si chiama Leo.')).some(p => p.key === 'pet.cane' && /Leo/.test(p.value)));
  check('ricordati', (await run('Ricordati che giovedì ho la visita dal dentista.')).some(p => p.key.startsWith('note.')));
  console.log(`[OLLENYA_RC16_2_EXTRACT] pass=${pass} fail=${fail}`);
  process.exit(fail ? 1 : 0);
})();
