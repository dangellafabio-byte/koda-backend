/**
 * Local Intelligence — Ollenya 18.3
 * ==================================
 * Potenzia la funzione `analyze()` del kit, troppo lessicale, con un
 * classificatore CONTESTUALE che tiene conto di:
 *   - significato lessicale della frase (keywords tematiche IT)
 *   - contesto conversazionale (ultimi turni)
 *   - ricordi pertinenti (passati da memoryRetrieval.recall)
 *   - preferenze utente (tono, formalità, lunghezza preferita)
 *   - caratteristiche acustiche (pitch, wpm, pauseMs, relativeVolume)
 *   - intento comunicativo
 *
 * Output:
 *   {intent, style, probabilities, hints}
 * Dove `probabilities` espone le confidenze delle categorie emotive/intento
 * (mai certezze). `hints` sono annotazioni per il modello remoto.
 */
import type {Voice} from './core';

export interface ConversationTurn {
  role: 'user' | 'assistant';
  text: string;
  ts?: number;
}

export interface UserPreferences {
  /** "familiare" | "formale" | "neutro" */
  tono?: string;
  /** "breve" | "medio" | "esteso" */
  lunghezzaPreferita?: string;
  /** l'utente ha chiesto risposte tecniche? emotive? equilibrate? */
  stile?: string;
}

export interface AnalyzeContext {
  recentTurns?: ConversationTurn[];
  relevantMemories?: string[];
  userPreferences?: UserPreferences;
  /** RC17: segnali già calcolati sul telefono (istruzioni, cambio tema…). */
  flags?: {behavior?: boolean; topicChange?: boolean; lead?: boolean; topicCount?: number};
}

export interface IntentAnalysis {
  intent: string; // conversation|question|request|confession|urgent|celebration|reassurance_seek
  style: string;  // istruzioni al modello
  probabilities: Record<string, number>; // 0..1
  hints: string[]; // istruzioni brevi aggiuntive (es. "pausa riflessiva osservata")
}

const QUESTION_RE = /\?|^(perché|perche|come|cosa|quando|dove|chi|quale|quali|quanto|quanti|puoi|sai|mi aiuti|mi dici)/i;
const REQUEST_RE = /^(posso|puoi|vuoi|dammi|mi dai|fammi|aiutami|ricordami|dimmi|spiegami|mostrami)/i;
// RC17: "solo" da solo non è una confidenza ("solo una cosa"); serve contesto.
const CONFESSION_RE = /(mi sento|sono triste|ho paura|ansia|piango|non ce la faccio|solitudine|mi sento sol[oa]|sono sol[oa]|vuoto dentro|rabbia|dolore|disperat|insopportabile|stanco di tutto)/i;
// RC17: urgenza EFFETTIVA. "adesso", "ora", "subito" da soli non lo sono.
const URGENT_RE = /(emergenza|è urgente|urgente|aiutami subito|aiuto!|aiutami,? sto male|chiama(te)? (un'?ambulanza|il 118|il 112|aiuto)|non respiro|sto malissimo|voglio morire|vorrei morire|farla finita|suicid|uccidermi|ammazzarmi|mi voglio ammazzare|togliermi la vita|farmi del male|mi voglio fare del male|tagliarmi|non voglio più vivere|voglia di vivere|non ce la faccio più a vivere|sparire per sempre)/i;
const CELEBRATION_RE = /(evviva|finalmente|celebr|festegg|wow|bellissim|magnific|orgoglios|che bello)/i;
const REASSURANCE_RE = /(è vero che|è normale|dimmi che|mi confermi|ho fatto bene|dici che|pensi che)/i;
const REFLECTION_RE = /(secondo te come sono|come sono fatt|cosa pensi di me|che (ne )?pensi di me|opinione su di me|tua opinione|descrivimi|che persona sono|come mi vedi|quadro (generale )?(della mia persona|di me|su di me)|chi sono (io )?per te|riflessione su di me|parlami di me|come mi descriveresti|che idea ti sei fatt)/i;
const SUMMARY_RE = /(riassumi|riassunto|quadro generale|cosa sai di me|tutto (quello )?(che|ciò che) sai|cosa ti ricordi di me|cosa sai della mia vita)/i;
const TEMPORAL_RE = /(com'?è cambiat|come è cambiat|come sono cambiat|negli ultimi (mesi|tempi|giorni|anni)|in passato|cambiamenti|evoluzione|prima e (adesso|ora|oggi)|come affrontavo|cosa è successo (negli|in questi)|com'?era (prima|all'inizio))/i;
const RECURRENCE_RE = /(di nuovo|ancora una volta|è successo ancora|successo un'altra volta|come l'altra volta|come sempre|la solita)/i;
const CORRECTION_RE = /(non è più così|non è più vero|non è vero|ti sbagli|hai capito male|ho cambiato|non lavoro più|ci siamo lasciat|adesso invece|ora invece|mi correggo|in realtà no|non si chiama|non ho più)/i;
const RECALL_RE = /(ti ricordi|ricordi (che|quando|di|cosa)|te l'avevo detto|ti avevo (detto|raccontato|parlato)|ti ho (già )?(detto|raccontato|parlato))/i;
const ADVICE_RE = /(consiglio|consigli|cosa dovrei|cosa faresti|come posso|che faccio|cosa mi suggerisci)/i;
const LISTEN_RE = /(ho bisogno di sfogarmi|ascoltami|voglio solo parlare|lasciami parlare|non voglio consigli|ho bisogno di parlare)/i;

/** Classificazione contestuale dell'intento (priorità esplicite, non parole singole). */
export function classifyIntent(t: string, flags: {behavior?: boolean; topicChange?: boolean; lead?: boolean; topicCount?: number} = {}): string {
  if (URGENT_RE.test(t)) return 'urgent';
  if (flags.behavior) return 'behavior_correction';
  if (flags.topicChange) return 'topic_change';
  if (CORRECTION_RE.test(t)) return 'fact_correction';
  if (REFLECTION_RE.test(t)) return 'personal_reflection';
  if (TEMPORAL_RE.test(t)) return 'temporal_evolution';
  if (SUMMARY_RE.test(t)) return 'overall_summary';
  if (flags.lead) return 'getting_to_know';
  if (RECALL_RE.test(t)) return (flags.topicCount || 0) >= 2 ? 'multi_topic_recall' : 'memory_recall';
  if (RECURRENCE_RE.test(t)) return 'recurrence';
  if (LISTEN_RE.test(t)) return 'listening';
  if (ADVICE_RE.test(t)) return 'advice';
  return '';
}

const INTENT_STYLE: Record<string, string> = {
  urgent: 'possibile difficoltà reale: rispondi con calma, concreto e presente',
  behavior_correction: "l'utente ha dato un'istruzione su come vuole che tu conversi: conferma in poche parole e applicala da subito",
  topic_change: "l'utente vuole cambiare argomento: non riprendere il tema precedente, proponi qualcosa di diverso",
  fact_correction: "l'utente corregge o aggiorna un'informazione: prendine atto con naturalezza, il nuovo stato sostituisce il precedente (che resta passato)",
  personal_reflection: "richiesta di riflessione personale: usa i fatti di TUTTI i temi nel contesto, collegali, offri una tua lettura motivata e cauta; distingui ciò che l'utente ti ha detto da ciò che ipotizzi; niente diagnosi; puoi rispondere in 5-7 frasi",
  overall_summary: "richiesta di quadro complessivo: copri tutti i temi presenti nel contesto, in modo ordinato e naturale; puoi rispondere in 5-7 frasi",
  temporal_evolution: "richiesta sull'evoluzione nel tempo: usa le date del contesto, racconta com'era e com'è ora; puoi rispondere in 4-6 frasi",
  multi_topic_recall: "l'utente chiede più argomenti insieme: rispondi su CIASCUN tema presente nel contesto; se un tema non c'è, di' che ora non lo ritrovi (non che non te l'ha mai detto)",
  memory_recall: "l'utente chiede se ricordi: usa il contesto; se non trovi il tema, di' che ora non lo ritrovi, senza negare che te l'abbia detto",
  recurrence: 'la situazione potrebbe essersi già presentata: se nel contesto c\'è un episodio simile, collegalo con delicatezza',
  getting_to_know: "conduci tu: fai UNA domanda per conoscerlo, ogni volta su un tema diverso",
  listening: "l'utente vuole essere ascoltato: accogli, niente consigli non richiesti",
  advice: "l'utente chiede un consiglio: offri una o due idee concrete, tenendo conto del suo contesto",
};

function wordTokens(s: string): string[] {
  return (s.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []);
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

/**
 * Classificatore probabilistico. Nessuna emozione è una certezza.
 */
export function analyzeLocal(
  text: string,
  voice: Voice | undefined,
  context?: AnalyzeContext,
): IntentAnalysis {
  const t = (text || '').trim();
  const prob: Record<string, number> = {
    question: 0, request: 0, conversation: 0, confession: 0,
    urgent: 0, celebration: 0, reassurance_seek: 0,
  };

  // 1. Pattern lessicali
  if (QUESTION_RE.test(t)) prob.question += 0.55;
  if (REQUEST_RE.test(t)) prob.request += 0.55;
  if (CONFESSION_RE.test(t)) prob.confession += 0.60;
  if (URGENT_RE.test(t)) prob.urgent += 0.60;
  if (CELEBRATION_RE.test(t)) prob.celebration += 0.55;
  if (REASSURANCE_RE.test(t)) prob.reassurance_seek += 0.45;

  // 2. Acustica (pitch alto + wpm alto → animazione; pauseMs alto → esitazione)
  const hints: string[] = [];
  if (voice) {
    const {pitchHz, wordsPerMinute, pauseMs, relativeVolume} = voice;
    if (typeof pauseMs === 'number' && pauseMs > 400) {
      prob.confession += 0.15;
      prob.reassurance_seek += 0.10;
      hints.push('pausa riflessiva osservata');
    }
    if (typeof wordsPerMinute === 'number' && wordsPerMinute > 170) {
      // RC17: il ritmo veloce è un indizio, non rende urgente la richiesta.
      hints.push('ritmo accelerato');
    }
    if (typeof pitchHz === 'number' && pitchHz > 230) {
      prob.celebration += 0.10;
      hints.push('intonazione elevata');
    }
    if (typeof relativeVolume === 'number' && relativeVolume < 0.25) {
      prob.confession += 0.10;
      hints.push('voce bassa');
    }
  }

  // 3. Contesto: continuità con il turno precedente dell'utente
  const recent = context?.recentTurns || [];
  const lastUser = [...recent].reverse().find(x => x.role === 'user');
  if (lastUser) {
    const sim = jaccard(new Set(wordTokens(lastUser.text)), new Set(wordTokens(t)));
    if (sim > 0.2) hints.push('prosecuzione del turno precedente');
    // se l'ultima risposta dell'assistente era una domanda, è una risposta
    const lastAssistant = [...recent].reverse().find(x => x.role === 'assistant');
    if (lastAssistant && /\?\s*$/.test(lastAssistant.text.trim())) {
      hints.push('risposta a domanda precedente');
      prob.question *= 0.6; // se è una risposta, non è una nuova domanda
    }
  }

  // 4. Ricordi pertinenti → suggerisci al modello di usarli ma mai come certezza
  if (context?.relevantMemories && context.relevantMemories.length > 0) {
    hints.push(`${context.relevantMemories.length} ricordi disponibili nel contesto`);
  }

  // 5. Preferenze utente → modulano style
  const pref = context?.userPreferences || {};
  const tono = pref.tono || 'naturale';
  const lunghezza = pref.lunghezzaPreferita || 'medio';

  // default "conversation" baseline
  prob.conversation = Math.max(prob.conversation, 0.3);

  // Picco → intent dominante
  let intent = 'conversation';
  let max = prob.conversation;
  for (const [k, v] of Object.entries(prob)) {
    if (v > max) { max = v; intent = k; }
  }
  // RC17: intenti contestuali con priorità esplicita (riflessione, quadro,
  // evoluzione, correzioni, cambio tema…) prevalgono sul lessico generico.
  const ctxIntent = classifyIntent(t, context?.flags);
  if (ctxIntent) intent = ctxIntent;

  // Style istruzione naturale per il modello remoto (NON certezze)
  const styleParts: string[] = [];
  styleParts.push(`tono: ${tono}`);
  styleParts.push(`lunghezza: ${lunghezza}`);
  if (INTENT_STYLE[intent]) styleParts.push(INTENT_STYLE[intent]);
  if (intent === 'confession') styleParts.push('accogliente, senza giudizio');
  if (intent === 'urgent') styleParts.push('risposta concisa e presente');
  if (intent === 'celebration') styleParts.push('condividi l\'emozione positiva senza esagerare');
  if (intent === 'reassurance_seek') styleParts.push('offri prospettiva, evita conferme forzate');
  if (intent === 'question') styleParts.push('rispondi alla domanda, poi espandi solo se utile');
  if (hints.length) styleParts.push(`segnali osservati: ${hints.join('; ')}`);

  // Normalizza probabilità (soft-max leggero)
  const sum = Object.values(prob).reduce((a, b) => a + b, 0) || 1;
  const normalized: Record<string, number> = {};
  for (const [k, v] of Object.entries(prob)) normalized[k] = Number((v / sum).toFixed(3));

  return {
    intent,
    style: styleParts.join('; '),
    probabilities: normalized,
    hints,
  };
}
