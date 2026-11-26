# Ollenya 18.3 — Istruzioni Aggiornamento & Rollback

## Checkpoint
- `v70.19-checkpoint-pre-integration`  — stato pre-DeviceIntelligence
- `v70.23-device-intelligence-18.2`    — stato 18.2 (stable)
- `v70.24-device-intelligence-18.3`    — stato corrente (questo archivio)

## Backup completo
- `/root/ollenya-backups/v70.19-full-20261126-1429.tar.gz` (300 MB)

## Aggiornamento (dopo validazione indipendente)

### 1. Ambiente dev preview (già attivo)
- `backend/.env`: `OLLENYA_DEVICE_ONLY_ENABLED=1`
- `frontend/.env`: `EXPO_PUBLIC_OLLENYA_DEVICE_ONLY=1`
- `app.config.js` (testmemoria-ios): `ollenyaDeviceIntelligence: true`
- Restart: `sudo supervisorctl restart backend expo`

### 2. Ambiente Railway produzione (quando autorizzato)
- Aggiungere in Railway env vars:
  - `OLLENYA_DEVICE_ONLY_ENABLED=1`
  - `OLLENYA_DEVICE_ONLY_ENFORCE_ALL=0` *(iniziale, soft migration)*
- Deploy backend
- Verificare `/api/device/status` → `{enabled:true}`
- Dopo la migrazione dei client all'app ≥18.3:
  - `OLLENYA_DEVICE_ONLY_ENFORCE_ALL=1` → chiude /converse e /voice/stream
  - Nessun deploy aggiuntivo richiesto

### 3. Compatibilità temporanea
- Client < 18.3 non invia `X-Ollenya-Device-Only:1` → usa /converse legacy
- Client ≥ 18.3 invia il flag → usa /api/device/respond o /converse-ws
- Fase di coesistenza: **nessuna rottura** finché `ENFORCE_ALL=0`

## Rollback

### Opzione A: disattivare DI senza revert del codice
```
unset OLLENYA_DEVICE_ONLY_ENABLED
# o nel .env Railway: OLLENYA_DEVICE_ONLY_ENABLED=0
sudo supervisorctl restart backend
```
→ Endpoint `/api/device/*` rispondono 503; app torna alla pipeline legacy.

### Opzione B: revert commit 18.3
```
git revert 829afe86
sudo supervisorctl restart backend expo
```

### Opzione C: rollback totale a 18.2
```
git reset --hard v70.23-device-intelligence-18.2
```

### Opzione D: rollback completo a pre-integrazione
```
git reset --hard v70.19-checkpoint-pre-integration
# oppure
tar -xzf /root/ollenya-backups/v70.19-full-20261126-1429.tar.gz -C /
```

## Attivazione build EAS (quando autorizzato)
1. **No deploy automatico** — richiede autorizzazione esplicita utente.
2. Verificare prima su device fisico (iPhone 13 Pro / Honor / Xiaomi):
   - Modulo `ollenya-acoustic` presente e `isAvailable()=true`
   - STT nativo on-device confermato
   - Pipeline DI completa (packet → risposta vocale)
   - Zero byte audio uploadati (verifica DevTools Network)
3. Monitoraggio contatori `deviceCounters` per prime 24h.

## Dati personali esclusi dall'archivio
- Nessun file `.env` incluso
- Nessun token di sessione
- Nessuna chiave API (Anthropic/ElevenLabs/Deepgram/EMERGENT_LLM_KEY)
- Nessun dato MongoDB
- Nessun contenuto conversazionale utente
