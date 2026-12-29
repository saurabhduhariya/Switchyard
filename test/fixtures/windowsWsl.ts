import { win32 as windowsPath } from 'node:path';

export const distroName = 'Ubuntu-24.04';
export const distroBasePath = String.raw`C:\Users\Test\AppData\Local\Ubuntu`;
export const modernWslService = {
  Name: 'WslService',
  Start: 3,
  Binary: String.raw`C:\Program Files\WSL\wslservice.exe`,
};
export const inboxWslService = {
  Name: 'LxssManager',
  Start: 3,
  Binary: String.raw`C:\Windows\System32\lxssmanager.dll`,
};
export const wslPreflight = {
  Distros: [{ DistributionName: distroName, BasePath: distroBasePath, Version: 2, State: 1 }],
  Services: [modernWslService],
  Features: [
    { Name: 'Microsoft-Windows-Subsystem-Linux', InstallState: 2 },
    { Name: 'VirtualMachinePlatform', InstallState: 1 },
  ],
};

export function isWslExe(cmd: string): boolean {
  return windowsPath.basename(cmd).toLowerCase() === 'wsl.exe';
}

export function isWslPreflight(cmd: string, args: unknown): boolean {
  return (
    windowsPath.basename(cmd).toLowerCase() === 'powershell.exe' &&
    Array.isArray(args) &&
    args.includes('-EncodedCommand') &&
    Buffer.from(String(args[args.indexOf('-EncodedCommand') + 1]), 'base64')
      .toString('utf16le')
      .includes('CurrentVersion\\Lxss')
  );
}
