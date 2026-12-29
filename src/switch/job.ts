export interface SwitchJob {
  version: 1;
  parentPid: number;
  dbPath: string;
  targetEmail: string;
  targetFingerprint: string;
  values: Record<string, string>;
  /** v2.6.0+: Raw go-keyring-base64 credential to write into OS Keychain (service: gemini, username: antigravity) */
  keychainToken?: string;
  /** v2.6.0+: True when signing out (clears OS Keychain & kills agy --hub) */
  clearKeychain?: boolean;
  deleteKeys?: string[];
  backupDir: string;
  /**
   * `switchyard.backupRetention`: after a successful run the helper keeps only this many backups.
   * Missing (job written by an older version) means do not prune.
   */
  keepBackups?: number;
  relaunch: {
    exe: string;
    args: string[];
  };
  resultFile: string;
  /** Persistent log file for post-mortem diagnosis of detached switch-helper runs */
  logFile?: string;
  /** Machine setting at job creation. Older jobs default to allowing guarded WSL operations. */
  enableWsl?: boolean;
  /** Target WSL distribution name when IDE/workspace is running against WSL2. */
  wslDistro?: string;
  /** When true, sync/clear WSL standalone token & agy --hub daemon alongside Windows credentials. */
  includeWsl?: boolean;
}

export interface SwitchResultFile {
  ok: boolean;
  error?: string;
  switchedAt?: number;
}
