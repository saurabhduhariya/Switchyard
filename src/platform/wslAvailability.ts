import * as childProcess from 'node:child_process';
import * as fs from 'node:fs';
import { win32 as windowsPath } from 'node:path';
import { windowsPowerShell, windowsSystemExecutable } from './windowsTools';

const PREFLIGHT_TTL_MS = 30_000;
const WSL_FEATURE = 'Microsoft-Windows-Subsystem-Linux';
const VM_FEATURE = 'VirtualMachinePlatform';

// Read the current user's registrations and machine prerequisites without activating WSL.
// Store/MSI WSL and inbox WSL have different services and feature requirements.
const PREFLIGHT = String.raw`
  $ErrorActionPreference = 'Stop'
  [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
  $key = 'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Lxss'
  $distros = @(if (Test-Path -LiteralPath $key) {
    Get-ChildItem -LiteralPath $key | Where-Object { $_.PSChildName -match '^\{[0-9a-f-]{36}\}$' } |
      ForEach-Object {
        Get-ItemProperty -LiteralPath $_.PSPath | Select-Object DistributionName, BasePath, Version, State, VhdFileName
      } | Where-Object { $_.DistributionName }
  })
  if (!$distros.Count) { Write-Output '{}'; exit }
  $services = @(foreach ($name in 'WslService', 'LxssManager') {
    $key = "HKLM:\SYSTEM\CurrentControlSet\Services\$name"
    if (Test-Path -LiteralPath $key) {
      $service = Get-ItemProperty -LiteralPath $key
      if ($name -eq 'LxssManager') {
        $binary = if (Test-Path -LiteralPath "$key\Parameters") {
          (Get-ItemProperty -LiteralPath "$key\Parameters").ServiceDll
        }
      } elseif ($service.ImagePath -match '^\s*"?(.+?\.exe)(?="|\s|$)') {
        $binary = $Matches[1]
      } else { $binary = $null }
      @{ Name = $name; Start = $service.Start; Binary = [Environment]::ExpandEnvironmentVariables([string]$binary) }
    }
  })
  $features = @(Get-CimInstance Win32_OptionalFeature -Filter "Name = '${WSL_FEATURE}' OR Name = '${VM_FEATURE}'" |
    Select-Object Name, InstallState)
  $storeLocations = @(if ($services | Where-Object { $_.Binary -like '*\MicrosoftCorporationII.WindowsSubsystemForLinux_*\wslservice.exe' }) {
    try {
      Get-AppxPackage -Name MicrosoftCorporationII.WindowsSubsystemForLinux |
        Where-Object { $_.Status -eq 'Ok' } | Select-Object -ExpandProperty InstallLocation
    } catch {}
  })
  @{ Distros = $distros; Services = $services; Features = $features; StoreLocations = $storeLocations } |
    ConvertTo-Json -Depth 4 -Compress
`;
const ENCODED_PREFLIGHT = Buffer.from(PREFLIGHT, 'utf16le').toString('base64');

interface PreflightResult {
  Distros?: Array<{
    DistributionName?: string;
    BasePath?: string;
    Version?: number;
    State?: number;
    VhdFileName?: string;
  }>;
  Services?: Array<{ Name?: string; Start?: number; Binary?: string }>;
  Features?: Array<{ Name?: string; InstallState?: number }>;
  StoreLocations?: string[];
}

let enabled = true;
let cached: { expiresAt: number; distros: ReadonlyMap<string, string> } | undefined;
const noDistros: ReadonlyMap<string, string> = new Map();

export function isWslEnabled(): boolean {
  return enabled;
}

export function setWslEnabled(value: boolean): void {
  if (value !== enabled) invalidateWslAvailability();
  enabled = value;
}

export function invalidateWslAvailability(): void {
  cached = undefined;
}

export function windowsWslExecutable(): string {
  return windowsSystemExecutable('wsl.exe');
}

function isLocalWindowsPath(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^(?:\\\\\?\\)?[a-z]:[\\/]|^\\\\\?\\Volume\{[\da-f-]+\}\\/i.test(value)
  );
}

function pathExists(file: string, type: 'file' | 'directory'): boolean {
  try {
    const stat = fs.statSync(file);
    return type === 'file' ? stat.isFile() : stat.isDirectory();
  } catch {
    return false;
  }
}

function hasServiceBinary(binary: string, storeLocations?: string[]): boolean {
  try {
    return fs.statSync(binary).isFile();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // WindowsApps ACLs can prevent statting a service executable in a healthy Store package.
    return (
      (code === 'EACCES' || code === 'EPERM') &&
      storeLocations?.some(
        (location) =>
          isLocalWindowsPath(location) &&
          windowsPath.join(location, 'wslservice.exe').toLowerCase() === binary.toLowerCase()
      ) === true
    );
  }
}

function readUsableWslDistros(): ReadonlyMap<string, string> {
  const distros = new Map<string, string>();
  if (!pathExists(windowsWslExecutable(), 'file')) return distros;

  const out = childProcess.execFileSync(
    windowsPowerShell(),
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', ENCODED_PREFLIGHT],
    {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
      timeout: 3500,
    }
  );
  const result = JSON.parse(out) as PreflightResult;
  if (!result.Distros?.length) return distros;

  const featureEnabled = (name: string): boolean =>
    result.Features?.some((feature) => feature.Name === name && feature.InstallState === 1) ===
    true;
  const serviceAvailable = (name: string): boolean =>
    result.Services?.some(
      (service) =>
        service.Name === name &&
        typeof service.Start === 'number' &&
        service.Start >= 0 &&
        service.Start < 4 &&
        isLocalWindowsPath(service.Binary) &&
        hasServiceBinary(service.Binary, name === 'WslService' ? result.StoreLocations : undefined)
    ) === true;

  const modernService = serviceAvailable('WslService');
  const inboxFeature = featureEnabled(WSL_FEATURE);
  const inboxService =
    inboxFeature &&
    !result.Services?.some((service) => service.Name === 'WslService') &&
    serviceAvailable('LxssManager');
  const wsl1 = inboxFeature && (modernService || inboxService);
  const wsl2 = featureEnabled(VM_FEATURE) && (modernService || inboxService);

  for (const distro of result.Distros) {
    const { DistributionName: name, BasePath: basePath, Version: version, State: state } = distro;
    // LxssDistributionStateInstalled (1) and LxssDistributionStateRunning (2) are usable.
    if (state !== 1 && state !== 2) continue;
    if (
      typeof name !== 'string' ||
      !name.trim() ||
      /^(?:-|docker-desktop(?:-data)?$)|[\\/\x00-\x1f]/i.test(name) ||
      !isLocalWindowsPath(basePath)
    )
      continue;

    if (version === 1 && wsl1 && pathExists(windowsPath.join(basePath, 'rootfs'), 'directory')) {
      distros.set(name.toLowerCase(), name);
    } else if (version === 2 && wsl2) {
      const disk = distro.VhdFileName ?? 'ext4.vhdx';
      if (
        typeof disk === 'string' &&
        !/[:\\/]/.test(disk) &&
        pathExists(windowsPath.join(basePath, disk), 'file')
      )
        distros.set(name.toLowerCase(), name);
    }
  }
  return distros;
}

/** Empty also covers unavailable or unknown. Cache both outcomes so polling stays cheap. */
export function getUsableWindowsWslDistros(): ReadonlyMap<string, string> {
  if (
    !enabled ||
    process.platform !== 'win32' ||
    (process.env.VITEST && !process.env.SWITCHYARD_TEST_WSL)
  ) {
    return noDistros;
  }
  if (cached && Date.now() < cached.expiresAt) return cached.distros;
  let distros = noDistros;
  try {
    distros = readUsableWslDistros();
  } catch {
    // Registry, CIM and JSON failures leave availability unknown.
  }
  cached = { distros, expiresAt: Date.now() + PREFLIGHT_TTL_MS };
  return distros;
}

/** A failed running-distro query may indicate an unhealthy runtime. Back off until the next preflight. */
export function markWslUnavailable(): void {
  cached = { distros: noDistros, expiresAt: Date.now() + PREFLIGHT_TTL_MS };
}
