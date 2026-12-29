import { win32 as windowsPath } from 'node:path';

export function windowsSystemExecutable(...parts: string[]): string {
  const systemDir =
    process.arch === 'ia32' && process.env.PROCESSOR_ARCHITEW6432 ? 'Sysnative' : 'System32';
  return windowsPath.join(process.env.SystemRoot || 'C:\\Windows', systemDir, ...parts);
}

export function windowsPowerShell(): string {
  return windowsSystemExecutable('WindowsPowerShell', 'v1.0', 'powershell.exe');
}
