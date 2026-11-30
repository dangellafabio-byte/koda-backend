/**
 * Device Intelligence voice stream client — Ollenya 18.3
 * =======================================================
 * Client WebSocket per /api/device/converse-ws. Consuma il packet dalla
 * pipeline locale (STT + analyze + memoria + preferenze) e riproduce
 * risposta testo+audio in streaming progressivo.
 *
 * Preserva:
 *  - streaming progressivo testo (ai_text_delta)
 *  - streaming progressivo audio (audio_chunk base64 MP3)
 *  - interruzione vocale (abort()
 *  - riapertura automatica mic → compito del chiamante (HF loop invariato)
 *
 * Zero scritture memoria remota (lato server è stateless device_only).
 */
import {KODA_BACKEND_URL} from '../../../lib/backendUrl';
import {getAuthToken} from '../../../lib/authToken';
import type {Packet} from '../core';

export interface DeviceStreamCallbacks {
  onTextDelta?: (text: string) => void;
  onTextFinal?: (text: string, usage: {input_tokens?: number; output_tokens?: number}) => void;
  onAudioChunk?: (mime: string, base64: string) => void;
  onAudioEnd?: (bytes: number) => void;
  onError?: (message: string) => void;
  onClose?: (reason: string) => void;
}

export interface DeviceStreamSession {
  abort(): void;
  readonly closed: boolean;
}

export function openDeviceStream(packet: Packet, cb: DeviceStreamCallbacks, opts?: {textOnly?: boolean}): DeviceStreamSession {
  const tok = getAuthToken() || '';
  const wsBase = KODA_BACKEND_URL.replace(/^http/i, 'ws');
  const url = `${wsBase}/api/device/converse-ws?token=${encodeURIComponent(tok)}`;
  const ws = new WebSocket(url);
  let closed = false;
  let finalReceived = false;
  let totalAudioBytes = 0;

  const close = (code = 1000, reason = 'ok') => {
    if (closed) return;
    closed = true;
    try { ws.close(code, reason); } catch {}
  };

  ws.onopen = () => {
    try {
      // RC15: `text_only` (modalità scritta) è un'opzione di trasporto, non
      // fa parte del packet: il server la rimuove prima della validazione.
      ws.send(JSON.stringify(opts?.textOnly ? {...packet, text_only: true} : packet));
    } catch (e) {
      cb.onError?.(`send packet failed: ${e}`);
      close(1002, 'send failed');
    }
  };

  ws.onmessage = (ev: MessageEvent) => {
    let msg: any;
    try { msg = JSON.parse(String(ev.data || '{}')); } catch { return; }
    switch (msg.type) {
      case 'ai_text_delta':
        cb.onTextDelta?.(String(msg.text || ''));
        break;
      case 'ai_text_final':
        finalReceived = true;
        cb.onTextFinal?.(String(msg.text || ''), msg.usage || {});
        break;
      case 'audio_chunk':
        cb.onAudioChunk?.(String(msg.mime || 'audio/mpeg'), String(msg.base64 || ''));
        break;
      case 'audio_end':
        totalAudioBytes = Number(msg.bytes) || 0;
        cb.onAudioEnd?.(totalAudioBytes);
        break;
      case 'error':
        cb.onError?.(String(msg.message || 'unknown'));
        close(1011, 'error');
        break;
      case 'close':
        cb.onClose?.(String(msg.reason || 'ok'));
        close(1000, 'close');
        break;
    }
  };

  ws.onerror = () => {
    if (!finalReceived) cb.onError?.('ws error');
  };

  ws.onclose = (ev) => {
    if (!closed) {
      closed = true;
      cb.onClose?.(`socket closed code=${ev.code}`);
    }
  };

  return {
    abort: () => close(1000, 'client abort'),
    get closed() { return closed; },
  };
}
