"""
Test specifici OLLENYA 18.3-rc3 — invarianti di routing e privacy.

Oggetto:
 1. Il packet device_only NON contiene mai bytes audio originali.
 2. Il contratto stateless rifiuta ogni campo extra (prompt injection).
 3. L'audio sintetizzato lato server ritorna in bytes al chiamante, non
    cade in una path legacy.
 4. L'audio bytes è trasportato al client via WS come base64, senza
    passare per upload client.
 5. Il firewall blocca tutte le collezioni di memoria conversazionale
    anche quando il flag per-request è attivo (device-only header).

Eseguibili con `python -m pytest backend/tests/device_intelligence/test_18_3_rc3.py`.
"""
import json
import os
import sys
import asyncio
from unittest.mock import AsyncMock, MagicMock

import pytest

BACKEND_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
if BACKEND_ROOT not in sys.path:
    sys.path.insert(0, BACKEND_ROOT)


# --- 1. Packet invariants ---------------------------------------------------

def _valid_packet(**overrides):
    base = {
        "version": 1,
        "mode": "device_only",
        "text": "Mi sento un po' stanco oggi.",
        "context": [],
        "intent": "chat",
        "style": "",
        "voice": {},
    }
    base.update(overrides)
    return base


def test_packet_rejects_audio_field():
    """Prompt-injection: un campo `audio` non previsto fa fallire la validate."""
    from device_intelligence.device_only import validate
    bad = _valid_packet()
    bad["audio"] = "AAAAbase64AAAA"
    with pytest.raises(ValueError):
        validate(bad)


def test_packet_rejects_extra_fields():
    """Qualunque campo extra fa fallire la validate (allowlist stretta)."""
    from device_intelligence.device_only import validate
    for extra in ("audio_bytes", "raw_wav", "memory_remote", "server_memory", "upload"):
        bad = _valid_packet()
        bad[extra] = 1
        with pytest.raises(ValueError):
            validate(bad)


def test_packet_accepts_only_voice_whitelist():
    """voice: ammessi solo pitchHz/wordsPerMinute/pauseMs/relativeVolume."""
    from device_intelligence.device_only import validate
    ok = _valid_packet(voice={
        "pitchHz": 180.0, "wordsPerMinute": 110.0, "pauseMs": 300.0, "relativeVolume": 0.7,
    })
    assert validate(ok) is ok  # valid
    bad = _valid_packet(voice={"raw_waveform": 1.0})
    with pytest.raises(ValueError):
        validate(bad)


def test_packet_size_budget():
    """Un packet gigante (24KB+) viene rifiutato → nessun audio originale."""
    from device_intelligence.device_only import validate
    big_text = "x" * 25000
    with pytest.raises(ValueError):
        validate(_valid_packet(text=big_text))


# --- 2. respond() non chiama upload né network esterno per audio -----------

@pytest.mark.asyncio
async def test_respond_uses_injected_synth_only():
    """`respond` consuma solo gli adapter iniettati; non apre socket, non
    tocca il filesystem, non invoca fetch audio."""
    from device_intelligence.device_only import respond
    generate = AsyncMock(return_value={"text": "ok", "input_tokens": 10, "output_tokens": 2})
    synthesize = AsyncMock(return_value=b"MP3-BYTES-HERE")
    count_tokens = MagicMock(return_value=100)
    metric_rows = []
    def metric(d): metric_rows.append(d)
    p = _valid_packet()
    out = await respond(p, generate=generate, synthesize=synthesize,
                        count_tokens=count_tokens, metric=metric)
    assert out["text"] == "ok"
    assert out["audio"] == b"MP3-BYTES-HERE"
    assert generate.await_count == 1
    assert synthesize.await_count == 1
    # L'invariante critica: il system prompt NON contiene bytes audio,
    # NON cita l'audio del cliente come input raw.
    system_arg = generate.await_args.kwargs["system"]
    assert "audio" not in system_arg.lower() or "prosodic" in system_arg.lower() or "prosod" in system_arg.lower()
    # Nessuna scrittura di "audio_bytes" o "wav" nel payload utente.
    user_arg = generate.await_args.kwargs["user"]
    assert "audio_bytes" not in user_arg
    assert "wav" not in user_arg
    assert "raw_audio" not in user_arg


@pytest.mark.asyncio
async def test_respond_token_budget_enforced():
    """Se count_tokens supera il budget, respond solleva senza invocare generate."""
    from device_intelligence.device_only import respond
    generate = AsyncMock()
    synthesize = AsyncMock()
    count_tokens = MagicMock(return_value=5000)
    with pytest.raises(ValueError):
        await respond(_valid_packet(), generate=generate, synthesize=synthesize,
                      count_tokens=count_tokens, metric=lambda d: None)
    generate.assert_not_awaited()
    synthesize.assert_not_awaited()


# --- 3. WS → base64 transport integrity ------------------------------------

@pytest.mark.asyncio
async def test_ws_sends_audio_as_base64_chunks():
    """Verifica che la path WS trasforma i bytes TTS in `audio_chunk` base64
    + `audio_end` passando attraverso gli adapter iniettati. Non apre un vero
    socket: mocka WebSocket.receive_text/send_text/close."""
    import base64
    from device_intelligence import ws as ws_mod
    sent = []

    class FakeQP(dict):
        def get(self, k, default=None):
            return super().get(k, default)

    class FakeWS:
        client_state = None
        query_params = FakeQP(token="canary-token")
        async def accept(self):
            pass
        async def send_text(self, s):
            sent.append(s)
        async def receive_text(self):
            return json.dumps(_valid_packet())
        async def close(self, code=1000, reason=""):
            pass

    async def resolve_uid(tok):
        assert tok == "canary-token"
        return "uid-canary"

    async def stream_generate(packet, uid):
        # 2 delta + final (nomenclatura ws.py: delta/final)
        yield {"type": "delta", "text": "Ciao "}
        yield {"type": "delta", "text": "Fabio"}
        yield {
            "type": "final",
            "text": "Ciao Fabio",
            "usage": {"input_tokens": 50, "output_tokens": 3, "model_ms": 100},
        }

    async def synthesize(text, style, uid):
        # 30 KB → ≥ 2 chunk (CHUNK=12*1024)
        return b"A" * (30 * 1024)

    # Forza flag abilitato per il test
    os.environ["OLLENYA_DEVICE_ONLY_ENABLED"] = "1"
    try:
        await ws_mod.handle_device_ws(
            FakeWS(),
            stream_generate=stream_generate,
            synthesize=synthesize,
            resolve_uid=resolve_uid,
        )
    finally:
        pass

    msgs = [json.loads(s) for s in sent]
    kinds = [m.get("type") for m in msgs]
    assert "ai_text_delta" in kinds
    assert "ai_text_final" in kinds
    audio_chunks = [m for m in msgs if m.get("type") == "audio_chunk"]
    assert len(audio_chunks) >= 2, f"expected >=2 chunk, got {len(audio_chunks)}"
    # Ogni chunk è base64 valido e decodifica a bytes
    for c in audio_chunks:
        assert c.get("mime") == "audio/mpeg"
        decoded = base64.b64decode(c["base64"])
        assert isinstance(decoded, (bytes, bytearray)) and len(decoded) > 0
    # audio_end riporta bytes totali uguali alla somma dei chunk decodificati
    audio_end = next(m for m in msgs if m.get("type") == "audio_end")
    total = sum(len(base64.b64decode(c["base64"])) for c in audio_chunks)
    assert audio_end["bytes"] == total == 30 * 1024
    assert "close" in kinds
    # Invarianti di privacy sul protocollo
    joined = " ".join(sent).lower()
    for forbidden in ("upload", "ingest_memory", "store_remote",
                      "taccuino_memories", "taccuino_timeline"):
        assert forbidden not in joined


# --- 4. Firewall: tutte le collezioni di memoria bloccate ------------------

@pytest.mark.asyncio
async def test_firewall_blocks_all_memory_collections_under_enforce():
    """Regressione chiave: patch a livello di CLASSE copre insert/update/delete/
    aggregate su tutte le collection di memoria conversazionale."""
    from motor.motor_asyncio import AsyncIOMotorClient
    from device_intelligence import memory_firewall as fw
    fw._FIREWALL_INSTALLED = False
    url = os.environ.get("MONGO_URL", "mongodb://localhost:27017")
    dbname = f"ollenya_test_rc3_{os.getpid()}"
    c = AsyncIOMotorClient(url)
    db = c[dbname]
    fw.install_firewall(db)
    os.environ["OLLENYA_DEVICE_ONLY_ENFORCE_ALL"] = "1"
    try:
        protected = [
            "taccuino_memories",
            "taccuino_timeline",
            "taccuino_key_facts",
            "taccuino_situations",
            "taccuino_situation_evidences",
        ]
        for name in protected:
            coll = db[name]
            with pytest.raises(fw.RemoteMemoryBlocked):
                await coll.insert_one({"canary": name})
            with pytest.raises(fw.RemoteMemoryBlocked):
                await coll.update_one({"x": 1}, {"$set": {"a": 1}}, upsert=True)
            with pytest.raises(fw.RemoteMemoryBlocked):
                await coll.delete_one({"x": 1})
            with pytest.raises(fw.RemoteMemoryBlocked):
                await coll.replace_one({"x": 1}, {"y": 2}, upsert=True)
            with pytest.raises(fw.RemoteMemoryBlocked):
                await coll.find_one_and_update({"x": 1}, {"$set": {"a": 1}})
            # Note: aggregate/find sono letture; non vengono bloccate dal
            # firewall. L'invariante per la pipeline DI è "il server non
            # chiama queste collezioni" lato device_only, non "le letture
            # sono vietate per tutti" (la timeline standard legge).
    finally:
        os.environ["OLLENYA_DEVICE_ONLY_ENFORCE_ALL"] = "0"
        c.close()


@pytest.mark.asyncio
async def test_firewall_per_request_context_blocks_writes():
    """Con enforce_all=0 ma context-var device_only attivo, la stessa
    collection rifiuta scritture solo in questa request."""
    from motor.motor_asyncio import AsyncIOMotorClient
    from device_intelligence import memory_firewall as fw
    fw._FIREWALL_INSTALLED = False
    url = os.environ.get("MONGO_URL", "mongodb://localhost:27017")
    dbname = f"ollenya_test_rc3b_{os.getpid()}"
    c = AsyncIOMotorClient(url)
    db = c[dbname]
    fw.install_firewall(db)
    os.environ["OLLENYA_DEVICE_ONLY_ENFORCE_ALL"] = "0"
    # Baseline: fuori context, consentito (non è produzione)
    await db.taccuino_memories.insert_one({"canary": "baseline-rc3b"})
    # Dentro context-var: bloccato
    tok = fw.set_request_device_only(True)
    try:
        with pytest.raises(fw.RemoteMemoryBlocked):
            await db.taccuino_memories.insert_one({"canary": "in-ctx-rc3b"})
    finally:
        fw.reset_request_device_only(tok)
    # Dopo reset: di nuovo consentito
    await db.taccuino_memories.insert_one({"canary": "after-ctx-rc3b"})
    c.close()


# --- RC15: modalità scritta text_only → nessuna sintesi vocale -------------

@pytest.mark.asyncio
async def test_ws_text_only_skips_tts_and_strips_flag():
    from device_intelligence import ws as ws_mod
    sent, seen_packets, tts_calls = [], [], []

    class FakeQP(dict):
        def get(self, k, default=None):
            return super().get(k, default)

    class FakeWS:
        client_state = None
        query_params = FakeQP(token="t")
        async def accept(self): pass
        async def send_text(self, s): sent.append(s)
        async def receive_text(self): return json.dumps({**_valid_packet(), "text_only": True})
        async def close(self, code=1000, reason=""): pass

    async def resolve_uid(tok): return "uid-x"

    async def stream_generate(packet, uid):
        seen_packets.append(dict(packet))
        yield {"type": "final", "text": "Ciao", "usage": {"input_tokens": 1, "output_tokens": 1}}

    async def synthesize(text, style, uid):
        tts_calls.append(text)
        return b"A" * 100

    os.environ["OLLENYA_DEVICE_ONLY_ENABLED"] = "1"
    await ws_mod.handle_device_ws(FakeWS(), stream_generate=stream_generate,
                                  synthesize=synthesize, resolve_uid=resolve_uid)
    kinds = [json.loads(s).get("type") for s in sent]
    assert "ai_text_final" in kinds
    assert "audio_chunk" not in kinds and "audio_end" not in kinds
    assert tts_calls == []
    assert seen_packets and "text_only" not in seen_packets[0]
