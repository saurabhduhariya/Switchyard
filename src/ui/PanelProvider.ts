import * as crypto from 'node:crypto';
import * as vscode from 'vscode';
import { AccountStore } from '../accounts/AccountStore';
import { AuthDetector } from '../accounts/AuthDetector';
import { createAccountId, Snapshot } from '../accounts/types';
import { CaptureManager } from '../capture/CaptureManager';
import { CAPTURE_DETECTED_TTL_MS } from '../constants';
import { normalizeBackupRetention } from '../db/backup';
import { selectNextCarouselAccount } from '../shared/accountCarousel';
import { suggestBestAccount } from '../shared/quotaSuggest';

export const DISMISSED_SUGGESTIONS_KEY = 'switchyard.dismissedSuggestions';
const DISMISSED_SUGGESTION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** Emails (lower case) of signed-in accounts the user chose "Ignore" for, newest last. */
export const IGNORED_DETECTED_KEY = 'switchyard.ignoredDetectedAccounts';
const IGNORED_DETECTED_MAX = 20;

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Longest we wait for a last quota read before switching accounts. */
const QUOTA_BEFORE_SWITCH_TIMEOUT_MS = 2500;
import type {
  AccountMeta,
  AccountQuotaSummary,
  AddAccountGuideState,
  QuotaErrorState,
  StatusBarMode,
  SwitchSuggestion,
  ToHost,
  ToWebview,
} from '../shared/messages';
import { Logger } from '../util/logger';
import { Mutex } from '../util/mutex';
import { StatusBar } from './StatusBar';
import { checkWebviewSetting, describeKeyForLog } from './webviewSettings';
import { SwitchEngine } from '../switch/SwitchEngine';
import { describeQuotaError, QuotaCollector } from '../quota/QuotaCollector';
import type { WslContext } from '../platform/wsl';
import { BurnRateAnalyzer } from '../quota/BurnRateAnalyzer';
import { QuotaHistoryStore } from '../quota/QuotaHistoryStore';

export class PanelProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = 'agSwitchyard.panel';
  private view?: vscode.WebviewView;

  private pendingSnapshot?: Snapshot;
  /** Normalised email of the signed-in account that is not saved yet. */
  private pendingEmailKey?: string;
  /** Unsaved accounts that already got the native "Save to Switchyard?" notification this session. */
  private readonly savePromptedKeys = new Set<string>();
  /** Unsaved accounts whose panel toast the user dismissed this session. */
  private readonly toastDismissedKeys = new Set<string>();
  /** Account the panel toast is currently showing for (reset when the panel reloads). */
  private toastShownKey?: string;
  private lastDetectedHash?: string;
  private lastSnapshotUpdateMap = new Map<string, number>();
  private _detecting = false;
  private _reDetectRequested = false;
  private _currentDetectionPromise?: Promise<void>;
  private dismissedSignOutBanner = false;
  private readonly quotaCollector: QuotaCollector;
  private readonly history: QuotaHistoryStore;
  private readonly burnAnalyzer: BurnRateAnalyzer;
  /** Set once reading the signed-in account's quota keeps failing (or the user asked for a retry). */
  private quotaError?: QuotaErrorState;
  private quotaFailures = 0;
  private readonly quotaReadMutex = new Mutex();
  private quotaAccountId?: string;
  private quotaTimer?: NodeJS.Timeout;
  private captureManager?: CaptureManager;

  constructor(
    private readonly ctx: vscode.ExtensionContext,
    private readonly store: AccountStore,
    private readonly detector: AuthDetector | undefined,
    private readonly logger: Logger,
    private readonly statusBar: StatusBar,
    private switchEngine?: SwitchEngine,
    wslContext?: WslContext
  ) {
    this.quotaCollector = new QuotaCollector(this.logger, wslContext);
    this.history = new QuotaHistoryStore(this.ctx.globalState);
    this.burnAnalyzer = new BurnRateAnalyzer(this.ctx.globalState);
  }

  public setSwitchEngine(switchEngine: SwitchEngine): void {
    this.switchEngine = switchEngine;
  }

  public setCaptureManager(captureManager: CaptureManager): void {
    this.captureManager = captureManager;
  }

  public resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    view.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.ctx.extensionUri, 'dist', 'webview')],
    };
    view.webview.html = this.html(view.webview);

    if (!this.quotaTimer) {
      this.quotaTimer = setInterval(() => {
        if (this.view?.visible) {
          void this.refreshActiveQuota();
        }
      }, 60_000);
    }

    view.webview.onDidReceiveMessage(async (msg: ToHost) => {
      this.logger.info(`Received webview message: ${msg.type}`);
      try {
        switch (msg.type) {
          case 'ready':
            // A reloaded panel has lost its toast; let the next detection post it again.
            this.toastShownKey = undefined;
            await this.push();
            await this.detectAndRefresh();
            break;

          case 'saveDetected':
            await this.handleSaveDetected();
            break;

          case 'add':
            await vscode.commands.executeCommand('switchyard.addAccount');
            break;

          case 'addNewAccount':
            await this.handleAddNewAccount();
            break;

          case 'cancelAddAccount':
            await this.handleCancelAddAccount();
            break;

          case 'signIn':
            await this.handleSignIn();
            break;

          case 'reauth':
            await this.handleReauth(msg.id);
            break;

          case 'togglePin':
            await this.handleTogglePin(msg.id);
            break;

          case 'openBackupsFolder':
            await vscode.commands.executeCommand('switchyard.openBackupsFolder');
            break;

          case 'restoreBackup':
            await vscode.commands.executeCommand('switchyard.restoreBackup');
            break;

          case 'rename':
            await this.handleRename(msg.id, msg.label);
            break;

          case 'remove':
            await this.handleRemove(msg.id);
            break;

          case 'switch':
            await this.handleSwitch(msg.id);
            break;

          case 'dismissToast':
            // Only clear pendingSnapshot on explicit dismiss (NOT on save)
            this.pendingSnapshot = undefined;
            if (this.pendingEmailKey) {
              this.toastDismissedKeys.add(this.pendingEmailKey);
            }
            this.toastShownKey = undefined;
            break;

          case 'openSettings':
            await this.view?.webview.postMessage({ type: 'openSettings' });
            break;

          case 'openSettingsEditor':
            await vscode.commands.executeCommand('workbench.action.openSettings', 'switchyard');
            break;

          case 'updateSetting': {
            // Only the settings the panel has controls for, with valid values (see webviewSettings.ts).
            const checked = checkWebviewSetting(msg.key, msg.value);
            if (!checked.ok) {
              this.logger.warn(
                `Ignored a settings change from the panel for "${describeKeyForLog(msg.key)}": ${checked.reason}`
              );
              await this.push(); // re-send the real values so the panel shows them again
              break;
            }
            const config = vscode.workspace.getConfiguration('switchyard');
            await config.update(checked.key, checked.value, vscode.ConfigurationTarget.Global);
            await this.push();
            break;
          }

          case 'revealProfile':
            await this.handleRevealProfile(msg.id);
            break;

          case 'copySettings':
            await this.handleCopySettings(msg.id);
            break;

          case 'import':
            await vscode.commands.executeCommand('switchyard.importAccount');
            break;

          case 'refreshQuota':
            await this.handleRefreshQuota(msg.accountId);
            break;

          case 'saveCaptured':
            await this.handleSaveCaptured(msg.label);
            break;

          case 'cancelCapture':
            await this.handleCancelCapture();
            break;

          case 'reopenCaptureWindow':
            await this.handleReopenCaptureWindow();
            break;

          case 'finishCapture':
            await this.handleFinishCapture();
            break;

          case 'useLegacyAdd':
            await this.handleUseLegacyAdd();
            break;

          case 'dismissSuggestion':
            await this.handleDismissSuggestion(msg.key);
            break;

          case 'dismissCapture':
            await this.captureManager?.dismiss();
            await this.push();
            break;
        }
      } catch (err) {
        this.logger.error('Failed to handle webview message', err);
        const errorMsg = err instanceof Error ? err.message : String(err);
        await this.view?.webview.postMessage({ type: 'error', message: errorMsg });
      }
    });

    void this.push();
  }

  private getPinnedIds(): string[] {
    return this.ctx.globalState?.get<string[]>('switchyard.pinned', []) ?? [];
  }

  /**
   * Pushes the current state of accounts, active ID, and masking preference to the webview.
   */
  public async push(overrides?: { unsupported?: { reason: string; version?: string } }): Promise<void> {
    const rawAccounts = await this.store.list();
    const activeId = await this.store.activeId();
    const config = vscode.workspace.getConfiguration('switchyard');
    const maskEmails = config.get<boolean>('maskEmails', false);
    const statusBarMode = config.get<StatusBarMode>('statusBarMode', 'quota');
    const mode = config.get<'profile' | 'tokenSwap'>('mode', 'tokenSwap');
    const addAccountMethod = config.get<'sideWindow' | 'signOutRestart'>('addAccountMethod', 'sideWindow');
    const confirmBeforeSwitch = config.get<boolean>('confirmBeforeSwitch', true);
    const backupRetention = normalizeBackupRetention(config.get('backupRetention'));

    const pinnedIds = this.getPinnedIds();
    const accounts = rawAccounts.map((acc) => ({
      ...acc,
      pinned: pinnedIds.includes(acc.id),
    }));

    const captureSession = this.captureManager?.getCurrentSession();

    const accountIds = rawAccounts.map((a) => a.id);
    await this.history.prune(accountIds);
    await this.burnAnalyzer.prune(accountIds);
    const trends = this.history.trends(accountIds);
    const { burnRates, pacing } = this.burnAnalyzer.analyze(accounts, activeId, trends);

    const quotaError =
      this.quotaError && this.quotaError.accountId === activeId ? this.quotaError : undefined;
    const quotaRefreshFailing = this.quotaAccountId === activeId && this.quotaFailures > 0;

    // Pass the accounts with pins, so the hint ranks them exactly like Ctrl+Alt+S and the tooltip.
    // Off by default (package.json): it is a note about other accounts, shown only when asked for.
    const suggestion = config.get<boolean>('suggestBestAccount', false)
      ? this.computeSuggestion(accounts, activeId)
      : undefined;

    let addAccountGuide: AddAccountGuideState | undefined;
    const addingState = this.ctx.globalState?.get<{
      previousId?: string;
      previousEmail?: string;
      expectedEmail?: string;
    } | undefined>('switchyard.addingAccount');

    if (addingState) {
      if (!activeId) {
        addAccountGuide = {
          active: true,
          previousEmail: addingState.previousEmail,
          previousId: addingState.previousId,
          expectedEmail: addingState.expectedEmail,
        };
      } else {
        await this.ctx.globalState?.update('switchyard.addingAccount', undefined);
      }
    } else if (!activeId && rawAccounts.length > 0 && !this.dismissedSignOutBanner) {
      addAccountGuide = {
        active: true,
      };
    }


    const msg: ToWebview = {
      type: 'state',
      accounts,
      activeId,
      maskEmails,
      statusBarMode,
      mode,
      addAccountMethod,
      confirmBeforeSwitch,
      backupRetention,
      addAccountGuide,
      suggestion,
      trends: Object.keys(trends).length > 0 ? trends : undefined,
      quotaError,
      quotaRefreshFailing,
      captureSession: captureSession ? {
        state: captureSession.state,
        detectedEmail: captureSession.detectedEmail,
        diagnostic: captureSession.diagnostic,
        error: captureSession.error,
        savedAccountId: captureSession.savedAccountId,
        savedEmail: captureSession.savedEmail,
        updated: captureSession.updated,
        promoted: captureSession.promoted,
        detectedKind: captureSession.detectedKind,
        expiresAt:
          captureSession.state === 'detected' && captureSession.detectedAt
            ? captureSession.detectedAt + CAPTURE_DETECTED_TTL_MS
            : undefined,
      } : undefined,
      ...overrides,
    };

    await this.view?.webview.postMessage(msg);
    this.statusBar.update(accounts, activeId, maskEmails, {
      mode: statusBarMode,
      trends,
      burnRates,
      pacing,
      quotaError,
      quotaRefreshFailing,
    });
    void vscode.commands.executeCommand('setContext', 'switchyard.hasAccounts', accounts.length > 0);
  }

  public async showSettings(): Promise<void> {
    await this.view?.webview.postMessage({ type: 'openSettings' });
  }


  /**
   * Detects the active session in state.vscdb and refreshes state.
   * If a saved account is detected, keeps its session fresh (rate limited to 60s).
   * If an unsaved account is detected, triggers the new login toast.
   * ALWAYS pushes updated state to the webview at the end.
   */
  public async detectAndRefresh(force = false): Promise<void> {
    if (this._detecting && this._currentDetectionPromise) {
      this._reDetectRequested = true;
      await this._currentDetectionPromise;
      return;
    }
    this._detecting = true;
    this._currentDetectionPromise = this._runDetectAndRefresh(force);
    try {
      await this._currentDetectionPromise;
    } finally {
      this._currentDetectionPromise = undefined;
      this._detecting = false;
      if (this._reDetectRequested) {
        this._reDetectRequested = false;
        await this.detectAndRefresh(force);
      }
    }
  }

  private async _runDetectAndRefresh(force: boolean): Promise<void> {
    try {
      // Do not clobber Window 1's active account while a side-window capture is temporarily using the OS Keychain
      const captureSession = this.captureManager?.getCurrentSession();
      if (
        captureSession &&
        ['launching', 'waitingForSignIn', 'finishing', 'saving'].includes(captureSession.state)
      ) {
        await this.push();
        return;
      }

      if (!this.detector) {
        await this.push();
        return;
      }

      const result = await this.detector.detectActive();

      if ('unsupported' in result) {
        this.logger.debug('Active detection unsupported or signed out:', result.reason);
        this.pendingSnapshot = undefined;
        await this.store.setActive(undefined);
        await this.push({
          unsupported: {
            reason: result.reason,
            version: result.version,
          },
        });
        return;
      }

      if ('partial' in result) {
        // Auth tokens are in the OS secret store, not in state.vscdb.
        // Try to match the profileUrl against saved accounts.
        this.logger.debug('Partial detection: auth tokens likely in OS secret store');
        const accounts = await this.store.list();

        if (accounts.length > 0) {
          let matched: AccountMeta | undefined;

          if (result.profileUrl) {
            for (const acc of accounts) {
              const snap = await this.store.loadSnapshot(acc.id);
              if (snap?.values?.['antigravity.profileUrl'] === result.profileUrl) {
                matched = acc;
                break;
              }
            }
          }

          if (!matched && accounts.length === 1) {
            matched = accounts[0];
          }

          if (matched) {
            this.dismissedSignOutBanner = false;
            this.pendingSnapshot = undefined;
            const currentActive = await this.store.activeId();
            if (currentActive !== matched.id) {
              await this.store.setActive(matched.id);
              this.logger.info(`Partial detection matched account: ${matched.email}`);
            }
          } else {
            // Don't clear activeId — keep last known active to avoid false sign-out banner.
            this.logger.debug('Partial detection: could not match to a specific saved account');
          }
        }

        await this.push();
        return;
      }

      const { identity, snapshot } = result;
      const contentHash = crypto.createHash('sha256').update(JSON.stringify(snapshot.values)).digest('hex');

      const detectedEmailNorm = identity.email?.toLowerCase().trim();
      const canMatchAccount = (candidate: AccountMeta | undefined): candidate is AccountMeta => {
        if (!candidate) return false;
        if (!detectedEmailNorm) return true;
        const candEmail = candidate.email?.toLowerCase().trim();
        // Never fall back by fingerprint/profileUrl onto an account that belongs to a different email
        return !candEmail || candEmail.startsWith('unknown-') || candEmail === detectedEmailNorm;
      };

      let matched: AccountMeta | undefined;
      if (identity.email) {
        matched = await this.store.getByEmail(identity.email);
      }
      if (!matched && identity.fingerprint) {
        const byFp = await this.store.getByFingerprint(identity.fingerprint);
        if (canMatchAccount(byFp)) {
          matched = byFp;
        }
      }
      if (!matched) {
        const byFpId = await this.store.get(`fp-${identity.fingerprint}`);
        if (canMatchAccount(byFpId)) {
          matched = byFpId;
        }
      }
      if (!matched && snapshot.values['antigravity.profileUrl']) {
        const targetUrl = snapshot.values['antigravity.profileUrl'];
        const accounts = await this.store.list();
        for (const acc of accounts) {
          if (!canMatchAccount(acc)) continue;
          const snap = await this.store.loadSnapshot(acc.id);
          if (snap?.values?.['antigravity.profileUrl'] === targetUrl) {
            matched = acc;
            break;
          }
        }
      }

      if (matched) {
        this.dismissedSignOutBanner = false;
        this.pendingSnapshot = undefined;
        this.pendingEmailKey = undefined;
        await this.clearSavePrompt(matched.email);
        await this.ctx.globalState?.update('switchyard.addingAccount', undefined);

        if (!identity.email && matched.email) {
          identity.email = matched.email;
        }

        const currentActive = await this.store.activeId();
        if (currentActive !== matched.id) {
          await this.store.setActive(matched.id);
          this.logger.info(`Detected active account switched to: ${matched.email}`);
        }

        // Token rotation sync: update stored snapshot if changed, >= 60s elapsed, and email matches
        const lastUpdate = this.lastSnapshotUpdateMap.get(matched.id) || 0;
        const now = Date.now();
        if (
          canMatchAccount(matched) &&
          contentHash !== this.lastDetectedHash &&
          (now - lastUpdate >= 60_000 || force)
        ) {
          this.lastSnapshotUpdateMap.set(matched.id, now);
          this.lastDetectedHash = contentHash;
          await this.store.saveSnapshot(matched.id, snapshot);
          this.logger.debug(`Synchronized rotated snapshot for ${matched.email}`);
        }
      } else {
        const addingState = this.ctx.globalState?.get<
          { previousId?: string; previousEmail?: string; expectedEmail?: string; startedAt?: number } | undefined
        >('switchyard.addingAccount');

        if (addingState && identity.email) {
          const meta = await this.store.upsertFromSnapshot(snapshot);
          await this.store.setActive(meta.id);
          await this.ctx.globalState?.update('switchyard.addingAccount', undefined);
          this.dismissedSignOutBanner = false;
          this.pendingSnapshot = undefined;
          this.lastSnapshotUpdateMap.set(meta.id, Date.now());
          this.lastDetectedHash = contentHash;
          this.logger.info(`Auto-saved newly signed-in account after sign-out: ${meta.email}`);
          void vscode.window.showInformationMessage(
            `Switchyard: Detected and saved account ${meta.email}.`
          );
          await this.push();
          void this.readQuota(meta.id, true).then(() => this.push());
          return;
        }

        if (!identity.email) {
          // Never prompt to save a nameless "Account (xxxxxx)" dummy account in the main panel
          // (transient post-login window before agy resolves email, or incomplete metadata).
          this.logger.debug(
            `Detected auth snapshot (${identity.fingerprint}) without resolvable email; waiting before prompting.`
          );
          this.pendingSnapshot = undefined;
          await this.push();
          return;
        }

        this.pendingSnapshot = snapshot;
        const emailDisplay = identity.email;
        const emailKey = normalizeEmail(identity.email);
        this.pendingEmailKey = emailKey;

        await this.store.setActive(undefined);

        // Detection runs every few seconds: offer to save each unsaved account once, not on every pass.
        if (!this.isSaveIgnored(emailKey)) {
          if (!this.toastDismissedKeys.has(emailKey) && this.toastShownKey !== emailKey) {
            this.toastShownKey = emailKey;
            await this.view?.webview.postMessage({
              type: 'toast',
              message: `Save ${emailDisplay}?`,
              accountId: createAccountId(identity.email),
            });
          }

          if (!this.savePromptedKeys.has(emailKey)) {
            this.savePromptedKeys.add(emailKey);
            void Promise.resolve(
              vscode.window.showInformationMessage(
                `Switchyard detected account: ${emailDisplay}. Save to Switchyard?`,
                'Save Account',
                'Ignore'
              )
            )
              .then(async (selection) => {
                if (selection === 'Save Account') {
                  await this.handleSaveDetected();
                } else if (selection === 'Ignore') {
                  await this.ignoreDetected(emailKey);
                }
              })
              .catch((err) => this.logger.warn('Save-account prompt failed:', err));
          }
        }
      }

      await this.push();

      const pendingSwitch = this.ctx.globalState?.get('switchyard.pendingSwitch');
      const activeAccountId = await this.store.activeId();
      if (activeAccountId && !pendingSwitch) {
        void this.readQuota(activeAccountId, false).then(() => this.push());
      }

      await this.push();
    } catch (err) {
      this.logger.error('Error in detectAndRefresh:', err);
      await this.push();
    }
  }

  private quotaErrorSignature(): string {
    return `${this.quotaAccountId}:${this.quotaFailures > 0}:${this.quotaError?.kind ?? ''}`;
  }

  /** Stores a fresh reading and, when it was accepted, adds it to the account's quota history. */
  private async saveQuota(accountId: string, quota: AccountQuotaSummary): Promise<boolean> {
    const saved = await this.store.updateQuota(accountId, quota);
    // The database fallback can hold old numbers.
    if (saved && quota.source === 'live') {
      await this.history.record(accountId, quota);
      await this.burnAnalyzer.record(accountId, quota);
    }
    return saved;
  }

  /**
   * Reads the signed-in account's quota and keeps the error state up to date.
   * A single failure right after the IDE starts is normal (the language server is still booting), so
   * it is only shown after a second failure, or straight away when the user pressed Retry.
   */
  private async readQuota(accountId: string, userRequested: boolean): Promise<boolean> {
    return this.quotaReadMutex.runExclusive(() => this.readActiveQuota(accountId, userRequested));
  }

  private async readActiveQuota(accountId: string, userRequested: boolean): Promise<boolean> {
    if ((await this.store.activeId()) !== accountId) return false;
    if (this.quotaAccountId !== accountId) {
      this.quotaAccountId = accountId;
      this.quotaFailures = 0;
      this.quotaError = undefined;
    }

    let error = describeQuotaError('no-data');
    try {
      const result = await this.quotaCollector.getQuotaResult(this.detector?.databasePath);
      if ((await this.store.activeId()) !== accountId) return false;
      if (result.quota && await this.saveQuota(accountId, result.quota)) {
        this.quotaFailures = 0;
        this.quotaError = undefined;
        return true;
      }
      if (result.error) error = result.error;
      else if (result.quota) error = describeQuotaError('request-failed');
    } catch (err) {
      this.logger.debug('Quota read failed:', err);
      error = describeQuotaError('request-failed');
    }

    this.quotaFailures++;
    const existingAccount = await this.store.get(accountId);
    const hasExistingQuota = Boolean(existingAccount?.quota);

    // Only display the warning banner if the user explicitly clicked Retry/Refresh,
    // or if the account has no prior quota numbers to display after 2 consecutive failures.
    if (userRequested || (!hasExistingQuota && this.quotaFailures >= 2)) {
      this.quotaError = { ...error, accountId, at: Date.now() };
    }
    return false;
  }

  /**
   * Refreshes the currently active account's quota in the background.
   */
  public async refreshActiveQuota(): Promise<void> {
    const activeId = await this.store.activeId();
    if (!activeId) return;
    const before = this.quotaErrorSignature();
    const ok = await this.readQuota(activeId, false);
    // Push on new numbers, or when the error state appeared, changed or cleared (not on every failed poll).
    if (ok || this.quotaErrorSignature() !== before) {
      await this.push();
    }
  }

  /**
   * Manually refreshes quota for a specific account or active account.
   */
  private async handleRefreshQuota(accountId?: string): Promise<void> {
    const activeId = await this.store.activeId();
    const targetId = accountId || activeId;
    if (!targetId) return;

    // Antigravity only reports quota for the signed-in account. Saving that result under a
    // different account would show the wrong numbers, so other accounts are never refreshed here.
    if (targetId !== activeId) {
      this.logger.warn(
        `Ignoring quota refresh for ${targetId}: it is not the signed-in account (${activeId ?? 'none'})`
      );
      return;
    }

    // The user asked: show a failure straight away instead of waiting for a second one.
    await this.readQuota(targetId, true);
    await this.push();
  }

  /**
   * Reads the signed-in account's quota one last time before leaving it, so the numbers kept
   * for that account are as fresh as possible. Bounded so a slow read can never hold up a switch.
   */
  private async refreshQuotaBeforeLeaving(timeoutMs = QUOTA_BEFORE_SWITCH_TIMEOUT_MS): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        this.refreshActiveQuota(),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, timeoutMs);
        }),
      ]);
    } catch (err) {
      this.logger.debug('Pre-switch quota capture failed:', err);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * Saves the detected unsaved session when the user clicks 'Save' on the toast.
   */
  private getIgnoredDetected(): string[] {
    const raw = this.ctx.globalState?.get<unknown>(IGNORED_DETECTED_KEY, []);
    return Array.isArray(raw) ? raw.filter((e): e is string => typeof e === 'string') : [];
  }

  private isSaveIgnored(emailKey: string): boolean {
    return this.getIgnoredDetected().includes(emailKey);
  }

  /** "Ignore" on the save prompt: stop offering to save this account, also after a restart. */
  private async ignoreDetected(emailKey: string): Promise<void> {
    const next = [...this.getIgnoredDetected().filter((e) => e !== emailKey), emailKey].slice(-IGNORED_DETECTED_MAX);
    await this.ctx.globalState?.update(IGNORED_DETECTED_KEY, next);
    this.toastDismissedKeys.add(emailKey);
    if (this.toastShownKey === emailKey) {
      this.toastShownKey = undefined;
      await this.view?.webview.postMessage({ type: 'toast', message: '' });
    }
  }

  /**
   * A saved account is signed in: hide any "Save …?" toast (that login is gone or now saved)
   * and forget an earlier "Ignore" for this email, so it is offered again if it is ever removed.
   */
  private async clearSavePrompt(email: string | undefined): Promise<void> {
    if (this.toastShownKey !== undefined) {
      this.toastShownKey = undefined;
      await this.view?.webview.postMessage({ type: 'toast', message: '' });
    }
    if (!email) return;
    const key = normalizeEmail(email);
    const ignored = this.getIgnoredDetected();
    if (ignored.includes(key)) {
      await this.ctx.globalState?.update(
        IGNORED_DETECTED_KEY,
        ignored.filter((e) => e !== key)
      );
    }
  }

  public async handleSaveDetected(): Promise<void> {
    this.logger.info('Handling saveDetected request...');

    if (!this.pendingSnapshot && this.detector) {
      const activeCheck = await this.detector.detectActive();
      if (!('unsupported' in activeCheck) && !('partial' in activeCheck)) {
        this.pendingSnapshot = activeCheck.snapshot;
      }
    }

    if (!this.pendingSnapshot) {
      vscode.window.showWarningMessage('No active Google session found to save.');
      await this.push();
      return;
    }

    const contentHash = crypto.createHash('sha256').update(JSON.stringify(this.pendingSnapshot.values)).digest('hex');
    const meta = await this.store.upsertFromSnapshot(this.pendingSnapshot);

    if (meta.email.startsWith('unknown-') || !meta.email.includes('@') || meta.email.endsWith('@switchyard.local')) {
      const enteredEmail = await vscode.window.showInputBox({
        title: 'Save Account',
        prompt: 'Enter the Google account email address for this session',
        placeHolder: 'e.g. user@gmail.com',
      });
      if (enteredEmail && enteredEmail.trim()) {
        await this.store.updateMeta(meta.id, { email: enteredEmail.trim() });
        meta.email = enteredEmail.trim();
      }
    }

    await this.store.setActive(meta.id);
    await this.ctx.globalState?.update('switchyard.addingAccount', undefined);
    this.lastDetectedHash = contentHash;
    this.lastSnapshotUpdateMap.set(meta.id, Date.now());
    this.pendingSnapshot = undefined;
    this.pendingEmailKey = undefined;
    await this.clearSavePrompt(meta.email);
    await this.push();

    this.logger.info(`Successfully saved account: ${meta.email}`);
    vscode.window.showInformationMessage(`Saved account ${meta.email}`);
  }

  /**
   * Prompts user for a new label and renames the account.
   */
  public async handleRename(id: string, newLabel?: string): Promise<void> {
    const account = await this.store.get(id);
    if (!account) return;

    let label = newLabel;
    if (label === undefined || label === '') {
      label = await vscode.window.showInputBox({
        title: `Rename Account: ${account.email}`,
        prompt: 'Enter a display label for this account',
        value: account.label || '',
        placeHolder: 'e.g. Work, Personal, Client A',
      });
      if (label === undefined) return; // User cancelled
    }

    await this.store.rename(id, label);
    await this.push();
  }

  /**
   * Shows a confirmation modal dialog before deleting the account and secret credentials.
   */
  public async handleRemove(id: string): Promise<void> {
    const account = await this.store.get(id);
    if (!account) return;

    const answer = await vscode.window.showWarningMessage(
      `Remove account ${account.email}? This will delete the saved session from your secure credentials.`,
      { modal: true },
      'Remove'
    );

    if (answer === 'Remove') {
      await this.store.remove(id);
      await this.detectAndRefresh(true);
      vscode.window.showInformationMessage(`Removed account ${account.email}`);
    }
  }

  /**
   * Handles switching to an account.
   */
  public async handleSwitch(id: string): Promise<void> {
    const account = await this.store.get(id);
    if (!account) return;

    if (!this.switchEngine) {
      vscode.window.showErrorMessage('Switchyard: Switch engine is not initialized.');
      return;
    }

    const mode = this.switchEngine.mode;

    if (mode === 'tokenSwap') {
      const activeId = await this.store.activeId();
      if (id === activeId) {
        vscode.window.showInformationMessage(`Account ${account.email} is already active.`);
        return;
      }
      await this.view?.webview.postMessage({
        type: 'busy',
        message: `Switching to ${account.email}…`,
      });
      await this.refreshQuotaBeforeLeaving();
    }

    const result = await this.switchEngine.switchTo(id);
    if (!result.ok) {
      if (result.error) {
        await this.view?.webview.postMessage({
          type: 'error',
          message: result.error,
        });
        vscode.window.showErrorMessage(`Switchyard: ${result.error}`);
      }
      await this.push();
    } else {
      await this.push();
    }
  }

  /**
   * Cycles immediately to the highest-quota pinned/healthy saved account.
   */
  public async handleCycleNextAccount(): Promise<void> {
    const rawAccounts = await this.store.list();
    if (rawAccounts.length === 0) {
      void vscode.window.showInformationMessage('Switchyard: No saved accounts yet. Sign in and click "Add Account".');
      return;
    }

    const activeId = await this.store.activeId();
    const pinnedIds = this.getPinnedIds();
    const accounts = rawAccounts.map((acc) => ({
      ...acc,
      pinned: pinnedIds.includes(acc.id),
    }));

    const next = selectNextCarouselAccount(accounts, activeId);
    if (!next) {
      void vscode.window.showInformationMessage('Switchyard: Add another account to cycle between accounts.');
      return;
    }

    await this.handleSwitch(next.id);
  }

  public async handleRevealProfile(id: string): Promise<void> {
    const account = await this.store.get(id);
    if (!account) return;

    if (this.switchEngine?.revealProfile) {
      await this.switchEngine.revealProfile(id);
    } else {
      vscode.window.showInformationMessage(`Profile folder for ${account.email}`);
    }
  }

  public async handleCopySettings(id: string): Promise<void> {
    const account = await this.store.get(id);
    if (!account) return;

    const answer = await vscode.window.showWarningMessage(
      `Copy settings.json, keybindings.json, and snippets from this window into the isolated profile for ${account.email}? Existing configuration in that profile will be overwritten.`,
      { modal: true },
      'Copy Settings',
      'Cancel'
    );

    if (answer === 'Copy Settings') {
      if (this.switchEngine?.copySettingsToProfile) {
        const result = await this.switchEngine.copySettingsToProfile(id);
        if (result.ok) {
          vscode.window.showInformationMessage(
            `Successfully copied ${result.count} configuration item(s) to ${account.email}'s profile.`
          );
        } else {
          vscode.window.showErrorMessage(
            `Failed to copy settings: ${result.error || 'Unknown error'}`
          );
        }
      }
    }
  }

  public async getAccounts(): Promise<AccountMeta[]> {
    return this.store.list();
  }

  public async getActiveId(): Promise<string | undefined> {
    return this.store.activeId();
  }

  public async handleAddNewAccount(): Promise<void> {
    this.dismissedSignOutBanner = false;
    const config = vscode.workspace.getConfiguration('switchyard');
    const mode = config.get<'profile' | 'tokenSwap'>('mode', 'tokenSwap');
    const addAccountMethod = config.get<'sideWindow' | 'signOutRestart'>('addAccountMethod', 'sideWindow');

    if (mode === 'profile') {
      // Preferred: sign in once in a side window; its data becomes the account's profile,
      // so the real email is known and the first Switch opens already signed in.
      if (addAccountMethod === 'sideWindow' && this.captureManager) {
        const started = await this.captureManager.startCapture({ promoteToProfile: true });
        if (started.ok || started.alreadyInProgress) {
          if (started.alreadyInProgress) {
            await this.push();
          }
          return;
        }
        vscode.window.showErrorMessage(`Switchyard: Failed to start capture: ${started.error}`);
      }

      // Fallback: manual label + empty isolated profile (sign in on first launch)
      await this.handleAddProfileByLabel();
      return;
    }

    if (addAccountMethod === 'sideWindow' && this.captureManager) {
      const result = await this.captureManager.startCapture();
      if (result.alreadyInProgress) {
        // Session is already open/launching in this window — do NOT jump to Sign Out & Restart!
        await this.push();
        const current = this.captureManager.getCurrentSession();
        if (current?.state === 'waitingForSignIn' && typeof this.captureManager.reopenWindow === 'function') {
          await this.captureManager.reopenWindow();
        }
        return;
      }
      if (!result.ok) {
        vscode.window.showErrorMessage(`Switchyard: Failed to start capture: ${result.error}`);
        await this.handleAddNewAccountLegacy();
      }
      return;
    }

    await this.handleAddNewAccountLegacy();
  }

  private async handleAddNewAccountLegacy(): Promise<void> {
    const choice = await vscode.window.showInformationMessage(
      'Switchyard will save your current session, sign you out of Antigravity, and restart the IDE. After restart, sign in with your new Google account; Switchyard will detect and save it automatically.',
      { modal: true },
      'Sign Out & Restart',
      'Cancel'
    );

    if (choice === 'Sign Out & Restart') {
      if (this.switchEngine?.signOutAndRestart) {
        await this.switchEngine.signOutAndRestart();
      } else {
        vscode.window.showErrorMessage('Switchyard: Switch engine does not support signing out.');
      }
    }
  }

  /**
   * Handles saving the captured account with optional label.
   */
  public async handleSaveCaptured(label?: string): Promise<void> {
    if (!this.captureManager) {
      vscode.window.showErrorMessage('Switchyard: Capture manager not initialized.');
      return;
    }

    const result = await this.captureManager.saveAccount(label);
    if (!result.ok) {
      vscode.window.showErrorMessage(`Switchyard: Failed to save account: ${result.error}`);
    } else {
      vscode.window.showInformationMessage('Switchyard: Account saved successfully!');

      // Reset quota endpoint cache after side-window capture restored the primary keychain token
      this.quotaCollector.clearCache();
      this.quotaError = undefined;
      this.quotaFailures = 0;
      setTimeout(() => {
        void this.refreshActiveQuota();
      }, 1500);
    }
    await this.push();
  }

  /**
   * Profile mode, manual path: ask for a label and create an empty isolated profile.
   * The user signs in the first time that profile is opened.
   */
  private async handleAddProfileByLabel(): Promise<void> {
    const label = await vscode.window.showInputBox({
      title: 'Add Account (Profile Mode)',
      prompt: 'Enter a label or identifier for the new isolated profile',
      placeHolder: 'e.g. Work, Secondary, Client B',
    });
    if (!label) {
      return;
    }
    const meta = await this.store.upsertFromSnapshot({ values: {}, capturedAt: Date.now() }, label);
    await this.push();
    await this.handleSwitch(meta.id);
  }

  /**
   * "Use sign-out method instead" on a failed/timed-out card: drop the card and run the
   * older flow for the current mode.
   */
  public async handleUseLegacyAdd(): Promise<void> {
    const activeCapture = this.captureManager?.getCurrentSession();
    if (
      activeCapture &&
      ['launching', 'waitingForSignIn', 'detected', 'finishing', 'saving'].includes(activeCapture.state) &&
      typeof this.captureManager?.cancel === 'function'
    ) {
      await this.captureManager.cancel();
    } else {
      await this.captureManager?.dismiss();
    }
    await this.push();
    const mode = vscode.workspace
      .getConfiguration('switchyard')
      .get<'profile' | 'tokenSwap'>('mode', 'tokenSwap');
    if (mode === 'profile') {
      await this.handleAddProfileByLabel();
    } else {
      await this.handleAddNewAccountLegacy();
    }
  }

  /** The note to show, unless the user already dismissed it for this exact situation. */
  private computeSuggestion(
    accounts: AccountMeta[],
    activeId: string | undefined
  ): SwitchSuggestion | undefined {
    const suggestion = suggestBestAccount(accounts, activeId);
    if (!suggestion) return undefined;
    const dismissed = this.ctx.globalState?.get<Record<string, number>>(DISMISSED_SUGGESTIONS_KEY, {}) ?? {};
    return dismissed[suggestion.key] === undefined ? suggestion : undefined;
  }

  /** Remembers "Dismiss" for this exact situation; a new reset or a different best account shows it again. */
  public async handleDismissSuggestion(key: string): Promise<void> {
    const now = Date.now();
    const stored = this.ctx.globalState?.get<Record<string, number>>(DISMISSED_SUGGESTIONS_KEY, {}) ?? {};
    const kept: Record<string, number> = {};
    for (const [k, at] of Object.entries(stored)) {
      if (now - at < DISMISSED_SUGGESTION_TTL_MS) kept[k] = at;
    }
    kept[key] = now;
    await this.ctx.globalState?.update(DISMISSED_SUGGESTIONS_KEY, kept);
    await this.push();
  }

  /**
   * Manual finish: closes the side window, flushes its DB and reads the login.
   */
  public async handleFinishCapture(): Promise<void> {
    if (!this.captureManager) {
      return;
    }
    const result = await this.captureManager.finishSignIn();
    if (!result.ok && result.error) {
      vscode.window.showWarningMessage(`Switchyard: ${result.error}`);
    }
    await this.push();
  }

  /**
   * Handles canceling the capture session.
   */
  public async handleCancelCapture(): Promise<void> {
    if (!this.captureManager) {
      return;
    }

    await this.captureManager.cancel();
    await this.push();
  }

  /**
   * Handles reopening the capture window.
   */
  public async handleReopenCaptureWindow(): Promise<void> {
    if (!this.captureManager) {
      return;
    }

    // "Try Again" after a timeout/failure must start a fresh session
    const current = this.captureManager.getCurrentSession();
    if (current && ['timedOut', 'failed', 'cancelled'].includes(current.state)) {
      const mode = vscode.workspace
        .getConfiguration('switchyard')
        .get<'profile' | 'tokenSwap'>('mode', 'tokenSwap');
      const started = await this.captureManager.startCapture({ promoteToProfile: mode === 'profile' });
      if (!started.ok) {
        vscode.window.showErrorMessage(`Switchyard: Failed to start capture: ${started.error}`);
      }
      return;
    }

    const result = await this.captureManager.reopenWindow();
    if (!result.ok) {
      vscode.window.showErrorMessage(`Switchyard: Failed to reopen window: ${result.error}`);
    }
  }

  public async handleCancelAddAccount(): Promise<void> {
    this.dismissedSignOutBanner = true;
    const addingState = this.ctx.globalState?.get<{
      previousId?: string;
      previousEmail?: string;
    } | undefined>('switchyard.addingAccount');

    await this.ctx.globalState?.update('switchyard.addingAccount', undefined);

    if (addingState?.previousId) {
      const choice = await vscode.window.showInformationMessage(
        `Cancelled adding account. Restore session for ${addingState.previousEmail || 'previous account'}?`,
        'Restore Account',
        'Dismiss'
      );
      if (choice === 'Restore Account') {
        await this.handleSwitch(addingState.previousId);
        return;
      }
    }
    await this.push();
  }

  public async handleSignIn(): Promise<void> {
    // 1. Refresh active check first in case the user is already signed in
    await this.detectAndRefresh(true);
    const activeId = await this.store.activeId();
    if (activeId) {
      const activeAcc = await this.store.get(activeId);
      void vscode.window.showInformationMessage(
        `Antigravity is already signed in with ${activeAcc?.email || 'your active account'}.`
      );
      return;
    }

    try {
      await vscode.authentication.getSession('antigravity_auth', [], { createIfNone: true });
      return;
    } catch {}

    const candidateCommands = [
      'antigravity.login',
      'antigravity.signin',
      'antigravity.signIn',
      'workbench.action.accounts.manage',
    ];
    let executed = false;
    for (const cmd of candidateCommands) {
      try {
        await vscode.commands.executeCommand(cmd);
        executed = true;
        break;
      } catch {}
    }
    if (!executed) {
      void vscode.window.showInformationMessage(
        'To sign in: Click the profile avatar icon in the top-right of the Antigravity window or the Accounts icon at the bottom of the Activity Bar.'
      );
    }
  }


  public async handleReauth(id: string): Promise<void> {
    const account = await this.store.get(id);
    if (!account) return;

    const choice = await vscode.window.showInformationMessage(
      `Re-authenticate ${account.email}? We'll sign you out and restart so you can sign in with ${account.email} again.`,
      { modal: true },
      'Sign Out & Restart',
      'Cancel'
    );

    if (choice === 'Sign Out & Restart') {
      if (this.switchEngine?.signOutAndRestart) {
        await this.switchEngine.signOutAndRestart({
          previousId: account.id,
          previousEmail: account.email,
          expectedEmail: account.email,
        });
      }
    }
  }

  public async handleTogglePin(id: string): Promise<void> {
    const pinnedList = this.ctx.globalState?.get<string[]>('switchyard.pinned', []) ?? [];
    const pinned = new Set(pinnedList);
    if (pinned.has(id)) {
      pinned.delete(id);
    } else {
      pinned.add(id);
    }
    await this.ctx.globalState?.update('switchyard.pinned', Array.from(pinned));
    await this.push();
  }



  private html(webview: vscode.Webview): string {
    const nonce = crypto.randomUUID().replace(/-/g, '');
    const base = vscode.Uri.joinPath(this.ctx.extensionUri, 'dist', 'webview');
    const js = webview.asWebviewUri(vscode.Uri.joinPath(base, 'main.js'));
    const css = webview.asWebviewUri(vscode.Uri.joinPath(base, 'main.css'));

    return /* html */ `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy"
    content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}'; img-src ${webview.cspSource} data:;">
  <link rel="stylesheet" href="${css}">
  <title>Switchyard</title>
</head>
<body>
  <div id="app"></div>
  <script nonce="${nonce}" src="${js}"></script>
</body>
</html>`;
  }
}
