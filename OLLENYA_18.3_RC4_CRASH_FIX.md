# Ollenya 18.3-rc4 — Fix crash TestFlight launch

**Commit:** `a3903489`
**Build precedente (rc3 che crasha):** `2e679ab4`
**Data:** 2026-11-27

## Stato onesto

**Non ho il crash report iOS.** Non ho accesso ad App Store Connect né ai dSYM
simbolicati del vostro account. Ho chiamato `send_to_deployer` in modalità
debug per vedere se la pipeline Emergent può recuperare log della build o
evidenze lato produzione; la sua risposta non è ancora rientrata quando ho
scritto questo documento. Procedo comunque alla **correzione strutturale**
perché la causa più probabile si può neutralizzare *a prescindere* da quale
sia la riga esatta che ha crashato.

## Perché rc3 può crashare al launch

Il commit rc3 ha aggiunto in `frontend/app/index.tsx`:

```ts
import { runDeviceIntelligenceTurn, isDeviceIntelligenceActive,
         runDeviceIntelligenceDiagnostics } from "../src/deviceIntelligence";
```

Questo import statico forza Metro a:

1. Caricare `src/deviceIntelligence/index.ts` al load di `app/index.tsx`.
2. Risolvere `export {runDeviceIntelligenceDiagnostics} from './diagnostics';`.
3. Includere `diagnostics.native.ts` nel graph di bundle.
4. Eseguire gli **import top-level** di `diagnostics.native.ts`:
   - `import {Platform} from 'react-native'` (safe)
   - `import {acoustic} from './adapters/acousticNativeBridge'` (già incluso)
5. Metro fa anche **static graph analysis** sulle `await import(...)` che
   sono dentro alle funzioni:
   - `await import('expo-sqlite')`
   - `await import('expo-crypto')`
   - `await import('expo-secure-store')`
   - `await import('expo-file-system')`

Anche se *logicamente* questi `import()` sono deferred, Metro li aggiunge
al dependency graph e il bundle iOS include il bootstrap di questi moduli.
In Hermes release, uno qualsiasi di questi bootstrap che solleva un'eccezione
non catturabile fa crashare la VM **prima** che React monti.

La `useEffect` in rc3 era sì wrappata in try/catch, ma il crash (se avviene)
è **al module-load**, non alla chiamata della funzione.

## Correzione in rc4

### 1. Nessun import statico della diagnostica

`src/deviceIntelligence/index.ts`: **rimossa** la riesportazione di
`runDeviceIntelligenceDiagnostics`. Resta solo l'export dei **type**
(zero costo a runtime).

### 2. Platform dispatcher bulletproof

Nuovo `src/deviceIntelligence/diagnostics.ts` (plain file, per tsc + Metro):

```ts
export async function runDeviceIntelligenceDiagnostics(): Promise<DiagReport> {
  try {
    if (Platform.OS === 'web') return noopReport('web', '...');
    const impl: any = await import('./diagnosticsNativeImpl').catch(() => null);
    const fn = impl?.runNativeDiagnostics;
    if (typeof fn !== 'function') return noopReport(Platform.OS, '...');
    const report = await fn();
    return report as DiagReport;
  } catch (e: any) {
    return noopReport(Platform.OS, `diag threw: ${e?.message || e}`);
  }
}
```

- Nessun import statico di `expo-sqlite`, `expo-crypto`, `requireOptionalNativeModule`, `acoustic`.
- Il dynamic import rejecta silenziosamente in `.catch(()=>null)`.
- Se il module nativo throwa durante bootstrap, viene degradato a `noopReport`.

### 3. File platform-specific rinominati

```
diagnostics.native.ts   →  diagnosticsNativeImpl.native.ts
diagnostics.web.ts      →  diagnosticsNativeImpl.web.ts
+ nuovo stub            diagnosticsNativeImpl.ts (solo per tsc)
```

Export rinominata da `runDeviceIntelligenceDiagnostics` a
`runNativeDiagnostics` — il nome pubblico ora è esclusivamente sul plain
`diagnostics.ts`.

Ogni check in `diagnosticsNativeImpl.native.ts` ha un `.catch()` esterno
aggiuntivo in `Promise.all([...])`.

### 4. useEffect in `app/index.tsx` 100% lazy + deferred

```ts
useEffect(() => {
  if (Platform.OS === 'web') return;
  if ((global as any).__ollenyaDiagRan) return;
  let cancelled = false;
  const schedule = () => {
    if (cancelled) return;
    (async () => {
      try {
        if ((global as any).__ollenyaDiagRan) return;
        (global as any).__ollenyaDiagRan = true;
        if (!isDeviceIntelligenceActive()) return;
        const mod: any = await import("../src/deviceIntelligence/diagnostics")
          .catch(() => null);
        const fn = mod?.runDeviceIntelligenceDiagnostics;
        if (typeof fn !== 'function') return;
        const report = await fn();
        ...
      } catch (e: any) {
        try { console.warn(...) } catch {}
      }
    })();
  };
  const t = setTimeout(() => {
    try {
      const { InteractionManager } = require("react-native");
      InteractionManager.runAfterInteractions(schedule);
    } catch {
      schedule();
    }
  }, 3000);
  return () => {
    cancelled = true;
    try { clearTimeout(t); } catch {}
  };
}, []);
```

- Zero import statici.
- 3 secondi di delay dopo il primo paint.
- `InteractionManager.runAfterInteractions` → dopo qualunque animazione.
- Triplo try/catch.
- Cleanup su unmount (cancella il timeout + flag).

### 5. Buildtag → `rc4` con `DIAG_DEFERRED_BULLETPROOF`

---

## Che cosa NON ho modificato

- `app.json`, `package.json`, `yarn.lock`, `eas.json`, `app.config.js`.
- Codice nativo (Swift, Kotlin, podspec, Gradle).
- Railway, MongoDB, credenziali, account, abbonamenti.
- UI, branding, bundle id, identity.
- Routing PTT→DI, continuità audio, metriche, test backend (tutto preservato da rc3).

Il native build di rc4 ha **gli stessi binari** di rc3; cambia solo il JS
bundle.

---

## Tests

- Backend `pytest tests/device_intelligence/` → **33 passed in 0.43s**
  (stessi 24 preesistenti + 9 nuovi di rc3).
- `tsc` sul DI: zero errori sui file nuovi.
- Expo bundle iOS: carica senza errori a `/node_modules/expo-router/entry.bundle?platform=ios`.
- Expo bundle web: rotto PRE-ESISTENTE (via `localMemoryNative → expo-sqlite`),
  non introdotto da rc3/rc4.

---

## Cosa serve prima della prossima build

1. **Attendo risposta da `send_to_deployer debug`** con eventuale crash
   report. Se mostra lo stack del crash rc3, confermo o escludo la mia
   ipotesi.
2. **Autorizzazione utente a nuova build TestFlight.** Non la avvio io.

Se la risposta del deployer mostra stack completamente diverso (p.es.
crash in un modulo nativo che io non sto toccando), rivedo la causa
radice prima di ri-pubblicare.

---

## Mitigazione lato utente nel frattempo

L'app TestFlight rc3 **resta installata** e crasha. Fino alla prossima
build, il workaround è installare di nuovo la build precedente che si
apriva (1.0.329). Non ho rimosso nessun dato né account, quindi la
memoria conversazionale remota e la sottoscrizione restano invariate.
