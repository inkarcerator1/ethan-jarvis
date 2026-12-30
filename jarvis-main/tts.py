"""
tts.py — speech synthesis, one request per sentence chunk.

Two engines. The default, "local", is macOS's own `say`: free, offline, no
key, no account -- JARVIS costs nothing to run. "fish" is Fish Audio, a paid
API, used only when JARVIS_TTS=fish AND a key is set, so a key left in .env
can never start spending on its own.

The Fish response is streamed so time-to-first-byte can be measured; either
way the chunk is returned whole because the browser decodes one complete
file per chunk (decodeAudioData takes MP3 and WAV alike).
"""
from __future__ import annotations

import asyncio
import logging
import os
import shutil
import sys
import tempfile
import time
from dataclasses import dataclass
from typing import Optional

import httpx

log = logging.getLogger("jarvis.tts")

FISH_TTS_URL = "https://api.fish.audio/v1/tts"

# Daniel is the British English voice every Mac ships with.
DEFAULT_LOCAL_VOICE = "Daniel"
DEFAULT_LOCAL_RATE = "185"      # words per minute; `say`'s own default is ~175


def engine(fish_api_key: str = "") -> str:
    """Which engine speaks: "fish" only when asked for by name and keyed,
    "local" whenever `say` exists, otherwise "none" (replies appear as text)."""
    if os.getenv("JARVIS_TTS", "local").strip().lower() == "fish" and fish_api_key:
        return "fish"
    if local_available():
        return "local"
    return "none"


def local_available() -> bool:
    return sys.platform == "darwin" and shutil.which("say") is not None


@dataclass
class SynthResult:
    audio: bytes
    first_byte_sec: float
    total_sec: float


async def synthesize_local(text: str, *, voice: Optional[str] = None,
                           rate: Optional[str] = None, timeout: float = 15.0) -> Optional[SynthResult]:
    """Render `text` with macOS `say` into a 16-bit WAV and return its bytes.

    The text goes in on stdin (`-f -`), never as an argument, so a sentence
    that starts with "-" cannot be read as an option. If the configured voice
    is not installed, `say` fails and this retries once with the system voice.
    """
    text = (text or "").strip()
    if not text or not local_available():
        return None
    voice = voice if voice is not None else os.getenv("JARVIS_SAY_VOICE", DEFAULT_LOCAL_VOICE)
    rate = rate if rate is not None else os.getenv("JARVIS_SAY_RATE", DEFAULT_LOCAL_RATE)
    t0 = time.monotonic()
    with tempfile.TemporaryDirectory(prefix="jarvis-tts-") as tmp:
        out = os.path.join(tmp, "chunk.wav")
        for v in ([voice, None] if voice else [None]):
            args = ["say", "-o", out, "--file-format=WAVE", "--data-format=LEI16@22050", "-f", "-"]
            if v:
                args[1:1] = ["-v", v]
            if rate:
                args[1:1] = ["-r", str(rate)]
            try:
                proc = await asyncio.create_subprocess_exec(
                    *args, stdin=asyncio.subprocess.PIPE,
                    stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.PIPE)
                _, err = await asyncio.wait_for(proc.communicate(text.encode()), timeout)
            except (OSError, asyncio.TimeoutError) as e:
                log.error(f"say failed: {e}")
                return None
            if proc.returncode == 0 and os.path.exists(out) and os.path.getsize(out) > 44:
                with open(out, "rb") as f:
                    audio = f.read()
                elapsed = time.monotonic() - t0
                return SynthResult(audio, elapsed, elapsed)
            log.warning(f"say exited {proc.returncode} (voice {v!r}): {(err or b'').decode(errors='replace').strip()[:200]}")
    return None


async def synthesize_chunk(text: str, *, api_key: str, voice_id: str,
                           client: Optional[httpx.AsyncClient] = None,
                           latency: str = "balanced", timeout: float = 15.0) -> Optional[SynthResult]:
    text = (text or "").strip()
    if not text or not api_key:
        return None
    own = client is None
    client = client or httpx.AsyncClient(timeout=timeout)
    t0 = time.monotonic()
    first: Optional[float] = None
    buf = bytearray()
    try:
        async with client.stream(
            "POST", FISH_TTS_URL,
            headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
            json={"text": text, "reference_id": voice_id, "format": "mp3", "mp3_bitrate": 128, "latency": latency},
            timeout=timeout,
        ) as resp:
            if resp.status_code != 200:
                log.error(f"TTS {resp.status_code} for {text[:40]!r}")
                return None
            async for part in resp.aiter_bytes():
                if first is None:
                    first = time.monotonic() - t0
                buf.extend(part)
    except (httpx.HTTPError, OSError) as e:
        log.error(f"TTS error: {e}")
        return None
    finally:
        if own:
            try:
                await client.aclose()
            except Exception as e:      # never turn a clean None into an exception
                log.debug(f"TTS client close failed: {e}")
    if not buf:
        return None
    return SynthResult(bytes(buf), first if first is not None else 0.0, time.monotonic() - t0)
