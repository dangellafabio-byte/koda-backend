/**
 * Preferenze di conversazione e stato del dialogo — Ollenya RC17
 * ==============================================================
 * Riconosce sul telefono le istruzioni esplicite dell'utente sul modo di
 * conversare e le rende stabili:
 *  - permanenti (SQLCipher, `pref:*`): non usare spesso il nome, fare
 *    domande su argomenti diversi;
 *  - di conversazione (in memoria, scadono dopo 45 min): "conduci tu",
 *    "passiamo oltre" (argomenti da lasciare).
 * Lo stato del dialogo (argomenti già trattati, domande già fatte) è
 * calcolato dagli ultimi turni locali: nulla viene salvato sul server.
 */
import type {MemoryStore} from '../../lib/localMemory/memoryStore';
import {detectTopics, topicLabel, TOPICS, norm} from './topics';

export type ConversationPrefs = {noName: boolean; variedQuestions: boolean; lead: boolean; avoidTopics: string[]};

const NO_NAME = /(non|smetti di|basta) (mi )?(chiamar ?mi|chiamare|ripetere|dire|usare)[^.?!]{0,30}\bnome\b|\bnon (continuare a |stare a )?(chiamarmi|dire il mio nome)/;
const YES_NAME = /(chiamami pure per nome|puoi (usare|dire) il mio nome)/;
const VARIED = /domande (diverse|differenti|su (altri|argomenti|altre|cose) )|(non|smetti di) (farmi|fare) (sempre )?(le stesse|la stessa|sempre) (domand|cos)|cambia (spesso )?argomento|argomenti (diversi|differenti)|sempre (lo stesso|sullo stesso) (tema|argomento)/;
const LEAD = /(conduci tu|guida tu|decidi tu (cosa|di cosa)|fammi tu (le )?domande|fammi (delle |qualche )?domande|voglio che mi fai (delle )?domande|chiedimi (tu|qualcosa)|conoscermi meglio|intervistami)/;
const TOPIC_CHANGE = /(passiamo oltre|andiamo oltre|cambiamo argomento|parliamo d ?altro|altro argomento|prossimo argomento|basta con questo|lasciamo stare questo|passa (ad|a un) altr)/;

let sessionLeadUntil = 0;
let sessionAvoid: {topic: string; until: number}[] = [];
const SESSION_MS = 45 * 60_000;

async function setPref(store: MemoryStore, key: string, value: string | null) {
  const facts = await store.list();
  const old = facts.find(f => f.key === key);
  if (value === null) {
    if (old && !old.deleted) await store.change({key, kind: 'forget', expectedRevision: old.revision, confirmed: true});
    return;
  }
  if (old && !old.deleted && old.value === value) return;
  await store.change({key, value, kind: 'set', expectedRevision: old?.revision ?? 0, confirmed: true});
}

/** Applica subito le istruzioni dell'utente; ritorna cosa è cambiato (per i log). */
export async function observeConversationInstructions(store: MemoryStore | null, text: string, recentUserTexts: string[], now = Date.now()): Promise<string[]> {
  const n = norm(text);
  const changed: string[] = [];
  try {
    if (store && NO_NAME.test(n)) { await setPref(store, 'pref:no_nome', '1'); changed.push('no_nome'); }
    if (store && YES_NAME.test(n)) { await setPref(store, 'pref:no_nome', null); changed.push('nome_ok'); }
    if (store && VARIED.test(n)) { await setPref(store, 'pref:domande_varie', '1'); changed.push('domande_varie'); }
  } catch {}
  if (LEAD.test(n)) { sessionLeadUntil = now + SESSION_MS; changed.push('conduci'); }
  if (TOPIC_CHANGE.test(n)) {
    const prev = recentUserTexts.slice(-3).flatMap(t => detectTopics(t));
    for (const t of new Set(prev)) sessionAvoid.push({topic: t, until: now + SESSION_MS});
    changed.push('cambio_argomento');
  }
  return changed;
}

export function isTopicChange(text: string) { return TOPIC_CHANGE.test(norm(text)); }
export function isBehaviorInstruction(text: string) {
  const n = norm(text);
  return NO_NAME.test(n) || YES_NAME.test(n) || VARIED.test(n);
}
export function isLeadRequest(text: string) { return LEAD.test(norm(text)); }

export async function readConversationPrefs(store: MemoryStore | null, now = Date.now()): Promise<ConversationPrefs> {
  let noName = false, variedQuestions = false;
  try {
    if (store) for (const f of await store.list()) {
      if (f.deleted) continue;
      if (f.key === 'pref:no_nome') noName = f.value === '1';
      if (f.key === 'pref:domande_varie') variedQuestions = f.value === '1';
    }
  } catch {}
  sessionAvoid = sessionAvoid.filter(a => a.until > now);
  return {noName, variedQuestions, lead: sessionLeadUntil > now, avoidTopics: [...new Set(sessionAvoid.map(a => a.topic))]};
}

/** Riga di contesto con preferenze e stato del dialogo (vuota se non serve). */
export function conversationStateLine(prefs: ConversationPrefs, recent: {role: string; text: string}[]): string {
  const parts: string[] = [];
  if (prefs.noName) parts.push("NON usare il nome dell'utente (al massimo raramente)");
  const covered = [...new Set(recent.flatMap(r => detectTopics(r.text)))];
  const asked = recent.filter(r => r.role === 'assistant')
    .flatMap(r => (r.text.match(/[^.?!]*\?/g) || []).map(q => q.trim()))
    .slice(-4).map(q => (q.length > 90 ? q.slice(0, 89) + '…' : q));
  if (prefs.variedQuestions || prefs.lead || prefs.avoidTopics.length) {
    if (prefs.variedQuestions) parts.push("l'utente vuole domande su argomenti DIVERSI: dopo la sua risposta passa a un altro tema (non smettere di fare domande)");
    if (prefs.lead) parts.push("l'utente ti ha chiesto di condurre tu la conversazione per conoscerlo: fai UNA domanda alla volta, ogni volta su un tema nuovo");
    const avoid = [...new Set([...prefs.avoidTopics, ...(prefs.variedQuestions || prefs.lead ? covered : [])])];
    if (avoid.length) parts.push(`temi già trattati da non riprendere ora: ${avoid.map(topicLabel).join(', ')}`);
    const fresh = Object.keys(TOPICS).filter(t => !avoid.includes(t) && !['emozioni', 'tempo', 'soldi', 'salute'].includes(t)).slice(0, 5);
    if (fresh.length) parts.push(`temi possibili: ${fresh.map(topicLabel).join(', ')}`);
  }
  if (asked.length) parts.push(`domande che hai già fatto (non ripeterle): ${asked.join(' | ')}`);
  return parts.length ? `Indicazioni sulla conversazione: ${parts.join('; ')}` : '';
}
