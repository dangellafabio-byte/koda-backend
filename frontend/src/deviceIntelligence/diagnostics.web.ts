/**
 * Ollenya 18.3-rc3 — Device Intelligence diagnostics (web stub)
 * =============================================================
 * Su web i moduli nativi (expo-sqlite / OllenyaAcoustic) non esistono;
 * questo stub dichiara tutti i check come fail "platform=web" così il
 * bundler non prova mai a risolvere `expo-sqlite/web/wa-sqlite.wasm`.
 */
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

export async function runDeviceIntelligenceDiagnostics(): Promise<DiagReport> {
  const checks: DiagCheck[] = [
    {name: 'platform', ok: false, detail: 'web platform (native DI not applicable)'},
  ];
  const report: DiagReport = {
    platform: 'web',
    ts: Date.now(),
    checks,
    summary: {
      pass: 0,
      fail: 1,
      nativeRecognitionReady: false,
      acousticReady: false,
      sqlcipherReady: false,
      localMemoryReady: false,
    },
  };
  try {
    console.log('[OLLENYA_DIAG]', JSON.stringify(report));
  } catch {}
  return report;
}
