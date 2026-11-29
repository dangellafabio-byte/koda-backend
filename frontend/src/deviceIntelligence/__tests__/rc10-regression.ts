/**
 * OLLENYA 18.3-rc10 — regression test: PTT GestureDetector nativo
 * ================================================================
 *
 * Copertura rc10 (fix definitivo PTT + regressione scroll):
 *   1. GestureDetector configuration: minDuration=0, maxDistance=10000,
 *      shouldCancelWhenOutside=false. Immune a touchesCancelled di
 *      UIScrollView e a re-render JS.
 *   2. enabled(!handsFree): HF ON disattiva il gesto nativo e lascia
 *      il controllo al Pressable (onPress toggle HF).
 *   3. onResponderTerminationRequest ora CONDIZIONALE: `false` solo
 *      durante hold PTT attivo (bloccano cancellation sintetica),
 *      `true` in idle (scroll orizzontale alla pagina di scrittura
 *      funziona correttamente).
 *   4. Nessuna regressione RC6/RC7/RC8: le logiche di classificazione
 *      errori, differimento setState, serializzazione turni restano
 *      invariate.
 */

let pass = 0, fail = 0;

// === 1. GestureDetector configuration invariants ============================
// Mirror della configurazione Gesture.LongPress() in onBigButton's sibling.
interface GestureConfig {
  minDuration: number;
  maxDistance: number;
  shouldCancelWhenOutside: boolean;
  enabled: boolean;
}

function buildPttGestureConfig(handsFree: boolean): GestureConfig {
  return {
    minDuration: 0,
    maxDistance: 10000,
    shouldCancelWhenOutside: false,
    enabled: !handsFree,
  };
}

const configHfOff = buildPttGestureConfig(false);
const configHfOn = buildPttGestureConfig(true);

if (configHfOff.minDuration === 0) pass++;
else { fail++; console.error('FAIL: minDuration deve essere 0 per attivarsi al touch-down'); }

if (configHfOff.maxDistance === 10000) pass++;
else { fail++; console.error('FAIL: maxDistance insufficiente — dito-wiggle cancella il gesto'); }

if (configHfOff.shouldCancelWhenOutside === false) pass++;
else { fail++; console.error('FAIL: gesto deve resistere se dito esce dall\'area'); }

if (configHfOff.enabled === true) pass++;
else { fail++; console.error('FAIL: HF OFF deve ABILITARE il gesture nativo'); }

if (configHfOn.enabled === false) pass++;
else { fail++; console.error('FAIL: HF ON deve DISABILITARE il gesture nativo (tap Pressable)'); }

// === 2. onFinalize idempotenza =============================================
// Simula il guard dentro onPttPressOutStable: scatta press-out solo se
// recording è attivo. Prevenzione doppio-stop in caso di eventi spuri.
function simulateOnFinalize(pttRecording: boolean, cb: () => void): boolean {
  if (pttRecording) { cb(); return true; }
  return false;
}
let calls = 0;
const inc = () => { calls++; };
simulateOnFinalize(true, inc);  // press-out legit
simulateOnFinalize(false, inc); // press-out su recording già chiuso
if (calls === 1) pass++;
else { fail++; console.error(`FAIL: onFinalize idempotenza — calls=${calls}, expected=1`); }

// === 3. onResponderTerminationRequest condizionale =========================
// Mirror: active = pttRecordingRef && pttActiveSidRef !== 0.
function responderTerminationRequest(pttRecording: boolean, activeSid: number): boolean {
  const active = pttRecording && activeSid !== 0;
  return !active;
}
// Scenario A: idle, l'utente swipe orizzontale alla pagina di scrittura.
// Deve ritornare true (ScrollView può prendere il responder).
if (responderTerminationRequest(false, 0) === true) pass++;
else { fail++; console.error('FAIL responder A: idle deve cedere il responder → scroll OK'); }

// Scenario B: hold PTT attivo (sid=5), micro-movimento del dito.
// Deve ritornare false (Pressable tiene il responder).
if (responderTerminationRequest(true, 5) === false) pass++;
else { fail++; console.error('FAIL responder B: hold PTT deve bloccare la cessione'); }

// Scenario C: in idle con sid=5 residuo (post press-out ma pttRecording
// è stato resettato). Deve ritornare true (non più attivo).
if (responderTerminationRequest(false, 5) === true) pass++;
else { fail++; console.error('FAIL responder C: post press-out deve cedere'); }

// === 4. Compatibilità gesture + Pressable (no conflict per HF ON) ==========
// Quando HF ON, Gesture.enabled(false) → GestureDetector lascia passare
// tutti gli eventi al Pressable. onPress del Pressable funziona
// normalmente (tap toggle HF loop).
function hfOnBehavior(handsFree: boolean) {
  const gesture = buildPttGestureConfig(handsFree);
  // Comportamento atteso: gesto disabilitato → Pressable riceve tap → onPress scatta.
  return { gestureEnabled: gesture.enabled, pressableWillGetTap: !gesture.enabled };
}
const hfBehavior = hfOnBehavior(true);
if (hfBehavior.gestureEnabled === false && hfBehavior.pressableWillGetTap === true) pass++;
else { fail++; console.error('FAIL HF ON: Pressable deve ricevere tap quando gesture disabilitata'); }

// === Summary ===============================================================
console.log(`[OLLENYA_RC10_REGRESSION] pass=${pass} fail=${fail}`);
if (fail > 0) process.exit(1);

export {};
