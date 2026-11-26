"""
Ollenya 18.3 — Firewall memoria remota (defense-in-depth).
===========================================================

Due livelli di protezione sulla memoria remota conversazionale:

  (A) Kill-switch globale
      env OLLENYA_DEVICE_ONLY_ENFORCE_ALL=1
      → qualunque scrittura sulle collezioni conversazionali remote è
      BLOCCATA con RemoteMemoryBlocked indipendentemente dall'origine.

  (B) Opt-out per-richiesta
      ContextVar `device_only_request` (impostato dal middleware HTTP
      quando il client invia header `X-Ollenya-Device-Only: 1`, o dal
      WS handler device-only) → stesse collezioni bloccate solo per il
      turno corrente.

Collezioni protette (contenuto conversazionale):
  - taccuino_memories           (snippet di memoria)
  - taccuino_timeline           (turni assistente + utente)
  - taccuino_key_facts          (fatti estratti dall'LLM)
  - taccuino_situations         (clustering situazioni)
  - taccuino_situation_evidences (evidenze linkate a situazioni)

NON bloccate:
  - taccuino_profile (preferenze, ledger, voce) — stato utente operativo
  - sessions, users, subscriptions, feedback, analytics_events,
    rc_webhook_events, offline_clips, free_tier_*, voice_* — operativo

Implementazione tecnica:
  Motor restituisce una NUOVA AsyncIOMotorCollection a ogni accesso
  `db.taccuino_memories`, quindi il monkey-patch per-istanza non funziona.
  Patchiamo invece i metodi direttamente sulle classi
  `AsyncIOMotorCollection` + `Collection` di pymongo (wrapper sync), con
  check dinamico del `self.name` dentro il wrapper. Il wrapper è
  idempotente (flag `_ollenya_firewall_wrapped`).
"""
from __future__ import annotations

import functools
import logging
import os
from contextvars import ContextVar
from typing import Any, Iterable, Tuple

log = logging.getLogger("ollenya.memory_firewall")

PROTECTED_COLLECTIONS: Tuple[str, ...] = (
    "taccuino_memories",
    "taccuino_timeline",
    "taccuino_key_facts",
    "taccuino_situations",
    "taccuino_situation_evidences",
)

BLOCKED_METHODS: Tuple[str, ...] = (
    "insert_one",
    "insert_many",
    "update_one",
    "update_many",
    "replace_one",
    "find_one_and_update",
    "find_one_and_replace",
    "bulk_write",
    "delete_one",  # elimina memoria è una scrittura
    "delete_many",
)

device_only_request: ContextVar[bool] = ContextVar("device_only_request", default=False)


class RemoteMemoryBlocked(RuntimeError):
    """Scrittura su memoria remota rifiutata dal firewall device-only."""


def enforce_all_global() -> bool:
    return os.environ.get("OLLENYA_DEVICE_ONLY_ENFORCE_ALL", "0").strip() == "1"


def _block_reason() -> str | None:
    if enforce_all_global():
        return "enforce_all"
    try:
        if device_only_request.get():
            return "request_device_only"
    except LookupError:
        pass
    return None


def is_memory_write_blocked() -> Tuple[bool, str | None]:
    reason = _block_reason()
    return (reason is not None, reason)


_FIREWALL_INSTALLED = False


def _make_wrapper(method_name, orig, is_coroutine, protected_set):
    @functools.wraps(orig)
    def _wrapped(self, *args, **kwargs):
        name = getattr(self, "name", None)
        if name in protected_set:
            blocked, reason = is_memory_write_blocked()
            if blocked:
                log.info(
                    "[firewall] BLOCKED %s.%s reason=%s",
                    name, method_name, reason,
                )
                # Diagnostica: registra nel ring buffer (zero contenuto).
                try:
                    from . import diag as _diag
                    _diag.record_block(name, method_name, reason or "unknown")
                except Exception:
                    pass
                exc = RemoteMemoryBlocked(
                    f"remote memory write blocked on {name}.{method_name} "
                    f"(reason={reason})"
                )
                if is_coroutine:
                    async def _raise():
                        raise exc
                    return _raise()
                raise exc
        return orig(self, *args, **kwargs)
    _wrapped._ollenya_firewall_wrapped = True  # type: ignore[attr-defined]
    return _wrapped


def install_firewall(db: Any, *, collections: Iterable[str] = PROTECTED_COLLECTIONS) -> None:
    """Patch delle classi collection di Motor + pymongo.

    Idempotente: non raddoppia i wrapper. `db` è usato solo per risalire
    alle classi; il patch è applicato al livello di classe (non istanza)
    perché Motor restituisce una nuova collection a ogni attribute access.
    """
    global _FIREWALL_INSTALLED
    if _FIREWALL_INSTALLED:
        return

    protected_set = frozenset(collections)
    classes_to_patch = []

    # AsyncIOMotorCollection (async)
    try:
        from motor.motor_asyncio import AsyncIOMotorCollection
        classes_to_patch.append((AsyncIOMotorCollection, True))
    except Exception as e:  # pragma: no cover
        log.warning("[firewall] motor not patchable: %s", e)

    # pymongo Collection (sync) — belt-and-suspenders
    try:
        from pymongo.collection import Collection as _SyncColl
        classes_to_patch.append((_SyncColl, False))
    except Exception:
        pass

    patched_count = 0
    for cls, is_async in classes_to_patch:
        for method_name in BLOCKED_METHODS:
            orig = getattr(cls, method_name, None)
            if orig is None:
                continue
            if getattr(orig, "_ollenya_firewall_wrapped", False):
                continue
            wrapped = _make_wrapper(method_name, orig, is_async, protected_set)
            setattr(cls, method_name, wrapped)
            patched_count += 1

    _FIREWALL_INSTALLED = True
    log.info(
        "[firewall] installed: patched %d methods across %d class(es), "
        "%d protected collections, enforce_all=%s",
        patched_count, len(classes_to_patch), len(protected_set),
        enforce_all_global(),
    )


def set_request_device_only(value: bool) -> Any:
    return device_only_request.set(bool(value))


def reset_request_device_only(token: Any) -> None:
    try:
        device_only_request.reset(token)
    except Exception:
        pass


__all__ = [
    "PROTECTED_COLLECTIONS",
    "BLOCKED_METHODS",
    "RemoteMemoryBlocked",
    "device_only_request",
    "enforce_all_global",
    "is_memory_write_blocked",
    "install_firewall",
    "set_request_device_only",
    "reset_request_device_only",
]
