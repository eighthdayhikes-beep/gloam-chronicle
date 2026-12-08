"""Private, offline Qwen3-ASR bridge for Bard. One request per JSON line.
An independent llama.cpp Vulkan server is launched only for an armed voice join.
No user audio, transcripts, tokens or Discord identifiers are logged to disk.
"""
import base64
import ctypes
from io import BytesIO
import json
import os
from pathlib import Path
import re
import secrets
import socket
import subprocess
import sys
import time
import urllib.request

sys.stdin.reconfigure(encoding="utf-8")
sys.stdout.reconfigure(encoding="utf-8")

RAVENLOFT_DATA = Path(os.environ.get("LOCALAPPDATA") or (Path.home() / "AppData" / "Local")) / "Ravenloft"
MODEL = Path(os.environ.get("RAVENLOFT_QWEN_ASR_DIR") or RAVENLOFT_DATA / "models" / "Qwen3-ASR-1.7B-GGUF")
BIN = Path(os.environ.get("RAVENLOFT_LLAMA_SERVER") or RAVENLOFT_DATA / "tools" / "llama-server" / "llama-server.exe")
CORE = MODEL / "Qwen3-ASR-1.7B-Q8_0.gguf"
PROJECTOR = MODEL / "mmproj-Qwen3-ASR-1.7B-Q8_0.gguf"

QWEN_READY = False

PRIORITY = []  # No built-in campaign names; add yours in Ravenloft's Campaign name dictionary.

NAME_PATTERN = re.compile(r"^[\w\s'’\-.,]{2,88}$", re.UNICODE)

def profile_root():
    """Folder that holds ravenloft-living-chronicle when the app passed no settings file.
    Windows: APPDATA (or ~/AppData/Roaming) exactly as before. posix (Linux port): ignore
    APPDATA; XDG_CONFIG_HOME when absolute, else <home>/.config, where home is HOME when
    absolute, else the account's home from the password database. None when unknown."""
    if os.name == "nt":
        return Path(os.environ.get("APPDATA") or Path.home() / "AppData" / "Roaming")
    xdg = os.environ.get("XDG_CONFIG_HOME", "")
    if xdg and os.path.isabs(xdg):
        return Path(xdg)
    home = os.environ.get("HOME", "")
    if not (home and os.path.isabs(home)):
        try:
            import pwd
            home = pwd.getpwuid(os.getuid()).pw_dir
        except (ImportError, KeyError, OSError):
            home = ""
    return Path(home) / ".config" if home and os.path.isabs(home) else None

def vocabulary_names():
    names = list(PRIORITY)
    # The Bard bot passes the app's own name dictionary; run by hand, it falls back to Ravenloft's profile folder.
    configured = os.environ.get("RAVENLOFT_ASR_VOCABULARY", "")
    root = profile_root()
    custom = Path(configured) if configured and Path(configured).is_absolute() \
        else (root / "ravenloft-living-chronicle" / "bardbot" / "asr-vocabulary.json" if root else None)
    try:
        data = json.loads(custom.read_text(encoding="utf-8")) if custom else {}
        manual = data.get("names", [])
        if isinstance(manual, list):
            names = [x for x in manual if isinstance(x, str)] + names
    except (OSError, ValueError, TypeError):
        pass
    source = Path(__file__).resolve().parent.parent / "sample-codex.json"
    if not source.is_file():
        source = Path(__file__).resolve().parent.parent / "resources" / "sample-codex.json"
    try:
        entries = json.loads(source.read_text(encoding="utf-8")).get("entries", [])
        for entry in entries:
            if not isinstance(entry, dict):
                continue
            names.append(entry.get("name", ""))
            if isinstance(entry.get("aliases"), list):
                names.extend(entry["aliases"][:2])
    except (OSError, ValueError, TypeError):
        pass
    result, seen, size = [], set(), 0
    for raw in names:
        if not isinstance(raw, str):
            continue
        name = raw.strip()
        key = name.casefold()
        if not NAME_PATTERN.fullmatch(name) or key in seen or size + len(name) > 1350:
            continue
        result.append(name)
        seen.add(key)
        size += len(name) + 2
    return result

def vocabulary():
    return "Vocabulary (proper nouns): " + ", ".join(vocabulary_names()) + "."

CJK = re.compile(r"[　-〿぀-ヿ㐀-䶿一-鿿＀-￯]")

def clean_output(text):
    """Drop two known Qwen artifacts seen in real sessions: the system prompt's
    vocabulary list echoed back on near-silence, and CJK filler (e.g. a lone
    'mm' rendered in Chinese) on an English-only table."""
    if "vocabulary (proper nouns)" in text.casefold():
        return ""
    if CJK.search(text) and not re.search(r"[A-Za-z]{2}", text):
        return ""
    return text

def name_score(text, names):
    normalized = text.casefold().replace("’", "'")
    return sum(bool(re.search(r"(?<!\w)" + re.escape(name.casefold().replace("’", "'")) + r"(?!\w)", normalized))
               for name in names)

def whisper_location():
    """Same search order as transcriber.py: env folder, Ravenloft models folder, Hugging Face cache."""
    explicit = os.environ.get("RAVENLOFT_WHISPER_MODEL")
    candidates = [Path(explicit)] if explicit else []
    candidates.append(RAVENLOFT_DATA / "models" / "faster-whisper-base.en")
    hub = Path(os.environ.get("HF_HUB_CACHE") or Path(os.environ.get("HF_HOME") or (Path.home() / ".cache" / "huggingface")) / "hub")
    candidates += sorted((hub / "models--Systran--faster-whisper-base.en" / "snapshots").glob("*"))
    return str(next(p for p in candidates if (p / "model.bin").exists()))

def whisper_verifier():
    # The unmodified legacy model remains the fallback and a short-speech verifier.
    try:
        from faster_whisper import WhisperModel
        location = whisper_location()
        return WhisperModel(location, device="cpu", compute_type="int8", local_files_only=True)
    except Exception:
        return None

def job_with_kill_on_close(process):
    """Keep the GPU model server inside a Windows job that dies with this worker."""
    if os.name != "nt":
        return None
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateJobObjectW.restype = ctypes.c_void_p
    kernel.CreateJobObjectW.argtypes = [ctypes.c_void_p, ctypes.c_wchar_p]
    kernel.SetInformationJobObject.restype = ctypes.c_int
    kernel.SetInformationJobObject.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_void_p, ctypes.c_uint32]
    kernel.AssignProcessToJobObject.restype = ctypes.c_int
    kernel.AssignProcessToJobObject.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
    kernel.CloseHandle.argtypes = [ctypes.c_void_p]
    handle = kernel.CreateJobObjectW(None, None)
    if not handle:
        raise OSError("Windows job creation failed")
    # Windows x64 JOBOBJECT_EXTENDED_LIMIT_INFORMATION, LimitFlags at byte 16.
    flags = ctypes.create_string_buffer(144)
    ctypes.c_uint32.from_buffer(flags, 16).value = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    if not kernel.SetInformationJobObject(handle, 9, flags, ctypes.sizeof(flags)):
        kernel.CloseHandle(handle)
        raise OSError("Windows job policy failed")
    if not kernel.AssignProcessToJobObject(handle, ctypes.c_void_p(int(process._handle))):
        kernel.CloseHandle(handle)
        raise OSError("Windows process assignment failed")
    return kernel, handle

def spawn_model():
    if not all(path.is_file() for path in (BIN, CORE, PROJECTOR)):
        raise RuntimeError("Qwen ASR runtime or verified model files unavailable")
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    secret = secrets.token_hex(24)
    argv = [str(BIN), "-m", str(CORE), "--mmproj", str(PROJECTOR),
            "--device", "Vulkan0", "-ngl", "99", "-c", "4096", "-np", "1",
            "--host", "127.0.0.1", "--port", str(port), "--api-key", secret]
    child = subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                             stderr=subprocess.DEVNULL, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    job = None
    try:
        job = job_with_kill_on_close(child)
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        start = time.monotonic()
        while time.monotonic() - start < 50:
            if child.poll() is not None:
                raise RuntimeError("Qwen Vulkan server exited before readiness")
            try:
                with opener.open(f"http://127.0.0.1:{port}/health", timeout=2) as response:
                    if json.load(response).get("status") == "ok":
                        return child, job, opener, port, secret
            except Exception:
                time.sleep(0.2)
        raise TimeoutError("Qwen Vulkan initialization timed out")
    except BaseException:
        if job:
            job[0].CloseHandle(job[1])
        if child.poll() is None:
            child.terminate()
            try:
                child.wait(timeout=3)
            except subprocess.TimeoutExpired:
                child.kill()
        raise

def transcribe(request, opener, port, secret, verifier):
    if not isinstance(request, dict) or request.get("kind") != "wav" or not isinstance(request.get("id"), str):
        raise ValueError("Invalid request")
    encoded = request.get("data")
    if not isinstance(encoded, str) or len(encoded) > 4_100_000:
        raise ValueError("Invalid WAV payload size")
    audio = base64.b64decode(encoded, validate=True)
    if len(audio) < 48 or len(audio) > 3_000_000 or audio[:4] != b"RIFF" or audio[8:12] != b"WAVE":
        raise ValueError("Invalid WAV payload")
    data = json.dumps({
        "messages": [
            {"role": "system", "content": vocabulary()},
            {"role": "user", "content": [
                {"type": "input_audio", "input_audio": {"data": encoded, "format": "wav"}}
            ]}
        ],
        "temperature": 0, "stream": False, "max_tokens": 512
    }).encode("utf-8")
    http = urllib.request.Request(
        f"http://127.0.0.1:{port}/v1/chat/completions", data=data,
        headers={"Authorization": f"Bearer {secret}", "Content-Type": "application/json"})
    with opener.open(http, timeout=95) as response:
        parsed = json.load(response)
    choices = parsed.get("choices") or []
    content = choices[0].get("message", {}).get("content", "") if choices else ""
    if not isinstance(content, str):
        raise ValueError("Invalid ASR output")
    content = re.sub(r"^language\s+[^<>\r\n]{1,64}<asr_text>", "", content.strip())
    qwen_text = clean_output(re.sub(r"\s+", " ", content).strip()[:8000])
    if verifier is not None:
        try:
            # Both models see identical audio; choose the legacy result only when
            # it preserves at least TWO more verified fantasy names.
            segments, _ = verifier.transcribe(
                BytesIO(audio), language="en", vad_filter=True, beam_size=3,
                condition_on_previous_text=False,
                initial_prompt="Tabletop role-playing game session. Names: " + ", ".join(vocabulary_names()[:40]) + ".")
            legacy_text = " ".join(part.text.strip() for part in segments).strip()[:8000]
            if not qwen_text and legacy_text:
                return legacy_text  # Never discard a recognized segment solely because Qwen emitted nothing.
            names = vocabulary_names()
            if name_score(legacy_text, names) >= name_score(qwen_text, names) + 2:
                return legacy_text
        except Exception:
            pass
    return qwen_text

def main():
    global QWEN_READY
    child = None
    job = None
    try:
        child, job, opener, port, secret = spawn_model()
        verifier = whisper_verifier()
        print(json.dumps({"ready": True, "engine": "qwen3-asr-1.7b-q8_0", "local": True, "legacyVerifier": verifier is not None}), flush=True)
        QWEN_READY = True
        for line in sys.stdin:
            try:
                request = json.loads(line)
                transcript = transcribe(request, opener, port, secret, verifier)
                print(json.dumps({"id": request["id"], "text": transcript}, ensure_ascii=False), flush=True)
            except Exception:
                request_id = request.get("id", "invalid") if isinstance(locals().get("request"), dict) else "invalid"
                print(json.dumps({"id": request_id, "error": "Local Qwen ASR transcription failed"}), flush=True)
    finally:
        if job:
            job[0].CloseHandle(job[1])
        if child and child.poll() is None:
            child.terminate()
            try:
                child.wait(timeout=3)
            except subprocess.TimeoutExpired:
                child.kill()

if __name__ == "__main__":
    try:
        main()
    except Exception:
        if QWEN_READY:
            raise  # Mid-session failure must stop capture, not silently change engines.
        # Fail over to the unchanged offline Whisper worker on Qwen startup failure.
        # No audio is accepted until the fallback sends its own ready message.
        import runpy
        runpy.run_path(str(Path(__file__).with_name("transcriber.py")), run_name="__main__")
