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

// === Backend URL — Priorità lettura (v70.22 post-fix 2026-11-26) ============
// COMPORTAMENTO v70.19 RIPRISTINATO: Emergent SOVRASCRIVE `/frontend/.env` al
// momento di Publish con il proprio dominio preview (`app-finder-408.preview.
// emergentagent.com`), rompendo la build iOS 1.0.328 su TestFlight (zero
// richieste a Railway, HTTP 520 da Cloudflare edge Emergent).
//
// Fix chirurgico:
//  1) NON leggiamo più `process.env.EXPO_PUBLIC_BACKEND_URL` (canale Emergent).
//  2) Leggiamo SOLO `extra.EXPO_BACKEND_URL` iniettato da `app.config.js`
//     (canale non toccato da Emergent; usato solo per modalità testmemoria).
//  3) Scartiamo QUALSIASI valore che contenga `.emergentagent.com` o
//     `.emergent.host` (safeguard: se Emergent trovasse un modo di
//     iniettare l'URL preview anche in extra, non lo accettiamo).
//  4) Fallback: Railway produzione hardcoded.
const RAILWAY_PROD_URL = "https://koda-backend-production-4a34.up.railway.app";

function isEmergentHost(url: string): boolean {
  return /\.(emergentagent\.com|emergent\.host)/i.test(url);
}

const extra = Constants.expoConfig?.extra as any;
const extraBackend = typeof extra?.EXPO_BACKEND_URL === "string"
  ? extra.EXPO_BACKEND_URL : undefined;

// Safeguard: se extra.EXPO_BACKEND_URL dovesse contenere un dominio Emergent
// (preview sandbox), lo scartiamo e ignoriamo anche il flag testmemoria.
const safeExtraBackend = extraBackend && !isEmergentHost(extraBackend)
  ? extraBackend : undefined;

// v70.22 guard: in build 'testmemoria-ios' extra.EXPO_BACKEND_URL DEVE essere
// valido (non Emergent). Se rotto → errore esplicito, no fallback a prod.
if (extra?.ollenyaTestmemoria === true && !safeExtraBackend) {
  throw new Error(
    "[backendUrl] Build testmemoria-ios richiede extra.EXPO_BACKEND_URL valido " +
    "(non dominio Emergent). Nessun fallback a produzione consentito."
  );
}

export const KODA_BACKEND_URL = (safeExtraBackend
  ? safeExtraBackend
  : extra?.ollenyaLocalMemoryReview === true
  ? (extra.ollenyaMemoryReviewBackend || "http://localhost:8001")
  : RAILWAY_PROD_URL).replace(/\/$/, "");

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
