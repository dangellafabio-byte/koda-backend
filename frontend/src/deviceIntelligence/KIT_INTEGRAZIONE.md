# Ollenya 18.1 — integrazione controllata
Kit di riferimento, non patch del repository. Usare README.md come prerequisito.

1. Identificare commit app e backend realmente distribuiti; conservare checkpoint e backup.
2. Collegare il provider SQLCipher esistente, senza secondo database. Testare isolamento account, riavvio, correzione e cancellazione.
3. Collegare prepare/recognize alle pipeline HF e PTT esistenti. Mantenere streaming, cancellazione e audio focus. Verificare offline reale e assenza di fallback. Il modulo non acquisisce PCM né implementa un modello di intenzioni: integrare gli adapter nativi e le funzionalità esistenti prima del rilascio.
4. Applicare validazione device_only prima di ogni accesso a memoria remota, sia WS sia PTT. Non sostituire gli handler streaming con il reference handler non streaming. Verificare autenticazione, quote, log, code, cache e retention dei fornitori. Nessun deploy automatico.
5. Raccogliere aggregati prima/dopo su identiche conversazioni e modello, includendo chiamate ausiliarie e caching. Usare server/audit.py con JSON contenente before e after, ciascuno con turns,input_tokens,output_tokens,cost_usd,memory_reads,memory_writes,memory_bytes_written,audio_upload_bytes. I contatori devono provenire da misure reali, non da valori predefiniti. Zero osservato non prova assenza globale di conservazione. Misurare anche latenza p50/p95, batteria e qualità contestuale separatamente.
6. Non cancellare memoria storica né modificare produzione senza migrazione verificata e autorizzazione. Un solo rilascio dopo test reali sui dispositivi.
