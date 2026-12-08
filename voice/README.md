# The Bard — the optional voice chronicler

The Bard is an **optional**, listen-only Discord bot that Gloam Chronicle can run for you. When the GM starts a
voice session, it posts a visible recording notice, joins the GM's voice channel, and sends speech to a
**local** speech-to-text engine on your own PC. The text lands in Gloam Chronicle's private session journal, where
it can feed a GM-reviewed recap.

Nothing is uploaded to a cloud transcription service. Audio and model inference stay on your computer.

## Ground rules built into the bot
- It never starts recording on its own. The GM starts every capture with `/bard-start` (or the app's button).
- It posts a visible recording notice **before** joining voice, and refuses to capture if it cannot.
- Anyone can run `/bard-withdraw`; the GM can run `/bard-leave`. Someone joining or leaving voice ends capture.
- It never reads DMs, never speaks, never plays characters and never controls Roll20.
- Only the intents `Guilds` and `GuildVoiceStates` are requested. No privileged intents.

**Always tell your players before you record them, and follow Discord's Terms of Service and the laws where
you and your players live.** Some places require everyone's consent to record.

## Setting it up
See [docs/DISCORD-SETUP.md](../docs/DISCORD-SETUP.md) for creating your own Discord application, inviting the
bot and entering its details in Gloam Chronicle (Bard tab → Discord voice bot settings). Gloam Chronicle stores the bot token with
Electron `safeStorage`, encrypted under your Windows account (Linux: with GNOME Keyring or KWallet; without a
working keyring Gloam Chronicle refuses to save the token). It is never written to the project folder.

## What you need
- **Node.js 24 or newer** ([nodejs.org](https://nodejs.org/)) on Windows. The Bard runs as its own Node.js process. Gloam Chronicle
  uses `C:\Program Files\nodejs\node.exe` if it exists, otherwise `node` from your PATH. This is needed even if
  you installed Gloam Chronicle with the installer. (Linux needs no separate Node.js; see the Linux section below.)
- **Python 3.10 or newer** ([python.org](https://www.python.org/downloads/windows/)) for local speech-to-text.
- Your own Discord bot — see [docs/DISCORD-SETUP.md](../docs/DISCORD-SETUP.md).

## Setting up speech-to-text (one time)
Run these in PowerShell from the Gloam Chronicle folder. They create a private Python environment where Gloam Chronicle
looks for it, install `faster-whisper`, and download the small English Whisper model (about 150 MB).

```powershell
py -3 -m venv "$env:LOCALAPPDATA\Gloam Chronicle\voice-python"
```
```powershell
& "$env:LOCALAPPDATA\Gloam Chronicle\voice-python\Scripts\python.exe" -m pip install -r voice\requirements.txt
```
```powershell
& "$env:LOCALAPPDATA\Gloam Chronicle\voice-python\Scripts\python.exe" -c "import os; from faster_whisper import download_model; download_model('base.en', output_dir=os.path.expandvars(r'%LOCALAPPDATA%\Gloam Chronicle\models\faster-whisper-base.en'))"
```

During a session the model only loads from your disk; nothing is downloaded while recording.

## Speech-to-text engines
- **Whisper (default):** looks for Python at `%LOCALAPPDATA%\Gloam Chronicle\voice-python\Scripts\python.exe`
  (or `WHISPER_PYTHON`), and for the model in this order:
  1. `RAVENLOFT_WHISPER_MODEL` — a folder that contains `model.bin`;
  2. `%LOCALAPPDATA%\Gloam Chronicle\models\faster-whisper-base.en`;
  3. the standard Hugging Face cache (`models--Systran--faster-whisper-base.en`).
- **Qwen3-ASR (optional, advanced):** a local llama.cpp server. By default Gloam Chronicle looks for the model in
  `%LOCALAPPDATA%\Gloam Chronicle\models\Qwen3-ASR-1.7B-GGUF` and for `llama-server.exe` in
  `%LOCALAPPDATA%\Gloam Chronicle\tools\llama-server`; override with `RAVENLOFT_QWEN_ASR_DIR` and
  `RAVENLOFT_LLAMA_SERVER`. Whisper is kept as the fallback and verifier.

You can help the recogniser with campaign names: add them on the **Bard** tab under **Campaign name dictionary**.
They are saved as `asr-vocabulary.json` in the Bard's settings folder (`%APPDATA%\ravenloft-living-chronicle\bardbot`),
and both speech engines read that file. You can also edit it by hand: `{"names":["Example Character","Example Place"]}`.
Only names are accepted.

When a name is misheard anyway, Gloam Chronicle can correct it from your party and campaign names as lines arrive, and
keeps the original wording ("Heard as: …") next to the corrected line. The Bard tab can also check and fix name
spellings in an older session, with a preview first.

## Linux (Ubuntu / Debian, x64): Whisper only
The Linux build runs the Bard with local CPU Whisper only. `voice/setup-linux.sh` (installed as
`/opt/Gloam Chronicle/resources/voice/setup-linux.sh`) does the Python steps below for you: run it as your normal account,
never with sudo. Otherwise run the commands below from the Gloam Chronicle source folder.

- **Qwen3-ASR is not available on Linux.** Its llama.cpp server is contained by a Windows Job object, so an
  `asr-profile.json` that selects Qwen is ignored there and Whisper is used (diagnostics stage `ASR_QWEN_UNSUPPORTED`).
- **No separate Node.js is needed.** The app runs the bot on its own Electron binary as Node
  (`ELECTRON_RUN_AS_NODE=1`, which is never passed on to Python). Windows still uses Node.js 24 as described above.
- **Python:** install `python3` and `python3-venv` first (`sudo apt install python3 python3-venv`), then create the
  environment where Gloam Chronicle looks for it and install the requirements:

```sh
python3 -m venv ~/.local/share/Ravenloft/voice-python
```
```sh
~/.local/share/Ravenloft/voice-python/bin/python -m pip install -r voice/requirements.txt
```
```sh
~/.local/share/Ravenloft/voice-python/bin/python -c "import os; from faster_whisper import download_model; download_model('base.en', output_dir=os.path.expanduser('~/.local/share/Ravenloft/models/faster-whisper-base.en'))"
```

  If `XDG_DATA_HOME` is set to an absolute folder, use `$XDG_DATA_HOME/Gloam Chronicle` instead of
  `~/.local/share/Gloam Chronicle`. An absolute `WHISPER_PYTHON` in the app's environment wins; a relative one is refused.
  If no Python is found, the join stops with the issue `asr-runtime-missing` and the Bard tab says so.
  `RAVENLOFT_WHISPER_MODEL` may point at an absolute model folder that contains `model.bin`.
- **Settings and logs:** the Bard's settings folder is `${XDG_CONFIG_HOME:-~/.config}/ravenloft-living-chronicle/bardbot`
  (including `asr-vocabulary.json`), and stop reasons are logged to
  `${XDG_STATE_HOME:-~/.local/state}/ravenloft-living-chronicle/diagnostics/bardbot-events.log`, created owner-only.
- **Discord voice encryption (DAVE):** the `.deb` must be built on a Linux x64 host. `scripts/stage-voice-runtime.mjs`
  then installs the bot's dependencies for linux-x64/glibc, drops packages built for other platforms and requires
  `@snazzah/davey-linux-x64-gnu` with a Linux ELF binary. If that module cannot load, the bot exits with code 3
  (`DAVE_UNAVAILABLE`) and the app does not restart it in a loop.
- **Stopping:** the app closes the bot's input first, sends SIGTERM after 5 s and SIGKILL 3 s later; the bot also
  force-exits 3 s after a SIGTERM so a hung Discord connection never stays online. Quitting the app waits (bounded)
  for the bot to close.
- **Checking it:** `npm run voice:check` and `node scripts/smoke-whisper.mjs` (which uses `espeak-ng` for the
  synthetic test phrase on Linux; install it with `sudo apt install espeak-ng`).

## Checking the bot without going live
- `npm ci --prefix voice --omit=dev` installs the bot's own dependencies.
- `node voice/check-setup.cjs` checks an optional manual `voice/.env` and prints only yes/no for each value,
  never the values themselves. Copy `.env.example` to `voice/.env` to start; `.env` files are git-ignored.

## If capture stops
The Bard tab shows a notice when voice capture stops on its own (for example someone joined or left the voice
channel, a player withdrew consent, or Discord disconnected) and says why. Each stop or failed join is also written
to `%LOCALAPPDATA%\Ravenloft-diagnostics\bardbot-events.log` (Linux: see the Linux section) as a short reason code only: never what was said,
and no names or IDs. If the local speech model fails to load, the Bard retries once before giving up.

## Known limits
Recognition quality depends on microphones, accents, cross-talk and your hardware. Treat transcripts as notes
to review, not a perfect record. Long multi-player sessions have been used by the maintainer but are not
covered by automated tests.
