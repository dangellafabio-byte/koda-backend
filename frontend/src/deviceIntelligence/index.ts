/**
 * Device Intelligence — Entry point unico (v18.3).
 */
import Constants from 'expo-constants';

export {prepare, turn, recognize, rank, analyze} from './core';
export type {LocalStore, NativeRecognizer, Packet, Tokenizer, Transport, Voice} from './core';
export {deviceCounters} from './counters';
export {acoustic} from './adapters/acousticNativeBridge';
export {runOfflineSttSession} from './adapters/runSttSession';
export type {SttResult, RunSttMode} from './adapters/runSttSession';
export {openDeviceStream} from './adapters/deviceStreamClient';
export type {DeviceStreamCallbacks, DeviceStreamSession} from './adapters/deviceStreamClient';
export {analyzeLocal} from './localIntelligence';
export type {IntentAnalysis, ConversationTurn, UserPreferences, AnalyzeContext} from './localIntelligence';
export {readUserPreferences, recallImproved} from './userPreferencesStore';
export type {UserPreferencesSnapshot} from './userPreferencesStore';
export {runDeviceIntelligenceTurn} from './runTurn';
export type {DIRunArgs} from './runTurn';
// NB (rc4): `runDeviceIntelligenceDiagnostics` NON è ri-esportato dal
// barrel: va importato lazy con `await import('./diagnostics')` per
// tenere la diagnostica completamente fuori dal boot path dell'app.
// Solo i type sono esportati per chi ne ha bisogno a compile-time.
export type {DiagReport, DiagCheck} from './diagnostics';

// Flag runtime per abilitare il path DI nell'UI principale.
export function isDeviceIntelligenceActive(): boolean {
  const extra = (Constants.expoConfig?.extra || {}) as Record<string, unknown>;
  if (extra.ollenyaDeviceIntelligence === true) return true;
  if (typeof process !== 'undefined' && (process as any).env?.EXPO_PUBLIC_OLLENYA_DEVICE_ONLY === '1') return true;
  return false;
}
