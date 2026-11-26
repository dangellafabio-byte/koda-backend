# Ollenya 18 — kit di riferimento
Non è una patch verificata sul repository originale. Non sostituire file esistenti. Nessuna dipendenza aggiuntiva nei moduli di riferimento.

## Integrazione
1. Conservare checkpoint e backup; identificare commit realmente distribuito su Railway. Mantenere bundle, EAS, login, abbonamenti e voce esistenti.
2. Collegare LocalStore al provider SQLCipher 17D.17 già esistente, con isolamento per account, chiave in secure storage, ricerca locale, correzioni e cancellazioni. Non creare un secondo database. Verificare PRAGMA cipher_version e apertura con chiave errata. La ricerca lessicale inclusa è solo baseline: collegare recupero semantico e contesto recente già presenti, verificare richieste anaforiche e ricordi corretti. Non usare la baseline come sostituto automatico del motore esistente.
3. Collegare NativeRecognizer a riconoscimento nativo offline verificato su iOS e Android. Non usare fallback cloud. L'adapter deve acquisire localmente caratteristiche acustiche se disponibili; non inventarle. Il modulo analyze è euristico, non un classificatore emotivo. Implementare estrazione pitch/energia/ritmo dal PCM locale, senza salvare audio; verificare disponibilità del PCM e compatibilità audio focus. Non cambiare la pipeline HF funzionante prima dei test.
4. Collegare Tokenizer al contatore del modello effettivo; il budget del client è indicativo e il server deve contare il prompt completo incluse istruzioni, overhead e strumenti. Adattare budget dinamico e personalità locale. Non troncare la domanda. Trasmettere solo testo, ricordi selezionati e istruzioni; mai audio originale.
5. Integrare validate/respond nella pipeline autenticata HF WebSocket e PTT, mantenendo streaming, cancellazione, rate limit, autorizzazioni, voce scelta e formato audio originali. Il reference handler non implementa streaming. Per device_only bypassare ogni lettura/scrittura di memoria remota, job di sintesi/embedding, cache persistente, log di contenuto e fallback. Rifiutare richieste incompatibili. Non alterare dati account. Verificare che gli adapter AI/TTS non conservino contenuto e che le condizioni dei fornitori lo consentano. Usare solo parametri vocali supportati; style non è un parametro ElevenLabs diretto.
6. Misurare token fatturati (input/output/cache), chiamate ausiliarie, byte audio in upload, scritture/letture memoria e latenza p50/p95. Nessun testo nei log. Confrontare stesso modello e conversazioni equivalenti con checkpoint. Ottimizzare endpoint Android solo dopo test pause naturali; non fissare soglie universali.
7. Non cancellare storico remoto prima di migrazione locale verificata, consenso e gestione backup/retention. La compatibilità con vecchi client va pianificata: non dichiarare zero memoria globale finché possono ancora scrivere. Nessun deploy automatico.

## Test di accettazione reali (non eseguiti qui)
- iPhone 13 Pro, Honor, Xiaomi: HF/PTT offline STT; cattura traffico conferma zero audio in upload; nessun fallback.
- Ricordo univoco, riavvio, correzione, cancellazione, export/import, isolamento account; nessuna lettura/scrittura conversazionale MongoDB per entrambe le modalità; controllare log, code, cache e backup.
- Confronto cieco su almeno 30 richieste equivalenti: riferimenti impliciti, ricordi lontani, conflitti, cambi di argomento, tono e pause; valutare coerenza prima del risparmio.
- Misurare latenza fine parlato→primo audio, RAM/batteria e costo per turno. Obiettivi indicativi: 50–80% input, zero nuova memoria remota, zero audio upload; nessuna garanzia prima delle misure.

## Test autonomi
`tsc device/core.ts --target ES2022 --module commonjs --strict --outDir build && node tests/device.cjs`
`python -m unittest discover -s tests -p 'test_*.py'`
