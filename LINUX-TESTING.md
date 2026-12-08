# Testing Gloam Chronicle on Linux

This x86-64 preview has a Debian package for Ubuntu/Debian and a native pacman package for CachyOS. Use a synthetic campaign for any testing you plan to share.

## 1. Download and verify
From Releases, download the package for your system and `SHA256SUMS`. A maintainer's private CI test kit, if used, remains a draft with a `linux-test-v<version>` tag; the public preview is separate.

Then, in that folder:

```sh
sha256sum -c SHA256SUMS --ignore-missing
```

Your downloaded package must be listed with `OK`. If it is missing from the output or the check fails, do not install it.

## 2. Before you install
- **An unlocked desktop keyring: GNOME Keyring or KWallet.** Gloam Chronicle encrypts the Discord bot token and your
  Roll20 / D&D Beyond sign-ins with it. Ubuntu, Mint and most GNOME or KDE desktops have one running and unlock
  it when you log in. Without one, Gloam Chronicle refuses to save a bot token and signs you out of Roll20 and
  D&D Beyond whenever you quit (it tells you so). If your keyring is installed but not found, start Gloam Chronicle
  from a terminal with `gloam-chronicle --password-store=gnome-libsecret` (KDE: `--password-store=kwallet6`).
- **For the Bard only:** `python3` 3.10 or newer and `python3-venv` (`sudo apt install python3 python3-venv`).

## 3. Install

```sh
sudo apt install ./gloam-chronicle_0.1.0-alpha.5_amd64.deb
```

On CachyOS, run `sudo pacman -U ./gloam-chronicle-0.1.0alpha.5-1-x86_64.pkg.tar.zst`.

If you had the older private installer, quit it, make an in-app backup and remove its package (without purging your user data) before upgrading. The new app reuses the existing V5 profile path. If you used a custom path, keep the same configuration; do not run both builds against the same campaign. To roll back, remove this package, reinstall the old installer and restore the backup if needed.

Keep the `./`, or apt looks for the name online. The app installs to `/opt/Gloam Chronicle` and appears in your
applications menu as **Gloam Chronicle**. Never start it with `--no-sandbox`.

## 4. First launch checks
Start Gloam Chronicle from the menu (or run `gloam-chronicle` in a terminal to see its output).

- The window opens and every tab in the sidebar opens without an error message.
- `Ctrl+K` opens the command palette.
- The profile folder `~/.config/ravenloft-living-chronicle` now exists and only you can open it
  (`ls -ld ~/.config/ravenloft-living-chronicle` shows `drwx------`).
- Note your desktop (GNOME, KDE, Cinnamon, ...), whether it runs Wayland or X11 (`echo $XDG_SESSION_TYPE`) and
  your screen scaling. Report blurry text, wrong sizes or a window that does not open.

## 5. Roll20 and D&D Beyond inside the app
- **Tabletop:** sign in to Roll20 inside the app and open a game. Public chat rolls should appear in the journal.
- **Connection:** sign in to D&D Beyond inside the app and add a character sheet link that your account can see.
  It should appear on the **Party** tab within a few minutes.
- Sign in with email and password; Google or Apple sign-in pages may be refused by the secure embed.
- Choose **Stay signed in** (for example 7 days), quit, start again: are you still signed in? If a keyring
  message appears instead, report it.

## 6. Local AI recaps with Jan (optional)
Install [Jan](https://jan.ai/)'s Linux build, download a model, and in **Settings, Local API Server** set host
`127.0.0.1`, port `1337` and an API key, then start the server. Gloam Chronicle reads Jan's settings from
`~/.local/share/Jan/data/settings.json` (or `~/.config/Jan/data/settings.json`). If Jan keeps them elsewhere,
start Gloam Chronicle with `RAVENLOFT_JAN_SETTINGS=/absolute/path/to/settings.json gloam-chronicle`. Then
try a recap on a test session.

## 7. The Bard with a separate test bot (optional)
Create a **test Discord application**, in a test server, following
[docs/DISCORD-SETUP.md](docs/DISCORD-SETUP.md). **Never use a production bot token** (the one a real table uses).
Speech-to-text on Linux is **Whisper only**. Set it up once, as your normal account (not with sudo). Run it
with `bash` (not `sh`; otherwise the script stops and says "Run with bash"):

```sh
bash "/opt/Gloam Chronicle/resources/voice/setup-linux.sh"
```

From a source checkout, enter the `voice` directory and run `bash setup-linux.sh`.

It creates `~/.local/share/Ravenloft/voice-python` (or under `$XDG_DATA_HOME/Ravenloft` when that is set),
installs `faster-whisper` and downloads the Whisper model (about 150 MB) to
`~/.local/share/Ravenloft/models/faster-whisper-base.en`. It never uses sudo; if something is missing it prints
the `apt` command to run. Running it again is safe. Then enter the test bot's details on the **Bard** tab,
tell everyone in the test voice channel that you are recording, and start a short capture.

## 8. What to report
Open an issue with the *Bug report* template (or send it to the maintainer) with:

- Distribution and version, desktop, Wayland or X11, GPU, and which steps above worked or failed.
- The log files from `~/.local/state/ravenloft-living-chronicle/diagnostics/` (or
  `$XDG_STATE_HOME/ravenloft-living-chronicle/diagnostics/`): `startup.log`, `bootstrap.log` and, for the Bard,
  `bardbot-events.log`. They hold stage and reason codes only. Look through them before sending.
- Terminal output of `gloam-chronicle` if you started it from a terminal.

**Never send** bot tokens, passwords, cookies, anything from `~/.config/ravenloft-living-chronicle` (it holds your
sign-ins and campaign database), campaign notes or transcripts, or voice recordings.

## 9. Known limits
- The `.deb` and native pacman packages are x86-64 only: no AppImage, snap or Flatpak (they would turn Chromium's sandbox off) and no ARM.
- The Qwen3-ASR speech engine is Windows-only; Linux uses Whisper.
- On CachyOS, start with a native KDE Wayland session. If reporting a graphics or startup issue, specify whether you used Wayland or XWayland.
- Live accounts, real microphone input and independent hardware remain outside offline QA.

## 10. Uninstall

```sh
sudo apt remove gloam-chronicle
```

This removes the app but keeps your profile and campaign data in `~/.config/ravenloft-living-chronicle`. On CachyOS, use `sudo pacman -R gloam-chronicle`.
