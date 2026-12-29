# Changelog

All notable changes to the **Switchyard** extension will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [Unreleased]

## [0.6.2] - 2026-12-29

### Fixed

- Fixed a Windows 11 startup issue where Switchyard could open a Windows Terminal window asking users to install or update WSL. Local windows now discover native Antigravity hubs even when they omit the CSRF flag. WSL discovery runs only after Switchyard checks for a usable distribution and runtime.

### Added

- `switchyard.enableWsl` lets users disable WSL discovery and commands in the extension and switch helper. It defaults to `true` and can be changed in User Settings.

### Verification

- The maintainer verified the startup fix on Windows.

## [0.6.1] - 2026-12-11

### Fixed
- **Google AI plan detection** now distinguishes standard Pro trials from paid-tier access when Antigravity reports a generic Pro plan. Free, Plus, and standard Pro trials show Gemini quota only in the accounts panel and status bar.
- **Resizable sidebar** keeps account names, plan labels, freshness details, and actions readable. On narrow panels, quota columns stack and the Switch button moves below the account name. Menus take keyboard focus when opened and return it when dismissed with Escape.
- **Stopping the `agy` hub on Linux and macOS**: the `pkill` command Switchyard uses to stop the hub before a switch, before opening the sign-in window, and when that window closes never ran. Its pattern used syntax `pkill` rejects, so only the hub listed in `hub_*.json` was stopped and any other hub kept the previous account's session. Cleanup now recognises hub arguments, including a legacy hub port flag. For executable paths with spaces, it checks the process name before stopping the hub.
- **Stopping the `agy` hub inside WSL**: the cleanup command run in a WSL distro matched its own shell, so `pkill` killed that shell and the cached `hub_*.json` and `user_status.json` files were not removed.
- **"Save account?" prompt kept coming back**: when you were signed in with an account Switchyard had not saved, the "Save to Switchyard?" notification and the panel's "Save …?" bar reappeared every few seconds. Now the notification appears once per account per session, and a dismissed panel bar stays dismissed. **Ignore** is remembered, also after a restart; to save that account later, use **Switchyard: Add Account**. Saving it clears the Ignore.
- **Free accounts stayed on "Loading quota…"** when Antigravity included a third-party 5-hour bucket in a Starter response. Switchyard now accepts the Gemini weekly reading.
- **Made-up quota numbers**: when Antigravity's answer had no Claude + GPT group (or a renamed one), Switchyard stored 0%, which showed a red "Low" bar and a red status bar for an account with quota left. Missing values are now shown as unknown (`—`). The fallback readers also no longer copy the weekly value into a fake 5-hour bucket, store Claude + GPT as 0% or Gemini as 100% when they could not read them, or follow whichever model happens to be listed first.
- **Quota group names**: groups are now recognised by their bucket ids (`gemini-…`, `3p-…`) before their display names, so a renamed group still lands in the right place. When two groups map to the same model family, the one with less left is used. Unknown group and window names are written to the log once.
- **The accounts panel could change any Switchyard setting**: the panel's settings messages were written to whatever `switchyard.*` key they named, including `executablePath`, the program Switchyard starts on the next switch. The panel can now only change the six settings it shows (`mode`, `addAccountMethod`, `statusBarMode`, `maskEmails`, `confirmBeforeSwitch`, `backupRetention`), and only to valid values. Anything else is refused and logged.
- **Profile-mode labels flashed on startup**: the panel assumed profile mode until its first update arrived, while the default is token swap. It now starts in token-swap mode.
- **Quota hint and `Ctrl+Alt+S` could name different accounts**: the quota hint, **Switch to Next Account** and the status bar tooltip's **Switch to** links each ranked saved accounts their own way, and the hint ignored pins. They now share one ranking, so the hint always names the account `Ctrl+Alt+S` switches to and the tooltip lists first.
- **Emails and the hub's CSRF token in logs**: email addresses were written in full to the Output channel and the switch helper's log, and the local `agy` hub's CSRF token was not masked. Emails are now shortened (`j***@example.com`), and CSRF tokens and UUIDs are removed.

- **`switchyard.backupRetention` did nothing**: a full copy of the IDE database was kept for every switch and sign-out and none was ever deleted (one test machine had 94 backups, 791 MB). Cleanup runs after a successful token swap or sign-out and during normal IDE startup. It keeps the latest rollback copy within the configured total and skips unrelated or incomplete folders. The user setting accepts 1 to 20 backups and defaults to 5. A failed switch and its relaunch skip cleanup. **The first normal startup can delete older backups.** Use **Switchyard: Open Backups Folder** to copy any you want to keep.
- **"Live" when there was no reading**: the active card said "Live" even with no quota at all, for numbers from the IDE database, and while refreshing was failing. It now says **Live** only for a fresh read, otherwise **Updated 7m ago** (with "from IDE database" or "refresh failing" when that applies) or **No reading yet**. Other accounts say **Checked 3h ago** (amber after 24 hours) instead of falling back to when they were last used. The status bar tooltip shows the same label. Failed refreshes are marked even when Switchyard retains the previous reading.

### Changed
- **Wording that read like a way around limits**:
  - The "Running low" banner is now **Quota on other accounts** ("This account: Gemini weekly 6%. Work: Gemini weekly 90%."), with **Switch to …** and **Dismiss** instead of **Not now**.
  - **Cycle to Next Best Account** is renamed **Switch to Next Account**. The command id and `Ctrl+Alt+S` are unchanged, so your keybindings keep working.
  - Profile mode is described as keeping work and personal accounts apart, no longer as running accounts side by side.
  - The README has a new section, "Switching and Google's terms".
- **The "Quota on other accounts" note is off by default** (`switchyard.suggestBestAccount` is now `false`). Turn it back on in your settings with `"switchyard.suggestBestAccount": true`.
- **Compact account rows show the 5-hour quota**: in the compact view (the default for other accounts), each row now shows weekly and 5-hour, for example `Gemini 80% · 5h 42%`, and the bar follows whichever has less left. The 5-hour bucket usually runs out first on Pro and Ultra. Starter accounts still show weekly only.
- **How the next account is picked**: when the signed-in account is low, an account that covers more of its low buckets now comes first, even ahead of a pinned account that covers fewer. Otherwise pinned accounts with quota left still come first. A pinned account now also wins a tie in the quota hint.
- **One definition of "low" quota**: the panel, the status bar, the quota hint and account cycling used different limits (10%, 15%, 25% and 30%). They now share one rule:
  - **10% or less** is low: red bar and "Low" chip in the panel, amber status bar background with a warning icon in its tooltip, and the level that triggers the quota hint and reset notifications. The status bar used to warn from 15%.
  - **Above 10% up to 25%** is amber in the panel. It used to be amber up to 30%.
  - **Above 25%** is healthy: an account must be above 25% (it used to be 25% or more) to be suggested by the quota hint or ranked as healthy by **Switch to Next Account**.
  - **0%** stays red in the status bar.

### Verification

- Live switching, keychain and path checks on Windows, WSL, and macOS are pending manual verification.

## [0.6.0] - 2026-11-29

Status bar quota display and keyboard shortcuts. Switching, sign-in and quota reading work as in 0.5.0.

### Added
- **Status bar quota item**: a second item next to the account name shows the signed-in account's quota. Its look is set by the new setting `switchyard.statusBarMode` (also in Settings under **Status bar**):
  - `quota` (default): `Gem 42% · Cld 80%`.
  - `compactGraph`: a block bar per model group, for example `Gem [███░░░] 42% · Cld [█████░] 80%`.
  - `burnRate`: remaining quota plus how fast it is being used, for example `Gem 42% (-18%/h · ~2.3h left) · Cld 80%`.
  - `minimal`: only the plan badge, for example `Pro`.
  - The lowest bucket of each group is shown. An estimated value (reset time passed) starts with `~`.
  - The item turns amber at 15% or less and red at 0%. Clicking it opens the accounts panel.
- **Status bar tooltip**: hovering either item shows a table with weekly and 5-hour quota and reset times per model group, the current usage pace, links to switch to up to three other accounts, and Refresh, Open Panel and Settings links. Only Switchyard's own commands can run from these links.
- **Switchyard: Cycle to Next Best Account** (`Ctrl+Alt+S`, `Cmd+Alt+S` on macOS) switches to the saved account ranked best by quota: pinned accounts with quota left first, then the one with the most left. The usual switch confirmation still applies.
- **Switchyard: Cycle Status Bar Mode** steps through the four status bar modes.
- `Ctrl+Alt+A` (`Cmd+Alt+A`) opens **Switch Account…**.
- **Usage pace** (status bar only): the `burnRate` mode and the tooltip show the use per hour for the bucket that will run out first and the time until it runs out. The accounts panel does not show it.
  - The rate is the drop over the last 30 minutes, spread over at least 10 minutes so one quick drop does not show a huge number. Readings from before a reset are ignored.
  - After 10 minutes without a drop the rate halves about every 15 minutes, and it is no longer shown below 0.5% per hour.
  - Without recent readings it uses the last 24 hours of weekly use instead.
  - The readings behind it are kept for 6 hours (`switchyard.shortQuotaHistory`).

### Changed
- **Switch Account…** lists the active account first, then pinned accounts, and shows each account's quota (for example `Gem 84%, Cld ~100%`).
- Quota columns on the active card stack and the trend sparkline shrinks according to the card's own width rather than the window width, so narrow sidebars no longer squeeze them.

## [0.5.0] - 2026-11-12

Panel redesign. The account-switching, sign-in and quota engines are unchanged on every platform; only the panel and how account names are displayed changed.

### Changed
- **Accounts panel redesign**:
  - The active account is marked once (green left bar and avatar dot) instead of a green border plus an **ACTIVE** badge.
  - Quota columns sit flat inside the card, split by a hairline, instead of in nested boxes.
  - Percentages are rounded (`75%`); the exact value is in the tooltip. A partly used quota never shows as 100%, and one with quota left never shows 0%.
  - Healthy quota bars are neutral; amber (≤30%) and red (≤10%) now stand out.
  - Trend captions are short (`−49% · 24h`, `Steady · 24h`); the full sentence is in the tooltip.
  - Inactive accounts default to the compact layout (the header toggle still switches to detailed and remembers your choice), with **Switch** on the right of the name row. "Weekly quota only on this plan" is now a tooltip.
  - Tier and last-checked time are plain muted text instead of pills; the time turns amber only when stale.
  - Rename, refresh and remove icons appear on hover or keyboard focus (all remain in the ⋮ menu).
- **Hide email addresses** replaces email masking. When on, emails are left off the cards, the status bar and the **Switch Account…** picker entirely, and accounts are shown by their label (or "Unlabelled account"). The `switchyard.maskEmails` setting key is unchanged, so an existing choice carries over (masking on becomes hiding on).
- **⋮ menus** open next to the button that opened them (they used to appear at the top of the panel), support arrow keys, Home/End and Esc, and group items with dividers.
  - **Reveal profile folder** and **Copy settings into profile** are shown only in profile mode, where they work; in token-swap mode they did nothing.
  - **Re-authenticate** is renamed **Sign in again…** and has its own icon.
  - The top-bar ⋮ menu no longer repeats **Settings** (the gear button opens it).
- **Refresh** has a clearer single-arrow icon, and the refresh icons spin until fresh data arrives.
- **Settings** redesigned: segmented controls with a clear selected state instead of large option cards, shorter labels, sentence-case section titles, and a centred footer. The "Open Advanced VS Code Settings" link was removed; the icon at the top right opens the same editor.
- The settings icon is now a gear instead of a sun-like shape.

### Fixed
- Pressing Enter on a button inside an inactive account card (or in its rename box) no longer also starts a switch. On the **Switch** button this sent the switch request twice.

## [0.4.0] - 2026-11-12

### Added
- **Support Switchyard (UPI)**: an optional **Support Switchyard** link in the Accounts footer and **Support Switchyard ❤️** link in Settings open a dialog with a UPI QR code (no preset amount, INR), the payee name, and a **Copy UPI ID** button.
  - Generated locally offline with the bundled [`uqr`](https://github.com/unjs/uqr) library (MIT, zero dependencies) — no network requests, no payment verification or tracking, and no gated features.

### Changed
- **Accounts footer**: **Import from Backup / File** and **Support Switchyard** now share one row, split by a divider. In narrow sidebars the labels shorten to **Import** and **Support** instead of wrapping.

## [0.3.1] - 2026-11-12

### Fixed
- **WSL2 (Windows 11 + Linux Remote Workspace Host) Compatibility**:
  - Declared `"extensionKind": ["ui", "workspace"]` in `package.json` to run Switchyard on the Windows 11 UI host where `state.vscdb`, Windows Credential Manager, and the default browser reside.
  - Added `src/platform/wsl.ts` for WSL2 detection, POSIX ↔ Windows/UNC path translation (`toWindowsPath`), Windows user profile discovery, and active WSL distro home/authority resolution.
  - Bridged OS Keychain and `agy --hub` daemon discovery across Windows and WSL2 (`keychain.ts`, `agyDaemon.ts`, `QuotaCollector.ts`) so credentials sync and live model quotas fetch over forwarded loopback ports.
  - Resolved Windows IDE/extensions directories and WSL relaunch arguments (`ide.ts`, `launch.ts`, `paths.ts`, `processes.ts`), preserving remote WSL context during token-swap restarts and cross-OS helper reconciliation (`TokenSwapEngine.ts`, `switch-helper.ts`, `reconcile.ts`).
- **Authentication, Capture & UI Reliability**:
  - Hardened identity parsing (`identity.ts`, `AuthDetector.ts`) against signed-out sentinels, invalid emails, nameless detections, and conflicting keychain/DB identities, while keeping `AuthDetector` and `openBackupsFolder` functional if `state.vscdb` is absent.
  - Improved side-window capture stability (`CaptureManager.ts`), auto-saved newly added accounts, disabled **Add Another Account** while a capture session is active, and avoided false sign-out fallbacks in `PanelProvider.ts`.
  - Exposed **Add Account Method** (`Side Window` / `Sign Out & Restart`) in the in-panel Settings view (`SettingsView.svelte`).

## [0.3.0] - 2026-11-04

### Added
- **Antigravity IDE 2.6.0+ Support (`agy` Hub & OS Keychain Architecture)**:
  - Full support for the new `google.google-antigravity` (`agy --hub`) daemon and OS Keychain credential storage (`service: gemini, username: antigravity`) across Linux, Windows, and macOS.
  - Side-window account capture automatically stashes and restores the primary window's keychain token so the side window opens cleanly on the Google Sign-In page without signing out Window 1.
  - Live quota collection for newly added accounts during side-window capture before the side window closes.
  - Automatic detection of legacy Antigravity IDE (`<= 2.5.5`) and migration prompts for accounts saved prior to 2.6.0.

## [0.2.3] - 2026-10-26

### Fixed
- **Windows compatibility**:
  - Language server process discovery via PowerShell `Get-CimInstance` and port resolution via `netstat -ano -p tcp`.
  - SQLite file-lock retries (`EBUSY`, `EPERM`, `EACCES`) for `state.vscdb` on Windows.
  - Process path matching with normalized path separators and case-insensitivity.
  - Child processes run with `windowsHide: true` to prevent console window popups.
- **Side-window sign-in**:
  - Automatically requests window close upon account detection.
  - Quieter launch flags applied by default.
- **Responsiveness**:
  - Account state is pushed immediately to the webview while quota queries refresh asynchronously in the background.
  - Suggestion algorithm prioritizes accounts that rescue the highest number of exhausted buckets.

## [0.2.2] - 2026-10-26

### Added
- **Quota history and trend**: a small sparkline of each account's weekly quota over the last 7 days, with "Used X% in 24h" (or the shorter period it really covers). History is capped (about 200 readings, 7 days), only stores readings that changed, only uses live reads, and is removed with the account.
- **Quota error states**: when the signed-in account's quota cannot be read, the card explains why in plain words with a Retry button; a single early failure after startup is not shown. Accounts without any quota yet show "No quota yet. Switch to this account to load it." instead of rows of dashes.
- **Tier table** (`TIERS` in `src/shared/quotaRules.ts`): which windows a tier has (weekly, 5-hour) is data, not scattered name checks. A tier with no weekly window is also handled in the panel.

### Changed
- `QuotaCollector.getQuotaResult()` reports why a read failed (`no-language-server`, `request-failed`, `no-data`); `getQuotaSummary()` still returns just the numbers. Raw error text is only ever logged, never shown.

### Fixed
- A trend is only drawn from at least two readings (a single reading used to look like a flat "no usage" line).

### Added
- **Quota reset notifications**: a one-time notification when an exhausted quota (10% or less) on a saved account has reset, with a button to switch to it (or open the panel when several accounts reset). Resets older than 24 hours are recorded silently. Setting `switchyard.notifyOnQuotaReset` (on by default); the notification also has a Turn Off button.
- **Best-account hint**: when the signed-in account is low on a model, a banner above it suggests the saved account with the most left in that bucket (at least 25%), with Switch and Not now. Dismissals are remembered per situation. Setting `switchyard.suggestBestAccount` (on by default).
- Shared quota rules (`src/shared/quotaRules.ts`) so the panel, notifications and hints agree on what "low" means.

### Added
- Saved accounts whose quota reset time has passed are shown as an estimated `~100%` (marked, with an explanatory note) instead of the old, misleading number. Works offline and never changes stored data.
- Quota of the signed-in account is captured one last time right before switching away from it (bounded to 2.5 s), so the numbers kept for that account are as fresh as possible.

### Fixed
- A manual quota refresh could save the signed-in account's quota under a different account. Only the signed-in account is refreshed now.

## [0.2.1] - 2026-10-11

### Added
- Quota progress bars (green / amber / red by remaining %) with a "Low" chip at 10% or less. The percentage is always shown, so colour is never the only signal.
- Compact view (toggle in the panel header, remembered between sessions): other accounts show a one-line weekly summary instead of the full quota boxes.
- A warning clock on accounts whose quota data is more than 24 hours old, with a tooltip explaining it may be out of date.
- Section label shows how many other accounts there are.

### Changed
- **Starter tier accounts no longer show a 5-hour window** (the tier has a weekly quota only); the card says "Weekly quota only on this plan".
- Tier pill uses a short name ("Starter", "Google AI Pro") so it is no longer cut off.
- The Switch button highlights in the theme's button colour on hover; quota boxes stack in one column on very narrow sidebars.
- Removed logo in front of Switchyard title and cleaned up redundant container header for a cleaner sidebar.

---

## [0.2.0] - 2026-10-08

### Added
- **Side-window Add Account** (default): a separate sign-in window opens, Switchyard detects the login, closes that window and lets you save the account. Your main window is never signed out, closed or reloaded, and your active account never changes.
- **Profile mode** uses the same flow: the sign-in window's data becomes the account's isolated profile, so the real email is saved and the first Switch opens already signed in.
- "Switch to this account" button on the saved card (with Dismiss).
- The card says when the detected account is new, already saved, or already your active account; the button becomes "Refresh saved session" for the last two.
- "I've signed in" button as a manual way to finish when automatic detection is slow.
- "Use sign-out method" button on a failed or timed-out sign-in card.
- A detected-but-unsaved account is discarded (and its folder deleted) after 10 minutes.
- Settings `switchyard.addAccountMethod` (`sideWindow` | `signOutRestart`), `switchyard.captureWindowArgs` and `switchyard.captureWindowDisabledExtensions` (allowlisted flags only, machine scope).

### Changed
- Capture sessions are owned by one Switchyard window (heartbeat lease). Other windows cannot see, cancel, sweep or overwrite a live sign-in; a session abandoned by a closed or crashed window is taken over or cleaned up.
- The command is now titled "Switchyard: Add New Account" and the walkthrough step describes the side-window flow.
- On Windows the side-window process is polled less often (1 s) and given longer (8 s) to close, because each lookup starts PowerShell.

### Fixed
- Saving never creates an "unknown" account: a snapshot without a login token is refused.
- Antigravity can hold a fresh login in memory until its window closes; Switchyard now closes the sign-in window and reads the saved login afterwards.
- Cancel no longer leaves a stuck "Cancelled" card; Try Again after a timeout or failure starts a fresh sign-in.
- A persisted PID is never signalled during cleanup (it could have been reused by another program); the real window is found by its `--user-data-dir`.
- The sign-in folder is deleted when saving fails, and tokens cached in memory are dropped on every end state. The startup sweep removes stale folders after 1 hour.

### Technical
- New `src/capture/` module: `CaptureManager` (state machine, ownership, expiry, profile promotion), `CaptureWatcher`, `companion` (side-window mode), `processes` (find/close the real window), `launchArgs` (flag allowlist) and `src/platform/launch.ts` (shared isolated-window launcher).
- 190 unit tests, including an end-to-end auto-finish scenario, panel routing tests and real-process lookup tests.

---

## [0.1.3] - 2026-10-06

### Fixed
- **Critical: Real Account Switching & AI Quota Synchronization**:
  - Fixed Token Swap mode not genuinely switching Google accounts (avatar and AI quotas were stuck on the old account).
  - Root cause: Helper process was targeting Extension Host PID instead of Electron Main Process PID, causing in-memory cache to never refresh.
  - Solution: Changed `process.pid` to `getMainProcessPid()` using `process.ppid` to target the correct Electron Main Process.
  - Added post-restart fingerprint verification in `reconcile.ts` - compares live `state.vscdb` credentials with target account and displays retry button if mismatch detected.
  - Removed artificial settle delay from helper process, relying on non-blocking SQLite lock detection for fast ~1.2s relaunches.

### Changed
- **UI Clarity**:
  - Updated Token Swap mode description: "Swaps authentication in the current workspace via fast sub-second IDE relaunch. Real avatar & AI quota rotation."
  - Updated Isolated Profiles description: "Run multiple accounts side-by-side in separate windows. Zero window closing."

### Technical
- Modified `src/switch/TokenSwapEngine.ts`: Use `getMainProcessPid()` instead of `process.pid` for accurate parent process detection.
- Added `src/platform/ide.ts`: New `getMainProcessPid()` function returning `process.ppid || process.pid`.
- Optimized `src/switch/helper/switch-helper.ts`: Removed `settleDelayMs` parameter, simplified WAL/SHM cleanup to single pass.
- Enhanced `src/switch/reconcile.ts`: Added live fingerprint verification with automatic retry on mismatch.
- Updated all unit tests to reflect process relaunch behavior.

---

## [0.1.0] - 2026-10-02

### Added
- **Multi-Account Switching Architecture**:
  - **Mode A (Isolated Profiles)**: Open multiple Google accounts side-by-side in independent Antigravity IDE windows using `--user-data-dir`.
  - **Mode B (Token Swap)**: Switch between Google accounts inside the same window via atomic quit-swap-relaunch with zero browser prompts.
- **Live Auth Detection & First-Run Capture**:
  - Debounced filesystem watcher (500ms) on `state.vscdb` and window focus re-detection.
  - Automatic discovery of active Google sessions with one-click "Save Login" prompts.
- **Model Usage & Quotas Dashboard**:
  - Live weekly and 5-hour quota percentages and reset countdowns for Gemini and Claude + GPT.
  - Local loopback IPC socket communication with the internal Language Server (`GetUserStatus`).
  - Offline fallback decoder for `antigravityUnifiedStateSync.userStatus` protobuf payloads.
  - Accurate tier detection distinguishing `Antigravity Starter` (free tier) from `Antigravity Pro`.
- **In-Panel Settings View**:
  - Embedded settings view directly in the sidebar for switching modes, email masking, confirmation toggles, and backup management.
- **Backup & Recovery System**:
  - Automatic timestamped snapshots of `state.vscdb`, `state.vscdb.backup`, `-wal`, and `-shm` files before every switch.
  - SHA-256 fingerprint verification with automatic instant rollback on mismatch.
  - One-click backup restoration from in-panel settings or Command Palette (`switchyard.restoreBackup`).
  - Quick action to open the backups folder in the system file manager (`switchyard.openBackupsFolder`).
- **Security & Privacy Hardening**:
  - **Zero-Network Architecture**: No external telemetry, tracking, or network requests.
  - **OS Keychain Vault**: OAuth tokens and snapshots stored exclusively in `SecretStorage` (never in `globalState` or plain files).
  - Centralized logger redaction for OAuth tokens, refresh tokens, and base64 credentials.
  - Email address masking option (`u****@domain.com`) for privacy during screen sharing.
  - Unsupported version guard to gracefully handle future Antigravity key schema migrations.
- **User Interface**:
  - Built with Svelte 5 runes and native VS Code CSS variables for Dark, Light, and High Contrast themes.
  - Clean vector SVG icon system (`Icon.svelte`).
  - Full keyboard navigation and ARIA accessibility labels.
  - Interactive 4-step onboarding walkthrough (`Getting Started with Switchyard`).
