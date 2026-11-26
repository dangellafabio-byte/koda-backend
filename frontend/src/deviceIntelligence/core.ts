export type Memory = {id:string;text:string;updatedAt:number};
export type Voice = {pitchHz?:number;wordsPerMinute?:number;pauseMs?:number;relativeVolume?:number};
export type Packet = {version:1;mode:'device_only';text:string;context:string[];intent:string;style:string;voice:Voice};
export interface LocalStore { search(query:string,limit:number):Promise<Memory[]>; append(turn:{user:string;assistant:string}):Promise<void> }
export interface Tokenizer { count(text:string):number }
export interface Transport { respond(packet:Packet):Promise<{text:string;audio?:unknown}> }
const words=(s:string)=>new Set(s.toLowerCase().match(/[\p{L}\p{N}]+/gu)||[]);
export function rank(query:string,items:Memory[]):Memory[]{const q=words(query);return items.map(m=>({m,score:[...words(m.text)].filter(w=>q.has(w)&&w.length>3).length})).filter(x=>x.score>0).sort((a,b)=>b.score-a.score||b.m.updatedAt-a.m.updatedAt).map(x=>x.m)}
export function analyze(text:string,voice:Voice):{intent:string;style:string}{return {intent:/\b(ricordi|ricordami|ricordare)\b/i.test(text)?'recall':text.includes('?')?'question':'conversation',style:voice.wordsPerMinute!==undefined&&voice.wordsPerMinute<90?'ritmo moderato; non presumere emozioni':'naturale; rispetta il contesto'}}
export async function prepare(text:string,voice:Voice,store:LocalStore,tokens:Tokenizer,budget=2000):Promise<Packet>{if(!text.trim())throw Error('empty transcript');const p:Packet={version:1,mode:'device_only',text,context:[],...analyze(text,voice),voice:{}};for(const k of ['pitchHz','wordsPerMinute','pauseMs','relativeVolume'] as const){const v=voice[k];if(typeof v==='number'&&Number.isFinite(v))p.voice[k]=v}const count=()=>tokens.count(JSON.stringify(p));if(count()>budget)throw Error('request exceeds budget');for(const m of rank(text,await store.search(text,30))){p.context.push(m.text);if(count()>budget)p.context.pop();if(p.context.length>=8)break}return p}
export async function turn(text:string,voice:Voice,store:LocalStore,tokens:Tokenizer,transport:Transport){const p=await prepare(text,voice,store,tokens);const r=await transport.respond(p);await store.append({user:text,assistant:r.text});return r}
export interface NativeRecognizer {availableOffline():Promise<boolean>;recognize(options:{mode:'ptt'|'hf';offlineOnly:true}):Promise<{text:string;voice:Voice}>}
export async function recognize(native:NativeRecognizer,mode:'ptt'|'hf'){if(!await native.availableOffline())throw Error('Riconoscimento offline non disponibile');return native.recognize({mode,offlineOnly:true})}
