#!/usr/bin/env bash
# Ravenloft: one-time setup of the Bard's local speech-to-text on Linux (Whisper only; Qwen is Windows-only).
#
# Creates the Python environment where Ravenloft looks for it by default, installs requirements.txt from
# the folder this script is in, and downloads the small English Whisper model (about 150 MB), exactly as
# voice/README.md's Linux section describes:
#   <data>/Ravenloft/voice-python                        (Python environment; the app runs bin/python3)
#   <data>/Ravenloft/models/faster-whisper-base.en       (Whisper model)
# where <data> is $XDG_DATA_HOME when it is an absolute path, else ~/.local/share.
#
# Works from a source checkout (voice/setup-linux.sh) and from the installed package
# (/opt/Gloam Chronicle/resources/voice/setup-linux.sh). Safe to run again: finished steps are skipped.
# Never uses sudo and never runs as root; when a system package is missing it prints the apt command.

# Bash only: `sh setup-linux.sh` (dash on Debian/Ubuntu) cannot run what follows. This check is plain POSIX
# sh so that any shell reaches it and stops with a clear message.
if [ -z "${BASH_VERSION:-}" ]; then
  printf '%s\n' 'setup-linux.sh: this script needs bash. Run with bash: bash setup-linux.sh' >&2
  exit 2
fi

set -euo pipefail

usage() {
  printf '%s\n' \
    'Usage: setup-linux.sh' \
    '' \
    "Sets up local Whisper speech-to-text for Ravenloft's Bard in your own user folders." \
    'Run it as your normal account (not root, not with sudo). Running it again is safe.'
}

case "${1:-}" in
  -h|--help) usage; exit 0 ;;
  '') ;;
  *) usage >&2; exit 2 ;;
esac

say() { printf '%s\n' "$*"; }
fail() { printf 'setup-linux.sh: %s\n' "$*" >&2; exit 1; }

if [ "$(uname -s)" != 'Linux' ]; then
  fail 'this script is for Linux. On Windows follow voice/README.md.'
fi
if [ "$(id -u)" = '0' ]; then
  fail 'do not run this as root or with sudo: the speech environment belongs in your own home folder.'
fi

# The folder this script is in; requirements.txt must sit next to it.
script_dir=$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
requirements="$script_dir/requirements.txt"
if [ ! -f "$requirements" ]; then
  fail "requirements.txt was not found next to this script ($requirements). Run the copy in your Gloam Chronicle source folder (voice/setup-linux.sh) or the installed one (/opt/Gloam Chronicle/resources/voice/setup-linux.sh)."
fi

is_absolute() { case "$1" in /*) return 0 ;; *) return 1 ;; esac; }

# Same rule as the app (src/desktop/platform-paths.ts): HOME only when absolute, else the account's
# home folder; XDG_DATA_HOME only when absolute. Never the working directory.
home_dir="${HOME:-}"
if ! is_absolute "$home_dir"; then
  home_dir=$(getent passwd "$(id -u)" 2>/dev/null | cut -d: -f6 || true)
fi
is_absolute "$home_dir" || fail 'no absolute home folder is known (HOME is not set).'

if [ -n "${XDG_DATA_HOME:-}" ] && is_absolute "$XDG_DATA_HOME"; then
  data_dir="$XDG_DATA_HOME"
else
  data_dir="$home_dir/.local/share"
fi
ravenloft_data="$data_dir/Ravenloft"
venv_dir="$ravenloft_data/voice-python"
venv_python="$venv_dir/bin/python3"
model_dir="$ravenloft_data/models/faster-whisper-base.en"

say 'Ravenloft speech-to-text setup (Whisper, Linux)'
say "  Requirements file: $requirements"
say "  Python environment: $venv_dir"
say "  Whisper model:      $model_dir"

if [ -n "${WHISPER_PYTHON:-}" ]; then
  say "Note: WHISPER_PYTHON is set ($WHISPER_PYTHON). Ravenloft uses that Python instead of the one set up here while it stays set."
fi
if [ -n "${RAVENLOFT_WHISPER_MODEL:-}" ]; then
  say "Note: RAVENLOFT_WHISPER_MODEL is set ($RAVENLOFT_WHISPER_MODEL). Ravenloft uses that model folder instead of the one set up here while it stays set."
fi

# 1. System Python: python3 3.10 or newer, with venv and ensurepip (Debian/Ubuntu ship them in python3-venv).
command -v python3 >/dev/null 2>&1 || fail 'python3 was not found. Install it with: sudo apt install python3 python3-venv'
if ! python3 -c 'import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)'; then
  fail "Python 3.10 or newer is required; python3 is $(python3 -c 'import platform; print(platform.python_version())'). Install a newer python3 from your distribution."
fi
if ! python3 -c 'import venv, ensurepip' >/dev/null 2>&1; then
  py_minor=$(python3 -c 'import sys; print("%d.%d" % sys.version_info[:2])')
  fail "the Python venv module is missing. Install it with: sudo apt install python3-venv   (if that is not enough: sudo apt install python${py_minor}-venv)"
fi
say "Using $(command -v python3) (Python $(python3 -c 'import platform; print(platform.python_version())'))."

# Owner-only folders and files, like the app's own folders.
umask 077

# 2. The Python environment, kept only when its own pip works. A half-made or broken one (for example from
#    an earlier run that stopped, or before python3-venv was installed) is rebuilt in place with --clear.
if [ -x "$venv_python" ] && "$venv_python" -m pip --version >/dev/null 2>&1; then
  say "Python environment already exists: $venv_dir"
else
  say "Creating the Python environment in $venv_dir ..."
  mkdir -p -- "$ravenloft_data"
  python3 -m venv --clear -- "$venv_dir"
fi
[ -x "$venv_python" ] || fail "the Python environment has no $venv_python. Remove $venv_dir and run this script again."

# 3. Whisper (faster-whisper) from requirements.txt. Already-installed packages are left as they are.
say 'Installing the speech-to-text packages (faster-whisper) ...'
"$venv_python" -m pip install --disable-pip-version-check -r "$requirements"

# 4. The Whisper model, downloaded once; during a session it only loads from disk.
if [ -f "$model_dir/model.bin" ]; then
  say "Whisper model already present: $model_dir"
else
  say 'Downloading the Whisper model base.en (about 150 MB) ...'
  mkdir -p -- "$model_dir"
  "$venv_python" -c 'import sys; from faster_whisper import download_model; download_model("base.en", output_dir=sys.argv[1])' "$model_dir"
  [ -f "$model_dir/model.bin" ] || fail "the model download finished without $model_dir/model.bin. Check your internet connection and run this script again."
fi

say ''
say 'Done. Ravenloft finds these automatically:'
say "  Python: $venv_python"
say "  Model:  $model_dir"
say 'Restart Ravenloft if it is open, then use the Bard tab. Nothing here contains a bot token or any recording.'
