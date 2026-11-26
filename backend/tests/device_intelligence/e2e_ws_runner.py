"""
Test E2E 18.3: WebSocket /api/device/converse-ws con autenticazione reale.
Misura end-to-end: text_delta, text_final, audio_chunks, audio_end, close.
"""
import asyncio
import json
import time
import os
import sys
import urllib.request

async def main():
    token = os.environ.get("TEST_SESSION_TOKEN", "")
    if not token:
        # Auto-login dev
        req = urllib.request.Request(
            "http://localhost:8001/api/auth/dev-login",
            data=json.dumps({"email": "dev@koda.local", "password": "Dev2026!Secure"}).encode(),
            headers={"Content-Type": "application/json"},
        )
        data = json.loads(urllib.request.urlopen(req).read())
        token = data.get("session_token", "")
        print(f"[test] got token len={len(token)}")

    try:
        import websockets
    except Exception:
        print("[SKIP] websockets client not installed")
        return 0

    uri = f"ws://localhost:8001/api/device/converse-ws?token={token}"
    packet = {
        "version": 1, "mode": "device_only",
        "text": "Dimmi in una riga come ridurre la latenza STT su Android.",
        "context": ["L'utente usa un Honor Magic con endpointing lento."],
        "intent": "question",
        "style": "tono: familiare; lunghezza: breve; rispondi concisamente",
        "voice": {"pitchHz": 150, "wordsPerMinute": 125, "pauseMs": 180, "relativeVolume": 0.55},
    }
    t0 = time.time()
    text_deltas = 0
    audio_chunks = 0
    audio_bytes = 0
    final_text = ""
    final_usage = {}

    async with websockets.connect(uri) as ws:
        await ws.send(json.dumps(packet))
        async for raw in ws:
            msg = json.loads(raw)
            t = msg.get("type")
            if t == "ai_text_delta":
                text_deltas += 1
            elif t == "ai_text_final":
                final_text = msg.get("text", "")
                final_usage = msg.get("usage", {})
            elif t == "audio_chunk":
                audio_chunks += 1
            elif t == "audio_end":
                audio_bytes = msg.get("bytes", 0)
            elif t == "close":
                break
            elif t == "error":
                print(f"[FAIL] server error: {msg.get('message')}")
                return 1
    dt = time.time() - t0

    print(f"[18.3 WS] final_text_len={len(final_text)} usage={final_usage}")
    print(f"[18.3 WS] text_deltas={text_deltas} audio_chunks={audio_chunks} audio_bytes={audio_bytes}")
    print(f"[18.3 WS] total_wall_ms={int(dt*1000)}")
    assert len(final_text) > 0, "final text vuoto"
    assert final_usage.get("input_tokens", 0) > 0, "no input tokens"
    assert final_usage.get("output_tokens", 0) > 0, "no output tokens"
    # Audio può essere assente se ElevenLabs è giù; non blocchiamo
    print("[18.3 WS] PASS")
    return 0

sys.exit(asyncio.run(main()))
