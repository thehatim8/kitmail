# KitMail

Fast, minimal, local-first Classic Outlook-style desktop email client built with **Rust**, **Tauri v2**, **React**, **TypeScript**, and **Tailwind CSS**.

Repository: <https://github.com/thehatim8/kitmail>

## Features

- **Multi-Account IMAP, POP3 & SMTP** with custom `From` Display Name (`"Your Name" <email@domain.com>`)
- **OS Keyring Credential Storage** (Windows Credential Manager / Linux Secret Service) — passwords are never stored in SQLite or config files
- **Outlook HTML Signature Fidelity** — paste borderless 2-column tables, circular avatars, logos, and linked social icons intact; automatic `cid:` inline image conversion on send
- **Cross-Folder Conversation Threading** — merges `Inbox` and `Sent` replies chronologically with click-to-collapse cards
- **Smart Dark Mode** — automatic System / Light / Dark theme with luminance remapping inside emails + per-email Sun/Moon toggle
- **Instant Autofill & Optimistic Send** — local SQLite `contact_suggestions` ranking, background Outbox with 5-second Undo Send delay
- **Security Hardening** — strict Tauri v2 CSP, zero-script email iframe sandbox, phishing link guard, Outlook Level 1 blocked attachment extensions, rotating redacted diagnostic logs, single-instance lock, and React Error Boundaries

## Installation (Windows)

Download the latest **`KitMail_<version>_x64-setup.exe`** installer from [GitHub Releases](https://github.com/thehatim8/kitmail/releases).

- Installs per-user (`currentUser` mode) — **no Administrator rights required**.
- Automatically bootstraps WebView2 on older Windows 10 systems if needed.
- On unsigned internal builds, click **More info → Run anyway** if Windows SmartScreen prompts on first run.

## Local Development

```powershell
# Install dependencies
npm install

# Run frontend tests & build
npm test
npm run build

# Run Rust tests & checks
cargo test --manifest-path src-tauri/Cargo.toml --lib
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets

# Launch desktop app in dev mode
npm run tauri dev

# Build Windows NSIS installer
npx tauri build --bundles nsis
```
