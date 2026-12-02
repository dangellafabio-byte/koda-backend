"""
Test completi OLLENYA 18.3 — firewall memoria remota, kill switch globale,
protezione per-richiesta, isolamento WS device-only.

Eseguibili con `python -m pytest backend/tests/device_intelligence/test_18_3.py`.
"""
import os
import sys
import asyncio
import importlib
from unittest.mock import MagicMock, AsyncMock, patch

import pytest

# Rende importabile backend/ come package root dei nostri moduli di test
BACKEND_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
if BACKEND_ROOT not in sys.path:
    sys.path.insert(0, BACKEND_ROOT)


@pytest.fixture
def fresh_firewall(monkeypatch):
    """Resetta lo stato globale del firewall tra test."""
    from device_intelligence import memory_firewall as fw
    # Forza reinstall ad ogni test
    fw._FIREWALL_INSTALLED = False
    monkeypatch.setenv("OLLENYA_DEVICE_ONLY_ENFORCE_ALL", "0")
    yield fw


@pytest.fixture
async def real_db(fresh_firewall):
    """Vero AsyncIOMotorClient contro MongoDB locale. Usa un DB temporaneo
    `ollenya_test_fw_<pid>` isolato per PID.

    Nessun hard-delete/drop automatico: la pulizia del DB di test resta
    manuale, per rispettare la policy anti-drop sulle produzione.
    Il nome DB contiene il pid del test runner, quindi è disgiunto dai DB
    di produzione e di altri test paralleli.
    """
    from motor.motor_asyncio import AsyncIOMotorClient
    url = os.environ.get("MONGO_URL", "mongodb://localhost:27017")
    dbname = f"ollenya_test_fw_{os.getpid()}"
    c = AsyncIOMotorClient(url)
    db = c[dbname]
    fresh_firewall.install_firewall(db)
    yield db
    # Nessun drop_database, nessun delete_many di cleanup.
    c.close()


@pytest.mark.asyncio
async def test_firewall_blocks_protected_when_enforce_all(real_db, fresh_firewall, monkeypatch):
    monkeypatch.setenv("OLLENYA_DEVICE_ONLY_ENFORCE_ALL", "1")
    with pytest.raises(fresh_firewall.RemoteMemoryBlocked):
        await real_db.taccuino_memories.insert_one({"test": 1})
    with pytest.raises(fresh_firewall.RemoteMemoryBlocked):
        await real_db.taccuino_timeline.insert_one({"t": 1})
    with pytest.raises(fresh_firewall.RemoteMemoryBlocked):
        await real_db.taccuino_key_facts.update_one({"id": "x"}, {"$set": {"a": 1}}, upsert=True)
    with pytest.raises(fresh_firewall.RemoteMemoryBlocked):
        await real_db.taccuino_situations.insert_one({"s": 1})
    with pytest.raises(fresh_firewall.RemoteMemoryBlocked):
        await real_db.taccuino_situation_evidences.insert_one({"e": 1})


@pytest.mark.asyncio
async def test_firewall_allows_operational_when_enforce_all(real_db, fresh_firewall, monkeypatch):
    """taccuino_profile e sessions sono operativi e non devono mai essere bloccati."""
    monkeypatch.setenv("OLLENYA_DEVICE_ONLY_ENFORCE_ALL", "1")
    r1 = await real_db.taccuino_profile.update_one(
        {"id": "canary"}, {"$set": {"email": "c@x"}}, upsert=True
    )
    assert r1.upserted_id is not None or r1.matched_count >= 0
    r2 = await real_db.sessions.update_one(
        {"session_token": "canary_tok"}, {"$set": {"email": "c@x"}}, upsert=True
    )
    assert r2.upserted_id is not None or r2.matched_count >= 0


@pytest.mark.asyncio
async def test_firewall_request_flag_blocks_without_enforce_all(real_db, fresh_firewall, monkeypatch):
    monkeypatch.setenv("OLLENYA_DEVICE_ONLY_ENFORCE_ALL", "0")
    tok = fresh_firewall.set_request_device_only(True)
    try:
        with pytest.raises(fresh_firewall.RemoteMemoryBlocked):
            await real_db.taccuino_memories.insert_one({"test": 1})
    finally:
        fresh_firewall.reset_request_device_only(tok)
    # Dopo reset, l'insert deve passare (nessuna cleanup delete qui:
    # il canary resta nel DB di test isolato — vedi fixture real_db).
    r = await real_db.taccuino_memories.insert_one({"canary": 1})
    assert r.inserted_id is not None


@pytest.mark.asyncio
async def test_firewall_delete_also_blocked(fresh_firewall, monkeypatch):
    """delete_one e delete_many sulle collezioni protette sono wrappati.

    Verifichiamo che:
      (a) il wrapper sia installato sulla classe Motor
      (b) il wrapper sollevi RemoteMemoryBlocked quando enforce_all=1
          SENZA mai invocare l'operazione reale.
    """
    from motor.motor_asyncio import AsyncIOMotorCollection
    from motor.motor_asyncio import AsyncIOMotorClient
    # Assicura firewall installato
    url = os.environ.get("MONGO_URL", "mongodb://localhost:27017")
    c = AsyncIOMotorClient(url)
    db = c[f"ollenya_test_fw_check_{os.getpid()}"]
    fresh_firewall.install_firewall(db)
    try:
        # (a) wrapper flag presente
        assert getattr(AsyncIOMotorCollection.delete_one, "_ollenya_firewall_wrapped", False)
        assert getattr(AsyncIOMotorCollection.delete_many, "_ollenya_firewall_wrapped", False)
        # (b) con enforce_all=1, il wrapper deve sollevare SENZA toccare Mongo
        monkeypatch.setenv("OLLENYA_DEVICE_ONLY_ENFORCE_ALL", "1")
        # Chiamiamo il wrapper manualmente con un mock di self (nome protetto)
        fake_self = type("Fake", (), {"name": "taccuino_memories"})()
        with pytest.raises(fresh_firewall.RemoteMemoryBlocked):
            # Il wrapper ritorna una coroutine se is_coroutine=True
            coro = AsyncIOMotorCollection.delete_one(fake_self, {"never": "matches"})
            await coro
    finally:
        c.close()


# ---------------- device_only packet & stream prompt --------------------

def test_device_packet_validate_accepts_valid():
    from device_intelligence.device_only import validate
    p = {
        "version": 1, "mode": "device_only",
        "text": "ciao", "context": [],
        "intent": "conversation", "style": "neutro",
        "voice": {"pitchHz": 180.0, "wordsPerMinute": 150.0, "pauseMs": 200.0, "relativeVolume": 0.5},
    }
    assert validate(p) == p


def test_device_packet_rejects_wrong_mode():
    from device_intelligence.device_only import validate
    with pytest.raises(ValueError):
        validate({
            "version": 1, "mode": "cloud",
            "text": "x", "context": [], "intent": "x", "style": "x", "voice": {},
        })


def test_device_packet_rejects_unknown_voice_keys():
    from device_intelligence.device_only import validate
    with pytest.raises(ValueError):
        validate({
            "version": 1, "mode": "device_only",
            "text": "x", "context": [], "intent": "x", "style": "x",
            "voice": {"pitchHz": 180.0, "foo": 1},
        })


def test_device_packet_rejects_oversized():
    from device_intelligence.device_only import validate
    big = "x" * 30000
    with pytest.raises(ValueError):
        validate({
            "version": 1, "mode": "device_only",
            "text": big, "context": [], "intent": "x", "style": "x", "voice": {},
        })


def test_build_system_includes_prompt_injection_defense():
    """Il system prompt deve esplicitare che intent/style/voice non sono ordini."""
    from device_intelligence.device_only import _build_system
    s = _build_system({})
    low = s.lower()
    # Deve contenere istruzioni esplicite di sicurezza
    assert "prompt injection" in low or "ignora" in low
    # Deve istruire il modello a non inventare ricordi
    assert "non inventare" in low or "non fingere" in low
    # Deve dire che text ha priorità su intent/style
    assert "text" in low and ("priorit" in low or "segui il testo" in low)


# ---------------- audit (synthetic measurement comparison) ---------------

def test_audit_detects_zero_remote_memory():
    from device_intelligence.audit import compare
    before = {
        "turns": 10, "input_tokens": 5000, "output_tokens": 2000,
        "cost_usd": 0.05, "memory_reads": 50, "memory_writes": 20,
        "memory_bytes_written": 10000, "audio_upload_bytes": 2048000,
    }
    after = {
        "turns": 10, "input_tokens": 2500, "output_tokens": 1800,
        "cost_usd": 0.025, "memory_reads": 0, "memory_writes": 0,
        "memory_bytes_written": 0, "audio_upload_bytes": 0,
    }
    r = compare(before, after)
    assert r["zero_remote_memory_and_audio_observed"] is True
    assert r["reduction_pct"]["input_tokens"] == 50.0
    assert r["reduction_pct"]["memory_writes"] == 100.0
    assert r["reduction_pct"]["audio_upload_bytes"] == 100.0


def test_audit_detects_residual_remote_memory():
    """Se dopo la migrazione memory_writes non è zero, il flag deve essere False."""
    from device_intelligence.audit import compare
    before = {"turns": 10, "input_tokens": 100, "output_tokens": 100,
              "cost_usd": 0.01, "memory_reads": 10, "memory_writes": 10,
              "memory_bytes_written": 1000, "audio_upload_bytes": 100}
    after = {"turns": 10, "input_tokens": 50, "output_tokens": 100,
             "cost_usd": 0.005, "memory_reads": 0, "memory_writes": 1,
             "memory_bytes_written": 0, "audio_upload_bytes": 0}
    r = compare(before, after)
    assert r["zero_remote_memory_and_audio_observed"] is False


# ---------------- RC17.1 adaptive response budget ---------------

def test_adaptive_budget_ordinary_unchanged():
    from device_intelligence.device_only import max_tokens_for, _build_system
    p = {"intent": "conversation"}
    assert max_tokens_for(p) == 260
    assert "1-2" in _build_system(p)


def test_adaptive_budget_reflection_longer():
    from device_intelligence.device_only import max_tokens_for, _build_system
    for intent in ("personal_reflection", "overall_summary"):
        p = {"intent": intent}
        assert max_tokens_for(p) == 650
        s = _build_system(p)
        assert "articolato" in s and "1-2 frasi brevi" not in s
    assert 260 < max_tokens_for({"intent": "temporal_evolution"}) <= 650
    assert max_tokens_for({}) == 260
    # le regole di sicurezza restano presenti anche nelle risposte lunghe
    s = _build_system({"intent": "personal_reflection"}).lower()
    assert "non inventare" in s and "prompt injection" in s and "ipotizzi" in s
