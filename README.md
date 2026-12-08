<p align="center">
  <img src="branding/gloam-crest.svg" alt="Gloam Chronicle crest" width="96">
</p>

<h1 align="center">Gloam Chronicle</h1>

<p align="center"><em>A local-first tabletop GM companion for session notes, rolls and player-safe recaps.</em></p>

<p align="center">
  <strong>Independent tabletop software.</strong> Not made, endorsed or supported by Wizards of the Coast, D&amp;D Beyond,
  Roll20 or Discord. See <a href="#trademarks-and-legal-notes">Trademarks and legal notes</a>.
</p>

<p align="center">
  <a href="https://github.com/eighthdayhikes-beep/gloam-chronicle/actions/workflows/ci.yml"><img src="https://github.com/eighthdayhikes-beep/gloam-chronicle/actions/workflows/ci.yml/badge.svg" alt="CI status"></a>
  <a href="https://github.com/eighthdayhikes-beep/gloam-chronicle/actions/workflows/linux.yml"><img src="https://github.com/eighthdayhikes-beep/gloam-chronicle/actions/workflows/linux.yml/badge.svg" alt="Linux CI status"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-8b2b3a" alt="MIT License"></a>
</p>

---

Gloam Chronicle is a desktop app in preview for Linux for the person behind the screen. It keeps your table's rolls, your
private notes and your session journal in one place, on your own computer, and helps you turn a night of
play into a recap you can read aloud the next week — without spoiling the secrets you are still keeping.

> **Linux preview 0.1.0-alpha.5 (x86-64).** Use a test campaign first and back up your regular campaign.


## What it does

| Tab | What you get |
|---|---|
| **Dashboard** | Tonight's session at a glance: the party, the latest rolls, notes and journal lines. |
| **Prep** | Your session plan and notes, saved as you type. |
| **Party** | Character sheets from D&D Beyond, laid out like a paper sheet and refreshed every few minutes while you play. Click a spell to read its full description. |
| **Campaign** | A searchable, read-only codex for your own campaign (ships with a small fictional sample). |
| **Tabletop** | Roll20 inside the app, in a locked-down browser view at the top of the page. Public chat rolls are captured read-only, with a live capture log beside the table. |
| **Bard** | The session journal: optional Discord voice notes (see *The Bard* below), GM notes and corrections — and, when a session ends, *The Story So Far*: a read-aloud recap drafted by a **local** AI model from the evidence you choose. Secrets are held back until you approve them, and the reader only opens after you review the draft. Old sessions can be archived, restored or deleted. |
| **Activity** | Every captured roll and event, searchable. |
| **Connection** | The D&D Beyond window and the character sheets you are watching, with sign-in settings below. |

### Getting around
- **Ctrl+K** opens a command palette from anywhere, even while you are typing inside the embedded Roll20 or
  D&D Beyond page: jump to a tab or a character, save a backup or change the screen effects.
- **Screen effects** — Off, Subtle or Full (the default) — are switched from the header. Animations pause when
  the window is idle or in the background, and Off keeps the screen completely still.
- The sidebar groups the tabs into *At the table*, *Between sessions* and *Setup*, and can shrink to an icon
  rail. The app can be used from the keyboard; inside an embedded page, Ctrl+K is the way back out.


### Privacy by design
- **Your campaign database stays local.** Campaign data lives in a SQLite file in your own user profile. No cloud service,
  no telemetry, no account with us.
- **Embedded sites are fenced in.** Roll20 and D&D Beyond run in sandboxed views with no access to your files
  or to the app's internals. Gloam Chronicle never types, clicks "send", casts spells or edits characters on those
  sites. To read a sheet it only switches between the sheet's tabs and opens spell descriptions.
- **Private rolls stay private.** Whispers and GM-only rolls are excluded from capture.
- **Archived means archived.** An archived session, and the Roll20 rolls captured during it, disappears from
  every tab, search and recap until you restore it. Deleting a session also deletes those rolls.
- **Recaps need your approval.** The read-aloud view only opens after you review and approve the draft.

## Requirements
- This preview provides Linux installers only. No Windows build is included.
- **Linux (experimental):** Ubuntu, Debian or CachyOS, x86-64. A desktop keyring (GNOME Keyring or KWallet) is needed only to save credentials. See
  [Linux](#linux-experimental). macOS is not supported yet — help welcome!
- To build from source: **[Node.js](https://nodejs.org/) 24 or newer** and **Git**.
- *Optional, for local AI recaps:* [Jan](https://jan.ai/).
- *Optional, for the Bard voice bot:* Python 3.10+ with `faster-whisper` and your own Discord bot. Packaged builds include the Node runtime. See [voice/README.md](voice/README.md).

## Install

Download the matching package from the repository's Releases page and verify its checksum. Use the Debian package on Ubuntu or Debian and the `.pkg.tar.zst` package on CachyOS. The [Linux guide](LINUX-TESTING.md) covers testing and switching from an older private build without losing your data.

## Linux (experimental)
The preview targets Ubuntu and Debian via `.deb`, with a native package for CachyOS. See the release notes for the exact versions tested and what still needs live testing.
**Testers:** follow [LINUX-TESTING.md](LINUX-TESTING.md) (download and verify the test kit, install, what to check and
what to report).

**Build and install the package** (on a Linux x64 machine; it cannot be built from Windows). You need Node.js 24+, Git and
the Debian packaging tools (`sudo apt install git dpkg-dev fakeroot python3 python3-venv`):

```sh
git clone https://github.com/eighthdayhikes-beep/gloam-chronicle.git && cd gloam-chronicle
```
```sh
npm ci && npm ci --prefix voice --omit=dev
```
```sh
npm run package:linux
```
```sh
sudo apt install ./release/*.deb
```

`npm run deb:check -- release/<file>.deb` checks a built package before you install it. The app installs to
`/opt/Gloam Chronicle` and appears in your applications menu. To run it from source instead, `npm start` works too.

**A desktop keyring is required for saved credentials.** Gloam Chronicle keeps the Discord bot token and your Roll20 /
D&D Beyond sign-ins encrypted with GNOME Keyring or KWallet (most Ubuntu, Debian, GNOME and KDE desktops have one
running). Without a working keyring, Gloam Chronicle refuses to save the bot token and signs you out of Roll20 and
D&D Beyond when you quit, and tells you why. If your keyring is installed but not detected, start Gloam Chronicle with
`--password-store=gnome-libsecret` (or `--password-store=kwallet6`).

**Folders on Linux:** the profile is `~/.config/ravenloft-living-chronicle` (campaign database in its `campaign`
folder), logs are in `~/.local/state/ravenloft-living-chronicle/diagnostics`, and the Bard's Python and speech
models are in `~/.local/share/Ravenloft` (absolute `XDG_*` variables are honoured). Jan's settings are read from
Jan's Linux folders, or from `RAVENLOFT_JAN_SETTINGS`.

**The Bard on Linux uses Whisper only.** It runs on the app's own built-in Node (no separate Node.js needed), with
local CPU Whisper in a Python environment you create once. The quickest way is the setup script, run as your normal
account (never with sudo): `voice/setup-linux.sh` from the source folder, or `/opt/Gloam Chronicle/resources/voice/setup-linux.sh`
after installing the `.deb`. It does the steps below, checks Python and `python3-venv` first, and is safe to run again.
By hand:

```sh
sudo apt install python3 python3-venv
```
```sh
python3 -m venv ~/.local/share/Ravenloft/voice-python
```
```sh
~/.local/share/Ravenloft/voice-python/bin/python -m pip install -r voice/requirements.txt
```

Then download the Whisper model as described in [voice/README.md](voice/README.md#linux-ubuntu--debian-x64-whisper-only).

**Not supported on Linux:** AppImage, snap and Flatpak (they would turn Chromium's sandbox off; Gloam Chronicle never
runs without it), ARM computers, and the optional Qwen3-ASR speech engine (Windows only for now).

## First run
1. Gloam Chronicle creates its profile in `%APPDATA%\ravenloft-living-chronicle` (Linux:
   `~/.config/ravenloft-living-chronicle`). Your campaign database lives in its `campaign` folder.
2. Open **Tabletop**, sign in to Roll20 inside the app, and open your game. Rolls in public chat start
   appearing in the journal.
3. Open **Connection**, sign in to D&D Beyond inside the app, and add your players' character sheet links.
   Sheets must be visible to your account (for example, characters in your D&D Beyond campaign). They then
   appear on the **Party** tab and refresh every few minutes.
4. Also on **Connection**, choose how long you stay signed in: sign out when you quit, or 1, 7 or 30 days.

## Optional extras

### Local AI recaps (Jan)
1. Install [Jan](https://jan.ai/) and download a model (a 7–8B instruction model works well).
2. In Jan, open **Settings → Local API Server** and set: host `127.0.0.1`, port `1337`, an **API key** of
   your choice (any password-like text), and choose your model with the llama.cpp engine. Then **Start Server**.
3. Gloam Chronicle reads those settings from Jan's own settings file, uses the API key automatically, and only ever
   talks to `127.0.0.1:1337`. To use a different model than Jan's default, set `RAVENLOFT_JAN_MODEL`.

If the recap button says *"Jan loopback configuration unavailable"*, one of the settings in step 2 is missing.

### The Bard, the voice chronicler (Discord)
An optional, listen-only bot that turns the table's voice chat into journal lines using a **local**
speech-to-text model. You create **your own** Discord application — see [docs/DISCORD-SETUP.md](docs/DISCORD-SETUP.md).
**Always tell your players before you record, and follow the law where you live.** More in [voice/README.md](voice/README.md).

### Environment variables
All optional. See [.env.example](.env.example) for the full list with explanations.

| Variable | What it does |
|---|---|
| `RAVENLOFT_JAN_MODEL` | Jan model ID to use for recaps. |
| `WHISPER_PYTHON` | Python that has `faster-whisper` installed. Default: `%LOCALAPPDATA%\Ravenloft\voice-python\Scripts\python.exe` (Linux: `~/.local/share/Ravenloft/voice-python/bin/python3`; must be an absolute path). |
| `RAVENLOFT_WHISPER_MODEL` | Folder of a local faster-whisper model (must contain `model.bin`). |
| `RAVENLOFT_QWEN_ASR_DIR` / `RAVENLOFT_LLAMA_SERVER` | Optional Qwen3-ASR model folder and `llama-server.exe` (Windows only). |
| `RAVENLOFT_JAN_SETTINGS` | Linux only: absolute path to Jan's `settings.json` if it is not in Jan's usual folder. |
| `RAVENLOFT_V5_PROFILE` / `RAVENLOFT_V5_DATA` | Use a different profile / campaign folder (handy for testing). |
| `RAVENLOFT_V5_RECEIVER_PORT` | Local port for the voice bot bridge (default `38791`, loopback only). |

## Troubleshooting
- **Roll20 or D&D Beyond says "outside the secure embed".** Some sign-in steps (for example Google or Apple
  sign-in) open pages the embed won't allow. Sign in with email and password inside the app, or finish that
  step in your normal browser.
- **A sheet says "opened but could not be read".** Make sure the sheet opens for your account, then press
  refresh. D&D Beyond changes its layout from time to time; please open an issue if it keeps happening.
- **A spell has no description yet.** Descriptions are read on the next sheet refresh, about a second per
  spell the first time. Press **Refresh now** on Connection if you don't want to wait.
- **Roll20 or D&D Beyond shows "failed to load".** Check your internet connection, then close and reopen the
  embedded view.
- **Recap button says Jan is unavailable.** Start Jan, load a model, and switch on the Local API Server.
- **Windows SmartScreen warning.** Expected for unsigned builds. Build from source if you prefer.
- **Linux: "keyring" message, or you are signed out every time.** No desktop keyring was found. Install and unlock
  GNOME Keyring or KWallet, or start Gloam Chronicle with `--password-store=gnome-libsecret`.
- **Linux: Roll20 or D&D Beyond refuses to open because the sandbox is off.** Install the `.deb` (it sets up
  `chrome-sandbox`) and never start Gloam Chronicle with `--no-sandbox`.
- **Something else?** Open an issue using the *Bug report* template. Never paste tokens, passwords or campaign
  logs into an issue.

## Development

```powershell
npm test
```
```powershell
npm run check
```
```powershell
npm run build
```

`npm test` runs the unit and integration tests, `npm run check` type-checks, and `npm run build` bundles the app
into `dist`. After `npm run package` (Linux: `npm run package:linux`), `npm run smoke` launches the packaged
app on a throwaway profile and checks every tab (on Linux run it under `xvfb-run -a` as a normal account). See [CONTRIBUTING.md](CONTRIBUTING.md).

Built with Electron, React, TypeScript, esbuild and Node's built-in SQLite.

## Contributing
New contributors are very welcome — this is the maintainer's first open-source project, so kindness and
patience are appreciated in both directions. Start with [CONTRIBUTING.md](CONTRIBUTING.md) and the
[Code of Conduct](CODE_OF_CONDUCT.md). Found a security problem? Please follow [SECURITY.md](SECURITY.md)
instead of opening a public issue.

## Trademarks and legal notes
- **This is an independent tabletop tool.** It is not affiliated with, endorsed, sponsored or approved by Wizards
  of the Coast, Hasbro, D&D Beyond, Roll20, Discord or Jan.
- *Dungeons & Dragons*, *D&D* and *D&D Beyond* are trademarks of Wizards of the Coast LLC.
  *Roll20* and *Discord* are trademarks of their owners. These marks identify the corresponding games and optional integrations.
  The project name has **not** been legally cleared, and may change if a rights holder asks.
- **No game content is included.** The app ships no sourcebook text, stat blocks, maps or art. The sample codex
  is original fiction, released under CC0.
- Gloam Chronicle only reads pages you could already see in your own signed-in browser. You are responsible for
  following the Terms of Service of Roll20, D&D Beyond and Discord.
- The code is released under the [MIT License](LICENSE). The crest in `branding/` is original and released
  under CC0.
- The heading font, Cinzel (copyright 2020 The Cinzel Project Authors), comes from the `@fontsource/cinzel`
  package under the SIL Open Font License 1.1. Builds include that licence as `cinzel-OFL.txt`.
