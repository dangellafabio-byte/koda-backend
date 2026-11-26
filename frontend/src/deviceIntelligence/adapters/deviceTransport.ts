/**
 * Device Transport adapter — Ollenya 18.1 Device Intelligence
 * ============================================================
 * Implementa `Transport` del kit inviando il `Packet` (solo testo + max 8
 * contesti + intent/style + 4 numeri vocali) al nuovo endpoint non-
 * streaming `/api/device/respond`.
 *
 * Vincoli:
 *  - Usa `API_BASE` centralizzato (→ `KODA_BACKEND_URL` hardcoded Railway
 *    prod + safeguard anti-Emergent, fix del 27/11).
 *  - NON invia audio originale.
 *  - Timeout stretto (10s): il kit è device-first, non deve bloccare.
 *  - Propaga `input_tokens`/`output_tokens` reali dal server al chiamante
 *    per aggiornare i contatori.
 *  - Rifiuta risposte non conformi.
 */
import {API_BASE} from '../../../lib/api';
import {getAuthToken} from '../../../lib/authToken';
import type {Packet, Transport} from '../core';

export interface DeviceResponseAudio {
  mime: string;
  base64: string;
}

export interface DeviceResponseWithMetrics {
  text: string;
  audio?: DeviceResponseAudio;
  input_tokens?: number;
  output_tokens?: number;
  cost_usd?: number;
  latency_ms?: number;
}

export function createDeviceTransport(args?: {
  timeoutMs?: number;
  /** Callback per aggiornare i contatori con misure reali dal server. */
  onBillable?: (m: {input_tokens?: number; output_tokens?: number; cost_usd?: number}) => void;
}): Transport & {
  /** Statistiche di rete per i contatori (nessun contenuto esposto). */
  readonly stats: {calls: number; bytesSent: number; totalLatencyMs: number};
} {
  const stats = {calls: 0, bytesSent: 0, totalLatencyMs: 0};
  const timeoutMs = args?.timeoutMs ?? 10_000;

  return {
    async respond(packet: Packet): Promise<{text: string; audio?: unknown}> {
      if (!packet || packet.mode !== 'device_only' || packet.version !== 1) {
        throw Error('Packet invalido: richiesto mode=device_only v=1');
      }
      const body = JSON.stringify(packet);
      stats.bytesSent += new TextEncoder().encode(body).length;
      stats.calls += 1;

      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), timeoutMs);
      const t0 = Date.now();
      try {
        const token = getAuthToken();
        const res = await fetch(`${API_BASE}/device/respond`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(token ? {Authorization: `Bearer ${token}`} : {}),
          },
          body,
          signal: ctl.signal,
        });
        const latency = Date.now() - t0;
        stats.totalLatencyMs += latency;

        if (!res.ok) {
          const msg = await res.text().catch(() => '');
          throw Error(`device/respond HTTP ${res.status} ${msg.slice(0, 200)}`);
        }
        const data = (await res.json()) as DeviceResponseWithMetrics;
        if (!data || typeof data.text !== 'string' || !data.text.trim()) {
          throw Error('device/respond: risposta vuota o malformata');
        }
        if (args?.onBillable) {
          args.onBillable({
            input_tokens: data.input_tokens,
            output_tokens: data.output_tokens,
            cost_usd: data.cost_usd,
          });
        }
        return {text: data.text, audio: data.audio};
      } finally {
        clearTimeout(timer);
      }
    },
    get stats() {
      return stats;
    },
  };
}
