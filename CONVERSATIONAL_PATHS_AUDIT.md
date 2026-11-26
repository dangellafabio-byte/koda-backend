# Ollenya 18.3 — Percorsi Conversazionali & Accessi Memoria Remota

## Mappa completa dei percorsi conversazionali

### 1. `/api/converse` (POST, HTTP)
**Uso storico**: conversazione testuale con memoria MongoDB.
**Stato 18.3**:
- ✅ Gate A: `OLLENYA_DEVICE_ONLY_ENFORCE_ALL=1` → HTTP 410
- ✅ Gate B: header `X-Ollenya-Device-Only: 1` → HTTP 400
- ⚠️ Client legacy (< 18.3) senza header: **continua a scrivere in Mongo**
- Scritture Mongo: timeline, user memories, embedding

### 2. `/api/voice/stream` (WebSocket)
**Uso storico**: streaming vocale con VAD + Whisper/Deepgram + Claude + TTS.
**Stato 18.3**:
- ✅ Gate A: `OLLENYA_DEVICE_ONLY_ENFORCE_ALL=1` → close code 1008
- ⚠️ Nessun gate B specifico WS (richiederebbe handshake protocol change)
- Scritture Mongo: trascrizioni, timeline, situation tracking

### 3. `/api/local-memory/converse` (POST, HTTP)
**Stato 17D.17 → 18.3**: **già stateless** (private_turn context manager).
- Nessuna scrittura MongoDB per conversazione
- Nessun embedding server-side
- Nessun gate aggiuntivo necessario (privacy-safe by design)
- Usa `approved_generator(_inworld_acompletion)` → Claude via EMERGENT_LLM_KEY

### 4. `/api/local-memory/converse-fast` (POST, HTTP)
**Stato 17D.17 → 18.3**: **già stateless** (stesso meccanismo).
- Nessuna scrittura MongoDB
- Nessun gate aggiuntivo necessario

### 5. `/api/device/respond` (POST, HTTP) — **18.1 nuovo**
**Stato 18.3**:
- ✅ Richiede `OLLENYA_DEVICE_ONLY_ENABLED=1`
- ✅ Auth session_token obbligatoria
- ✅ Packet validato (schema `device_only.validate`)
- ✅ Payload: solo text + context[≤8] + intent + style + voice{4 numeri}
- ✅ **Zero scritture MongoDB di contenuto conversazionale**
- ✅ Zero log di contenuto (solo metriche aggregate)
- ✅ TTS ElevenLabs con voice_id reale dell'utente

### 6. `/api/device/converse-ws` (WebSocket) — **18.3 nuovo**
**Stato 18.3**:
- ✅ Richiede `OLLENYA_DEVICE_ONLY_ENABLED=1`
- ✅ Auth session_token via query param o first-message
- ✅ Streaming: ai_text_delta → ai_text_final → audio_chunk → audio_end → close
- ✅ **Zero scritture MongoDB**
- ✅ Logging aggregato: solo latency_ms, input_tokens, output_tokens, audio_bytes

### 7. `/api/device/audit` (POST, HTTP)
- Confronto metriche before/after. Input: 2 dict di numeri.
- Zero contenuto, zero audio, zero testi utente.

### 8. `/api/converse-ws` (WebSocket legacy fast)
**Uso**: pipeline streaming WS usata da `voiceStreamConverse()`.
**Stato 18.3**: non protetto da gate A (richiederebbe check interno).
⚠️ **Issue identificata**: se un client malformato chiama direttamente
questo endpoint bypassando `isDeviceIntelligenceActive()` in UI, **le
scritture Mongo continuano**. Mitigazione: client 18.3 usa sempre
`/api/device/converse-ws`; raccomandazione futura è aggiungere Gate A
anche a `/api/converse-ws`.

## Accessi residui alla memoria remota (dopo 18.3)

### Residui NECESSARI (account/auth/subscription)
1. **Login/logout**: `/api/auth/*` → scrive session token in Mongo
2. **Profilo utente**: `/api/profile` → tono, lingua, voice_id (necessari per voice_id resolver)
3. **Abbonamenti**: webhook RevenueCat, stato premium
4. **Admin**: `/api/admin/*` → statistiche aggregate (no contenuto)

### Residui DA CHIUDERE (conversazionali)
1. ⚠️ **Timeline MongoDB** (`db.taccuino_messages`, `db.turn_events`): popolata ancora da `/converse` legacy per client < 18.3
2. ⚠️ **Situation tracking** (`db.situation_tracking`): popolata ancora da `/voice/stream` legacy
3. ⚠️ **Embedding store** (`db.memory_embeddings`): popolato da path legacy; non più scritto per client DI

### Residui DIAGNOSTICI (metrici aggregati)
1. `backend_log` nei file supervisor: contiene SOLO:
   - latency_ms
   - uid (hash)
   - input_tokens / output_tokens
   - audio_bytes
   - error type (senza contenuto)
2. Access log nginx: URL path, status code, user-agent, IP, body size

## Fornitori esterni e politiche di conservazione

| Fornitore | Pipeline DI 18.3 | Audio originale | Dato trasmesso |
|---|---|---|---|
| **Anthropic Claude** (via EMERGENT_LLM_KEY) | Sì | ❌ MAI | SOLO testo+contesto+style (packet device_only). Policy Anthropic: 30 giorni max, no training opt-out tramite header `anthropic-beta` (default) |
| **ElevenLabs** | Sì (TTS output) | ❌ MAI | SOLO testo finale da sintetizzare. Policy: no retention audio (synchronous API) |
| **Deepgram** | **NON usato** da DI 18.3 | - | Tutto lo STT è on-device (expo-speech-recognition) |
| **expo-speech-recognition** | Nativo iOS/Android | 🔒 on-device | Audio e trascrizione mai lasciano il dispositivo |
| **OllenyaAcoustic** nativo | Nativo iOS/Android | 🔒 on-device | PCM in-memory, mai salvato né trasmesso |

### Controllo diretto (modificabile dal codice)
- Prompt a Claude: controllato (system+user solo packet)
- Audio TTS: generato per singola richiesta, non conservato server-side
- Logs: configurabili in `server.py`

### Dipendente da fornitore (non direttamente controllabile)
- Anthropic retention 30 giorni (policy di sicurezza anti-abuse)
- ElevenLabs caching interno API (non documentato pubblicamente)
- Google SpeechRecognizer Android: con `EXTRA_PREFER_OFFLINE` + `requiresOnDeviceRecognition`, Google NON invia audio ai propri server; su dispositivi senza pack lingua italiano offline, la richiesta fallisce esplicitamente (nessun fallback cloud)

## Raccomandazioni post-18.3

1. **Deploy Railway con flag ENFORCE_ALL=0 per 2 settimane** — monitorare % client 18.3 sul totale
2. **Attivare ENFORCE_ALL=1 quando client < 18.3 < 5%**
3. **Aggiungere Gate A anche a `/api/converse-ws`** (fix minore, 10 righe)
4. **Script di cleanup** per `taccuino_messages` più vecchi di X giorni, solo DOPO consenso utente
5. **Monitoraggio contatori** `deviceCounters` sul campo per confermare le riduzioni simulate
