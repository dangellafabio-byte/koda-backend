/**
 * Ollenya 18.3-rc4 — Device Intelligence diagnostics (platform dispatcher)
 * ========================================================================
 * Questo file esiste per tre motivi:
 *
 *  1. `tsc` NON conosce la risoluzione `.native.ts` / `.web.ts` di Metro;
 *     avere un `diagnostics.ts` plain garantisce che `import './diagnostics'`
 *     risolva sia sotto tsc che sotto Metro (su native/web Metro preferisce
 *     comunque il file platform-specific).
 *
 *  2. Fa da "orchestratore bulletproof": qualunque errore del binding
 *     nativo, della wasm resolution su web o dello static graph di Metro
 *     è contenuto da un try/catch asincrono. L'app NON può crashare per
 *     colpa della diagnostica, nemmeno in teoria.
 *
 *  3. Mantiene tipi stabili per chi importa (`DiagReport`, `DiagCheck`).
 *
 * Nessun import statico di moduli nativi: tutto è deferred.
 */
import {Platform} from 'react-native';

export interface DiagCheck {
  name: string;
  ok: boolean;
  detail?: string;
  value?: unknown;
  ms?: number;
}

export interface DiagReport {
  platform: string;
  ts: number;
  checks: DiagCheck[];
  summary: {
    pass: number;
    fail: number;
    nativeRecognitionReady: boolean;
    acousticReady: boolean;
    sqlcipherReady: boolean;
    localMemoryReady: boolean;
  };
}

function noopReport(platform: string, detail: string): DiagReport {
  return {
    platform,
    ts: Date.now(),
    checks: [{name: 'platform', ok: false, detail}],
    summary: {
      pass: 0,
      fail: 1,
      nativeRecognitionReady: false,
      acousticReady: false,
      sqlcipherReady: false,
      localMemoryReady: false,
    },
  };
}

export async function runDeviceIntelligenceDiagnostics(): Promise<DiagReport> {
  // Guardia totale: niente deve poter uscire da questa funzione come
  // eccezione. Qualunque errore viene degradato a report "failed".
  try {
    if (Platform.OS === 'web') {
      // Su web ci sono già problemi noti con expo-sqlite/wa-sqlite.wasm:
      // non tentiamo nulla di nativo.
      return noopReport('web', 'web platform (native DI not applicable)');
    }
    // Import LAZY dell'implementazione nativa. Questo blocca il static
    // graph di Metro per il resto del bundle: se expo-sqlite / native
    // module fosse a regime di errore, il worst-case è che questa
    // promise rejecta — ma il try/catch esterno lo converte in report
    // "failed", non in crash.
    const impl: any = await import('./diagnosticsNativeImpl').catch(() => null);
    const fn = impl?.runNativeDiagnostics;
    if (typeof fn !== 'function') {
      return noopReport(Platform.OS, 'native diagnostics impl not available in this bundle');
    }
    const report = await fn();
    return report as DiagReport;
  } catch (e: any) {
    return noopReport(Platform.OS, `diag threw: ${e?.message || e}`);
  }
}
