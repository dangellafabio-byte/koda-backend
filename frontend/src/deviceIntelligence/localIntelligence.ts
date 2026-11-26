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
}

export interface IntentAnalysis {
  intent: string; // conversation|question|request|confession|urgent|celebration|reassurance_seek
  style: string;  // istruzioni al modello
  probabilities: Record<string, number>; // 0..1
  hints: string[]; // istruzioni brevi aggiuntive (es. "pausa riflessiva osservata")
}

const QUESTION_RE = /\?|^(perché|perche|come|cosa|quando|dove|chi|quale|quali|quanto|quanti|puoi|sai|mi aiuti|mi dici)/i;
const REQUEST_RE = /^(posso|puoi|vuoi|dammi|mi dai|fammi|aiutami|ricordami|dimmi|spiegami|mostrami)/i;
const CONFESSION_RE = /(mi sento|sono triste|ho paura|ansia|piango|non ce la faccio|solitudine|solo|vuoto|rabbia|dolore|disperato|insopportabile|stanco di tutto)/i;
const URGENT_RE = /(urgente|subito|aiuto|adesso|ora!|presto)/i;
const CELEBRATION_RE = /(evviva|yes|grande|finalmente|celebr|festegg|wow|bellissim|magnific|orgoglios)/i;
const REASSURANCE_RE = /(è vero che|è normale|secondo te|dimmi che|mi confermi|ho fatto bene|dici che|pensi che)/i;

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
      prob.urgent += 0.20;
      hints.push('ritmo accelerato');
    }
    if (typeof pitchHz === 'number' && pitchHz > 230) {
      prob.celebration += 0.10;
      prob.urgent += 0.05;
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

  // Style istruzione naturale per il modello remoto (NON certezze)
  const styleParts: string[] = [];
  styleParts.push(`tono: ${tono}`);
  styleParts.push(`lunghezza: ${lunghezza}`);
  if (intent === 'confession') styleParts.push('accogliente, senza giudizio');
  if (intent === 'urgent') styleParts.push('risposta concisa e diretta');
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
