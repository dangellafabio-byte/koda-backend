"""
Ollenya 18.3 — WebSocket device-only streaming.
================================================
Endpoint parallelo a /api/converse-ws, SENZA memoria remota.

Flusso:
  1. Client apre WS /api/device/converse-ws?token=<session_token>
  2. Primo messaggio JSON: Packet device_only (schema device_only.validate)
     opzionale `audio_text`: trascrizione già pronta dal STT locale
  3. Server streama:
     - {"type":"ai_text_delta","text":"..."}  (token Claude incrementali)
     - {"type":"ai_text_final","text":"...","usage":{...}}
     - {"type":"audio_chunk","mime":"audio/mpeg","base64":"..."}
     - {"type":"audio_end"}
     - {"type":"close","reason":"ok"}
  4. Zero scritture Mongo, zero embedding, zero log di contenuto.
  5. Audio trasmesso verso il client è la risposta sintetizzata (TTS), NON
     l'audio originale dell'utente, che resta sul dispositivo.
"""
from __future__ import annotations
import asyncio
import json
import logging
import os
import time
from typing import Any, Awaitable, Callable, Dict, Optional, AsyncIterator

from fastapi import WebSocket, WebSocketDisconnect, status
from .device_only import validate
from .router import is_enabled

log = logging.getLogger("ollenya.device_ws")

# ---- Protezione globale ------------------------------------------------------
# Quando OLLENYA_DEVICE_ONLY_ENFORCE_ALL=1 nessuna rotta conversazionale
# tradizionale (/converse, /voice/stream, /local-memory/converse) accetta
# richieste: è un kill switch complessivo. Default 0 per non rompere
# backward compat durante la migrazione.
def enforce_all_global() -> bool:
    return os.environ.get("OLLENYA_DEVICE_ONLY_ENFORCE_ALL", "0").strip() == "1"


# Tipi degli adapter che vengono iniettati dal server.py host.
StreamGenerateFn = Callable[..., AsyncIterator[Dict[str, Any]]]
SynthesizeFn = Callable[..., Awaitable[Optional[bytes]]]


async def handle_device_ws(
    ws: WebSocket,
    *,
    stream_generate: StreamGenerateFn,
    synthesize: SynthesizeFn,
    resolve_uid: Callable[[str], Awaitable[Optional[str]]],
) -> None:
    """
    Gestisce un singolo WS /api/device/converse-ws.
    - auth via ?token= o first-message {auth:"<token>"}
    - streaming testo token-per-token (via stream_generate async iterator)
    - streaming audio a chunk fissi (1/3 del payload MP3)
    """
    if not is_enabled():
        await ws.close(code=status.WS_1008_POLICY_VIOLATION,
                       reason="device-only pipeline disabled")
        return

    # 1. Auth
    try:
        qp = ws.query_params
        tok = (qp.get("token") or "").strip() or None
    except Exception:
        tok = None
    if not tok:
        try:
            first_raw = await asyncio.wait_for(ws.receive_text(), timeout=5.0)
            first = json.loads(first_raw or "{}")
            tok = (first.get("auth") or "").strip() or None
        except Exception:
            await ws.close(code=status.WS_1008_POLICY_VIOLATION, reason="missing auth")
            return
    uid = await resolve_uid(tok) if tok else None
    if not uid:
        await ws.close(code=status.WS_1008_POLICY_VIOLATION, reason="invalid session")
        return

    await ws.accept()

    # OLLENYA 18.3 — firewall: imposta flag device-only per questa WS.
    # Qualunque scrittura sulle collezioni conversazionali remote durante
    # questa sessione viene bloccata dal firewall, anche se enforce_all=0.
    _fw_token = None
    try:
        from .memory_firewall import set_request_device_only
        _fw_token = set_request_device_only(True)
    except Exception:
        _fw_token = None

    # 2. Primo messaggio: packet device_only
    try:
        raw = await asyncio.wait_for(ws.receive_text(), timeout=15.0)
        msg = json.loads(raw or "{}")
    except asyncio.TimeoutError:
        await ws.close(code=1002, reason="packet timeout")
        return
    except Exception as e:
        await ws.send_text(json.dumps({"type": "error", "message": f"malformed first msg: {e}"}))
        await ws.close(code=1002)
        return

    # RC15 — modalità scritta: opzione di trasporto, non parte del packet.
    text_only = bool(isinstance(msg, dict) and msg.pop("text_only", False))
    try:
        packet = validate(msg)
    except Exception as e:
        await ws.send_text(json.dumps({"type": "error", "message": f"invalid packet: {e}"}))
        await ws.close(code=1002)
        return

    # 3. Streaming testo Claude
    t0 = time.monotonic()
    total_in = 0
    total_out = 0
    full_text_parts: list[str] = []
    try:
        async for ev in stream_generate(packet=packet, uid=uid):
            etype = ev.get("type")
            if etype == "delta":
                t = ev.get("text") or ""
                if t:
                    full_text_parts.append(t)
                    await ws.send_text(json.dumps({"type": "ai_text_delta", "text": t}))
            elif etype == "final":
                usage = ev.get("usage") or {}
                total_in = int(usage.get("input_tokens") or 0)
                total_out = int(usage.get("output_tokens") or 0)
                final_text = ev.get("text") or "".join(full_text_parts)
                await ws.send_text(json.dumps({
                    "type": "ai_text_final",
                    "text": final_text,
                    "usage": {
                        "input_tokens": total_in,
                        "output_tokens": total_out,
                        "cache_read_tokens": usage.get("cache_read_tokens"),
                        "cache_write_tokens": usage.get("cache_write_tokens"),
                    },
                    "latency_ms": int((time.monotonic() - t0) * 1000),
                }))
                break
            elif etype == "error":
                await ws.send_text(json.dumps({"type": "error", "message": ev.get("message") or "generation error"}))
                await ws.close(code=1011)
                return
    except WebSocketDisconnect:
        return
    except Exception as e:
        log.warning("[device.ws] stream_generate error uid=%s: %s", uid, e)
        try:
            await ws.send_text(json.dumps({"type": "error", "message": "stream failed"}))
        except Exception:
            pass
        await ws.close(code=1011)
        return

    # 4. TTS streamato in chunk (8-16 KB)
    final_text = "".join(full_text_parts)
    audio_bytes = None
    try:
        if not text_only:
            audio_bytes = await synthesize(text=final_text, style=packet.get("style", ""), uid=uid)
    except Exception as e:
        log.warning("[device.ws] synthesize failed uid=%s: %s", uid, e)
    if audio_bytes:
        CHUNK = 12 * 1024
        import base64
        for i in range(0, len(audio_bytes), CHUNK):
            part = audio_bytes[i:i + CHUNK]
            await ws.send_text(json.dumps({
                "type": "audio_chunk",
                "mime": "audio/mpeg",
                "base64": base64.b64encode(part).decode("ascii"),
            }))
        await ws.send_text(json.dumps({"type": "audio_end", "bytes": len(audio_bytes)}))

    # 5. Close
    try:
        log.info(
            "[device.ws] uid=%s latency_ms=%d in=%d out=%d audio_bytes=%d",
            uid, int((time.monotonic() - t0) * 1000), total_in, total_out,
            len(audio_bytes) if audio_bytes else 0,
        )
    except Exception:
        pass
    await ws.send_text(json.dumps({"type": "close", "reason": "ok"}))
    await ws.close(code=1000)
    # Reset firewall flag per questa WS.
    if _fw_token is not None:
        try:
            from .memory_firewall import reset_request_device_only
            reset_request_device_only(_fw_token)
        except Exception:
            pass


__all__ = ["handle_device_ws", "enforce_all_global"]
