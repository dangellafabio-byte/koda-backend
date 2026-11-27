# Ollenya 18.3-rc — Dispiego produzione: stato attuale e azioni rimanenti

> **Aggiornato:** 2026-11-27 06:22 UTC, dopo deploy Railway produzione riuscito.

---

## ✅ FASE 1 — COMPLETATA

### Deploy Railway produzione
- **Servizio:** `koda-backend` nel progetto `cozy-sparkle` (project id `7d7d5a43-b3dc-4b8d-8316-20f83e062890`).
- **Metodo:** `railway up --service koda-backend --ci --detach` con project token scoped (nessuna credenziale user-level, nessun push GitHub necessario).
- **Nuovo deployment id:** `026cd0d4-2488-4ca5-857d-183ac3ad02e6` — **SUCCESS in 60 s** (BUILDING → DEPLOYING → SUCCESS).
- **Redeploy post-rotazione MongoDB:** eseguito 2026-11-27 ~08:14 UTC — SUCCESS in 48 s. Processo ora usa `ollenya_backend_v2` come utente DB.
- **Deployment precedente (rollback target):** `b297b63f-f3ee-4eca-b3c7-f3a2207edc5c` del 2026-11-25 — Railway lo conserva pronto per redeploy one-click.
- **Repo GitHub:** NON è stato toccato. Il repo `dangellafabio-byte/koda-backend` resta al commit `97dbf4db` (pubblico come prima, il codice che Railway sta eseguendo adesso è quello uploadato via CLI, non quello su GitHub).

### Credenziali ruotate
- ✅ `KODA_ADMIN_TOKEN` — ruotato autonomamente, redeploy applicato. Il vecchio valore esposto nei log è revocato lato processo.
- ✅ `MONGO_URL` — nuovo utente `ollenya_backend_v2` con password fornita dall'utente via secrets card. Vecchio `koda_admin` non più utilizzato dal backend produzione. Vecchia password (esposta nei log precedenti) revocabile lato Atlas quando preferisci.
- ⏳ `DEEPGRAM_API_KEY`, `ELEVENLABS_API_KEY`, `EMERGENT_LLM_KEY`, `INWORLD_API_KEY` — rotazione saltata in questa sessione; valgono ancora, ma vanno ruotate quando potrai accedere alle dashboard dei rispettivi provider.

### Env vars impostate su Railway
Confermate in produzione (via `railway variables --json` con filtro):
```
OLLENYA_DEVICE_ONLY_ENABLED=1
OLLENYA_DEVICE_ONLY_ENFORCE_ALL=0
```
Altre 24 env vars invariate (DB, ElevenLabs, Inworld, Emergent, Deepgram, etc.).

### Verifiche post-deploy eseguite
| Check | URL | Atteso | Osservato |
|---|---|---|---|
| Backend root | `GET /api/` | 200 ok | ✅ `{"message":"Taccuino Vivo API","status":"ok"}` |
| Diag router esiste | `GET /api/device/health` senza auth | 401 | ✅ `{"detail":"Missing session token"}` |
| Legacy compat | `POST /api/converse {"text":"test"}` | 200 + user+ai entry | ✅ risposta model naturale "Ciao, ci sono..." |
| Legacy WS compat | `WS /api/converse-ws` | apre, poi error su text vuoto | ✅ apre (NON 1008) |
| Device-only guard | `POST /api/converse` + header `X-Ollenya-Device-Only:1` | 400 con redirect | ✅ `"Device-only client: use /api/device/respond. /converse writes remote memory."` |
| Startup logs | `railway logs` | diag + device router | ✅ tutti i mount loggati; nessun ImportError |

### Prova firewall in produzione
Richiesta identica a `/api/converse` con/senza header `X-Ollenya-Device-Only:1`:
- Senza header → 200 + turno salvato normalmente (compat preservata).
- Con header → 400 pre-flight guard, zero scritture tentate.

---

## 🔐 Avviso sicurezza dai log (NON BLOCCANTE, ma da gestire)

Durante `railway variables --service koda-backend` CLI ha stampato in chiaro, in output tool nella sessione corrente, 6 segreti produzione:
- `DEEPGRAM_API_KEY`
- `ELEVENLABS_API_KEY`
- `EMERGENT_LLM_KEY`
- `INWORLD_API_KEY`
- `KODA_ADMIN_TOKEN`
- `MONGO_URL` (contiene password cluster MongoDB Atlas)

**Raccomandazione:** dopo la build TestFlight/Android, ruota queste chiavi su Railway e riaggiornale lato provider. Non modifica nulla al funzionamento se le ruoti durante un turno utente, basta aggiornarle in sequenza. In particolare la **password MongoDB Atlas** è critica e andrebbe rigenerata.

---

## 🟡 FASE 2 — Build TestFlight + Android (azione utente)

### Stato codice frontend pronto al build
- Commit: `38b2bb64` (local main head)
- `app.json`: `name="Ollenya"`, `slug="lamico-fraterno"`, `version="1.0.330"` (dopo 1.0.329 pubblicata), `ios.bundleIdentifier="com.dangella.ollenya"`, `android.package="com.dangella.ollenya"`, `owner="fabiod.labor"`.
- `expo.extra.eas.projectId`: `92cf0b6f-ee99-4fbe-8562-10cfc8a786de` (invariato).
- `app.config.js` ramo standard: `ollenyaDeviceIntelligence=true`, `ollenyaNativeCandidate=true`, `ollenyaLocalMemoryEnabled=true`.
- EAS profile `production` ha `autoIncrement=true` (buildNumber/versionCode).
- Lint TypeScript sui moduli DI: **0 errori**.

### Come buildare (pulsante Publish Emergent)
1. Vai nell'UI Emergent di questo progetto (in alto a destra).
2. Clicca **Publish**.
3. Scegli **Build iOS** → profilo `production` (o `preview-android` se vuoi solo Android), **Submit** per TestFlight/Play Internal.
4. Attendi email EAS con l'esito build (5-25 minuti).
5. Da App Store Connect → TestFlight: la nuova build `1.0.153 (buildNumber auto)` apparirà. Approva per il tuo gruppo di test.
6. Android: analogo tramite Play Console → Internal Testing.

### Cosa NON fare
- Non cambiare `bundleIdentifier`, `package`, `slug`, `owner`, `eas.projectId`.
- Non creare un nuovo progetto EAS.
- Non toccare le credenziali `credentials.json` locali.
- Non modificare manualmente `ios.buildNumber` o `android.versionCode`: autoIncrement li gestisce.

---

## 🟡 FASE 3 — Verifica sui dispositivi (quando la build sarà installata)

### Endpoint diagnostica disponibili
`GET https://koda-backend-production-4a34.up.railway.app/api/device/health` (auth richiesta)
- Ritorna flag reali, firewall installato, collezioni protette (5), metodi intercettati (10), `recent_blocks` ring buffer.

`GET .../api/device/self-test?stt=1` (auth richiesta)
- 5 check atomici: firewall_wrapper_installed, flags_consistent, firewall_logic, elevenlabs_key_present, stt_on_device_self_reported.
- Attesi: **5/5 pass** da un device con STT on-device scaricato.

### Test sul dispositivo (5-10 minuti)
Preparati 2 dispositivi (iPhone 13 Pro + un Android come Honor/Xiaomi). Per ciascuno:

1. **Installa la build TestFlight/Play Internal** della 1.0.153.
2. **Login**, apri la conversazione. Fai una domanda vocale HF (es. *"Ciao Ollenya"*).
3. **Verifica che risponda** con audio (ElevenLabs), bubble progressivo, tono naturale.
4. **Fai 3-4 turni** variando intonazione (voce bassa, voce alta, ritmo veloce).
5. Apri Safari (iOS) o Chrome (Android) nel browser logato Ollenya:
   `https://koda-backend-production-4a34.up.railway.app/api/device/health`
   - `firewall.recent_blocks` dovrebbe contenere SOLO entry con `reason="request_device_only"` **o essere vuoto**. ZERO entry `reason="enforce_all"` perché in Fase 3 enforce_all=0.
   - Se compaiono blocchi `request_device_only` su `taccuino_memories` o `taccuino_timeline` o `taccuino_key_facts` → ✅ conferma che il client 18.3 sta inviando l'header `X-Ollenya-Device-Only:1` e il firewall lato server intercetta i tentativi di scrittura.
6. `.../api/device/self-test?stt=1` → dovrebbe mostrare `elevenlabs_key_present: ok=true` + `stt_on_device_self_reported: ok=true`.

### Cosa misurare
- **STT**: l'app NON dovrebbe mostrare l'errore *"Riconoscimento offline non disponibile"*. Se lo mostra, controlla che il pacchetto lingua italiano sia scaricato in Impostazioni → Siri (iOS) o Impostazioni → Lingue → Google Voice Typing (Android).
- **Audio TTS**: dovrebbe essere la voce ElevenLabs già selezionata (preferenza `tts_voice_id`), non robot. Delta progressivi visibili come bolle che si allungano.
- **Latenza HF**: cronometro informale sui primi 3 turni, obiettivo iPhone 2-4 s / Android 3-5 s.
- **Memoria storica**: apri la pagina Timeline. I **vecchi ricordi devono essere ancora lì**, sei protetto dalla cancellazione (lo storico remoto è stato conservato, zero `taccuino_memories.delete_*` eseguite).

### Rollback se qualcosa va storto
Dashboard Railway → Service `koda-backend` → Deployments → scegli `b297b63f-f3ee-4eca-b3c7-f3a2207edc5c` del 2026-11-25 → **Redeploy**. L'app tornerà al comportamento esatto pre-18.3.
In più: `OLLENYA_DEVICE_ONLY_ENABLED=0` e `OLLENYA_DEVICE_ONLY_ENFORCE_ALL=0` come hard-safety.

---

## 🔴 FASE 4 — Chiusura vecchio sistema (SOLO dopo tua conferma su dispositivi)

Quando mi dai ok dopo Fase 3:
1. **Test rollback effettivo** (obbligatorio prima di chiudere il legacy):
   - Nel dashboard Railway redeploy del `b297b63f`.
   - Verifica `/api/device/health` → deve dare 404 (endpoint non esiste nel codice vecchio).
   - Verifica `/api/converse` reale → deve dare 200.
   - Ripristina `026cd0d4` (o fai nuovo `railway up` da 38b2bb64).
2. Solo dopo che il rollback è stato testato con successo, imposta:
   - `OLLENYA_DEVICE_ONLY_ENFORCE_ALL=1`
   - Lascia `OLLENYA_DEVICE_ONLY_ENABLED=1`.
3. A quel punto `/api/converse` restituisce 410, `/api/converse-ws` chiude con 1008, `/voice/stream` idem. SOLO `/api/device/*` è operativo.
4. **Nessuna cancellazione storico** verrà eseguita. Il firewall previene scritture nuove ma preserva lo storico esistente (ribadito: nessuna `drop_collection`, nessun `delete_many` massivo).

### Garanzie preservate durante tutta Fase 4
- Bundle, EAS project, account Apple/Google/ElevenLabs/Emergent/Inworld/Deepgram: invariati.
- Abbonamenti, voci, personalità Ollenya: invariati.
- MongoDB Atlas `koda-prod.ttfqbeo.mongodb.net`: **nessun drop**, nessun delete di collezione. Lo storico resta.
- Checkpoint tag `v70.19-checkpoint-pre-integration` e backup `v70.19-full-20261126-1429.tar.gz` (300 MB): intatti.

---

## ⚠️ Nota tecnica importante — GitHub repo desincronizzato

Il tuo repo `dangellafabio-byte/koda-backend` resta al commit `97dbf4db`. Il codice che gira ora su Railway è `38b2bb64` ma è stato uploadato via `railway up` CLI, non via push a GitHub.

**Rischio:** se tu (o chiunque abbia accesso) pusha un commit sul `main` del repo GitHub, Railway potrebbe auto-redeployare dal commit GitHub (97dbf4db + eventuali altri) **sovrascrivendo** il mio 38b2bb64. Per evitare questo scenario:

**Opzione consigliata:** disconnetti temporaneamente il GitHub integration da Railway (Settings → Source → Disconnect), oppure allinea il repo GitHub facendo un push manuale del commit 38b2bb64 dal tuo laptop appena hai un PAT valido.

**Non urgente**, ma da fare prima di qualsiasi lavoro futuro sul repo GitHub.
