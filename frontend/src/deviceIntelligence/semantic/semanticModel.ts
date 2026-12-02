/**
 * Modello semantico locale — Ollenya RC18 (branch expo55-executorch)
 * ===================================================================
 * paraphrase-multilingual-MiniLM-L12-v2 (Apache-2.0, 384 dim, 50+ lingue)
 * eseguito sul telefono con ExecuTorch. Nessuna chiamata AI remota: l'unica
 * rete è il download UNA TANTUM del modello, solo in Wi-Fi, in sottofondo,
 * con ripresa (i byte già scaricati restano), verifica della dimensione da
 * parte della libreria + prova di caricamento, controllo dello spazio libero.
 * Telemetria della libreria disattivata. Finché il modello non è pronto
 * Ollenya usa la ricerca per argomenti/sinonimi (fallback locale).
 */
// Lazy: il modulo resta importabile nei test Node (niente react-native al load).
// eslint-disable-next-line @typescript-eslint/no-var-requires
const platformOS = (): string => { try { return require('react-native').Platform.OS; } catch { return 'node'; } };

export type SemanticState = 'idle' | 'waiting_wifi' | 'no_space' | 'downloading' | 'loading' | 'ready' | 'error';

type Embedder = {embed: (t: string) => Promise<Float32Array>; dispose: () => void};

let state: SemanticState = 'idle';
let progress = 0;
let embedder: Embedder | null = null;
let starting: Promise<void> | null = null;
let abort: AbortController | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<(s: SemanticState, p: number) => void>();

const REQUIRED_FREE_BYTES = 400 * 1024 * 1024; // modello ~136 MB + margine
export const EMBED_DIM = 384;

function set(s: SemanticState, p = progress) {
  state = s; progress = p;
  listeners.forEach(cb => { try { cb(s, p); } catch {} });
}
export const semanticState = () => ({state, progress});
export const isSemanticReady = () => state === 'ready' && !!embedder;
export function onSemanticState(cb: (s: SemanticState, p: number) => void) { listeners.add(cb); return () => listeners.delete(cb); }

async function onWifi(): Promise<boolean> {
  try {
    const Network = await import('expo-network');
    const st = await Network.getNetworkStateAsync();
    return !!st.isConnected && st.type === Network.NetworkStateType.WIFI;
  } catch { return false; }
}
async function freeBytes(): Promise<number> {
  try {
    const FS = await import('expo-file-system/legacy');
    return await FS.getFreeDiskStorageAsync();
  } catch { return Number.MAX_SAFE_INTEGER; }
}

function scheduleRetry(ms: number) {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = setTimeout(() => { retryTimer = null; void ensureSemanticModel(); }, ms);
}

/** Avvia (o riprende) in sottofondo download e caricamento. Mai bloccante. */
export function ensureSemanticModel(): Promise<void> {
  if (platformOS() === 'web' || platformOS() === 'node' || state === 'ready') return Promise.resolve();
  if (starting) return starting;
  starting = (async () => {
    try {
      const rne: any = await import('react-native-executorch');
      try { rne.setTelemetryEnabled?.(false); } catch {}
      const variants = rne.models.textEmbeddings.PARAPHRASE_MULTILINGUAL_MINILM_L12_V2;
      const config = platformOS() === 'ios' ? variants.COREML_INT8 : variants.XNNPACK_8DA4W;
      // Se è già in cache il download è immediato (nessun traffico).
      let local: any = null;
      if (!(await onWifi())) {
        set('waiting_wifi');
        console.log('[OLLENYA_SEMANTIC] in attesa di Wi-Fi per il modello (fallback: argomenti/sinonimi)');
        scheduleRetry(60_000);
        return;
      }
      if ((await freeBytes()) < REQUIRED_FREE_BYTES) {
        set('no_space');
        console.log('[OLLENYA_SEMANTIC] spazio insufficiente per il modello → fallback locale');
        scheduleRetry(30 * 60_000);
        return;
      }
      set('downloading', 0);
      abort = new AbortController();
      // Se il Wi-Fi cade durante il download: pausa (i byte restano) e
      // ripresa automatica quando torna il Wi-Fi.
      let netSub: {remove: () => void} | null = null;
      try {
        const Network = await import('expo-network');
        netSub = Network.addNetworkStateListener((st: any) => {
          if (st.type !== Network.NetworkStateType.WIFI) { console.log('[OLLENYA_SEMANTIC] Wi-Fi perso → download in pausa'); pauseSemanticDownload(); }
        });
      } catch {}
      try {
      local = await rne.download(config, {
        signal: abort.signal,
        onProgress: (p: number) => { if (p - progress >= 0.05 || p === 1) { set('downloading', p); console.log(`[OLLENYA_SEMANTIC] download ${(p * 100).toFixed(0)}%`); } },
      });
      } finally { try { netSub?.remove(); } catch {} }
      set('loading', 1);
      let e: Embedder;
      try {
        e = await rne.createTextEmbedder(local);
        const probe = await e.embed('prova');
        if (!probe || probe.length !== EMBED_DIM) throw Error(`dimensione inattesa ${probe?.length}`);
      } catch (err) {
        // File corrotto → un solo nuovo download completo.
        console.log(`[OLLENYA_SEMANTIC] verifica fallita (${String(err)}) → riscarico`);
        local = await rne.download(config, {forceDownload: true, signal: abort.signal});
        e = await rne.createTextEmbedder(local);
      }
      embedder = e;
      set('ready', 1);
      console.log('[OLLENYA_SEMANTIC] modello pronto (sul telefono)');
    } catch (err) {
      const msg = String(err);
      set('error');
      console.log(`[OLLENYA_SEMANTIC] non disponibile: ${msg} → fallback locale, nuovo tentativo più tardi`);
      scheduleRetry(/abort/i.test(msg) ? 60_000 : 10 * 60_000);
    } finally {
      abort = null;
      starting = null;
    }
  })();
  return starting;
}

/** Interrompe un download in corso (i byte restano: riprende dopo). */
export function pauseSemanticDownload() { try { abort?.abort(); } catch {} }

/** Vettore normalizzato compresso in int8 (0,4 KB) oppure null se non pronto. */
let busy: Promise<unknown> = Promise.resolve();
export async function embedText(text: string): Promise<Int8Array | null> {
  const e = embedder;
  const t = (text || '').trim();
  if (!e || !t) return null;
  const run = busy.then(() => e.embed(t.slice(0, 1000)));
  busy = run.catch(() => null);
  try { return quantize(await run); } catch { return null; }
}

export function quantize(v: Float32Array): Int8Array {
  let n = 0;
  for (let i = 0; i < v.length; i++) n += v[i] * v[i];
  n = Math.sqrt(n) || 1;
  const q = new Int8Array(v.length);
  for (let i = 0; i < v.length; i++) q[i] = Math.max(-127, Math.min(127, Math.round((v[i] / n) * 127)));
  return q;
}
/** Similarità coseno approssimata su vettori int8 normalizzati (−1..1). */
export function similarity(a: Int8Array, b: Int8Array): number {
  let s = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) s += a[i] * b[i];
  return s / (127 * 127);
}
