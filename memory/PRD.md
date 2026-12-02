# Ollenya — PRD aggiornato 2026-11-26 (post 18.3-rc)

## Prodotto
App Ollenya (iOS/Android, Expo + FastAPI + MongoDB + Railway) di supporto emotivo in italiano con pipeline voce HF/PTT. Bundle `com.dangella.ollenya`, EAS project `92cf0b6f-ee99-4fbe-8562-10cfc8a786de`, owner `fabiod.labor`.

## Obiettivi Device Intelligence 18.3 (completati in locale)
1. 100% memoria permanente sul dispositivo (SQLCipher), zero nuove scritture su memoria remota.
2. Nessun upload dell'audio originale dell'utente.
3. Nessuna chiamata AI per gestione memoria remota.
4. Riduzione indicativa 50-80% token input (misurato 55,76% su 3 turni reali).
5. Riconoscimento vocale esclusivamente locale (no fallback cloud).
6. Feature acustiche native che influenzano realmente la risposta.
7. TTS ElevenLabs con voce utente, parametri espressivi supportati.

## Commit chiave
- `v70.19-checkpoint-pre-integration` — stato pre-integrazione (intatto).
- `2a0c97e1` / tag `v70.23-device-intelligence-18.2` — kit 18.2.
- `829afe86` + `8de0b070` / tag `v70.24-device-intelligence-18.3` — fase 18.3 iniziale.
- `c6a495ad` — 18.3-rc consolidato (firewall + DI on standard + acustica Android safe).

## Vincoli
- Stesso bundle, stesso EAS, stesso App Store Connect, stessi account.
- Nessun nuovo servizio a pagamento.
- Nessuna cancellazione dello storico.
- Backup `/root/ollenya-backups/v70.19-full-20261126-1429.tar.gz` (300 MB) intatto.

## Autorizzazioni ancora richieste
1. Deploy Railway produzione con `OLLENYA_DEVICE_ONLY_ENABLED=1` + `OLLENYA_DEVICE_ONLY_ENFORCE_ALL=1`.
2. Build definitiva TestFlight + Android dal commit `c6a495ad` via pulsante Publish Emergent.

## Pipeline attuale (post-commit)
- Standard build attiva Device Intelligence (`ollenyaDeviceIntelligence=true` in `app.config.js`).
- Backend sviluppo con enforce_all=1 attivo (produzione a 0 fino a autorizzazione).
- Firewall memoria remota su 5 collezioni (`taccuino_memories/timeline/key_facts/situations/situation_evidences`) con 10 metodi intercettati.
- STT on-device strict, no fallback cloud (fail visibile all'utente).
- Acustica iOS via installTap (sicuro). Android safe mode + feature derivate.
- 24/24 test backend passati.

## RC11 (2026-11-28) — commit 81b9ce7f (solo locale)
- Gesture PTT nativa: aggiunto .runOnJS(true) (senza, i callback erano worklet sul thread UI → errore nativo al primo tocco).
- Pressable non chiama più onBigButtonPressIn/Out né lo stop su responder-terminate: unico proprietario del PTT = pttNativeGesture.
- Export JS iOS/Android OK (--dev; hermesc linux non eseguibile nel pod). Test logici 71/71 OK. Verifica su dispositivo NON eseguita.

## RC11 consolidata (2026-11-29) — HEAD 965fbbb0 (solo locale, non su GitHub)
- runtimeVersion 1.0.135; log [OLLENYA_BUNDLE] (runtime, canale, embedded/ota, update_id, commit).
- PTT: nessun timeout durante la pressione; 5s di attesa del testo dopo il rilascio; stop reason=finger_release|gesture_cancelled; rilascio durante preparazione audio/avvio STT gestito (stopPending).
- Test: rc6 23, rc7 33, rc8 5, rc10 10, rc11 16 = 87/87. Export iOS/Android --dev OK. tsc baseline 24 invariato.
- HEAD contiene tutti i file dei rami remoti; PR #4 incompleta (manca expo-sqlite, moduli nativi, cartella 'lib.' errata): da chiudere senza merge.
- Anteprima web vuota (wa-sqlite.wasm) preesistente, non riguarda iOS/Android.

## RC12 (2026-11-29) — b9413fa9
- Evidenza iPhone RC11: con HF OFF zero log press-in → gesture RNGH mai attivata.
- PTT ora su onTouchStart/onTouchEnd/onTouchCancel del contenitore orb; stop reason finger_release(touch_end) | system_cancel(touch_cancel).
- Pager: scrollEnabled/canCancelContentTouches = !pttHolding (prima canCancelContentTouches=false bloccava lo swipe quasi ovunque).
- Test 87/87, export iOS/Android OK, tsc baseline 24.

## Railway backend aggiornato (2026-11-30, con consenso utente)
- Causa ws 1006: Railway koda-backend (deploy da GitHub main f1871da1) non aveva /api/device/*.
- railway up da /tmp/railway-stage (Dockerfile+railway.toml+backend senza .env), deployment 5a95769c-724f-413d-87c2-072f8e8ea438 SUCCESS.
- Rollback: deployment precedente 2d59b917-f813-4be6-a2c9-e6b70709716f (Redeploy dal pannello Railway).
- Attenzione: un push su GitHub main ridistribuisce il backend vecchio.

## RC13 (2026-11-30) — 5bcfa585
- PTT RC12 validato su iPhone (rilascio fisico, trascrizioni, risposte DI ok).
- thinking su onSttFinal; vibrazione PTT press/release e tap HF; prompt DI brevità 1-2 frasi + max_tokens 260.
- Railway backend deployment aa70fcae SUCCESS (rollback: 5a95769c, poi 2d59b917).
- Frontend RC13 richiede Publish + nuova build.

## RC14 (2026-11-30) — 503fc421
- RC13 validato su iPhone (thinking immediato, risposte brevi 84-140 car.).
- Swipe dall'eclissi con HF OFF: entro 600ms, dx>30pt prevalente → stop PTT (swipe_to_page) e scrollTo pagina scrittura.
- Test 87/87, export iOS/Android OK. Serve Publish + build.

## BASE D'ORO iOS — RC14 (2026-11-30, confermata dall'utente)
- Codice: commit 503fc421, tag locale ollenya-ios-golden-rc14, ramo locale golden-ios-rc14.
- Backend Railway: deployment aa70fcae-c2e9-4a63-8ffb-6e1f803ed51e.
- App: TestFlight build con rc=RC14, runtime 1.0.135.
- Verifica: testo = Inworld (gateway) -> anthropic/claude-haiku; voce = ElevenLabs eleven_flash_v2_5. Server DI non scrive su Mongo (legge solo sessions/profile).
- GAP: in DI (PTT/HF) observeLocalMemory non viene chiamato -> nessuna nuova proposta di memoria locale; memory_writes=0 e' hardcoded.

## RC15 (2026-11-30, autorizzato dall'utente)
- Inworld TTS in PTT/HF col selettore A/B (Railway 209f2186); text_only per scrittura (Railway 2832e9f5, rollback 209f2186 → aa70fcae).
- Memoria locale completata: local_turns SQLCipher, continuità lungo periodo, ricordi espliciti silenziosi, scrittura via DI, memory_writes reale. Commit 9b79f6a7.
- Base d'oro RC14 (503fc421, tag ollenya-ios-golden-rc14) intatta. Nessuna build/OTA. Dettagli: memory/ARCHITETTURA_VERIFICA.md

## RC17 (2 dic 2026) — Conoscenza locale della persona
- Indice per argomento (SQLCipher `local_turn_topics`) su tutto l'archivio, incrementale; dizionario italiano di sinonimi (`src/deviceIntelligence/topics.ts`).
- Recupero multi-tema con date, storia dei ricordi prima/ora (`local_fact_history`), quadro complessivo dai temi ricorrenti (`knowledgeContext.ts`).
- Intenti contestuali (riflessione, quadro, evoluzione, correzione, cambio tema, urgenza reale incl. frasi di crisi) in `localIntelligence.ts`.
- Preferenze conversazione persistenti (no nome, domande varie) + stato sessione per account (`conversationPrefs.ts`).
- Messaggio utente salvato subito; risposte interrotte salvate; niente fumetti vuoti; refresh timeline non cancella turno in corso.
- Thinking fermato in modo sincrono prima della voce. Backup v2 cifrato con conversazioni. FPS diag corretto.
- Lascia andare: provider letto dal server; verifica metering Android con recorder di riserva; log OLLENYA_LA_VOICE / OLLENYA_LA_METER.
- Pendenti: modello semantico on-device (richiede build nativa), prompt backend "1-2 frasi" (serve autorizzazione deploy), voce maschile Inworld, prove su dispositivo.

## RC18 — branch expo55-executorch (commit 89833a24, dic 2026)
- Expo SDK 55.0.32 / RN 0.83, react-native-executorch 0.11.1, Reanimated 4.5 / Worklets 0.10; iOS 17, Android 8 (minSdk 26) via expo-build-properties.
- Modello semantico locale multilingue (paraphrase-multilingual-MiniLM-L12-v2: CoreML INT8 su iOS ~118 MB, XNNPACK 8da4w su Android ~110 MB + tokenizer 17 MB), scaricato solo in Wi-Fi, in sottofondo, pausa/ripresa, controllo spazio, telemetria disattivata.
- Vettori int8 (384) in SQLCipher (local_embeddings), indicizzazione di tutto l'archivio esistente, frasi ":incerto" escluse; recupero per significato nel contesto DI ("Collegati per significato"); fallback = ricerca per argomenti RC17.
- rc17-stable = 62ca9ff4 (protetto). Nessuna build/OTA/deploy.
- Noto: anteprima WEB richiede 'wasm' in metro assetExts (metro.config.js protetto) — l'app nativa non ne è influenzata.
