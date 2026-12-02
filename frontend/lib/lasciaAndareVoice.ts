/**
 * lasciaAndareVoice.ts — playback delle frasi di presenza per la Stanza dello Sfogo.
 *
 * VINCOLO ARCHITETTURALE: la modalità "Lascia andare" ha rete zero durante
 * la sessione utente (nessun fetch, nessun WebSocket, nessuna chiamata a
 * ElevenLabs a runtime). Le frasi di apertura e chiusura sono quindi
 * pre-registrate e bundled con l'app tramite require() statico.
 *
 * Frasi (identiche per entrambe le voci — forma neutra):
 *   - Apertura: "Prenditi il tuo tempo."
 *   - Chiusura: "Grazie per averlo lasciato andare."
 *
 * File generati una volta con /app/frontend/scripts/generate-lascia-andare-audio.js
 * usando ElevenLabs Flash v2.5 + le stesse voci custom del path conversazionale
 * (Cielo POuqf18…, Vento ll9WG7P…).
 *
 * API:
 *   - playOpenPhrase(voice)  → Promise<void>  (risolve al termine playback)
 *   - playClosePhrase(voice) → Promise<void>  (risolve al termine playback)
 *   - stopAll()              → cancella eventuale playback in corso (idempotente)
 *
 * Ogni play crea un nuovo AudioPlayer (SharedObject) e lo rilascia via
 * remove() a fine playback, per non lasciare risorse audio pending.
 * Timeout di sicurezza a 5s (le frasi durano ~1-1.5s).
 */

import { createAudioPlayer, AudioPlayer } from "expo-audio";

// ============================================================================
// Bundle assets (require statico — Metro li impacchetta a build-time)
// ============================================================================
// Nota: NON usare percorsi dinamici tipo require(`../assets/sounds/${key}.mp3`)
// perché Metro NON risolve template literal a build-time.
// === INWORLD A/B — asset risolti via dispatcher (Fabio 2026-10) ============
// Il dispatcher legge SecureStore (ollenya_tts_provider_dev) e sceglie
// cartella `lascia-andare/` o `lascia-andare-inworld/`. Vento resta
// SEMPRE su ElevenLabs (fase 1, Inworld solo Cielo).
import { getIntroAsset } from "./introAssetProvider";
// RC16.10 — risolti AL MOMENTO della riproduzione, non al caricamento del
// modulo: prima il provider veniva letto all'avvio (SecureStore non ancora
// pronto) → restava ElevenLabs anche con il selettore su Inworld.
// RC16.12 — provider risolto dalla schermata (preferenza server appena
// letta) e passato esplicitamente: niente dipendenza dalla cache locale.
let laProvider: string | null = null;
export function setLasciaAndareProvider(p: string | null) {
  laProvider = p;
}
// Voci Inworld disponibili come asset pre-registrati. Quando la voce
// maschile Inworld sarà approvata basterà aggiungere "vento" qui e i file
// in introAssetProvider (INWORLD.la_open_vento / la_close_vento).
const INWORLD_READY_VOICES = new Set(["cielo"]);
function resolve(key: "la_open_cielo" | "la_open_vento" | "la_close_cielo" | "la_close_vento") {
  const voice = key.endsWith("vento") ? "vento" : "cielo";
  const requested = laProvider || "cache";
  const asset = getIntroAsset(key, laProvider);
  const used = laProvider === "inworld" && INWORLD_READY_VOICES.has(voice) ? "inworld" : (laProvider === "inworld" ? "elevenlabs(fallback: voce non ancora Inworld)" : (laProvider || "cache"));
  console.log(`[OLLENYA_LA_VOICE] key=${key} provider_requested=${requested} asset=${used}`);
  return asset;
}
const openCielo = () => resolve("la_open_cielo");
const openVento = () => resolve("la_open_vento");
const closeCielo = () => resolve("la_close_cielo");
const closeVento = () => resolve("la_close_vento");

// === SPEC 2026-08-21 (Fabio) — Clip narrative firstBoot V3 =================
// Risolte al momento della riproduzione (prima erano fissate al load del
// modulo, prima di conoscere il provider).
const firstBootCuoreClip = () => getIntroAsset("la_cuore", laProvider);
const firstBootProvaloClip = () => getIntroAsset("la_provalo", laProvider);

// ============================================================================
// Mapping voice → asset
// ============================================================================
// La UI e il backend usano "aria" (Cielo, femminile) e "theo" (Vento,
// maschile) come chiavi canoniche (vedi app/index.tsx VOICE_ID_TO_KODA_VOICE
// e OllenyaIntro.tsx). Accettiamo anche gli alias storici "cielo"/"vento"/"echo"
// per robustezza. Fallback a Cielo se voce non riconosciuta o assente.
export type LasciaAndareVoice = "aria" | "theo" | "cielo" | "vento" | "echo" | string | null | undefined;

function pickOpenAsset(voice: LasciaAndareVoice) {
  const v = (voice || "").toString().toLowerCase();
  // "theo" è il valore canonico del backend per la voce maschile Vento
  if (v === "vento" || v === "echo" || v === "theo") return openVento();
  return openCielo(); // default (aria/cielo/qualsiasi altro)
}

function pickCloseAsset(voice: LasciaAndareVoice) {
  const v = (voice || "").toString().toLowerCase();
  if (v === "vento" || v === "echo" || v === "theo") return closeVento();
  return closeCielo();
}

// ============================================================================
// Runtime state (singleton per teardown pulito)
// ============================================================================
let currentPlayer: AudioPlayer | null = null;

/**
 * Rilascia il player corrente in modo idempotente.
 * Chiamato al termine naturale del playback O forzatamente da stopAll().
 */
function releaseCurrent() {
  const p = currentPlayer;
  currentPlayer = null;
  if (!p) return;
  try {
    try { p.pause(); } catch {}
    // @ts-ignore - remove() esiste su AudioPlayer ma non sempre tipizzato
    if (typeof p.remove === "function") {
      // @ts-ignore
      p.remove();
    }
  } catch {}
}

/**
 * Play interno — crea un AudioPlayer, avvia il playback, e ritorna una
 * Promise che si risolve quando il playback termina (o timeout 5s).
 * Sostituisce eventuale player in corso.
 */
function playAndWait(source: number, timeoutMs: number = 5000): Promise<void> {
  return new Promise((resolve) => {
    // Ferma eventuale playback precedente (raro: apertura+chiusura non
    // si sovrappongono mai, ma difensivo)
    releaseCurrent();

    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      releaseCurrent();
      resolve();
    };

    // Timeout hard di sicurezza (default 5s; alcune clip narrative firstBoot
    // durano ~10s quindi il chiamante può passare un valore più alto)
    const safetyTimer = setTimeout(finish, timeoutMs);

    try {
      const player = createAudioPlayer(source, { updateInterval: 100 });
      currentPlayer = player;

      // Listener sul playback: didJustFinish è l'unica via di completamento OK
      try {
        // @ts-ignore - addListener esiste ma il tipo può variare tra versioni
        player.addListener("playbackStatusUpdate", (st: any) => {
          if (done) return;
          if (st?.didJustFinish) {
            clearTimeout(safetyTimer);
            finish();
          }
        });
      } catch {}

      // Volume pieno (voce di Ollenya deve essere ben udibile)
      try {
        // @ts-ignore
        if (typeof player.volume === "number") {
          // @ts-ignore
          player.volume = 1.0;
        }
      } catch {}

      try {
        player.play();
      } catch (e) {
        console.warn("[lasciaAndareVoice] play() failed:", e);
        clearTimeout(safetyTimer);
        finish();
      }
    } catch (e) {
      console.warn("[lasciaAndareVoice] createAudioPlayer failed:", e);
      clearTimeout(safetyTimer);
      finish();
    }
  });
}

/**
 * Riproduce la frase di apertura ("Prenditi il tuo tempo.") con la voce
 * indicata. Ritorna quando l'audio termina naturalmente.
 */
export function playOpenPhrase(voice: LasciaAndareVoice): Promise<void> {
  return playAndWait(pickOpenAsset(voice));
}

/**
 * Riproduce la frase di chiusura ("Grazie per averlo lasciato andare.")
 * con la voce indicata. Ritorna quando l'audio termina naturalmente.
 */
export function playClosePhrase(voice: LasciaAndareVoice): Promise<void> {
  return playAndWait(pickCloseAsset(voice));
}

/**
 * Ferma qualsiasi playback in corso e rilascia le risorse.
 * Idempotente. Chiamato in cleanup di sicurezza durante teardown.
 */
export function stopAll(): void {
  releaseCurrent();
}

/**
 * === SPEC 2026-08-21 (Fabio) — SEQUENZA NARRATIVA FIRSTBOOT V3 ===
 * Riproduce in successione BLOCCANTE le due clip narrative
 * dell'ingresso in Lascia Andare al PRIMO boot:
 *   1. la_cuore-cielo.mp3
 *      "Questo è il mio cuore, è tuo… qui puoi dire tutto quello che
 *       vuoi senza usare i freni né limiti, qui sei adesso nel tuo
 *       spazio dove nessuno ti può sentire."
 *   2. la_provalo-cielo.mp3
 *      "Provalo."
 *
 * La Promise si risolve solo quando la seconda clip termina naturalmente
 * (o hitta il timeout di sicurezza). Il chiamante (app/lascia-andare.tsx)
 * usa questo per gating: X invisibile e mic disattivato finché non
 * risolve.
 *
 * Timeout di sicurezza per clip:
 *   - la_cuore: 15s (clip più lunga ~10-12s, margine ampio)
 *   - la_provalo: 5s (clip brevissima ~0.7s)
 *
 * Nessun fallback silenzioso: se la clip fallisce, la Promise si risolve
 * comunque via safety timeout (non blocca l'utente in eterno), ma il
 * fallimento viene loggato → visibile in Sentry.
 */
export async function playFirstBootIntroSequence(): Promise<void> {
  try {
    await playAndWait(firstBootCuoreClip(), 15000);
    await playAndWait(firstBootProvaloClip(), 5000);
  } catch (e) {
    console.warn("[lasciaAndareVoice] firstBoot intro sequence failed:", e);
  }
}
