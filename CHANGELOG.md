# Changelog

All notable changes to this project are written down here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added
- **Linux test kit.** A manual run of the Linux workflow now ends, after the deb gate and all packaged smokes passed,
  with a **draft** GitHub Release `linux-test-v<version>` holding the tested `.deb`, `SHA256SUMS`,
  `LINUX-TESTING.md` and the Whisper setup script. It is never published; re-running replaces the earlier draft
  and leaves any non-draft release alone. Only that manual run gets permission to write releases; pushes keep a
  read-only token, and no step but the release step can use the token.
- **`LINUX-TESTING.md`:** one page for Linux testers: verify the download, keyring, install, first-launch checks,
  Roll20 / D&D Beyond sign-in, Jan, the Bard with a separate test bot, what to report (and what never to send),
  known limits and uninstall.
- **`voice/setup-linux.sh`:** sets up the Bard's Whisper speech-to-text on Linux in one go (Python environment in
  `~/.local/share/Ravenloft/voice-python`, `faster-whisper`, the base.en model). It checks for Python 3.10+ and
  `python3-venv`, never uses sudo (it prints the `apt` command instead), refuses to run as root and is safe to run
  again. The `.deb` ships it, root-owned and 0755, as `/opt/Ravenloft/resources/voice/setup-linux.sh` with
  `requirements.txt` next to it; the deb gate checks both.

### Changed
- The Linux packaging and smoke steps moved into a reusable workflow (`.github/workflows/linux-package.yml`) that
  `linux.yml` calls twice: read-only for pushes to `main`, and with release-write permission for manual runs only.
  Checkouts no longer keep git credentials.

## [0.1.0-alpha.3] — 2026-11-25
Linux support: a `.deb` for Ubuntu and Debian (x64). Nothing changes on Windows: same folders, same behaviour,
and every new rule below applies to Linux only.

> **Not yet tested on a real Linux desktop.** The Linux build is covered by unit tests and by an Ubuntu 24.04
> GitHub Actions run (build, package check and packaged smokes under Xvfb). Keyring prompts, Wayland scaling,
> Roll20 graphics in the embedded view, live Discord voice, Roll20, D&D Beyond and Jan have not been tried on a
> real Linux PC yet. Reports are very welcome; use a separate test bot, never your real bot token.

### Added
- **Linux `.deb` (Ubuntu / Debian, x64).** Build it on a Linux x64 machine with `npm run package:linux`; it cannot
  be built from Windows. It installs to `/opt/Ravenloft`, adds a menu entry and icons rendered from the project's
  CC0 crest, and keeps Chromium's sandbox on (`chrome-sandbox` is set up by the package's post-install script).
  `npm run deb:check -- <file.deb>` checks a built package: root-owned, nothing group- or world-writable, sandbox
  helper present, no `--no-sandbox`, no credentials, databases or Windows files inside.
- **Linux folders follow the XDG rules:** profile in `~/.config/ravenloft-living-chronicle`, logs in
  `~/.local/state/ravenloft-living-chronicle/diagnostics`, the Bard's Python and models in
  `~/.local/share/Ravenloft`. Windows variables such as `APPDATA` are ignored on Linux. Folders are created
  owner-only (0700) and private files 0600.
- **Startup errors are shown in a dialog** on Linux instead of the app quietly not opening.
- A **Linux CI workflow** (`.github/workflows/linux.yml`) that type-checks, builds and tests on Ubuntu 24.04 and,
  on pushes to `main`, builds the `.deb`, checks it and runs the packaged smokes. It never uploads installers or
  packages and never turns the sandbox off.

### What is protected on Linux
- **Profile-folder safety check.** A profile or campaign folder override is refused when it points at, inside or
  through a link to: browser profiles, Jan, keyrings, speech models, other Ravenloft profiles, your home or XDG
  base folders themselves, `/proc`, `/sys`, `/dev`, `/run`, network, FUSE, VM-share and Windows filesystems
  (including WSL's `/mnt/<drive>`), memory-only filesystems, dangling links and bind-mounted views of protected
  folders (compared by device and inode, not by name).
- **Credentials need a system keyring.** The bot token is only saved when GNOME Keyring or KWallet is available.
  Without one, Ravenloft refuses to save the token, switches Roll20 and D&D Beyond to "Sign out when I quit" and
  says why. Linux packages turn on Chromium cookie encryption so saved sign-ins are encrypted with the keyring
  (Windows packaging is unchanged, so existing Windows sign-ins keep working).
- **Embedded sites need the sandbox.** The Roll20 and D&D Beyond views refuse to open if Chromium's sandbox is off.

### Changed
- **The Bard on Linux is Whisper-only.** Qwen3-ASR stays Windows-only (its server is contained by a Windows Job
  object); a Qwen choice is ignored on Linux and Whisper is used. The bot runs on the app's own built-in Node, so
  no separate Node.js install is needed on Linux. It finds its Python by absolute path only, stops reliably (a
  hard stop follows if Discord hangs), and ships Discord's Linux voice-encryption library (DAVE); a package built
  for the wrong platform is refused with a clear message instead of restarting in a loop.
- Runtime packages moved to `devDependencies`: the main process, preload and UI are bundled, so the app archive
  carries no `node_modules`. The Bard's own runtime still ships separately in `voice/vendor`.
- The packaged smokes (`npm run smoke`, `scripts/smoke-v5-isolation-refusal.mjs`) run on Linux too, under Xvfb as
  a normal account with a throwaway HOME and XDG folders, and check that every renderer is sandboxed.
- The Windows CI now builds before it tests, so the tests that need `dist` run instead of skipping.

### Not supported
- AppImage, snap and Flatpak (they would turn the sandbox off), ARM, and macOS.

## [0.1.0-alpha.2] — 2026-11-22
A new look, a command palette, spell descriptions on the Party tab, and many fixes for long game nights.

### Added
- **Command palette.** Press **Ctrl+K** to jump to a tab or a character, save a backup or change the screen
  effects. It also works while you are typing inside the embedded Roll20 or D&D Beyond page: the page steps
  aside while the palette is open and comes back on the same page. The palette never offers recording, consent,
  archive or delete, and it stays closed while the player reader is open.
- **Screen effects: Off, Subtle or Full** (Full by default), switched from the header or the palette. Animations
  pause when the window is idle or in the background, nothing moves behind the read-aloud reader, and Off leaves
  the screen completely still.
- **Spell descriptions from D&D Beyond.** Click a spell on the Party tab to see its casting time, range,
  components, duration and full description. Searching a sheet searches the descriptions too. To read them, the
  sheet reader opens D&D Beyond's spell panel by clicking only the spell's name, never Cast/Use, a spell slot or
  any other control. Descriptions are saved per character and read again every 14 days.
- **Name fixes in transcripts.** Misheard names can be corrected as lines arrive, using your party and campaign
  names, and the original wording stays visible ("Heard as: …"). Older sessions can be checked and fixed, with a
  preview first.
- **Capture alerts.** The Bard tab says when voice capture stopped on its own and why, and warns when Roll20
  rolls are arriving while voice is not being captured. The Bard's log records a short reason code for every stop
  (never what was said), and the speech model gets one automatic retry if it fails to load.
- "Confirm all" and "Dismiss all" for suggested events, an "End session and write private recap" button, and a
  read-aloud time estimate for player recaps.
- Automatic backups no longer pile up: Ravenloft keeps the newest five plus the last copy from each game night,
  and the Bard tab shows how many copies there are and how much space they use.

### Changed
- A calmer, more consistent gothic look on every tab. The sidebar groups the tabs into *At the table*,
  *Between sessions* and *Setup* and can shrink to an icon rail; a slim header shows the receiver status and the
  character and observation counts. Headings use the bundled Cinzel font (SIL Open Font License 1.1), so no web
  fonts are loaded.
- **Tabletop** shows the Roll20 table (with the captured rolls) at the top; the game link and the Open and Close
  buttons are below it. **Connection** shows the D&D Beyond window (with your watched characters) at the top,
  then *Stay signed in*. Messages now appear next to the buttons that caused them.
- Spell, attack and item names no longer have their source glued on (for example "Javelin Melee Weapon" now
  reads "Javelin"), including names saved before this update. Inventory container headings are no longer listed
  as items.
- Read-aloud recaps stay in the story: no dice numbers, real-world people, scheduling chatter or crude table
  jokes. Long drafts, and drafts with table talk, get one extra polishing pass, and the recap check warns about
  names it does not recognise and about table talk.
- Short table noise ("yeah", laughter) stays in the journal but is left out of recap evidence. The speech
  model's echoed vocabulary prompt and stray non-English filler are dropped. Roll20 lines are credited to the
  character rather than the weapon.
- Accessibility: after a palette "Go to", keyboard focus moves to the new page's title; the backup notice is
  announced by screen readers; the sidebar group labels meet AA contrast; and when Windows animation effects are
  turned off, Subtle makes sliding moments instant.
- When Roll20 or D&D Beyond fails to load (for example while offline), the app says so instead of showing a
  blank page.

### Fixed
- **Archived sessions stay hidden everywhere.** Their Roll20 rolls now leave the Dashboard, Activity, the
  Tabletop capture log and the counts, and come back when you restore the session.
- **Deleting a session also deletes the public Roll20 rolls captured during it**, and the confirmation says so.
  Roll20 reloading its chat no longer brings back rolls from deleted sessions or moves archived rolls out of the
  archive.
- A crash can no longer separate a Roll20 roll from its journal note, or a journal entry from its suggestions:
  they are saved together. The chat scanner's memory is capped, so it cannot grow all night.
- The private GM recap check catches invented evidence citations in more forms (short, truncated or hidden in
  lists).
- When run by hand, the voice bot now connects to the app's default receiver port (38791), and both speech
  engines now read your Campaign name dictionary.

### Notes
- Inside the embedded Roll20 and D&D Beyond pages, Ctrl+K now opens Ravenloft's palette, so those sites no
  longer receive that shortcut.
- The README screenshots now show the new look (made-up demo data).

## [0.1.0-alpha.1] — 2026-11-17
First public source release of Ravenloft — The Living Chronicle.

### Added
- Dashboard, Prep, Party, Campaign, Tabletop, Bard, Activity and Connection tabs.
- Embedded Roll20 in a sandboxed view, with read-only capture of public chat rolls and a live capture log.
- D&D Beyond character sheet sync in a sandboxed view, shown as a paper-style sheet that refreshes on a timer.
- "Stay signed in" for the embedded sites: sign out on quit, or keep the sign-in for 1, 7 or 30 days.
- Session journal with GM notes, corrections, archive, restore and type-the-title deletion.
- *The Story So Far*: local-AI (Jan) read-aloud recaps built from chosen evidence. Secrets are held back until
  the GM approves them, and the reader only opens after review.
- Optional Discord voice bot ("the Bard") with local Whisper (and optional Qwen3-ASR) transcription, a visible
  recording notice and GM-only start.
- A small fictional sample codex (CC0) and an original crest (CC0).
- Profile-path isolation guards, unit and integration tests, and packaged smoke tests.

### Notes
- This release was prepared from a private project. Personal configuration, campaign content,
  sourcebook-derived reference data and artwork of unclear origin were removed. Each user now enters their own
  Discord application ID instead of using a built-in one.
