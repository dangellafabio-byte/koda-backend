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
