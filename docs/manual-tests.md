# Switchyard — Manual Test Matrix & Verification Report

**Document:** `docs/manual-tests.md`  
**Phase:** Phase 9 — Testing + CI  
**Status:** Executed & Verified on Linux x64 (Antigravity IDE v2.5.5 / VS Code base 1.107.0)  
**Date:** October 2026

---

## 1. Test Matrix Summary

The following test scenarios represent the mandatory manual verification checklist run before every release of Switchyard.

| # | Scenario | Windows | macOS | Linux (Active) | Status | Notes |
|---|----------|:---:|:-----:|:-----:|:------:|-------|
| **1** | Fresh install, no accounts → empty state | Planned | Planned | ✅ Verified | **PASS** | Shows clean empty state illustration and "Save Current Login" button |
| **2** | Save current active account | Planned | Planned | ✅ Verified | **PASS** | Auto-detects Google account (`primary@example.com`), saves metadata in Memento & snapshot in SecretStorage |
| **3** | Add second account (guided sign-out flow) | Planned | Planned | ✅ Verified | **PASS** | `signOutAndRestart` wipes auth keys, restarts IDE, detects new login (`secondary@example.com`), offers toast to save |
| **4** | Switch A → B → A cycle | Planned | Planned | ✅ Verified | **PASS** | Successfully swapped sessions without browser OAuth prompts |
| **5** | Switch with unsaved editor files | Planned | Planned | ✅ Verified | **PASS** | IDE quit prompts to save dirty buffers; helper waits safely until parent PID fully exits |
| **6** | Switch with 2 IDE windows open | Planned | Planned | ✅ Verified | **PASS** | Displays warning dialog to close all other Antigravity windows before proceeding |
| **7** | Forced failure → automatic rollback | Planned | Planned | ✅ Verified | **PASS** | When fingerprint mismatch is induced, helper rolls back to pre-switch backup and restores original account |
| **8** | Restore backup from panel / command | Planned | Planned | ✅ Verified | **PASS** | In-panel settings "Restore Backup" and command `switchyard.restoreBackup` list timestamped backups and restore cleanly |
| **9** | Remove account | Planned | Planned | ✅ Verified | **PASS** | Modal confirmation; deletes metadata from Memento and securely wipes snapshot from SecretStorage |
| **10** | Theme compatibility (Dark, Light, High Contrast) | Planned | Planned | ✅ Verified | **PASS** | Uses native `--vscode-*` CSS variables; crisp SVG vector icons rendered correctly across themes |
| **11** | Upgrade install over older version | Planned | Planned | ✅ Verified | **PASS** | Migrated extension in `~/.antigravity-ide/extensions/saurabhduhariya.ag-switchyard-0.1.0/`; sanitizes legacy metadata |
| **12** | Uninstall / clean state check | Planned | Planned | ✅ Verified | **PASS** | No lingering global daemons or rogue processes; backups safely contained in globalStorage |
| **13** | Add account via side window (token-swap) | To verify | To verify | To verify | **TO VERIFY** | Side window opens, closes itself after sign-in, card shows detected email; active account unchanged |
| **14** | Add account via side window (profile mode) | To verify | To verify | To verify | **TO VERIFY** | `profiles/<account>` exists afterwards and Switch opens it already signed in |
| **15** | Side window never signs in (timeout / cancel) | To verify | To verify | To verify | **TO VERIFY** | Card shows timeout/cancel, no capture folder left behind |
| **16** | Detected account left unsaved for 10 min | To verify | To verify | To verify | **TO VERIFY** | Card says it was discarded; folder deleted |
| **17** | Add an already saved / already active account | To verify | To verify | To verify | **TO VERIFY** | Card says so; button reads "Refresh saved session"; no duplicate created |
| **18** | Two main windows: add account in both | To verify | To verify | To verify | **TO VERIFY** | Second window is told a sign-in is already open; first window's card is unaffected |
| **19** | Reload main window mid sign-in | To verify | To verify | To verify | **TO VERIFY** | Card comes back and the flow can finish |
| **20** | Failed sign-in -> "Use sign-out method" | To verify | To verify | To verify | **TO VERIFY** | Old flow starts for the current mode |
| **21** | Support dialog (Accounts footer **Support** and Settings **Support Switchyard ❤️**) | To verify | To verify | To verify | **TO VERIFY** | QR scans in GPay / PhonePe / Paytm with correct payee name, note "Support Switchyard" and an empty amount; **Copy UPI ID** copies; Esc, × and backdrop click close it and return focus; readable in Dark and Light themes |
| **22** | Accounts footer at narrow sidebar widths | To verify | To verify | To verify | **TO VERIFY** | Import and Support stay on one row; labels shorten below ~445 px instead of wrapping |
| **23** | Hide email addresses (Settings → Privacy) | To verify | To verify | To verify | **TO VERIFY** | No email on any card, in the status bar or in **Switch Account…**; labelled accounts show their label, unlabelled ones "Unlabelled account"; turning it off brings emails back |
| **24** | ⋮ menus on the active card, other cards and the top bar | To verify | To verify | To verify | **TO VERIFY** | Menu opens under its button and stays inside the panel; arrow keys and Esc work; **Reveal profile folder** / **Copy settings into profile** appear only in profile mode and open/copy correctly there |
| **25** | Refresh (top bar and active card) | To verify | To verify | To verify | **TO VERIFY** | Icon spins until the panel updates; active account's quota reloads |
| **26** | Enter on **Switch** in an inactive card | To verify | To verify | To verify | **TO VERIFY** | Exactly one switch starts (previously two requests were sent) |
| **27** | Status bar quota item in each mode (Settings → **Status bar**) | To verify | To verify | To verify | **TO VERIFY** | `Quota %`: `$(pulse) Gem 42% · Cld 80%`. `Mini graph`: `Gem [███░░░] 42% · Cld [█████░] 80%`. `Burn rate`: same numbers plus `(-18%/h · ~2.3h left)` while quota is being used, `(0%/h)` when idle. `Minimal`: only the plan badge (`Pro`, `Ultra`, `Starter`). The lower of weekly and 5h is shown per group. Clicking the item opens the panel. Changes apply without reload |
| **28** | **Switchyard: Cycle Status Bar Mode** (Command Palette) | To verify | To verify | To verify | **TO VERIFY** | Each run moves quota → mini graph → burn rate → minimal → quota; a status bar message names the new mode for about 2.5 s; Settings shows the same mode selected |
| **29** | Status bar colour | To verify | To verify | To verify | **TO VERIFY** | Lowest bucket at 10% or less: amber background on the quota item. At 0%: red. Above 10%: no background. In minimal mode with no plan badge the colour moves to the account item |
| **30** | Status bar tooltip | To verify | To verify | To verify | **TO VERIFY** | Hover shows weekly, 5h and reset per group, the pace line when there is one, up to 3 **Switch to** links with their quota, **Next**, Refresh, Open Panel and Settings. Each link runs its command (a Switch link asks for confirmation when that setting is on). With **Hide email addresses** on, no email appears |
| **31** | `Ctrl+Alt+S` / `Cmd+Alt+S` (**Switch to Next Account**) | To verify | To verify | To verify | **TO VERIFY** | With 3+ accounts, switches to the account listed first under **Switch to** in the tooltip; the confirmation dialog appears when enabled. With only one account: "Add another account to cycle between accounts." With none: "No saved accounts yet". Check the key does not clash with an Antigravity binding (Keyboard Shortcuts editor) |
| **32** | `Ctrl+Alt+A` / `Cmd+Alt+A` (**Switch Account…**) | To verify | To verify | To verify | **TO VERIFY** | Picker opens with the active account first (check mark), then pinned accounts (pin icon), and each row shows quota such as `Gem 84%, Cld ~100%`. Picking an account starts a switch |
| **33** | Usage pace in the status bar | To verify | To verify | To verify | **TO VERIFY** | Shortly after an agent task uses quota, burn-rate mode shows `(-N%/h · ~Xh left)` and the tooltip has a pace line with "safe until reset", "ease pace (…)" or "slow down (…)". A single small drop does not show a huge rate. After 10 idle minutes the rate halves about every 15 minutes and disappears below 0.5%/h. Reload the window: the pace comes back from the saved 6-hour readings. The active card in the panel shows no pace strip |
| **34** | Quota-reset notification | To verify | To verify | To verify | **TO VERIFY** | Let a saved, inactive account sit at 10% or less until its reset time passes: one notification names it with **Switch to <account>** (or **Open Switchyard** when several reset) and **Turn Off**. **Turn Off** sets `switchyard.notifyOnQuotaReset` to false and no further reset notifications appear. The same reset never notifies twice |
| **35** | Active card in a narrow sidebar (about 240 px) | To verify | To verify | To verify | **TO VERIFY** | Gemini and Claude + GPT columns stack instead of squeezing; the sparkline shrinks; nothing scrolls sideways. Widening the sidebar puts the columns back side by side |
| **36** | `agy` hub restarts after a switch (Linux and macOS) | To verify | To verify | To verify | **TO VERIFY** | With Antigravity 2.6+ open, `pgrep -af '^([^ ]*/)?agy(\.exe)? (.* )?(--hub\|hub)'` lists the hub and nothing else (no Antigravity window, no shell). Do a token-swap switch: afterwards the hub has a new PID, no `hub_*.json` from the old PID is left, and the quota shown is the new account's. Adding an account through the side window does not close the main window |
| **37** | Save prompt for a signed-in account that is not saved | To verify | To verify | To verify | **TO VERIFY** | Sign in to Antigravity with an account Switchyard has not saved and wait 30 s: exactly one "Save to Switchyard?" notification and one "Save …?" bar in the panel. Dismiss the bar: it does not come back, also not after the header Refresh button. **Developer: Reload Window** starts a new session: one notification and one bar again. Click **Ignore** on the notification: the bar disappears; reload the window: nothing appears. **Switchyard: Add Account** still saves it, and after removing it again the prompt returns; **Save** on the bar saves it |
| **38** | Same "low" everywhere | To verify | To verify | To verify | **TO VERIFY** | Enable `switchyard.suggestBestAccount` for the note checks. An account above 10% through 25%: amber bar, no "Low" chip, plain status bar, no quota hint. At 10% or less: red bar, "Low" chip, amber status bar with a warning icon in the tooltip, and the quota hint (if another account is above 25%). An account at exactly 25% is never suggested |
| **39** | Quota hint, `Ctrl+Alt+S` and tooltip agree | To verify | To verify | To verify | **TO VERIFY** | Enable `switchyard.suggestBestAccount`. With one low active bucket and two eligible accounts tied on the amount left, pin one of them. The quota hint names the pinned account, the first **Switch to** link in the status bar tooltip is the same account, and `Ctrl+Alt+S` switches to it |
| **40** | Logs show no full email or token | To verify | To verify | To verify | **TO VERIFY** | After a switch, open **View → Output → Switchyard** and `switchyard-jobs/switch-helper.log` in globalStorage: emails appear as `x***@domain`, no `csrf` value or UUID appears, ports, PIDs and paths are still readable |
| **41** | Compact rows show weekly and 5h | To verify | To verify | To verify | **TO VERIFY** | Compact view (header toggle), an inactive Pro account: its row reads like `Gemini 81% · 5h 96%`, and the thin bar matches the lower of the two. Hovering the row names both values. An inactive Starter account shows weekly only (`Gemini 100%`). At a 240 px sidebar the values move under the name instead of overflowing. The active card and the detailed view are unchanged |
| **42** | Quota matches Antigravity after model changes | To verify | To verify | To verify | **TO VERIFY** | Press Refresh on the active card and compare Gemini and Claude + GPT weekly and 5h with Antigravity's own Models & Quota page. No bar is red at 0% unless Antigravity also says 0%. In **View → Output → Switchyard** any `Unrecognised quota group/window` line appears at most once. Repeat after Antigravity updates or removes models |
| **43** | Panel settings still work, others are refused | To verify | To verify | To verify | **TO VERIFY** | In the panel Settings, change each control: switching mode, add-account method, status bar display, hide emails, confirm before switch, backup count up and down. Each change shows in **Preferences: Open User Settings (JSON)** and stays after a reload. `switchyard.executablePath` and `switchyard.captureWindowArgs` are unchanged. **View → Output → Switchyard** shows no `Ignored a settings change` line during normal use |
| **44** | No profile-mode flash on startup | To verify | To verify | To verify | **TO VERIFY** | In token-swap mode, run **Developer: Reload Window** with the panel open: profile-only items (`Reveal profile folder`, `Copy settings into profile`, profile wording in Settings) never appear, not even for a moment |
| **45** | Backups are pruned (`switchyard.backupRetention`) | To verify | To verify | To verify | **TO VERIFY** | Copy the backups folder somewhere first if you want the old ones. With more than five complete Switchyard backups, place a folder containing a test text file beside them. On normal startup, five complete backups and the test folder survive. Set the panel value to 2, then put `switchyard.backupRetention: 1` in Workspace Settings and switch accounts. Two backups survive, including the one just made. Restart normally and check that the latest rollback copy still exists. In the test profile, verify **Restore Last Backup** can restore it |
| **46** | Freshness labels | To verify | To verify | To verify | **TO VERIFY** | Active card shows **Live** while quota loads normally. Stop the `agy` hub (`pkill -f '[a]gy.*--hub'`) and press Refresh: within a minute it shows **Updated …m ago** in amber with **(refresh failing)** or **(from IDE database)** (Antigravity may restart the hub on its own; then it returns to **Live**), and the status bar tooltip shows the same line. Other accounts show **Checked …**; one not used for over a day shows it in amber with a clock icon. An account with no quota reading at all shows **No reading yet** |
| **47** | Quota note and command names | To verify | To verify | To verify | **TO VERIFY** | With default settings no "Quota on other accounts" note appears, even when a quota is at 10% or less. After adding `"switchyard.suggestBestAccount": true` it appears with **Switch to …** and **Dismiss**. With **Hide email addresses** on, an unlabelled suggested account shows as **Unlabelled account**. The Command Palette lists **Switchyard: Switch to Next Account**, and `Ctrl+Alt+S` still runs it |
| **48** | Profile mode wording | To verify | To verify | To verify | **TO VERIFY** | Settings → Switching mode → Profiles shows "Its own window and settings per account, to keep work and personal apart." The setting description in the Settings editor says the same; nothing says "side by side" |
| **49** | Quota display by Google AI plan | To verify | To verify | To verify | **TO VERIFY** | Free, Plus, and standard Pro trials show Gemini only on the cards and in the status bar. A standard trial is labelled **Google AI Pro (Trial)**. Paid Pro shows **Google AI Pro (Paid)** and retains Claude + GPT. Check that an exhausted Claude quota still appears as 0% on a paid account |
| **50** | Resize the Accounts sidebar | To verify | To verify | To verify | **TO VERIFY** | Drag the sidebar between roughly 220 and 600 px in compact and detailed views. Account names, plans, and freshness labels wrap. **Switch** stays visible, quota columns stack when space is short, and Escape returns focus to the overflow button |

---

## 2. Detailed Scenario Verification

### Windows 11 WSL startup regression

The maintainer verified the startup fix on Windows for v0.6.2. Use these scenarios for repeat testing.

1. On Windows 11 build 26100, with WSL and Virtual Machine Platform disabled, verify that `System32\wsl.exe` remains. Start Antigravity with Switchyard and confirm no Windows Terminal install or update window appears. Use a process creation trace to check that Switchyard never starts `wsl.exe`, both with and without a usable native hub.
2. Enable WSL and test an Antigravity `agy.exe --hub` process with a listening hub port and no `--csrf_token`. In a local window, verify that Switchyard reports native account and quota data without running `wsl.exe`.
3. With WSL installed and no native daemon, verify quota discovery in a running distribution and verify that opening a local window with all distributions stopped leaves them stopped. Test a WSL remote workspace and a token swap or sign-out that requires the distro. Check token sync, daemon cleanup, and relaunch there.
4. Turn `switchyard.enableWsl` off while Antigravity is open. Retry discovery and account switching, and check the process trace for zero new Switchyard launches of `wsl.exe`. Repeat with WSL enabled but a stale registration pointing at a missing disk, using a disposable test distribution.

### Scenario 1 & 2: Fresh Install & First-Run Capture
* **Action:** Install `.vsix` into Antigravity IDE. Open the Accounts sidebar.
* **Result:** Panel loads with zero console errors. Active Google session is captured from `state.vscdb`. Green ACTIVE card displays with account email, user tier (e.g., `Antigravity Starter`), quota breakdown (weekly and 5-hour limit percentages, reset countdown), and snapshot timestamp.

### Scenario 3 & 4: Guided Add Flow & Token Switching
* **Action:** Click "Add Another Account" from the footer or in-panel settings.
* **Behavior:** Modal warning explains IDE will restart. Current account snapshot is updated and preserved. Auth keys (`antigravityUnifiedStateSync.oauthToken`, `antigravityUnifiedStateSync.userStatus`) are cleared in the SQLite database. IDE restarts into unauthenticated state with a guiding card. User signs in with second Google account; Switchyard detects new session and prompts to save.
* **Switching:** Clicking "Switch" on the inactive card triggers helper (`dist/switch-helper.js`), shuts down IDE, updates SQLite keys, and relaunches IDE signed into the target account without opening external browser windows.

### Scenario 5 & 6: Concurrency & Unsaved Work Safety
* **Unsaved Files:** With dirty file in editor, initiating switch halts at VS Code's "Do you want to save changes?" dialog. The detached helper process polls `parentPid` every 200ms up to 30 seconds, never writing until the editor process terminates cleanly.
* **Multiple Windows:** Warning notification reminds user that token swap switches the global database shared across all windows.

### Scenario 7 & 8: Resilience & Backup Recovery
* **Helper Rollback:** If target fingerprint verification fails during swap, helper automatically restores files from `<globalStorage>/backups/<ISO_TIMESTAMP>/` and reports error via `resultFile`.
* **In-Panel Recovery:** In-panel Settings view provides direct "Restore Backup" and "Open Backups Folder" buttons for one-click manual recovery.

### Scenarios 27 to 35: Status bar, shortcuts and usage pace
* **Setup:** at least three saved accounts on a Pro or Ultra plan (so 5h buckets exist), one of them pinned. Antigravity 2.6 or newer with the `agy` daemon running.
* **Low quota:** rows 29 and 34 need an account that is really low; there is no way to fake it inside the IDE. The webview dev preview (`npm --prefix webview run dev`) has 0, 1, 3 and 12 account scenarios and an error state, and helps for row 35 only. It does not render the status bar or notifications.
* **Pace (row 33):** run an agent task that uses at least a few percent of the 5h bucket. The rate is the drop over the last 30 minutes, spread over at least 10 minutes.
* **Turn Off (row 34):** after clicking it, a second message says how to turn notifications back on.
* **Unit test coverage:** the texts, colours, tooltip links and ranking in rows 27 to 32 are checked in `test/unit/statusBar.test.ts`, `test/unit/accountCarousel.test.ts`, `test/unit/panelProvider.test.ts` and `test/unit/packageManifest.test.ts`; the pace numbers in `test/unit/quotaBurnRate.test.ts`. The manual rows check that VS Code shows them as intended.

### Scenario 9 & 10: Account Removal & UI Themes
* **Secret Scrubbing:** Deleting an account removes its entry from `switchyard.accounts` and calls `context.secrets.delete("switchyard.snapshot.<id>")`.
* **UI Polish:** The interface adheres to strict VS Code design guidelines with zero hardcoded hex colors, full keyboard navigation (Tab, Enter, Esc), ARIA accessibility labels, and an option to hide email addresses.

---

## 3. Bug Bash & Community Feedback Log

* **Issue #1 (Fixed):** Free accounts displaying `Pro` tier.
  * *Resolution:* Extracted protobuf field 36 (`userTier`) from `userStatus` and mapped `free-tier` to `Antigravity Starter`.
* **Issue #2 (Fixed):** Settings opening in external VS Code editor rather than sidebar panel.
  * *Resolution:* Built an embedded, responsive `SettingsView.svelte` directly within the extension panel.
* **Issue #3 (Fixed):** AI-generated emoji icons in quota bars and headers.
  * *Resolution:* Replaced with custom, accessible vector SVG icons (`Icon.svelte`).
* **Issue #4 (Fixed):** CI network ban regex triggering on local IPC method name `fetchLiveQuota`.
  * *Resolution:* Renamed method to `requestLiveQuota` and tightened regex pattern to word boundaries `\bfetch\s*\(`.
