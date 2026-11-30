/**
 * Counters — Ollenya 18.1 Device Intelligence
 * =============================================
 * Aggregati MISURATI (mai contenuto) secondo il contratto di
 * `server/audit.py`:
 *   turns, input_tokens, output_tokens, cost_usd,
 *   memory_reads, memory_writes, memory_bytes_written,
 *   audio_upload_bytes
 *
 * Più metriche di latenza p50/p95 (campione in memoria, bounded).
 *
 * Scopo:
 *  - Alimentare il confronto `audit.compare()` before/after.
 *  - Mai persistere testo utente; solo numeri.
 *  - Reset manuale per avviare una campagna di misura.
 */
export interface DeviceCounters {
  turns: number;
  input_tokens: number;
  output_tokens: number;
  cost_usd: number;
  memory_reads: number;
  memory_writes: number;
  memory_bytes_written: number;
  audio_upload_bytes: number;
}

export interface LatencyStats {
  samples: number;
  p50_ms: number | null;
  p95_ms: number | null;
  avg_ms: number | null;
}

const LATENCY_SAMPLE_CAP = 500;

export class CounterStore {
  private c: DeviceCounters = {
    turns: 0,
    input_tokens: 0,
    output_tokens: 0,
    cost_usd: 0,
    memory_reads: 0,
    memory_writes: 0,
    memory_bytes_written: 0,
    audio_upload_bytes: 0,
  };
  private latencies: number[] = [];

  snapshot(): DeviceCounters {
    return {...this.c};
  }

  recordTurn(opts: {
    input_tokens?: number;
    output_tokens?: number;
    cost_usd?: number;
    memory_reads?: number;
    memory_writes?: number;
    memory_bytes_written?: number;
    audio_upload_bytes?: number;
    latency_ms?: number;
  }): void {
    this.c.turns += 1;
    if (typeof opts.input_tokens === 'number') this.c.input_tokens += opts.input_tokens;
    if (typeof opts.output_tokens === 'number') this.c.output_tokens += opts.output_tokens;
    if (typeof opts.cost_usd === 'number') this.c.cost_usd += opts.cost_usd;
    if (typeof opts.memory_reads === 'number') this.c.memory_reads += opts.memory_reads;
    if (typeof opts.memory_writes === 'number') this.c.memory_writes += opts.memory_writes;
    if (typeof opts.memory_bytes_written === 'number')
      this.c.memory_bytes_written += opts.memory_bytes_written;
    if (typeof opts.audio_upload_bytes === 'number')
      this.c.audio_upload_bytes += opts.audio_upload_bytes;
    if (typeof opts.latency_ms === 'number' && Number.isFinite(opts.latency_ms)) {
      this.latencies.push(opts.latency_ms);
      if (this.latencies.length > LATENCY_SAMPLE_CAP) {
        // FIFO: scarta il più vecchio per limitare memoria.
        this.latencies.splice(0, this.latencies.length - LATENCY_SAMPLE_CAP);
      }
    }
  }

  /** Scritture locali reali (SQLCipher), senza contare un nuovo turno. */
  recordWrites(writes: number, bytes: number): void {
    this.c.memory_writes += writes;
    this.c.memory_bytes_written += bytes;
  }

  latencyStats(): LatencyStats {
    const n = this.latencies.length;
    if (!n) return {samples: 0, p50_ms: null, p95_ms: null, avg_ms: null};
    const sorted = [...this.latencies].sort((a, b) => a - b);
    const q = (p: number): number => sorted[Math.min(n - 1, Math.floor(p * n))];
    const avg = sorted.reduce((s, v) => s + v, 0) / n;
    return {samples: n, p50_ms: q(0.5), p95_ms: q(0.95), avg_ms: avg};
  }

  reset(): void {
    this.c = {
      turns: 0,
      input_tokens: 0,
      output_tokens: 0,
      cost_usd: 0,
      memory_reads: 0,
      memory_writes: 0,
      memory_bytes_written: 0,
      audio_upload_bytes: 0,
    };
    this.latencies = [];
  }
}

export const deviceCounters = new CounterStore();
