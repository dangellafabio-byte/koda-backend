# Ollenya 18.3-rc → Deploy Railway: procedura operativa

> **Stato precedente al deploy:** backend Railway produzione al commit `97dbf4db`.
> **Commit da distribuire:** `c6a495ad` (già nel repo locale `/app`, mai pushato per via dell'auth GitHub fallita — vedi bloccante al termine di questo documento).
> **Checkpoint integrity preservato:** tag `v70.19-checkpoint-pre-integration`, backup `/root/ollenya-backups/v70.19-full-20261126-1429.tar.gz` (300 MB).

---

## 1. Pre-flight check (3 verifiche OBBLIGATORIE prima di toccare Railway)

### 1.1 Verifica che tu stia operando sul servizio Railway corretto
- Dashboard Railway → progetto che contiene il servizio `koda-backend`
- Dominio pubblico atteso: `https://koda-backend-production-4a34.up.railway.app`
- Branch di deploy osservato (Settings → Deploy Triggers): **`main`** del repo `dangellafabio-byte/koda-backend`

### 1.2 Verifica compatibilità storica app installate
Gli utenti con app installata oggi parlano al Railway attraverso:
- `/api/converse` (HTTP) per testo
- `/api/converse-ws` (WS) per voce fast pipeline
- `/api/voice/stream` (WS) per voce streaming

Nel nuovo codice `c6a495ad`:
- Se `OLLENYA_DEVICE_ONLY_ENFORCE_ALL=1` → tutti e tre restituiscono 410/1008
- Se `OLLENYA_DEVICE_ONLY_ENFORCE_ALL=0` → funzionano normalmente

**Fase 1 (questa):** teniamo `ENFORCE_ALL=0` per non spezzare le app già installate che non hanno ancora ricevuto la nuova build.

### 1.3 Verifica procedura rollback pronta
Non basta disattivare un flag: ripristiniamo dopo verifica fallita il **codice precedente**.

**Rollback a `97dbf4db`**, 3 vie in ordine di sicurezza:
1. Dashboard Railway → Deployments → seleziona il deployment pre-c6a495ad → **Redeploy** (one-click, Railway conserva gli immagini Docker vecchi 7-30 giorni a seconda del piano).
2. In alternativa: `git revert c6a495ad && git push koda main` dal tuo ambiente locale (Railway auto-redeploys).
3. Rollback hard di env vars: `OLLENYA_DEVICE_ONLY_ENABLED=0`, `OLLENYA_DEVICE_ONLY_ENFORCE_ALL=0` → anche con nuovo codice attivo, il firewall diventa permissivo e gli endpoint legacy tornano operativi. **Non è rollback completo** ma elimina l'effetto user-visible della modifica.

---

## 2. Push del commit al repo GitHub (azione utente)

### 🛑 BLOCCANTE da parte mia
Il remote `koda` configurato in `/app` ha un GitHub PAT embedded che **git rifiuta** (`could not read Password for 'https://github_pat_...@github.com'`). Senza un PAT valido io non posso spingere.

### Opzioni per sbloccare

**A) Dal tuo computer locale** (consigliata, più veloce)
```bash
# Da una tua workstation con credenziali GitHub valide:
git clone https://github.com/dangellafabio-byte/koda-backend.git
cd koda-backend
git remote add emergent /app   # oppure usa patch/bundle
# Trasferisci il commit c6a495ad dal container Emergent al tuo locale
# (usa il file browser Emergent per scaricare un `git bundle` del commit)
git fetch emergent main
git merge --ff-only emergent/main
git push origin main
```

**B) PAT fresco in questa pod**
Se mi fornisci un nuovo PAT via `secrets__secrets_request` (campo `GITHUB_PAT`), configuro `credential.helper=store` solo nel container e eseguo io il push.

**C) Railway CLI token**
Se preferisci saltare GitHub, un `RAILWAY_TOKEN` via secrets mi permette `railway up` diretto senza esporre codice su GitHub.

> Quale strada preferisci? Finché non è risolta, Fase 1 non può procedere.

---

## 3. Env vars Railway (azione utente, dashboard Railway)

Non ho credenziali Railway dashboard. Imposta tu, **nell'ordine indicato**, per minimizzare finestra di inconsistenza:

### 3.1 Prima di redeploy (già pronto sul vecchio codice che non le legge)
```
OLLENYA_DEVICE_ONLY_ENABLED=1
OLLENYA_DEVICE_ONLY_ENFORCE_ALL=0
```
Il vecchio commit `97dbf4db` ignora queste variabili → nessun effetto fino al deploy di `c6a495ad`. Impostarle prima evita che il nuovo codice booti con comportamento misto.

### 3.2 Dopo redeploy (nessuna azione aggiuntiva in questa fase)
Non toccare `ENFORCE_ALL=1` ancora. Lo faremo in Fase 4 dopo le verifiche device.

---

## 4. Verifica post-deploy (automatica, lato tuo browser)

Appena Railway segnala "Deployment successful", accedi a questi endpoint dal tuo browser con sessione Ollenya attiva (cookie `session_token`):

### 4.1 Health check firewall + flag
```
https://koda-backend-production-4a34.up.railway.app/api/device/health
```
Attesi:
- `flags.OLLENYA_DEVICE_ONLY_ENABLED` = `"1"`
- `flags.OLLENYA_DEVICE_ONLY_ENFORCE_ALL` = `"0"`
- `flags.enforce_all_computed` = `false`
- `firewall.installed` = `true`
- `firewall.protected_collections.length` = 5
- `firewall.blocked_methods.length` = 10
- `write_blocked_now.blocked` = `false` (perché enforce_all=0 e non siamo in request device-only)

### 4.2 Self-test
```
https://koda-backend-production-4a34.up.railway.app/api/device/self-test?stt=1
```
Attesi 4/5 pass (STT self-reported dipende dal tuo device, in pre-build da browser desktop sarà 4/5).

### 4.3 Verifica endpoint DI reale (con browser autenticato)
POST `https://koda-backend-production-4a34.up.railway.app/api/device/respond`
con payload di un turno test (vedi `test_18_3.py` per esempi).
Atteso: `200 OK` con `text`, `input_tokens`, `output_tokens` reali.

### 4.4 Verifica WS DI
WS `wss://koda-backend-production-4a34.up.railway.app/api/device/converse-ws?token=<SESSION_TOKEN>`
Atteso: delta sequenziali + ai_text_final + audio_chunk (ora con ElevenLabs chiave produzione valida).

### 4.5 Verifica legacy ancora funzionante (critical compat check)
POST `.../api/converse` → deve rispondere **200** normalmente (perché `ENFORCE_ALL=0`).
Se risponde 410, il flag è errato. Correggere immediatamente a `ENFORCE_ALL=0`.

---

## 5. Verifica DI non accede a vecchia memoria (durante compatibilità)

Dopo 2-3 turni DI reali su un device di test, ispeziona:

```
https://koda-backend-production-4a34.up.railway.app/api/device/health
```

Attesi:
- `firewall.recent_blocks` dovrebbe contenere SOLO entry con `reason=request_device_only`, ZERO con `reason=enforce_all` (perché enforce_all=0).
- Se esiste anche UN SOLO entry con `collection in (taccuino_memories, taccuino_timeline, taccuino_key_facts)` e `reason=request_device_only` → ✅ conferma che il firewall sta effettivamente intercettando tentativi di scrittura dalla pipeline DI (il tuo device è device-only e tentativi di cross-contamination vengono bloccati).

Questa è la **prova misurata** che DI non accede alla vecchia memoria anche con enforce_all=0.

---

## 6. Rollback test effettivo (DA ESEGUIRE PRIMA di Fase 4)

Prima di passare a `ENFORCE_ALL=1`, verifichiamo che il rollback funzioni davvero:

1. Dashboard Railway → Deployments
2. Clicca sul deployment pre-`c6a495ad` (quello con commit `97dbf4db`)
3. "Redeploy this version"
4. Attendi "successful"
5. GET `/api/device/health` → atteso **404** (endpoint non esiste nel vecchio codice) ✅ = rollback OK
6. GET `/api/converse` con payload reale → atteso **200** = legacy pipeline tornata operativa ✅
7. Redeploy nuovamente `c6a495ad` per continuare

Se uno dei passi fallisce: **NON procedere con Fase 4**. Il rollback è più importante dell'avanzamento.

---

## 7. Checklist finale Fase 1

Spunta quando completato:

- [ ] PAT GitHub esposto nei log della sessione precedente è stato **REVOCATO** su GitHub
- [ ] Commit `c6a495ad` pushato al repo (via opzione A, B o C sopra)
- [ ] Railway deployment di `c6a495ad` completato con successo
- [ ] Env vars Railway: `OLLENYA_DEVICE_ONLY_ENABLED=1`, `OLLENYA_DEVICE_ONLY_ENFORCE_ALL=0`
- [ ] `/api/device/health` restituisce la struttura attesa
- [ ] `/api/device/self-test?stt=1` → 4/5 pass (o 5/5 da device con STT on-device)
- [ ] POST `/api/device/respond` funziona end-to-end con audio (chiave ElevenLabs produzione)
- [ ] WS `/api/device/converse-ws` streama delta + audio
- [ ] POST `/api/converse` (legacy) risponde 200 (compat preservata)
- [ ] Rollback test eseguito e verificato OK
- [ ] Un turno DI test ha prodotto almeno 1 `recent_block` con `reason=request_device_only`

Quando tutti spuntati → Fase 2 (build definitiva).
