/**
 * RC16.8 — SIMULAZIONE ANDROID della vera VoiceClientSttSession.
 * Il modulo nativo è sostituito da un finto Google on-device che emette la
 * stessa sequenza di eventi dei registri reali del tablet Xiaomi (Android 36).
 * Run: npx tsx src/deviceIntelligence/__tests__/rc16-8-android-session-sim.ts
 */
const Module = require('module');
type L = (e: any) => void;
const listeners: Record<string, L[]> = {};
const startCalls: any[] = [];
let stopCalls = 0;
const fake = {
  addListener(ev: string, fn: L) { (listeners[ev] ||= []).push(fn); return {remove() { listeners[ev] = (listeners[ev] || []).filter(f => f !== fn); }}; },
  start(o: any) { startCalls.push(o); setTimeout(() => emit('start', {}), 5); },
  stop() { stopCalls++; onStop?.(); },
  abort() {},
  isRecognitionAvailable: () => true,
  supportsOnDeviceRecognition: () => true,
  getPermissionsAsync: async () => ({granted: true, status: 'granted', canAskAgain: true}),
  requestPermissionsAsync: async () => ({granted: true, status: 'granted', canAskAgain: true}),
  getSpeechRecognitionServices: () => ['com.google.android.as'],
  getDefaultRecognitionService: () => ({packageName: 'com.google.android.tts'}),
  getSupportedLocales: async () => ({locales: ['it-IT'], installedLocales: ['it-IT']}),
  androidTriggerOfflineModelDownload: async () => ({status: 'opened_dialog'}),
};
let onStop: (() => void) | null = null;
function emit(ev: string, e: any) { for (const f of [...(listeners[ev] || [])]) f(e); }
const res = (t: string, isFinal: boolean) => emit('result', {isFinal, results: [{transcript: t, confidence: 0}]});

const stub: any = new Proxy(function () {}, {get: (_t, k) => k === '__esModule' ? false : k === 'then' ? undefined : stub, apply: () => stub});
const audio = {setAudioModeAsync: async () => {}, setIsAudioActiveAsync: async () => {}, AudioModule: {}, createAudioPlayer: () => stub};
const origLoad = Module._load;
Module._load = function (req: string, ...rest: any[]) {
  if (req === 'react-native') return {Platform: {OS: 'android', select: (o: any) => o.android ?? o.default}, AppState: {currentState: 'active', addEventListener: () => ({remove() {}})}, Alert: {alert: (...a: any[]) => alerts.push(a)}, NativeModules: {}};
  if (req === 'expo-speech-recognition') return {ExpoSpeechRecognitionModule: fake};
  if (req === 'expo-audio') return audio;
  if (/\/voiceStream$/.test(req)) return {detectAudioRouteDetailed: async () => ({type: 'builtin', name: 'mic'})};
  if (/\/backendUrl$/.test(req)) return {kodaBackendWsUrl: () => 'ws://x', KODA_BACKEND_URL: 'http://x'};
  if (/\/authToken$/.test(req)) return {getAuthToken: async () => 't'};
  if (req.startsWith('expo') || req.startsWith('@react-native') || req.startsWith('@sentry')) return stub;
  return origLoad.call(this, req, ...rest);
};
const alerts: any[] = [];
const {VoiceClientSttSession} = require('../../../lib/voiceClientStt');

let pass = 0, fail = 0;
const check = (n: string, ok: boolean, info: unknown = '') => { if (ok) pass++; else { fail++; console.error('FAIL', n, JSON.stringify(info)); } };
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
const quietLog = console.log; const logs: string[] = [];
console.log = (...a: any[]) => { logs.push(a.join(' ')); };

function session() {
  const out: {final?: string; error?: string; done?: boolean} = {};
  const s = new VoiceClientSttSession({
    onTranscriptFinal: (t: string) => { out.final = t; },
    onLocalTranscript: (t: string) => { out.final = t; },
    onUserText: (t: string) => { out.final = t; },
    onError: (e: string) => { out.error = e; },
    onDone: () => { out.done = true; },
  } as any);
  return {s, out};
}
const reset = () => { for (const k of Object.keys(listeners)) delete listeners[k]; startCalls.length = 0; stopCalls = 0; onStop = null; };

(async () => {
  // A) Opzioni Android = versione pre-18.3 (nessuna chiave inesistente)
  {
    reset();
    const {s, out} = session();
    await s.start({profileLang: 'it-IT', autoEndpoint: true, localTranscriptOnly: true});
    await wait(30);
    const o = startCalls[0] || {};
    const keys = Object.keys(o.androidIntentOptions || {});
    check('start chiamato', startCalls.length === 1, startCalls);
    check('on-device obbligatorio', o.requiresOnDeviceRecognition === true, o);
    check('niente chiavi inesistenti/aggiunte 18.3', !keys.some(k => /SPEECH_INPUT_PREFER_OFFLINE|^EXTRA_PREFER_OFFLINE$|LANGUAGE_DETECTION/.test(k)), keys);
    check('lingua it-IT', /^it/.test(o.lang || ''), o.lang);
    // B) HF: frase finale + rumore continuo (speechstart ogni 400 ms) → inviata
    emit('speechstart', {});
    res('Prova numero 5.', true);
    const noise = setInterval(() => emit('speechstart', {}), 400);
    await wait(3600);
    clearInterval(noise);
    check('HF: frase inviata nonostante il rumore', /Prova numero 5/.test(String((s as any).currentTranscript || '')) && (out.done === true || out.final !== undefined) && !out.error, {out, t: (s as any).currentTranscript});
    try { await s.abort(); } catch {}
  }
  // C) HF: Android chiude il servizio subito dopo il risultato finale → inviata
  {
    reset();
    const {s, out} = session();
    await s.start({profileLang: 'it-IT', autoEndpoint: true, localTranscriptOnly: true});
    await wait(30);
    res('Mi senti?', true);
    await wait(200);
    emit('end', {});
    await wait(300);
    check('HF: end dopo finale → inviata', out.done === true && !out.error, out);
    try { await s.abort(); } catch {}
  }
  // D) PTT: rilascio → Google risponde ERROR_CLIENT → la frase riconosciuta parte
  {
    reset();
    const {s, out} = session();
    await s.start({profileLang: 'it-IT', autoEndpoint: false, localTranscriptOnly: true});
    await wait(30);
    res('Ciao prova', false);
    res('Ciao prova numero sei', true);
    onStop = () => setTimeout(() => emit('error', {error: 'client', message: 'Other client side errors.'}), 20);
    await s.stop();
    await wait(400);
    check('PTT: errore client dopo rilascio non perde la frase', out.done === true && !out.error, {out, logs: logs.filter(l => /android PTT|error/.test(l)).slice(-4)});
    try { await s.abort(); } catch {}
  }
  // E) PTT: rilascio senza parole → nessun invio, nessun popup errore
  {
    reset(); alerts.length = 0;
    const {s, out} = session();
    await s.start({profileLang: 'it-IT', autoEndpoint: false, localTranscriptOnly: true});
    await wait(30);
    onStop = () => setTimeout(() => emit('end', {}), 20);
    await s.stop();
    await wait(1700);
    check('PTT vuoto: niente frase inventata', out.done !== true, out);
    try { await s.abort(); } catch {}
  }
  console.log = quietLog;
  console.log(`[OLLENYA_RC16_8_ANDROID_SIM] pass=${pass} fail=${fail}`);
  process.exit(fail ? 1 : 0);
})();
