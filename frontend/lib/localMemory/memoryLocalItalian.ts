import type { LocalSemanticEngine, Proposal } from './memoryEngine';

/**
 * Motore italiano locale (iOS + Android, nessun modello, nessuna rete).
 * RC16.2: oltre alle 3 dichiarazioni originarie riconosce famiglia,
 * relazioni, nome, età, lavoro, animali, gusti e "ricordati che…", anche
 * dentro un discorso lungo (frase per frase). Solo parole dell'UTENTE,
 * evidenza sempre presente nell'enunciato, frasi ipotetiche escluse.
 */
const WORD = String.raw`[\p{L}\p{M}]+(?:['’\-][\p{L}\p{M}]+)*`;
const LABEL = `${WORD}(?: ${WORD}){0,3}`;
const CAP = String.raw`[\p{Lu}][\p{L}\p{M}'’\-]+(?: (?:[\p{Lu}][\p{L}\p{M}'’\-]+|degli|dei|di|del|della|d['’]\p{L}+)){0,4}`;
const REL = '(figlia|figlio|figli|figlie|bambina|bambino|bambini|sorella|fratello|madre|mamma|padre|papà|papa|moglie|marito|compagna|compagno|fidanzata|fidanzato|ragazza|ragazzo|nonna|nonno|zia|zio|cugina|cugino|nipote|suocera|suocero|migliore amica|migliore amico)';
const NUM = '(un|una|uno|un[\'’]|due|tre|quattro|cinque)';

// Frasi ipotetiche / di prova: non diventano ricordi.
const uncertain = /\b(?:forse|potrei|potrebbe|sembra|penso che|credo che|ipotizziamo|immagina|se io|test|finto|finta|esempio|prova numero|non mi devi)\b/iu;
const STOP = /\s+(?:e non|ma|però|perché|mentre|quando|anche se|e poi)\b.*$/iu;

const slug = (s: string) => s.toLocaleLowerCase('it').normalize('NFD').replace(/\p{M}/gu, '')
  .replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'x';
const cap = (s: string) => s.charAt(0).toLocaleUpperCase('it') + s.slice(1);
const tidy = (s: string) => s.replace(STOP, '').replace(/[\s,;:]+$/u, '').trim();
const negated = (sentence: string, index: number) => /\bnon\s+(?:\S+\s+)?$/iu.test(sentence.slice(Math.max(0, index - 12), index));

function sentences(utterance: string): string[] {
  return utterance.split(/(?<=[.!?;])\s+|\r?\n+/u).map(s => s.trim()).filter(s => s.length >= 6 && s.length <= 400);
}

function extract(sentence: string): Proposal[] {
  const out: Proposal[] = [];
  if (/\?$/.test(sentence) || uncertain.test(sentence)) return out;
  const s = sentence.replace(/[.!;]$/u, '').replace(/^(?:ricorda(?:ti)? che|sappi che|comunque|guarda|allora|ecco|ora|io)\s*,?\s*/iu, '');
  const add = (key: string, value: string) => { if (value.trim()) out.push({key, value: value.trim(), evidence: sentence}); };
  let m: RegExpExecArray | null;

  // Dichiarazioni originarie (valori puliti: usati dal richiamo per intento).
  if ((m = new RegExp(`^(?:ora )?(?:abito|vivo) (?:a|ad|in) (${LABEL})$`, 'iu').exec(s)) && !/\b(?:che|con|quando|mentre|perché|ma|sono)\b/iu.test(m[1])) add('home.city', m[1]);
  else if ((m = new RegExp(`\\b(?:abito|vivo) (?:a|ad) (${CAP})`, 'u').exec(s)) && !negated(s, m.index)) add('home.city', m[1]);
  if ((m = new RegExp(`^il mio (?:gatto|cane) si chiama (${LABEL})$|^la mia (?:gatta|cagnolina) si chiama (${LABEL})$`, 'iu').exec(s))) add('pet.name', m[1] ?? m[2]);
  if ((m = new RegExp(`^suono (?:la|il|l['’]) ?(${LABEL})$`, 'iu').exec(s))) add('hobby.music', m[1]);

  if ((m = new RegExp(`^mi chiamo (${CAP})$`, 'u').exec(s))) add('identity.name', m[1]);
  if ((m = /^ho (\d{1,3}) anni\b/iu.exec(s))) add('identity.age', `${m[1]} anni`);
  if ((m = new RegExp(`\\blavoro come (${LABEL})`, 'iu').exec(s)) && !negated(s, m.index)) add('work.role', tidy(m[1]));
  if ((m = new RegExp(`\\blavoro (?:a|ad|in|da|presso) (${CAP})`, 'u').exec(s)) && !negated(s, m.index)) add('work.place', m[1]);

  // Famiglia e relazioni.
  const has = new RegExp(`\\bho ${NUM} ?${REL}\\b([^.;]*)`, 'iu');
  if ((m = has.exec(s)) && !negated(s, m.index)) {
    const rel = m[2].toLocaleLowerCase('it');
    add(`family.${slug(rel)}`, `Ha ${m[1].toLocaleLowerCase('it')}${m[1].endsWith("'") || m[1].endsWith('’') ? '' : ' '}${rel}${tidy(m[3]) ? ' ' + tidy(m[3]) : ''}`);
  }
  const named = new RegExp(`\\b(?:il |la |i |le )?(?:mio|mia|miei|mie) ${REL} si chiam(?:a|ano) (${CAP}(?: e ${CAP})?)`, 'iu');
  if ((m = named.exec(s))) add(`family.${slug(m[1])}.name`, `${cap(m[1].toLocaleLowerCase('it'))}: si chiama ${m[2]}`);
  const aged = new RegExp(`\\b(?:il |la )?(?:mio|mia) ${REL} ha (\\d{1,3}) anni`, 'iu');
  if ((m = aged.exec(s))) add(`family.${slug(m[1])}.age`, `${cap(m[1].toLocaleLowerCase('it'))}: ${m[2]} anni`);

  // Animali con nome.
  if ((m = new RegExp(`\\bho ${NUM} ?(cane|gatto|gatta|cagnolina|coniglio|cavallo)\\b(?:[^.;]*?\\bsi chiama (${CAP}))?`, 'iu').exec(s)) && !negated(s, m.index)) {
    add(`pet.${slug(m[2])}`, m[3] ? `Ha ${m[1]} ${m[2]} che si chiama ${m[3]}` : `Ha ${m[1]} ${m[2]}`);
  }

  // Gusti espliciti (con articolo: evita "adoro questa ragazza").
  if ((m = new RegExp(`\\b(non )?(?:mi piace(?: molto| tanto)?|mi piacciono|adoro|amo) (il|lo|la|l['’]|i|gli|le) ?(${LABEL})`, 'iu').exec(s))) {
    const thing = tidy(`${m[2]}${/['’]$/.test(m[2]) ? '' : ' '}${m[3]}`);
    if (thing) add(`${m[1] ? 'dislikes' : 'likes'}.${slug(m[3])}`, `${m[1] ? 'Non gli piace' : 'Gli piace'} ${thing}`);
  }

  // Frase sulla famiglia senza schema preciso: le parole dell'utente,
  // testuali, così Ollenya le ritrova senza interpretarle.
  const fam = new RegExp(`\\b(?:mio|mia|miei|mie) ${REL}\\b`, 'iu').exec(s);
  const nWords = s.split(/\s+/).length;
  if (fam && nWords >= 5 && (!out.some(p => p.key.startsWith('family.')) || nWords >= 12)) {
    const words = s.toLocaleLowerCase('it').normalize('NFD').replace(/\p{M}/gu, '').split(/[^a-z]+/).filter(w => w.length > 3).slice(0, 4).join('_');
    add(`family.${slug(fam[1])}.note.${slug(words)}`, `L'utente ha detto: «${s}»`);
  }

  // Richiesta esplicita di ricordare.
  if (out.length === 0 && (m = /^(?:ricorda(?:ti)?|ricordati) (?:che |di )(.{6,200})$/iu.exec(sentence.replace(/[.!]$/u, '')))) add(`note.${slug(m[1])}`, m[1]);
  return out;
}

export const localItalianEngine: LocalSemanticEngine = {
  onDevice: true,
  async propose({utterance}) {
    const text = utterance.trim();
    if (!text) return [];
    const seen = new Set<string>();
    const result: Proposal[] = [];
    for (const sentence of sentences(text)) {
      for (const p of extract(sentence)) {
        if (seen.has(p.key) || result.length >= 8) continue;
        seen.add(p.key);
        result.push(p);
      }
    }
    return result;
  },
};
