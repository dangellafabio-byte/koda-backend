/**
 * Stub di risoluzione per TypeScript: Metro preferisce
 * `diagnosticsNativeImpl.native.ts` (iOS/Android) o `.web.ts` (web)
 * grazie al suo `preferNativePlatform=true` / estensione `.web`. Questo
 * file esiste solo perché `tsc` NON conosce quella risoluzione: se
 * manca, `import './diagnosticsNativeImpl'` rompe `tsc --noEmit` con
 * TS2307 e un eventuale pipeline di type-check pre-bundle fallirebbe.
 *
 * NON viene mai bundlato nel binario nativo: Metro lo scavalca.
 */
import {Platform} from 'react-native';
import type {DiagReport} from './diagnostics';

export async function runNativeDiagnostics(): Promise<DiagReport> {
  return {
    platform: Platform.OS,
    ts: Date.now(),
    checks: [{name: 'platform', ok: false, detail: 'stub: platform-specific impl missing'}],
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
