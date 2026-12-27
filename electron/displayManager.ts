import { screen, Display } from 'electron';
import { execFileSync } from 'child_process';
import { DisplayInfo } from '../src/shared/protocol';

/**
 * Strict hardware EDID / monitor friendly-name matcher for OpenstageAI Companion 1 (OPC-0157-25).
 * NEVER match by 1440x2560 / 2560x1440 resolution, because standard 27" 2K QHD monitors share that resolution!
 */
export const COMPANION1_LABEL_REGEX = /OPC-0157|OPC-\d|CubeVi|Openstage|Companion\s*0?1/i;

let wmiCache: { active: boolean; checkedAt: number } | null = null;
const WMI_CACHE_TTL_MS = 5000;

export function isCompanion1Label(label?: string | null): boolean {
  if (!label) return false;
  const trimmed = label.trim();
  if (!trimmed) return false;
  return COMPANION1_LABEL_REGEX.test(trimmed);
}

/**
 * Optional Windows WMI backup ONLY used when Electron reports an empty `display.label === ""`.
 * Queries active `WmiMonitorID` entries to verify if an `OPC` / `OPC-0157-25` panel is currently active.
 */
function isWmiCompanion1Active(): boolean {
  if (process.platform !== 'win32') return false;
  const now = Date.now();
  if (wmiCache && now - wmiCache.checkedAt < WMI_CACHE_TTL_MS) {
    return wmiCache.active;
  }

  let active = false;
  try {
    const psScript = [
      "$m = Get-CimInstance -Namespace root\\wmi -ClassName WmiMonitorID -ErrorAction SilentlyContinue | Where-Object { $_.Active };",
      "foreach ($i in $m) {",
      "  $mfg = (($i.ManufacturerName | Where-Object { $_ -ne 0 } | ForEach-Object { [char]$_ }) -join '').Trim();",
      "  $name = (($i.UserFriendlyName | Where-Object { $_ -ne 0 } | ForEach-Object { [char]$_ }) -join '').Trim();",
      "  $inst = [string]$i.InstanceName;",
      "  if ($mfg -eq 'OPC' -or $name -match 'OPC-0157|OPC-\\d|CubeVi|Openstage|Companion\\s*0?1' -or $inst -match 'DISPLAY\\\\OPC0157|DISPLAY\\\\OPC\\d') { 'MATCH'; break }",
      "}",
    ].join(' ');

    const stdout = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psScript],
      { encoding: 'utf8', timeout: 1800, windowsHide: true }
    );
    active = stdout.includes('MATCH');
  } catch {
    active = false;
  }

  wmiCache = { active, checkedAt: now };
  return active;
}

export function invalidateDisplayDetectionCache(): void {
  wmiCache = null;
}

export function detectIsCompanion1(display: Partial<Display> & { label?: string | null }): boolean {
  const rawLabel = (display.label ?? '').trim();

  // If display.label is non-empty (e.g. "OPC-0157-25", "Mi Monitor", "NE180QDM-NZ2", "DELL", "LG"):
  // strictly trust the hardware EDID label — zero resolution fallback!
  if (rawLabel.length > 0) {
    return COMPANION1_LABEL_REGEX.test(rawLabel);
  }

  // Backup ONLY when display.label is completely empty "" on Windows:
  return isWmiCompanion1Active();
}

export function getDisplayInfos(options?: { simulateC1Unplugged?: boolean }): DisplayInfo[] {
  const primaryId = screen.getPrimaryDisplay().id;
  const rawDisplays = screen.getAllDisplays();
  const hasExplicitLabelC1 = rawDisplays.some((d) => isCompanion1Label(d.label));
  let emptyLabelWmiAssigned = false;

  const all = rawDisplays.map((d, idx) => {
    const sf = d.scaleFactor || 1;
    const rawLabel = d.label && d.label.trim().length > 0 ? d.label.trim() : '';
    const fallbackLabel = `显示器 ${idx + 1}`;

    let isC1 = false;
    if (rawLabel.length > 0) {
      isC1 = COMPANION1_LABEL_REGEX.test(rawLabel);
    } else if (!hasExplicitLabelC1 && !emptyLabelWmiAssigned && isWmiCompanion1Active()) {
      isC1 = true;
      emptyLabelWmiAssigned = true;
    }

    return {
      id: d.id,
      label: rawLabel || fallbackLabel,
      bounds: { ...d.bounds },
      workArea: { ...d.workArea },
      size: { ...d.size },
      physicalSize: {
        width: Math.round(d.size.width * sf),
        height: Math.round(d.size.height * sf),
      },
      scaleFactor: sf,
      rotation: d.rotation,
      isPrimary: d.id === primaryId,
      isCompanion1: isC1,
    };
  });

  if (options?.simulateC1Unplugged) {
    const filtered = all.filter((d) => !d.isCompanion1);
    if (filtered.length > 0) {
      return filtered;
    }
    return all.map((d) => ({ ...d, isCompanion1: false }));
  }

  return all;
}

export function formatDisplayShortName(display: DisplayInfo, allDisplays?: DisplayInfo[]): string {
  if (display.isCompanion1) {
    return /^Display\s+\d+$/i.test(display.label) || /^显示器\s*\d+$/.test(display.label)
      ? 'OPC-0157-25'
      : display.label;
  }
  if (/^Display\s+(\d+)$/i.test(display.label)) {
    return display.label.replace(/^Display\s+(\d+)$/i, '显示器 $1');
  }
  if (display.label && display.label.trim().length > 0) {
    return display.label;
  }
  const idx = allDisplays ? allDisplays.findIndex((d) => d.id === display.id) : -1;
  return idx >= 0 ? `显示器 ${idx + 1}` : '主显示器';
}

export function formatDisplayDropdownOption(
  display: DisplayInfo,
  allDisplays?: DisplayInfo[]
): string {
  const shortName = formatDisplayShortName(display, allDisplays);
  const pw = display.physicalSize?.width ?? Math.round(display.size.width * display.scaleFactor);
  const ph = display.physicalSize?.height ?? Math.round(display.size.height * display.scaleFactor);
  if (display.isCompanion1) {
    return `🌟 ${shortName} (裸眼3D专屏 · ${pw}×${ph})`;
  }
  const roleTag = display.isPrimary ? '主屏 · ' : '';
  return `🖥️ ${shortName} (${pw}×${ph} · ${roleTag}2D模式)`;
}

export function findCompanion1Display(displays: DisplayInfo[]): DisplayInfo | null {
  // Prioritize explicit hardware EDID label match
  const byLabel = displays.find((d) => isCompanion1Label(d.label) && d.isCompanion1);
  if (byLabel) return byLabel;

  // Next, any display flagged as isCompanion1 (e.g. empty-label WMI backup), preferring non-primary
  const nonPrimaryC1 = displays.find((d) => d.isCompanion1 && !d.isPrimary);
  if (nonPrimaryC1) return nonPrimaryC1;

  const anyC1 = displays.find((d) => d.isCompanion1);
  if (anyC1) return anyC1;

  return null;
}
