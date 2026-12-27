import net from 'net';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { DEFAULT_CALIBRATION } from '../src/shared/protocol';

export interface DiscoveredDeviceCalibration {
  pitch: number;
  slope: number;
  center: number;
  originCenter?: number;
  platformCenter?: number;
  deviceId?: string;
  deviceNumber?: string;
  source: 'openstage-pipe' | 'cubevi-log' | 'default';
}

const PIPE_PATHS = [
  '\\\\.\\pipe\\OpenstageAI_server_pipe',
  '\\\\?\\pipe\\OpenstageAI_server_pipe',
];

const OPENSTAGE_GET_DEVICE_REQ = JSON.stringify({
  id: 'inbuilt',
  app_id: '1892196063633854465',
  app_key: '173996967169098',
  app_secret: '1CmV^IMWllERG1z-mSq2',
  app_version: '1.0.4',
  request_type: 'getDeivice',
});

function isValidOpticalTriplet(pitch: unknown, slope: unknown, center: unknown): boolean {
  return (
    typeof pitch === 'number' &&
    Number.isFinite(pitch) &&
    pitch > 12 &&
    pitch < 35 &&
    typeof slope === 'number' &&
    Number.isFinite(slope) &&
    slope > -1 &&
    slope < 1 &&
    typeof center === 'number' &&
    Number.isFinite(center) &&
    center > -100 &&
    center < 100
  );
}

function extractConfigFromObject(
  obj: Record<string, unknown>,
  source: 'openstage-pipe' | 'cubevi-log'
): DiscoveredDeviceCalibration | null {
  const respData = obj.response_data as Record<string, unknown> | undefined;
  const cfg =
    (respData && typeof respData.config === 'object' && respData.config
      ? (respData.config as Record<string, unknown>)
      : null) ||
    (typeof obj.config === 'object' && obj.config
      ? (obj.config as Record<string, unknown>)
      : null) ||
    obj;

  const pitch = Number(cfg.lineNumber);
  const slope = Number(cfg.obliquity);
  const platformCenter = Number(cfg.deviation);
  const rawOrigin = cfg.originDeviation !== undefined ? Number(cfg.originDeviation) : NaN;
  const hasOrigin = Number.isFinite(rawOrigin) && rawOrigin > -100 && rawOrigin < 100;

  if (!isValidOpticalTriplet(pitch, slope, platformCenter)) {
    return null;
  }

  // Prefer originDeviation (factory 0-deg straight-ahead center) so the 39<->0 seam sits at +-20 deg edges
  const center = hasOrigin ? rawOrigin : platformCenter;

  return {
    pitch,
    slope,
    center,
    originCenter: hasOrigin ? rawOrigin : undefined,
    platformCenter,
    deviceId: typeof cfg.deviceId === 'string' ? cfg.deviceId : undefined,
    deviceNumber: typeof cfg.deviceNumber === 'string' ? cfg.deviceNumber : undefined,
    source,
  };
}

function trySinglePipe(
  pipePath: string,
  timeoutMs: number
): Promise<DiscoveredDeviceCalibration | null> {
  return new Promise((resolve) => {
    let settled = false;
    let rawBuf = '';

    const finish = (result: DiscoveredDeviceCalibration | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        socket.destroy();
      } catch {
        // ignore
      }
      resolve(result);
    };

    const socket = net.connect(pipePath, () => {
      try {
        socket.write(OPENSTAGE_GET_DEVICE_REQ);
      } catch {
        finish(null);
      }
    });

    const timer = setTimeout(() => finish(null), timeoutMs);

    socket.on('data', (chunk: Buffer) => {
      rawBuf += chunk.toString('utf8');
      // Attempt direct JSON parse or embedded config extraction
      try {
        const trimmed = rawBuf.replace(/\0/g, '').trim();
        const parsed = JSON.parse(trimmed) as Record<string, unknown>;
        const extracted = extractConfigFromObject(parsed, 'openstage-pipe');
        if (extracted) {
          finish(extracted);
          return;
        }
      } catch {
        // Fallback regex scan in case of framing bytes around JSON
        const matches = rawBuf.match(/\{[^{}]*"lineNumber"\s*:\s*-?\d+(?:\.\d+)?[^{}]*\}/g);
        if (matches && matches.length > 0) {
          try {
            const cfgObj = JSON.parse(matches[matches.length - 1]) as Record<string, unknown>;
            const extracted = extractConfigFromObject(cfgObj, 'openstage-pipe');
            if (extracted) {
              finish(extracted);
              return;
            }
          } catch {
            // keep waiting until timeout
          }
        }
      }
    });

    socket.on('error', () => finish(null));
    socket.on('end', () => finish(null));
  });
}

export async function queryOpenstageNamedPipe(
  timeoutMs = 600
): Promise<DiscoveredDeviceCalibration | null> {
  if (process.platform !== 'win32') return null;
  for (const pipePath of PIPE_PATHS) {
    const res = await trySinglePipe(pipePath, timeoutMs);
    if (res) return res;
  }
  return null;
}

export function scanCubeviUnityLogs(): DiscoveredDeviceCalibration | null {
  try {
    const cubeviDir = path.join(os.homedir(), 'AppData', 'LocalLow', 'cubevi');
    if (!fs.existsSync(cubeviDir)) return null;

    const candidateLogs: { filePath: string; mtimeMs: number }[] = [];
    for (const entry of fs.readdirSync(cubeviDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const appDir = path.join(cubeviDir, entry.name);
      for (const logName of ['Player.log', 'Player-prev.log']) {
        const full = path.join(appDir, logName);
        try {
          if (fs.existsSync(full)) {
            const stat = fs.statSync(full);
            candidateLogs.push({ filePath: full, mtimeMs: stat.mtimeMs });
          }
        } catch {
          // ignore unreadable file
        }
      }
    }

    candidateLogs.sort((a, b) => b.mtimeMs - a.mtimeMs);

    const configRegex = /\{[^{}]*"lineNumber"\s*:\s*-?\d+(?:\.\d+)?[^{}]*\}/g;

    for (const item of candidateLogs) {
      try {
        const content = fs.readFileSync(item.filePath, 'utf8');
        const matches = content.match(configRegex);
        if (!matches || matches.length === 0) continue;

        for (let i = matches.length - 1; i >= 0; i--) {
          try {
            const parsed = JSON.parse(matches[i]) as Record<string, unknown>;
            const extracted = extractConfigFromObject(parsed, 'cubevi-log');
            if (extracted) {
              return extracted;
            }
          } catch {
            // continue scanning earlier matches
          }
        }
      } catch {
        // continue next log
      }
    }
  } catch {
    // ignore
  }
  return null;
}

export async function discoverCompanion1Calibration(): Promise<DiscoveredDeviceCalibration> {
  const fromPipe = await queryOpenstageNamedPipe(600);
  if (fromPipe) return fromPipe;

  const fromLog = scanCubeviUnityLogs();
  if (fromLog) return fromLog;

  return {
    pitch: DEFAULT_CALIBRATION.pitch,
    slope: DEFAULT_CALIBRATION.slope,
    center: DEFAULT_CALIBRATION.center,
    originCenter: 4.6481875,
    platformCenter: -0.6477275,
    source: 'default',
  };
}
