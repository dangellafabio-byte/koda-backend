# Ollenya — verifica architettura reale (base d'oro RC14, 2026-11-30)

Fonte: codice in /app (commit 503fc421 + RC15 TTS locale non pubblicato), log Railway, log iPhone RC13/RC14.

| Funzione | Previsto | Reale in RC14 | Stato |
|---|---|---|---|
| Riconoscimento voce | Dispositivo | expo-speech-recognition `requiresOnDevice=true`; `audio_upload_bytes=0` in tutti i turni | ✅ conforme |
| Comprensione parole / intento / tono | Dispositivo | `src/deviceIntelligence` (localIntelligence, acoustic): intent (conversation/question/confession…), stile | ✅ conforme (euristico, non un modello) |
| Contesto conversazione | Dispositivo | ultimi 8 turni della timeline in memoria RAM dell'app | ⚠️ parziale: non persistente |
| Memoria permanente SQLCipher | Dispositivo | `lib/localMemory/*` (memoryStore, memoryEncryptedDb, backup/ripristino, migrazione) attiva (`ollenyaLocalMemoryEnabled=true`) | ✅ esiste |
| Recupero ricordi pertinenti | Dispositivo | `runTurn` → `sqlcipherLocalStore.recall` (memory_reads>0) | ✅ funziona, ma trova 0 ricordi |
| Aggiornamento memoria | Dispositivo, selettivo | `beginTurn/observeLocalMemory` → proposte con conferma utente (`memoryConversation.proposals`, motore `localItalianEngine` + Apple se disponibile) | ❌ NON collegato in PTT/HF Device Intelligence; collegato solo nel vecchio percorso testo/voce |
| Memory Firewall | Confine dispositivo/server | Client: invia max 8 ricordi + preferenze. Server: blocca scritture su taccuino_memories/timeline/key_facts/situations nelle richieste device-only | ✅ per PTT/HF |
| Generazione risposta | Modello remoto | `/api/device/converse-ws` → Inworld (router) → anthropic/claude-haiku, max_tokens 260, regola brevità | ✅ conforme |
| Voce | Inworld TTS (prova A/B) | RC14: sempre ElevenLabs flash_v2_5 nel percorso DI (selettore ignorato) | ❌ → corretto in RC15 (solo locale, non pubblicato) |
| Server conserva conversazioni? | No | PTT/HF: no (legge solo sessione + profilo). Modalità SCRITTA standard: usa ancora `/api/converse` che scrive `taccuino_timeline` su MongoDB | ❌ difformità modalità scritta |
| Persistenza conversazioni sul dispositivo | Sì | I turni PTT/HF compaiono nella timeline ma non vengono salvati né sul server né in SQLCipher | ❌ |

## Difformità da correggere (in ordine)
1. Collegare `observeLocalMemory` ai turni Device Intelligence (PTT/HF) — proposte di memoria con conferma, tutto sul telefono.
2. Salvare la cronologia conversazione in SQLCipher locale (contesto persistente tra riavvii).
3. Portare la modalità scritta sullo stesso percorso Device Intelligence (oggi `/api/converse` scrive la timeline sul server).
4. Contatore `memory_writes` reale (oggi fisso a 0).
5. Voce: Inworld TTS in DI quando il selettore è attivo (RC15, pronto, da pubblicare su Railway con consenso).
