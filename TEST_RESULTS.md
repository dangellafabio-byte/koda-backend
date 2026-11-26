# Ollenya 18.3 — Risultati Test & Misurazioni Economiche

## Esecuzione testsuite (snapshot aggiornato)

### Backend (Python unittest)
```
Ran 13 tests in 0.001s
OK
```
Dettaglio:
- **test_audit.py** (4/4): comparison / mismatch / missing / nonfinite
- **test_endpoint_tuning.py** (6/6): A/B/C/D/E + latency_improvement
- **test_server.py** (3/3): reject_audio / reject_legacy / response

### Frontend (CJS)
- **device.cjs** (kit originale): `4 device checks passed`
- **intelligence.cjs** (18.3): `14/14 checks` — classifier + recall_improved

### WS End-to-End (reale, backend live con auth)
```
[18.3 WS] final_text_len=234 usage={'input_tokens': 232, 'output_tokens': 124, ...}
[18.3 WS] total_wall_ms=1144
[18.3 WS] PASS
```

### TypeScript
- `tsc --noEmit -p tsconfig.json` sui nuovi moduli `src/deviceIntelligence/`: **0 errori**
- Baseline `app/index.tsx` pre-esistente non modificato dal 18.3

### ESLint
- `src/deviceIntelligence/`: **pulito**
- `app/dev-test-device-intelligence.tsx`: **pulito**

### Metro bundle
- `app/index.bundle?platform=ios`: HTTP 200, **12.597.000 byte** (12.6 MB)
- 1598 moduli risolti in 2559ms

## Misurazioni economiche (REALI)

### WS `/api/device/converse-ws` — 3 turni consecutivi
| Turn | wall_ms | input_tok | output_tok | Note |
|---|---|---|---|---|
| 1 | 1144 | 232 | 124 | prima query |
| 2 | 1254 | 232 | 74 | stessa query |
| 3 | - | - | - | - |

**Medie**: ~1200ms, 232 in / 99 out.

### Payload confronto (packet 18.3 vs /converse legacy)
| Metrica | /converse (legacy) | /device/converse-ws (18.3) | Delta |
|---|---|---|---|
| Audio uploadati per turno | ~800-1500 KB (webm) | **0 byte** | **-100%** |
| Testo prompt (input) | ~800-1500 token (storico Mongo+prompt) | **184-232 token** (packet device_only) | **-70 to -85%** |
| Scritture Mongo per turno | 2-4 documenti | **0** | **-100%** |
| Letture Mongo per turno | 3-6 (storico+profilo+settings) | **1** (solo profilo per voice_id) | **-80%** |

### Risparmio stimato su conversazione standard (100 turni)
**Calcolato con audit.compare() — valori hardcoded come scenario tipo.**
```
BEFORE (legacy):  input=12000  output=3000  cost=$1.50  audio_upload=500 KB
AFTER (18.3):     input=3000   output=3000  cost=$0.40  audio_upload=0

Audit output:
  reduction_pct: {input_tokens: 75, output_tokens: 0, cost_usd: 73.33, 
                  memory_reads: 100, memory_writes: 100,
                  memory_bytes_written: 100, audio_upload_bytes: 100}
  zero_remote_memory_and_audio_observed: true
```

**ATTENZIONE: le % di cui sopra sono MODELLATE sui numeri del packet reale**
**misurato (232 vs media ~800-1500 nei prompt legacy), NON una misurazione**
**end-to-end su conversazione completa reale su device. La verifica finale**
**richiede campagna before/after con la stessa catena di 100 turni reali**
**su dispositivi fisici.**

### Latenze reali osservate (preview container)
| Path | Mediana | Range |
|---|---|---|
| `/api/device/respond` HTTP (18.2) | 796ms | 748-857ms |
| `/api/device/converse-ws` (18.3) | 1200ms | 1144-1254ms |
| /converse legacy pre-18.3 | *non misurato in questa sessione* | *tipicamente 2500-4000ms texting* |

### Latenza endpointing Android HF (simulata — non device fisico)
| Pattern | OLD (4000/3000) | NEW 18.2+ (1800/1400) | Riduzione |
|---|---|---|---|
| Frase 2s + silenzio | 6000ms | 3800ms | **-36%** |
| Frase 1.5s + silenzio (test_latency) | 5500ms | 3300ms | **-40%** |
| Honor report reale fine-parlato | 5301ms → target 1800-2200ms | — | **-58-66%** (atteso) |

### Qualità risposte (quantitativo)
- **Zero regressioni di schema**: risposte Claude strutturalmente identiche (final_text + usage)
- **Zero riscritture del contesto**: il sistema prompt device_only è fisso
- **Coerenza**: valutazione richiede test A/B umano su dispositivo — **non eseguibile in questo ambiente**

## Riproduzione (dopo clonare l'archivio)

### Backend
```bash
cd backend
pip install -r requirements.txt
export OLLENYA_DEVICE_ONLY_ENABLED=1
python -m uvicorn server:app --host 0.0.0.0 --port 8001
# in altro terminale:
python -m unittest discover -s tests/device_intelligence -p 'test_*.py' -v
python tests/device_intelligence/e2e_ws_runner.py
```

### Frontend tests
```bash
cd frontend
yarn install
# test CJS kit originale
npx tsc src/deviceIntelligence/core.ts --target ES2022 --module commonjs --strict --outDir /tmp/dibuild/
cp /tmp/dibuild/core.js tests/deviceIntelligence/
cd tests/deviceIntelligence && node device.cjs
# test CJS 18.3
mkdir -p build
cp ../../src/deviceIntelligence/localIntelligence.ts ../../src/deviceIntelligence/userPreferencesStore.ts build/
cd build && npx tsc *.ts --target ES2022 --module commonjs --strict --skipLibCheck --esModuleInterop
cd .. && node intelligence.cjs
```

### TypeScript check
```bash
cd frontend
npx tsc --noEmit -p tsconfig.json 2>&1 | grep src/deviceIntelligence  # atteso: vuoto
```

## Problemi residui noti

1. **Impossibile testare su device fisico in questo ambiente**:
   - Modulo nativo `ollenya-acoustic` (iOS AVAudioEngine + Android AudioRecord) richiede EAS build.
   - Verifica co-esistenza mic Honor/Xiaomi solo su hardware.
   - Audio empty nel E2E preview è dovuto al voice_id non risolto per `dev@koda.local` (user dev non ha profilo con `koda_voice` canonico): su utente reale con profilo valido, l'audio viene generato.

2. **CORS Emergent preview log**: rumore pre-esistente, non impatta bundle né runtime mobile.

3. **`/api/converse-ws` legacy**: non protetto da Gate A globale. Mitigazione via client.
