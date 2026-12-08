# Security Policy

Gloam Chronicle handles sign-ins to Roll20 and D&D Beyond, a Discord bot token and private campaign notes, so we take
security seriously.

## Reporting a vulnerability
**Please do not open a public issue for security problems.**

Use GitHub's private reporting instead: open the repository's **Security** tab and choose
**Report a vulnerability**. Include what you found, how to reproduce it, and what an attacker could do.
**Do not include real tokens, passwords, cookies or campaign data** — describe them instead.

You should get a reply within a week. Once a fix is ready, we will credit you in the changelog if you want.

## Supported versions
While the project is in alpha, only the latest release on the `main` branch receives security fixes.

## What we especially care about
- Anything that lets a web page inside the embedded Roll20 or D&D Beyond views reach Node.js, the app's IPC,
  local files, or another site's cookies.
- Leaks of the encrypted bot token, saved sign-ins, archived sessions or GM-only notes.
- Ways to make the voice bot record without the visible notice or the GM's explicit start.
- Path tricks that make Gloam Chronicle write outside its own profile folder.

## Good practice for users
- Download Gloam Chronicle only from this repository, or build it yourself.
- Never share your Discord bot token. If it leaks, reset it in the Discord Developer Portal right away.
- Keep Windows, Jan and your Python packages up to date.
