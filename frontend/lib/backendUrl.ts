/**
 * KODA — Backend URL (Piano B, hardcoded 2026-07-19)
 * ===================================================
 *
 * === MIGRAZIONE EMERGENT → RAILWAY (Fabio, 18/19-07-2026) ===
 *
 * Il file /app/frontend/.env viene RIPRISTINATO automaticamente dal sistema
 * Emergent quando si modifica EXPO_PUBLIC_BACKEND_URL (osservato 3 volte
 * di fila, timestamp 22:10 → 23:00 → 23:something). Questo impedisce di
 * far puntare le build EAS a Railway usando la variabile d'ambiente.
 *
 * SOLUZIONE ROBUSTA: hardcoded nel codice sorgente. Emergent NON tocca il
 * codice .ts, quindi la variabile qui sotto è persistente attraverso
 * qualsiasi ripristino/riavvio della piattaforma.
 *
 * REGOLA: TUTTE le chiamate al backend (fetch REST + WebSocket) devono
 * usare `KODA_BACKEND_URL` importato da qui. NON leggere direttamente
 * `process.env.EXPO_PUBLIC_BACKEND_URL` da nessuna altra parte.
 *
 * SE VUOI CAMBIARE BACKEND (es. tornare a Emergent, o migrare altrove):
 *   1. Cambia la costante qui sotto
 *   2. Rebuild + Publish per generare nuova TestFlight/APK
 *   3. Fine.
 */

import Constants from "expo-constants";

// === Backend URL — Priorità lettura (v70.22 memoria-device integration) ======
// 1) `Constants.expoConfig.extra.EXPO_BACKEND_URL` → iniettato dal profilo EAS
//    `testmemoria-ios` (app.config.js). Usato per build TEST isolata su backend
//    Railway di test, senza modificare il codice sorgente.
// 2) `extra.ollenyaMemoryReviewBackend` → legacy path review build (non più usato
//    nell'app principale, ma preservato per compat).
// 3) Fallback hardcoded Railway produzione.
// Il profilo `testmemoria-ios` setta ESCLUSIVAMENTE (1), nessun fallback a prod.
const extra = Constants.expoConfig?.extra as any;
const envBackendUrl: string | undefined =
  (typeof extra?.EXPO_BACKEND_URL === "string" && extra.EXPO_BACKEND_URL) ||
  (typeof process.env.EXPO_PUBLIC_BACKEND_URL === "string" && process.env.EXPO_PUBLIC_BACKEND_URL) ||
  undefined;

// v70.22 guard: in build 'testmemoria-ios' il backend test è OBBLIGATORIO.
// Se per qualunque motivo l'env var non è stata iniettata a build-time,
// NON vogliamo fallback silenzioso alla produzione → errore esplicito.
if (extra?.ollenyaTestmemoria === true && !envBackendUrl) {
  throw new Error(
    "[backendUrl] Build testmemoria-ios richiede EXPO_PUBLIC_BACKEND_URL. Nessun fallback a produzione consentito."
  );
}

export const KODA_BACKEND_URL = envBackendUrl
  ? envBackendUrl.replace(/\/$/, "")
  : extra?.ollenyaLocalMemoryReview === true
  ? (extra.ollenyaMemoryReviewBackend || "http://localhost:8001")
  : "https://koda-backend-production-4a34.up.railway.app";

/**
 * Costruisce l'URL WebSocket per l'endpoint /api/voice/stream.
 * Fa la sostituzione http(s):// → ws(s):// e appende il path.
 */
export function kodaBackendWsUrl(path: string = "/api/voice/stream"): string {
  const base = KODA_BACKEND_URL.replace(/^http/i, "ws").replace(/\/$/, "");
  return `${base}${path.startsWith("/") ? path : `/${path}`}`;
}

/**
 * Costruisce un URL HTTP per un path REST.
 */
export function kodaBackendHttpUrl(path: string): string {
  const base = KODA_BACKEND_URL.replace(/\/$/, "");
  return `${base}${path.startsWith("/") ? path : `/${path}`}`;
}
