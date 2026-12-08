# Contributing to Gloam Chronicle

Thank you for wanting to help! Every kind of contribution counts: bug reports, ideas, docs, tests and code.
This is the maintainer's first open-source project, so please be patient and kind — we are learning together.

## Ground rules
- Follow the [Code of Conduct](CODE_OF_CONDUCT.md).
- **Never include private data** in issues, pull requests, tests or screenshots: no tokens, passwords, cookies,
  campaign databases, session transcripts, voice recordings, real player names or real character sheets.
  Use made-up names and synthetic data.
- **No copyrighted game content.** Do not add text, stat blocks, maps or art from published D&D books, Roll20
  modules or D&D Beyond. Original homebrew, or content under an open licence with attribution, is fine —
  say where it came from in your pull request.
- Gloam Chronicle must stay **read-only** on Roll20 and D&D Beyond: no automated posting, typing or editing, and no
  reading beyond what the signed-in user can already see on the page.

## Getting set up
You need Windows, [Node.js](https://nodejs.org/) 24+ and Git.

```powershell
git clone https://github.com/eighthdayhikes-beep/gloam-chronicle.git
```
```powershell
cd Gloam Chronicle
```
```powershell
npm ci
```
```powershell
npm start
```

Before you open a pull request, please run these and make sure they pass:

```powershell
npm test
```
```powershell
npm run check
```
```powershell
npm run build
```

## Making a change
1. **Open an issue first** for anything bigger than a small fix, so we can agree on the approach.
2. Fork the repository and create a branch, for example `fix-sheet-refresh`.
3. Keep changes focused. Add or update a test in `tests/` when you change behaviour.
4. Open a pull request and fill in the template. Screenshots help for UI changes (use synthetic data!).

## Where things live
| Path | What it is |
|---|---|
| `src/desktop/` | Electron main process: database, IPC, embedded Roll20/D&D Beyond views, recaps. |
| `src/ui/` | React interface and styles. |
| `src/capture/` | Roll parsing and capture helpers. |
| `voice/` | The optional Discord voice bot and local speech-to-text scripts. |
| `tests/` | Unit and integration tests (`node --test`). |
| `scripts/` | Build, packaging and smoke-test scripts. |

## Security-sensitive areas
Changes to `roll20-security.ts`, `dndbeyond-security.ts`, `v5-isolation.ts`, `preload.ts`, the sign-in code or
the voice bot's consent rules get extra review. If you find a vulnerability, please follow
[SECURITY.md](SECURITY.md) instead of opening a public issue.

## Licence
By contributing, you agree that your contribution is released under the [MIT License](LICENSE).
