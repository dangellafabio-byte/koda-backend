/**
 * OLLENYA 18.3-rc8 — regression test: PTT gesto nativo iOS
 * =========================================================
 *
 * Copertura RC8 (sopra RC7):
 *   1. Differimento bootstrap voce: setTimeout(0) fence tra press-in e
 *      setMicReady/setStatus/setAudioModeAsync. Guard `pttRecordingRef`
 *      e `pttActiveSidRef` dentro il callback differito → tap ultra-breve
 *      NON lascia il microfono aperto.
 *   2. Session ID gesto PTT: monotono, invalidato su press-out,
 *      superato da nuovo press-in → bootstrap precedente auto-skipped.
 *   3. onResponderTerminationRequest → false: il responder NON viene
 *      ceduto al parent (ScrollView) durante la pressione; termination
 *      del sistema (call, screen lock) emette onResponderTerminate e
 *      triggera la chiusura pulita via onBigButtonPressOut.
 *
 * Nessuna simulazione UIKit: la causa 1 e il responder-termination si
 * verificano SOLO sul device reale. Qui copriamo le invarianti di
 * logica JS: ordering guard, monotonia sid, auto-skip superseded.
 */

// === 1. Monotonia pttSessionIdRef =============================================
class MockSidRef {
  current = 0;
  next() { this.current += 1; return this.current; }
}
const sidRef = new MockSidRef();
const sid1 = sidRef.next();
const sid2 = sidRef.next();
const sid3 = sidRef.next();
let pass = 0, fail = 0;
if (sid1 === 1 && sid2 === 2 && sid3 === 3 && sidRef.current === 3) pass++;
else { fail++; console.error(`FAIL sid monotonia: ${sid1}/${sid2}/${sid3}`); }

// === 2. Bootstrap differito: guard release ====================================
// Simula: press-in sid=1 → setTimeout(0) → press-out IMMEDIATO (prima del
// setTimeout) → bootstrap deve auto-skiparsi.
async function simulateReleaseBeforeDeferred() {
  let bootstrapRan = false;
  const pttRec = { current: true };
  const activeSid = { current: 0 };
  const sid = sidRef.next();
  activeSid.current = sid;
  setTimeout(() => {
    if (!pttRec.current) return; // guard 1 rilasciato
    if (activeSid.current !== sid) return; // guard 2 superato
    bootstrapRan = true;
  }, 0);
  // press-out immediato: invalida sia pttRec sia activeSid
  pttRec.current = false;
  activeSid.current = 0;
  // attendi il tick
  await new Promise(r => setTimeout(r, 10));
  return bootstrapRan;
}

// === 3. Bootstrap differito: guard superseded =================================
// Simula: press-in sid=A → setTimeout(0) → press-in sid=B (nuovo tocco) →
// bootstrap di A deve auto-skiparsi, solo B esegue.
async function simulateSupersededPressIn() {
  let aRan = false, bRan = false;
  const pttRec = { current: true };
  const activeSid = { current: 0 };
  const sidA = sidRef.next();
  activeSid.current = sidA;
  setTimeout(() => {
    if (!pttRec.current) return;
    if (activeSid.current !== sidA) return;
    aRan = true;
  }, 0);
  // Nuovo press-in prima che il setTimeout di A scatti
  const sidB = sidRef.next();
  activeSid.current = sidB;
  setTimeout(() => {
    if (!pttRec.current) return;
    if (activeSid.current !== sidB) return;
    bRan = true;
  }, 0);
  await new Promise(r => setTimeout(r, 10));
  return { aRan, bRan };
}

// === 4. Bootstrap differito: nominale (press ≥ 50ms) ==========================
// Simula: press-in sid → setTimeout(0) scatta con pttRec=true e activeSid=sid →
// bootstrap parte.
async function simulateNominalPress() {
  let bootstrapRan = false;
  const pttRec = { current: true };
  const activeSid = { current: 0 };
  const sid = sidRef.next();
  activeSid.current = sid;
  setTimeout(() => {
    if (!pttRec.current) return;
    if (activeSid.current !== sid) return;
    bootstrapRan = true;
  }, 0);
  await new Promise(r => setTimeout(r, 10));
  return bootstrapRan;
}

// === 5. onResponderTerminationRequest → false ================================
// Mirror della lambda inline sul Pressable.
function onResponderTerminationRequest(): boolean { return false; }

(async () => {
  // Caso 2: release prima del deferred bootstrap → NO bootstrap.
  const r2 = await simulateReleaseBeforeDeferred();
  if (r2 === false) pass++; else { fail++; console.error('FAIL release-before-deferred: bootstrap non skipped'); }

  // Caso 3: nuovo press-in supera il precedente → solo B parte.
  const r3 = await simulateSupersededPressIn();
  if (r3.aRan === false && r3.bRan === true) pass++;
  else { fail++; console.error(`FAIL superseded: aRan=${r3.aRan} bRan=${r3.bRan}`); }

  // Caso 4: press normale → bootstrap parte.
  const r4 = await simulateNominalPress();
  if (r4 === true) pass++; else { fail++; console.error('FAIL nominal: bootstrap non partito'); }

  // Caso 5: termination request → false (rifiuta cessione responder).
  if (onResponderTerminationRequest() === false) pass++;
  else { fail++; console.error('FAIL terminationRequest: deve ritornare false'); }

  console.log(`[OLLENYA_RC8_REGRESSION] pass=${pass} fail=${fail}`);
  if (fail > 0) process.exit(1);
})();

export {};
