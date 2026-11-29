/**
 * OLLENYA 18.3-rc11 — REAL logic test for runOfflineSttSession (PTT/HF timers)
 * Imports the real adapter with mocked native modules + fake timers.
 *   1. PTT: no timeout while held (120s pending)
 *   2. PTT: release w/o final -> '' exactly after 5s
 *   3. PTT: release + final -> text, releaseTimer cleared
 *   4. HF: 60s stt_timeout
 *   5. stop idempotent + stopRequested set synchronously
 *   6. release during start() -> '' (no mic leak)
 *   7. KNOWN RACE: release before runOfflineSttSession binds stop (placeholder no-op)
 * Run: npx tsx src/deviceIntelligence/__tests__/rc11-regression.ts
 */
/* eslint-disable */
const Module = require('module');

// ---------------- fake timers ----------------
let now = 0;
let seq = 0;
const timers = new Map<number, {at: number; fn: () => void}>();
(globalThis as any).setTimeout = (fn: () => void, ms = 0) => { const id = ++seq; timers.set(id, {at: now + ms, fn}); return id as any; };
(globalThis as any).clearTimeout = (id: any) => { timers.delete(id as number); };
(globalThis as any).__DEV__ = false;
const flush = async () => { for (let i = 0; i < 20; i++) await new Promise<void>((r) => (globalThis as any).queueMicrotask(r)); };
async function advance(ms: number) {
  const target = now + ms;
  for (;;) {
    await flush();
    let next: [number, {at: number; fn: () => void}] | undefined;
    for (const e of timers) if (e[1].at <= target && (!next || e[1].at < next[1].at)) next = e;
    if (!next) break;
    timers.delete(next[0]);
    now = next[1].at;
    next[1].fn();
  }
  now = target;
  await flush();
}

// ---------------- module mocks ----------------
let lastSession: any = null;
class FakeSession {
  cb: any; stopRequested = false; stopCalls = 0; startOpts: any = null; started = false;
  constructor(cb: any) { this.cb = cb; lastSession = this; }
  async start(opts: any) {
    if (this.stopRequested) throw new Error('voice_stream_start_cancelled');
    await Promise.resolve();
    if (this.stopRequested) throw new Error('voice_stream_start_cancelled');
    this.startOpts = opts; this.started = true;
  }
  async stop() { this.stopCalls++; this.stopRequested = true; }
}
const mocks: Record<string, any> = {
  'react-native': {Platform: {OS: 'ios'}},
  'expo-speech-recognition': {ExpoSpeechRecognitionModule: {supportsOnDeviceRecognition: () => true}},
};
// dynamic `import('expo-speech-recognition')` goes through the ESM loader → resolve hook
const esrMock = 'data:text/javascript,' + encodeURIComponent('export const ExpoSpeechRecognitionModule={supportsOnDeviceRecognition:()=>true};export default {ExpoSpeechRecognitionModule};');
const hook = `export async function resolve(s,c,n){ if(s==='expo-speech-recognition') return {url:${JSON.stringify(esrMock)},shortCircuit:true}; return n(s,c); }`;
try { Module.register('data:text/javascript,' + encodeURIComponent(hook)); } catch (e) { console.warn('module.register unavailable', e); }
const origLoad = Module._load;
Module._load = function (req: string, parent: any, isMain: boolean) {
  if (mocks[req]) return mocks[req];
  if (/voiceClientStt$/.test(req)) return {VoiceClientSttSession: FakeSession};
  if (/acousticNativeBridge$/.test(req)) return {acoustic: {setExpectSttOwnsInput() {}, available: () => false, start: async () => false, stop: async () => {}, snapshot: () => null}};
  return origLoad.apply(this, arguments as any);
};

const {runOfflineSttSession} = require('../adapters/runSttSession');

let pass = 0, fail = 0;
const check = (ok: boolean, name: string) => { if (ok) { pass++; console.log(`PASS: ${name}`); } else { fail++; console.error(`FAIL: ${name}`); } };
function track(p: Promise<any>) { const st: any = {done: false}; p.then((v) => { st.done = true; st.value = v; }, (e) => { st.done = true; st.error = e; }); return st; }

(async () => {
  // 1 + 2: PTT no timeout while held, 5s after release
  {
    const ctrl = {stop: async () => {}};
    const st = track(runOfflineSttSession('ptt', ctrl));
    await advance(0);
    check(lastSession?.startOpts?.autoEndpoint === false, 'PTT starts with autoEndpoint=false');
    await advance(120_000);
    check(!st.done, 'PTT: no timeout while finger held (120s still pending)');
    const p = ctrl.stop();
    check(lastSession.stopRequested === true, 'stop(): stopRequested set synchronously before awaits');
    await p;
    await advance(4_900);
    check(!st.done, 'PTT: still waiting for final 4.9s after release');
    await advance(200);
    check(st.done && st.value?.text === '' && !st.error, 'PTT: resolves "" ~5s after release when no final');
    const before = lastSession.stopCalls;
    await ctrl.stop();
    check(lastSession.stopCalls === before, 'stop() idempotent (second call no-op)');
  }
  // 3: release + final
  {
    const ctrl = {stop: async () => {}};
    const st = track(runOfflineSttSession('ptt', ctrl));
    await advance(3_000);
    await ctrl.stop();
    lastSession.cb.onFinal('  ciao Ollenya  ');
    await advance(0);
    check(st.done && st.value?.text === 'ciao Ollenya', 'PTT: final after release returned trimmed');
    check(timers.size === 0, `PTT: no pending timers after completion (pending=${timers.size})`);
  }
  // 4: HF 60s timeout
  {
    const st = track(runOfflineSttSession('hf'));
    await advance(0);
    check(lastSession?.startOpts?.autoEndpoint === true, 'HF starts with autoEndpoint=true');
    await advance(59_000);
    check(!st.done, 'HF: pending at 59s');
    await advance(1_500);
    check(st.done && /stt_timeout/.test(String(st.error?.message)), 'HF: rejects stt_timeout at 60s');
    check(timers.size === 0, 'HF: timers cleared after timeout');
  }
  // 6: release during start()
  {
    const ctrl = {stop: async () => {}};
    const st = track(runOfflineSttSession('ptt', ctrl));
    // let the capability check pass and stop get bound, but stop before start() completes
    for (let i = 0; i < 50 && ctrl.stop.toString().indexOf('stopIssued') < 0; i++) await Promise.resolve();
    void ctrl.stop();
    await advance(10);
    check(st.done && st.value?.text === '', 'release during start(): resolves "" (no hang)');
    check(timers.size === 0, 'release during start(): releaseTimer cleared');
  }
  // 7: KNOWN RACE — caller's placeholder stop invoked before runOfflineSttSession binds it
  {
    // RC11 placeholder contract (index.tsx): records stopPending.
    const ctrl: any = {stop: async () => { ctrl.stopPending = true; }};
    const placeholderStop = ctrl.stop;          // what diStopControllerRef holds at press-out time
    const st = track(runOfflineSttSession('ptt', ctrl));
    await placeholderStop();                      // finger released during capability check / prewarm
    await advance(600_000);                       // 10 minutes
    check(st.done, 'RACE: release before stop() is bound must still end the PTT session');
    check(!lastSession?.started, 'RACE: recognizer must never start after an early release');
    if (!st.done) { await ctrl.stop(); await advance(6_000); }
  }
  console.log(`[OLLENYA_RC11_REGRESSION] pass=${pass} fail=${fail}`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
