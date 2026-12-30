"""The free voice: macOS `say`, and the rule that Fish is used only by name."""
import asyncio
import os
import stat
import sys

import pytest

import tts


def test_fish_is_never_chosen_without_being_asked_for(monkeypatch):
    monkeypatch.delenv("JARVIS_TTS", raising=False)
    monkeypatch.setattr(tts, "local_available", lambda: True)
    assert tts.engine("a-real-looking-key") == "local"


def test_fish_needs_both_the_switch_and_a_key(monkeypatch):
    monkeypatch.setenv("JARVIS_TTS", "fish")
    monkeypatch.setattr(tts, "local_available", lambda: True)
    assert tts.engine("key") == "fish"
    assert tts.engine("") == "local"


def test_no_voice_at_all_is_none(monkeypatch):
    monkeypatch.delenv("JARVIS_TTS", raising=False)
    monkeypatch.setattr(tts, "local_available", lambda: False)
    assert tts.engine("") == "none"


def _fake_say(tmp_path, body):
    """A stand-in `say` on PATH: never the real binary in the suite."""
    bindir = tmp_path / "bin"
    bindir.mkdir()
    script = bindir / "say"
    script.write_text(f"#!{sys.executable}\n" + body)
    script.chmod(script.stat().st_mode | stat.S_IEXEC)
    return bindir


@pytest.mark.asyncio
async def test_local_synthesis_reads_text_from_stdin_and_returns_the_wav(tmp_path, monkeypatch):
    log = tmp_path / "argv.txt"
    bindir = _fake_say(tmp_path, (
        "import sys\n"
        "args = sys.argv[1:]\n"
        "text = sys.stdin.read()\n"
        f"open({str(log)!r}, 'w').write(repr(args) + '\\n' + text)\n"
        "out = args[args.index('-o') + 1]\n"
        "open(out, 'wb').write(b'RIFF' + b'\\0' * 100)\n"))
    monkeypatch.setenv("PATH", f"{bindir}{os.pathsep}{os.environ['PATH']}")
    monkeypatch.setattr(tts, "local_available", lambda: True)
    r = await tts.synthesize_local("-v evil Good evening, sir.", voice="Daniel", rate="185")
    assert r is not None and r.audio.startswith(b"RIFF")
    argv, text = log.read_text().split("\n", 1)
    assert text == "-v evil Good evening, sir."          # the sentence never became an option
    assert "'-v', 'Daniel'" in argv and "'-f', '-'" in argv


@pytest.mark.asyncio
async def test_a_missing_voice_falls_back_to_the_system_voice(tmp_path, monkeypatch):
    bindir = _fake_say(tmp_path, (
        "import sys\n"
        "args = sys.argv[1:]\n"
        "sys.stdin.read()\n"
        "if '-v' in args: sys.exit(1)\n"
        "open(args[args.index('-o') + 1], 'wb').write(b'RIFF' + b'\\0' * 100)\n"))
    monkeypatch.setenv("PATH", f"{bindir}{os.pathsep}{os.environ['PATH']}")
    monkeypatch.setattr(tts, "local_available", lambda: True)
    r = await tts.synthesize_local("Hello.", voice="NoSuchVoice")
    assert r is not None
