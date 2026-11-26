"""
Ollenya 18.1 — Device Intelligence router
==========================================
Esporta un `APIRouter` FastAPI che espone:

  POST /api/device/respond
    Riceve il Packet device-side (schema `device_only.validate`),
    invoca Claude con SYSTEM prompt stateless device-only, sintetizza
    audio con ElevenLabs e ritorna {text, audio?, input_tokens,
    output_tokens, cost_usd, latency_ms}. Nessuna scrittura memoria
    remota. Nessun log di contenuto.

  POST /api/device/audit
    Riceve {before, after} con i contatori `audit.FIELDS` e ritorna
    il confronto `compare()`. Validazione statica, nessun contenuto.

FEATURE FLAG (vincolo KIT_README punto 7):
  Attivo SOLO se env `OLLENYA_DEVICE_ONLY_ENABLED=1`.
  Default OFF: l'endpoint ritorna 503 Service Unavailable e il
  comportamento esistente del server resta identico, finché la
  migrazione device-only non è autorizzata e verificata.

NESSUNA scrittura su Mongo di contenuti conversazionali in questo path.
NESSUN embedding, NESSUNA cache persistente, NESSUN job di sintesi che
conservi oltre la risposta immediata.
"""
from __future__ import annotations
import os
import time
import logging
from typing import Any, Awaitable, Callable, Dict, Optional

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel, Field, ConfigDict

from .device_only import validate, respond
from .audit import compare, FIELDS

log = logging.getLogger("ollenya.device_intel")


def is_enabled() -> bool:
    return os.environ.get("OLLENYA_DEVICE_ONLY_ENABLED", "0").strip() == "1"


class VoicePayload(BaseModel):
    model_config = ConfigDict(extra="forbid")
    pitchHz: Optional[float] = None
    wordsPerMinute: Optional[float] = None
    pauseMs: Optional[float] = None
    relativeVolume: Optional[float] = None


class DevicePacket(BaseModel):
    model_config = ConfigDict(extra="forbid")
    version: int = Field(..., ge=1, le=1)
    mode: str = Field(..., pattern="^device_only$")
    text: str = Field(..., min_length=1)
    context: list[str] = Field(default_factory=list, max_length=8)
    intent: str
    style: str
    voice: Dict[str, float] = Field(default_factory=dict)


class AuditRow(BaseModel):
    model_config = ConfigDict(extra="forbid")
    turns: float
    input_tokens: float
    output_tokens: float
    cost_usd: float
    memory_reads: float
    memory_writes: float
    memory_bytes_written: float
    audio_upload_bytes: float


class AuditRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    before: AuditRow
    after: AuditRow


# Tipo degli adapter che l'host deve fornire al momento del wiring.
GenerateFn = Callable[..., Awaitable[Dict[str, Any]]]
SynthesizeFn = Callable[..., Awaitable[Optional[bytes]]]
CountTokensFn = Callable[[str], int]
MetricFn = Callable[[Dict[str, Any]], None]
AuthDep = Callable[..., Any]


def build_router(
    *,
    generate: GenerateFn,
    synthesize: SynthesizeFn,
    count_tokens: CountTokensFn,
    auth_dependency: Optional[AuthDep] = None,
) -> APIRouter:
    """
    Compone il router iniettando gli adapter AI/TTS/tokenizer **autenticati**
    dell'app esistente. Nessun default: deve ricevere gli adapter reali.
    Il parametro `auth_dependency` è la Depends() della sessione utente
    (riuso del medesimo mecanismo che protegge /converse).
    """
    r = APIRouter(prefix="/device", tags=["device-intelligence"])
    deps = [Depends(auth_dependency)] if auth_dependency else []

    @r.get("/status", dependencies=deps)
    async def device_status(request: Request):
        return {
            "enabled": is_enabled(),
            "version": 1,
            "note": "Device-only pipeline è attiva solo quando il flag env è impostato.",
        }

    @r.post("/respond", dependencies=deps)
    async def device_respond(payload: DevicePacket):
        if not is_enabled():
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="device-only pipeline disabilitata (OLLENYA_DEVICE_ONLY_ENABLED=0)",
            )
        try:
            packet = validate(payload.model_dump())
        except Exception as e:
            raise HTTPException(status_code=400, detail=f"invalid device packet: {e}") from e

        metrics_sink: Dict[str, Any] = {}

        def _metric(m: Dict[str, Any]) -> None:
            metrics_sink.update(m)

        t0 = time.monotonic()
        try:
            result = await respond(
                packet,
                generate=generate,
                synthesize=synthesize,
                count_tokens=count_tokens,
                metric=_metric,
            )
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e)) from e
        latency_ms = int((time.monotonic() - t0) * 1000)

        resp: Dict[str, Any] = {
            "text": result["text"],
            "latency_ms": latency_ms,
            "input_tokens": metrics_sink.get("input_tokens"),
            "output_tokens": metrics_sink.get("output_tokens"),
        }
        audio = result.get("audio")
        if audio is not None:
            # L'host può restituire bytes o dict già serializzato: qui
            # trasformiamo bytes in base64. Non salviamo audio.
            if isinstance(audio, (bytes, bytearray)):
                import base64
                resp["audio"] = {
                    "mime": "audio/mpeg",
                    "base64": base64.b64encode(bytes(audio)).decode("ascii"),
                }
            elif isinstance(audio, dict):
                resp["audio"] = audio
            # altri tipi li ignoriamo silenziosamente: non serializzare cose incerte

        # Logging: SOLO metriche aggregate, mai testo.
        log.info(
            "device.respond latency_ms=%s input_tokens=%s output_tokens=%s context=%d voice_keys=%d",
            latency_ms,
            metrics_sink.get("input_tokens"),
            metrics_sink.get("output_tokens"),
            len(packet["context"]),
            len(packet["voice"]),
        )
        return resp

    @r.post("/audit", dependencies=deps)
    async def device_audit(req: AuditRequest):
        try:
            return compare(req.before.model_dump(), req.after.model_dump())
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e)) from e

    return r


__all__ = [
    "build_router",
    "is_enabled",
    "FIELDS",
    "DevicePacket",
    "AuditRequest",
]
