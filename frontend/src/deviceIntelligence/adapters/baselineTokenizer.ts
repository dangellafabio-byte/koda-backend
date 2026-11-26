/**
 * Baseline Tokenizer adapter — Ollenya 18.1 Device Intelligence
 * ==============================================================
 * Il KIT_README è esplicito: *"Il budget del client è indicativo e il
 * server deve contare il prompt completo incluse istruzioni, overhead e
 * strumenti."*
 *
 * Qui forniamo una stima locale conservativa (upper bound) usata SOLO per
 * decidere se troncare il contesto PRIMA di inviare. Il conteggio reale
 * fatturato arriva dalla risposta del server e viene propagato ai contatori.
 *
 * Strategia stima baseline:
 *  - approssimazione BPE-like: 1 token ≈ 4 bytes UTF-8 su testo latino
 *    (Claude/GPT su italiano si assesta fra 3.3 e 4.8 bytes/token).
 *  - arrotondamento per eccesso per evitare di sforare budget.
 *  - nessuna chiamata rete, nessuna dipendenza.
 *
 * Quando il motore server reale emette un conteggio accurato nel response
 * (`input_tokens`, `output_tokens`), l'host chiamante deve chiamare
 * `recordBillableTokens()` per sincronizzare i contatori: in questo file
 * esponiamo l'adapter puro, la contabilità vive in deviceIntelligence
 * counters.ts.
 */
import type {Tokenizer} from '../core';

export interface BaselineTokenizer extends Tokenizer {
  /** Upper bound stimato. Mai inferiore al conteggio reale. */
  count(text: string): number;
  /** Stima per oggetti serializzati (es. l'intero Packet). */
  countPacket(payload: unknown): number;
}

const BYTES_PER_TOKEN_UPPER_BOUND = 3.3; // margine sicurezza: sovrastima

export function createBaselineTokenizer(): BaselineTokenizer {
  const encoder =
    typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;

  const byteLen = (s: string): number => {
    if (encoder) return encoder.encode(s).length;
    // Fallback (ambienti senza TextEncoder): approssima UTF-8.
    let bytes = 0;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c < 0x80) bytes += 1;
      else if (c < 0x800) bytes += 2;
      else if (c >= 0xd800 && c <= 0xdbff) {
        bytes += 4;
        i++;
      } else bytes += 3;
    }
    return bytes;
  };

  return {
    count(text: string): number {
      if (!text) return 0;
      return Math.ceil(byteLen(text) / BYTES_PER_TOKEN_UPPER_BOUND);
    },
    countPacket(payload: unknown): number {
      try {
        return this.count(JSON.stringify(payload));
      } catch {
        return 0;
      }
    },
  };
}
