# Switchyard

Switchyard is a sidebar extension for Google Antigravity IDE that lets you manage, monitor, and switch between multiple Google accounts with a single click.

## Features

- **Non-Disruptive Account Addition**: Add new Google accounts without closing your main IDE window using the side-window capture flow.
- **One-Click Switching**: Switch between saved Google accounts without repeating the browser sign-in process.
- **Model Usage & Quotas**: View Gemini quota and reset countdowns on every plan. Claude + GPT quota appears on plans with access to those models.
- **Status Bar Quota**: The signed-in account's remaining quota sits next to its name in the status bar, in one of four styles. Hover it for weekly and 5-hour details, reset times and links to switch accounts.
- **Keyboard Shortcuts**: `Ctrl+Alt+S` (`Cmd+Alt+S` on macOS) switches to the first account in the switch ranking; `Ctrl+Alt+A` (`Cmd+Alt+A`) opens the account picker.
- **Two Switching Modes**:
  - **Token Swap (Default)**: Switches accounts in the current window via an atomic session swap and restart.
  - **Profiles**: Each account opens in its own Antigravity window with its own settings folder, to keep work and personal accounts apart.
- **Automatic Backups**: Backs up the session database before each token swap or sign-out. If the helper detects a failure, it attempts to roll back.
- **In-Panel Settings**: Configure switching modes, add-account method, hiding email addresses, and backup retention directly inside the sidebar panel.
- **Privacy & Security**: Zero external network requests. Credentials are encrypted and stored in your operating system's native keychain.

## Usage

### 1. Save Your Current Account
Open the Accounts panel from the Activity Bar. Switchyard automatically detects your active Google session. Click **Save Current Login** to store it.

### 2. Add Additional Accounts
Click **Add Another Account**. A separate Antigravity window opens on the sign-in page. Sign in with the new Google account there; Switchyard detects it, closes that window and shows **Save Account** in your main window. Your main window stays open and your current account stays active the whole time.

The older flow (sign out and restart the IDE) is still available in the in-panel settings drawer or via the `switchyard.addAccountMethod` setting.

### 3. Switch Accounts
Click **Switch** on any inactive account card to switch into that session. You can also press `Ctrl+Alt+A` (`Cmd+Alt+A`) to pick an account, or `Ctrl+Alt+S` (`Cmd+Alt+S`) to go straight to the saved account ranked best by quota (pinned accounts with quota left come first).

## Status Bar

Switchyard shows two items on the left of the status bar: the signed-in account, and its remaining quota. Choose the quota style in the panel's Settings under **Status bar**, with the `switchyard.statusBarMode` setting, or with **Switchyard: Cycle Status Bar Mode**:

| Mode | Example |
|---|---|
| `quota` (default) | `Gem 42% · Cld 80%` |
| `compactGraph` | `Gem [███░░░] 42% · Cld [█████░] 80%` |
| `burnRate` | `Gem 42% (-18%/h · ~2.3h left) · Cld 80%` |
| `minimal` | `Pro` (plan only) |

- Each group shows its lower bucket (weekly or 5-hour). A `~` means the value is estimated because the reset time has passed.
- The quota item turns amber at 10% or less and red at 0%. Click it to open the panel.
- In the panel, quota bars are amber from 25% and red from 10%. These are the same limits the status bar, the "Quota on other accounts" note and **Switch to Next Account** use.
- The burn rate is the drop over the last 30 minutes and fades out when you stop using the model. It is an estimate from Switchyard's own readings, not a number from Google.
- Hover either item for a table of weekly and 5-hour quota with reset times, links to switch to other accounts, and Refresh, Open Panel and Settings links.

## Switching Modes

Switchyard supports two switching strategies:

1. **Token Swap (Default)**:
   Swaps the active session credentials in the OS Keychain (`service: gemini, username: antigravity`) and restarts the `agy --hub` daemon (with `state.vscdb` fallback for legacy Antigravity `<= 2.5.5`) while the IDE is closed, then relaunches the editor into your target account. Ideal when working in a single workspace.

2. **Profiles**:
   Each account opens in its own Antigravity window, started with `--user-data-dir` pointing to that account's own profile folder, so its settings and sign-in stay separate. This is meant for keeping work and personal accounts apart. Google does not support running agents on several consumer accounts at the same time on one machine ([forum reply](https://discuss.ai.google.dev/t/tos-clarification-parallel-antigravity-acp-sessions-across-multiple-paid-ai-pro-accounts-in-t3-code/200536/2)), so use one account's window at a time.

You can toggle between these modes at any time in the in-panel settings drawer or via VS Code settings.

## Adding Accounts: Side-Window Flow

1. Click **Add Another Account** in the sidebar.
2. A temporary Antigravity window opens. Sign in with the new Google account there.
3. Switchyard notices the sign-in, closes the temporary window and reads the saved login. This is automatic; if it is slow, click **I've signed in**.
4. The card shows the detected account. Add an optional label and click **Save Account** (or **Refresh saved session** if the account was already saved).
5. Click **Switch to this account** if you want to use it right away.

Your main IDE window never closes or reloads during this process, and your active account never changes.

**Profile mode:** the same flow is used. The temporary window's data becomes the account's isolated profile, so the first Switch opens it already signed in.

**Good to know**
- The temporary sign-in folder holds live login data, so Switchyard deletes it as soon as the flow ends (saved, cancelled, failed or timed out). A detected account you never save is discarded after 10 minutes.
- Only one sign-in can run at a time. If another Switchyard window already has one open, you will be told.
- If the side window cannot be used on your system, use **Use sign-out method** on the failed card or set `switchyard.addAccountMethod` to `signOutRestart`.

### Troubleshooting

| Problem | What to try |
|---|---|
| The card never turns green | Click **I've signed in**. Then open **View → Output → Switchyard** and look for `Capture watcher status:` lines. |
| "did not provide a login token" | The sign-in did not finish before the window closed. Add the account again and wait for the window to close by itself. |
| The side window shows welcome pages | Set `switchyard.captureWindowArgs` (for example `["--skip-welcome", "--skip-release-notes"]`) and `switchyard.captureWindowDisabledExtensions` (for example `["eamodio.gitlens"]`). |
| The side window will not open | Set `switchyard.executablePath`, or use the sign-out method. |
| Account saved on Antigravity `<= 2.5.5` asks to update | Antigravity 2.6.0+ moved credentials from `state.vscdb` to the OS Keychain. Click **Update Account in Side Window** and sign in once to upgrade the saved snapshot. |
| Keychain read/write fails on Linux | Ensure `libsecret` (`secret-tool`) or Python 3 `secretstorage` is installed (`sudo pacman -S libsecret` on Arch/Garuda, `sudo apt install libsecret-tools` on Debian/Ubuntu). |
| Windows Terminal asks to install or update WSL when Antigravity starts | Update Switchyard to 0.6.2 or later. If you use Switchyard only with native Windows, you can also set `"switchyard.enableWsl": false` in User Settings. |
| Using Windows 11 with a WSL2 workspace | Switchyard runs on the Windows UI host (`"extensionKind": ["ui", "workspace"]`) and bridges quota/keychain state to WSL2 automatically. If sign-in via side window is restricted in your setup, switch **Add Account Method** to **Sign Out & Restart** in settings. |

## Extension Settings

This extension contributes the following settings (`switchyard.*`):

| Setting | Default | Description |
|---|---|---|
| `switchyard.mode` | `tokenSwap` | Switching method: `tokenSwap` (same window with restart) or `profile` (each account in its own window with its own settings). |
| `switchyard.addAccountMethod` | `sideWindow` | Method for adding new accounts: `sideWindow` (open separate window without closing main IDE) or `signOutRestart` (legacy sign-out and restart flow). |
| `switchyard.notifyOnQuotaReset` | `true` | Show a notification when an exhausted quota (10% or less) on a saved account has reset. |
| `switchyard.suggestBestAccount` | `false` | When a quota on the signed-in account is at 10% or less, show a note if the next ranked account has more than 25% left in one of those same quotas. |
| `switchyard.captureWindowArgs` | `["--skip-welcome", ...]` | Extra flags for the sign-in window. Allowed: `--skip-welcome`, `--skip-release-notes`, `--skip-add-to-recently-opened`, `--disable-telemetry`, `--disable-workspace-trust`. Machine scope. |
| `switchyard.captureWindowDisabledExtensions` | `[]` | Extension IDs to disable inside the sign-in window only (Switchyard itself cannot be disabled there). Machine scope. |
| `switchyard.confirmBeforeSwitch` | `true` | Ask for confirmation before restarting the IDE during a switch. |
| `switchyard.enableWsl` | `true` | Allow WSL discovery and commands for quota, authentication, and account switching. Set to `false` in User Settings to disable them. New switch jobs use the current setting. |
| `switchyard.statusBarMode` | `quota` | What the status bar quota item shows: `quota`, `compactGraph`, `burnRate` or `minimal` (see [Status Bar](#status-bar)). |
| `switchyard.maskEmails` | `false` | Hide email addresses in the panel, status bar and account picker; accounts are shown by their label (or "Unlabelled account"). |
| `switchyard.backupRetention` | `5` | How many Switchyard database backups to keep (1 to 20). Set this in User Settings or the panel. Cleanup runs after successful token swaps and sign-outs and during normal IDE startup. It preserves the latest rollback copy and skips unrelated folders. |
| `switchyard.executablePath` | `""` | Custom path to the Antigravity executable binary (detected automatically if blank). |

On Windows, Switchyard checks the current user's distro registrations, the WSL service and required Windows features, and the distro's backing files before running `wsl.exe`. Automatic quota discovery uses running distributions and prefers a responding native daemon in a local window. An account switch that targets WSL can still open the distro to sync credentials and clear its daemon cache.

These checks can detect a missing runtime or distro disk. A damaged disk, virtualization failure, or runtime change after a check can still make the next WSL command fail. Switchyard retries availability checks after a short cache interval. Set `switchyard.enableWsl` to `false` for a machine where WSL should never be invoked by Switchyard.

## Commands

The following commands are available from the Command Palette (`Ctrl+Shift+P` / `Cmd+Shift+P`):

- `Switchyard: Switch Account…` (`Ctrl+Alt+A` / `Cmd+Alt+A`): show the account picker.
- `Switchyard: Switch to Next Account` (`Ctrl+Alt+S` / `Cmd+Alt+S`): switch to the top-ranked saved account. The ranking considers low quotas on the current account, quota levels, and pins.
- `Switchyard: Cycle Status Bar Mode`: step through the four status bar styles.
- `Switchyard: Add Account`: save the active account.
- `Switchyard: Add New Account`: start the add-account flow (opens a side window by default).
- `Switchyard: Import Account from Database / Backup`: save an account from a `state.vscdb` file or a backup.
- `Switchyard: Refresh`: refresh the active account and its quota.
- `Switchyard: Restore Last Backup`: restore the session database from a backup.
- `Switchyard: Open Backups Folder`: open the backups folder in your file manager.
- `Switchyard: Settings`: open Switchyard settings.

## Security & Privacy

- **How quota freshness works**: Antigravity only reports quota for the account that is signed in, so other accounts show the numbers from the last time they were active. The cards and the status bar tooltip say how fresh the numbers are: **Live** for a reading of the signed-in account from the last 2 minutes, **Updated 7m ago** otherwise (with "from IDE database" or "refresh failing" when that is the reason), **Checked 3h ago** for other accounts (amber after 24 hours), and **No reading yet** when there is none. Switchyard captures the signed-in account's quota one last time right before you switch away from it. If a saved account's reset time has passed since then, its bucket is shown as an estimated `~100%` (with a note), because it has refilled. Estimates never change stored data and cannot know about usage from other devices; switch to the account for exact numbers.
- **Usage trend**: under each Weekly row, a small line shows how that quota has moved over the last 7 days, with a caption such as "Used 12% in 24h". Switchyard keeps a tiny, capped history of weekly readings (at most about 200 per account, never older than a week) in its own local storage; readings are only added when something changed, and an account's history is deleted when you remove the account. The figure only covers the time Switchyard actually has data for, and the caption says so (for example "Used 5% in 5h").
- **Quota errors**: if Switchyard cannot read the signed-in account's quota, the card says so in plain words (for example that the language server is not running yet) with a **Retry** button, instead of showing empty dashes. A single failure right after the IDE starts is not shown, because that is normal. Accounts that have never been signed in show "No quota yet. Switch to this account to load it."
- **Tiers**: Free and Google AI Plus show weekly Gemini quota. Standard Google AI Pro trials show Gemini quota, including a 5-hour window when Antigravity reports one. Paid Pro, eligible premium device trials with paid-tier access, Ultra, and Enterprise keep the Claude + GPT quota display. [Google Antigravity plans](https://antigravity.google/docs/plans/)
- **Quota reset notifications**: when a quota that was used up on a saved account (10% or less left) has reset, Switchyard tells you once, with a button to switch to that account. It only uses the quota already stored per account, so it makes no network calls. Turn it off with `switchyard.notifyOnQuotaReset`.
- **Quota on other accounts** (off by default): turn on `switchyard.suggestBestAccount` to see a note above the active card when one of its quotas is at 10% or less. It names the first account in the switch ranking if it has more than 25% left in one of those same quotas, with **Switch to …** and **Dismiss** (remembered until the situation changes). It always names the same account as **Switch to Next Account** and the first **Switch to** link in the status bar tooltip; pinned accounts win ties. Accounts whose reset has passed are shown as estimated (`~`).
- **Offline-First**: Switchyard makes zero external network or telemetry calls. Quota data is queried directly from Antigravity's local language server on loopback (`127.0.0.1`).
- **OS Keychain Encryption**: Sensitive tokens are stored in VS Code's `SecretStorage` API (backed by Windows Credential Manager, macOS Keychain, or Linux Secret Service).
- **Redacted Logging**: OAuth tokens, the local `agy` hub's CSRF token, UUIDs and long encoded values are removed before anything is written to the **Switchyard** Output channel or the switch helper's log file. Email addresses are shortened (`j***@example.com`).

## Support Switchyard

Switchyard is free and open source, and supporting it is entirely voluntary. Indian users can contribute through UPI: click **❤️ Support** at the bottom of the Accounts panel (or **Support Switchyard ❤️** at the bottom of Settings), scan the QR code with any UPI app and enter whatever amount you like.

The QR code is generated locally, so this adds no network requests. Payment goes straight from your UPI app to the maintainer. Switchyard does not see, verify or store payments, and supporting the project does not unlock any additional features.

## Switching and Google's terms

- Switching is always something you do: Switchyard never switches accounts on its own, and it does not rotate accounts to get around usage limits.
- Google has discussed manually switching between separately paid accounts ([174378](https://discuss.ai.google.dev/t/is-switching-google-antigravity-accounts-a-tos-violation/174378)). It has also said that rotating across accounts to bypass usage limits, or automating that rotation, is not allowed on consumer plans and can get accounts disabled ([201389](https://discuss.ai.google.dev/t/all-antigravity-accounts-disabled/201389/2), [191689](https://discuss.ai.google.dev/t/paying-google-ai-pro-subscriber-allow-subscription-use-with-third-party-agents-like-openclaw/191689/8)). Running agents on several consumer accounts at the same time on one machine is not supported ([200536](https://discuss.ai.google.dev/t/tos-clarification-parallel-antigravity-acp-sessions-across-multiple-paid-ai-pro-accounts-in-t3-code/200536/2)).
- Google’s December clarification specifically describes signing out and signing back in through the official client. The reply does not address Switchyard’s token-swap method. Read the [December clarification](https://discuss.ai.google.dev/t/official-clarification-does-manually-switching-between-2-paid-google-ai-pro-plans-count-as-pooling-under-the-new-tos/208456/2) and the [current Antigravity terms](https://antigravity.google/terms/) for your plan.

## Disclaimer

This extension is an independent open-source project and is not affiliated with, endorsed by, or sponsored by Google. Users are responsible for complying with the applicable Google and Antigravity terms of service for their accounts.

## License

Licensed under the [Apache License, Version 2.0](LICENSE).  
Copyright © 2026 saurabhduhariya. All rights reserved.
