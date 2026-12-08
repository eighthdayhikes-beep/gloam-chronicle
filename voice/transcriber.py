"""Offline persistent transcription worker. WAV arrives in memory over stdin."""
import os
import sys
import json
import base64
from io import BytesIO
from pathlib import Path

def ravenloft_data():
    """Ravenloft's per-user folder for local models and tools.
    Windows: %LOCALAPPDATA%/Ravenloft exactly as before. Linux/macOS: ${XDG_DATA_HOME:-~/.local/share}/Ravenloft,
    the same folder that holds the voice-python environment (XDG_DATA_HOME only when absolute)."""
    if os.name == "nt":
        return Path(os.environ.get("LOCALAPPDATA") or (Path.home() / "AppData" / "Local")) / "Ravenloft"
    xdg = os.environ.get("XDG_DATA_HOME", "")
    base = Path(xdg) if xdg and os.path.isabs(xdg) else Path.home() / ".local" / "share"
    return base / "Ravenloft"

def model_candidates():
    # 1) <Ravenloft data>/models/faster-whisper-base.en  (see voice/README.md)
    yield ravenloft_data() / "models" / "faster-whisper-base.en"
    # 2) The standard Hugging Face cache, filled by a one-time download.
    hub = Path(os.environ.get("HF_HUB_CACHE") or Path(os.environ.get("HF_HOME") or (Path.home() / ".cache" / "huggingface")) / "hub")
    yield from sorted((hub / "models--Systran--faster-whisper-base.en" / "snapshots").glob("*"))

def model_path():
    explicit = os.environ.get("RAVENLOFT_WHISPER_MODEL")
    if explicit:
        root=Path(explicit)
        if root.joinpath("model.bin").exists():
            return str(root)
        raise RuntimeError("RAVENLOFT_WHISPER_MODEL must be a local folder that contains model.bin")
    for root in model_candidates():
        if (root/"model.bin").exists():
            return str(root)
    raise RuntimeError("No local faster-whisper model found. See voice/README.md to download one (network download is disabled while recording)")

try:
    from faster_whisper import WhisperModel
    model=WhisperModel(model_path(),device="cpu",compute_type="int8",local_files_only=True)
    print(json.dumps({"ready": True, "engine": "faster-whisper", "local": True}),flush=True)
except Exception as exc:
    print(json.dumps({"ready":False,"error":str(exc)[:300]}),flush=True)
    raise SystemExit(1)

def vocabulary_file():
    """The dictionary file the Bard bot passes (RAVENLOFT_ASR_VOCABULARY), or a profile folder set by hand."""
    configured = os.environ.get("RAVENLOFT_ASR_VOCABULARY", "")
    if configured and Path(configured).is_absolute():
        return Path(configured)
    folder = os.environ.get("RAVENLOFT_BARD_PROFILE_DIR")
    return Path(folder) / "asr-vocabulary.json" if folder else None

def campaign_names():
    """Proper nouns the GM added in Ravenloft's Campaign name dictionary (no built-in campaign data)."""
    file = vocabulary_file()
    if file is None:
        return []
    try:
        data = json.loads(file.read_text(encoding="utf-8"))
        names = data.get("names", [])
        return [x for x in names if isinstance(x, str)][:180] if isinstance(names, list) else []
    except (OSError, ValueError, TypeError):
        return []

def whisper_prompt():
    names = campaign_names()[:40]
    return "Tabletop role-playing game session." + (" Names: " + ", ".join(names) + "." if names else "")

for raw in sys.stdin:
    try:
        request=json.loads(raw)
        if request.get("kind")!="wav" or not isinstance(request.get("id"),str):
            raise ValueError("Invalid request")
        audio=base64.b64decode(request["data"],validate=True)
        if len(audio)>3000000 or len(audio)<48 or audio[:4]!=b"RIFF" or audio[8:12]!=b"WAVE":
            raise ValueError("Invalid WAV payload")
        segments,_=model.transcribe(BytesIO(audio),language="en",vad_filter=True,beam_size=3,condition_on_previous_text=False,
            initial_prompt=whisper_prompt())
        text=" ".join(s.text.strip() for s in segments).strip()
        print(json.dumps({"id":request["id"],"text":text},ensure_ascii=False),flush=True)
    except Exception as exc:
        print(json.dumps({"id":request.get("id","unknown") if "request" in locals() else "unknown","error":str(exc)[:240]}),flush=True)
