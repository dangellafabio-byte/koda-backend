/**
 * Argomenti e sinonimi italiani — Ollenya RC17 (sul telefono, nessun modello)
 * ===========================================================================
 * Collega parole diverse con lo stesso significato (moto/motociclette/motori,
 * capo/responsabile/superiore, compagna/partner…). Serve a:
 *  - indicizzare ogni frase dell'utente per argomento (tabella SQLCipher);
 *  - capire quali argomenti chiede una domanda (anche più di uno insieme);
 *  - scegliere ricordi diversificati, un po' per ciascun argomento.
 * Gli stem sono confrontati sull'inizio delle parole normalizzate (senza
 * accenti). Interfaccia pronta per un futuro motore semantico sul telefono:
 * `detectTopics` resta il punto unico da potenziare.
 */

export const TOPICS: Record<string, {label: string; stems: string[]}> = {
  figli: {label: 'figli', stems: ['figli', 'bambin', 'bimb', 'neonat', 'scuola materna', 'asilo']},
  partner: {label: 'relazione di coppia', stems: ['compagn', 'partner', 'moglie', 'marito', 'fidanzat', 'ragazza', 'ragazzo', 'relazion', 'coppia', 'convivenz']},
  famiglia: {label: 'famiglia', stems: ['famigli', 'madre', 'mamma', 'padre', 'papa', 'genitor', 'sorell', 'fratell', 'nonn', 'zia', 'zio', 'cugin', 'nipot', 'suocer', 'parenti']},
  lavoro: {label: 'lavoro', stems: ['lavor', 'ufficio', 'azienda', 'impiego', 'professio', 'mestiere', 'carriera', 'progetto', 'cliente', 'turno', 'stipendio', 'contratto', 'licenzia', 'assunt', 'colloquio', 'riunion']},
  capo: {label: 'responsabile e colleghi', stems: ['capo', 'responsabil', 'superior', 'direttor', 'manager', 'titolar', 'dirigent', 'collegh', 'datore']},
  moto: {label: 'moto e motori', stems: ['moto', 'motocicl', 'motor', 'centaur', 'casco', 'pista', 'ducati', 'harley', 'yamaha', 'kawasaki', 'honda', 'cilindrat']},
  passioni: {label: 'passioni e tempo libero', stems: ['passion', 'hobby', 'tempo libero', 'appassion', 'mi piace', 'adoro', 'suono', 'chitarr', 'pittur', 'leggere', 'libri', 'cucina']},
  sport: {label: 'sport', stems: ['sport', 'palestr', 'corsa', 'correre', 'calcio', 'nuoto', 'bici', 'bicicl', 'allenament', 'tennis', 'montagn', 'escursion']},
  salute: {label: 'salute', stems: ['salute', 'malat', 'medic', 'ospedal', 'dolor', 'stanchezz', 'dormire', 'sonno', 'insonni', 'terapi', 'visita']},
  emozioni: {label: 'stato emotivo', stems: ['triste', 'ansia', 'ansios', 'paura', 'rabbia', 'arrabbiat', 'felice', 'contento', 'stress', 'preoccup', 'depress', 'solitudin', 'sereno', 'tension', 'nervos']},
  amici: {label: 'amicizie', stems: ['amic', 'amicizi', 'compagnia']},
  casa: {label: 'casa', stems: ['casa', 'trasloc', 'affitto', 'mutuo', 'appartament', 'quartiere', 'citta', 'abito', 'vivo a']},
  animali: {label: 'animali', stems: ['cane', 'gatt', 'cagnolin', 'animal', 'cucciol', 'coniglio', 'cavall']},
  soldi: {label: 'situazione economica', stems: ['soldi', 'denaro', 'debit', 'spese', 'risparm', 'economic', 'bollett', 'pagare']},
  tempo: {label: 'tempo e impegni', stems: ['tempo', 'impegn', 'orari', 'stanco', 'non ho tempo', 'giornat', 'routine']},
  viaggi: {label: 'viaggi', stems: ['viagg', 'vacanz', 'ferie', 'partir', 'volo', 'voli', 'aereo']},
  studio: {label: 'studio', stems: ['studi', 'univers', 'esame', 'esami', 'laurea', 'corso di', 'lezion']},
};

export function norm(s: string): string {
  return (s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

const WORD_CACHE = new Map<string, RegExp>();
function stemRe(stem: string): RegExp {
  let re = WORD_CACHE.get(stem);
  if (!re) {
    // inizio parola; per stem molto corti (≤4) richiede quasi parola intera
    const body = stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    re = stem.length <= 4 && !stem.includes(' ') ? new RegExp(`(^| )${body}[a-z]{0,3}( |$)`) : new RegExp(`(^| )${body}`);
    WORD_CACHE.set(stem, re);
  }
  return re;
}

/** Argomenti presenti in un testo (ordinati per comparsa). */
export function detectTopics(text: string): string[] {
  const n = ` ${norm(text)} `;
  const found: {t: string; pos: number}[] = [];
  for (const [t, def] of Object.entries(TOPICS)) {
    let best = -1;
    for (const s of def.stems) {
      const m = stemRe(s).exec(n);
      if (m && (best < 0 || m.index < best)) best = m.index;
    }
    if (best >= 0) found.push({t, pos: best});
  }
  return found.sort((a, b) => a.pos - b.pos).map(x => x.t);
}

export const topicLabel = (t: string) => TOPICS[t]?.label || t;

/** Argomenti "vicini": una domanda su un tema recupera anche i correlati. */
export const RELATED: Record<string, string[]> = {
  famiglia: ['figli', 'partner'],
  figli: ['famiglia'],
  partner: ['famiglia'],
  lavoro: ['capo'],
  capo: ['lavoro'],
  passioni: ['moto', 'sport'],
  moto: ['passioni'],
};
