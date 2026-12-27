import http from 'http';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import zlib from 'zlib';
import { WebSocketServer, WebSocket } from 'ws';
import {
  LOCAL_SERVER_HOST,
  LOCAL_SERVER_PORT,
  EventPayload,
  PetRuntimeState,
  PET_STATES,
  PetState,
  WsServerMessage,
  WsClientMessage,
  InitSnapshot,
  SettingsPatch,
  AppSettings,
  DisplayInfo,
  HoloWindowRuntimeState,
  NowPlayingInfo,
  QuickAskSendPayload,
  QuickAskStateResponse,
  AgyHudStatusResponse,
  AgySessionDetailPayload,
  AgySessionDetailResponse,
  AgySessionReplyPayload,
  AgySessionReplyResponse,
  AgyManageSessionPayload,
  AgyManageSessionResponse,
} from '../src/shared/protocol';

export interface LocalServerCallbacks {
  getSnapshot: () => InitSnapshot;
  onEventReceived: (payload: EventPayload) => PetRuntimeState;
  onSettingsPatch: (patch: SettingsPatch) => AppSettings | void;
  getWindowState?: () => HoloWindowRuntimeState;
  getRendererDiagnostics?: () => Promise<unknown>;
  onQuickAskSend?: (payload: QuickAskSendPayload) => Promise<QuickAskStateResponse>;
  onQuickAskPoll?: (conversationId: string) => Promise<QuickAskStateResponse>;
  onTriggerWinVoice?: (payload?: {
    target?: 'quick-ask' | 'session';
  }) => Promise<{ ok: boolean; triggerMs?: number; elapsedMs?: number; error?: string }>;
  onGetAgyHudStatus?: () => Promise<AgyHudStatusResponse>;
  onGetAgySessionDetail?: (payload: AgySessionDetailPayload) => Promise<AgySessionDetailResponse>;
  onAgySessionReply?: (payload: AgySessionReplyPayload) => Promise<AgySessionReplyResponse>;
  onManageAgySession?: (payload: AgyManageSessionPayload) => Promise<AgyManageSessionResponse>;
  onTestSpectrumTone?: (payload: Record<string, unknown>) => Promise<unknown>;
  onUiOverlayAction?: (payload: Record<string, unknown>) => Promise<unknown>;
  onCaptureHoloScreenshot?: (targetPath?: string) => Promise<{ ok: boolean; path?: string; width?: number; height?: number; error?: string }>;
  onNowPlayingOverride?: (override: Partial<NowPlayingInfo> | null) => NowPlayingInfo;
  onTriggerRandomShowcase?: () => Promise<unknown>;
  onOpenContextMenu?: (x: number, y: number) => Promise<unknown>;
  onRebindAudioLoopback?: () => Promise<unknown>;
  onGetLocalModelPresets?: () => unknown;
  onApplyModelPresetOrPath?: (payload: { presetId?: string; filePath?: string }) => unknown;
  onSetCustomBackgroundPath?: (payload: { filePath?: string | null }) => unknown;
  onSnapDisplay?: (target: number | 'c1' | 'auto') => {
    ok: boolean;
    display?: DisplayInfo;
    message: string;
  };
  onSimulateC1Unplug?: (unplugged: boolean) => {
    ok: boolean;
    simulatedUnplugged: boolean;
    settings: AppSettings;
    displays: DisplayInfo[];
    windowState: HoloWindowRuntimeState;
  };
}

const MAX_EVENT_BODY_BYTES = 4 * 1024 * 1024;
const LOCALHOST_ORIGIN_RE = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i;
const TOKEN_HEX_RE = /^[0-9a-f]{12}$/;
const PLAYMATE_PUBLIC_DIR = path.resolve('C:\\Program Files\\PlayMate\\resources\\public');

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

/**
 * Valid 1x1 opaque white RGBA PNG used as fallback when MMD .pmx models reference
 * built-in MikuMikuDance default toon textures (toon01.bmp..toon10.bmp / toon_defo.bmp)
 * not copied into the model folder.
 */
const ONE_BY_ONE_WHITE_PNG: Buffer = (() => {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8;
  ihdr[9] = 6; // RGBA
  const rawPixel = Buffer.from([0, 255, 255, 255, 255]); // filter=0, RGBA=white
  const idat = zlib.deflateSync(rawPixel);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
})();

function getMimeForExt(ext: string): string {
  switch (ext) {
    case '.glb':
    case '.vrm':
    case '.vrma':
      return 'model/gltf-binary';
    case '.gltf':
    case '.json':
      return 'application/json; charset=utf-8';
    case '.png':
    case '.spa':
    case '.sph':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.webp':
      return 'image/webp';
    case '.gif':
      return 'image/gif';
    case '.bmp':
      return 'image/bmp';
    case '.mp4':
      return 'video/mp4';
    case '.webm':
      return 'video/webm';
    case '.mov':
      return 'video/quicktime';
    case '.tga':
    case '.pmx':
    case '.pmd':
    case '.vmd':
    default:
      return 'application/octet-stream';
  }
}

const IMAGE_FALLBACK_EXTS = new Set([
  '.bmp',
  '.png',
  '.jpg',
  '.jpeg',
  '.spa',
  '.sph',
  '.tga',
  '.webp',
]);

export class LocalEventServer {
  private httpServer: http.Server | null = null;
  private wss: WebSocketServer | null = null;
  private modelRegistry = new Map<string, string>();
  private fileToToken = new Map<string, string>();
  private dirRegistry = new Map<string, string>();
  private dirToToken = new Map<string, string>();
  private modelsLibraryDir: string | null = null;
  private activePort = LOCAL_SERVER_PORT;
  private startedAt = Date.now();
  private callbacks: LocalServerCallbacks;

  constructor(callbacks: LocalServerCallbacks) {
    this.callbacks = callbacks;
  }

  public setModelsLibraryDir(dirPath: string | null): void {
    this.modelsLibraryDir = dirPath ? path.resolve(dirPath) : null;
  }

  public isAllowedOrigin(origin: string | undefined): boolean {
    if (!origin) {
      return true;
    }
    if (origin === 'null' || origin.startsWith('file://') || origin.startsWith('app://')) {
      return true;
    }
    return LOCALHOST_ORIGIN_RE.test(origin);
  }

  public registerModelFile(filePath: string): { url: string; name: string } {
    const resolved = path.resolve(filePath);
    const baseName = path.basename(resolved).replace(/\.\.+/g, '.');
    let token = this.fileToToken.get(resolved);
    if (!token) {
      token = crypto.randomBytes(6).toString('hex');
      this.fileToToken.set(resolved, token);
      this.modelRegistry.set(token, resolved);
    }
    const safeName = encodeURIComponent(baseName);
    return {
      url: `http://${LOCAL_SERVER_HOST}:${this.activePort}/models/${token}/${safeName}`,
      name: baseName,
    };
  }

  /**
   * Registers an entire character folder (e.g. for MMD .pmx + relative textures tex/*.png, *.tga, *.spa)
   * confined strictly to dirPath.
   */
  public registerModelDirectory(
    dirPath: string,
    entryRelPath: string
  ): { url: string; dirUrl: string; token: string } {
    const resolvedDir = path.resolve(dirPath);
    let token = this.dirToToken.get(resolvedDir);
    if (!token) {
      token = crypto.randomBytes(6).toString('hex');
      this.dirToToken.set(resolvedDir, token);
      this.dirRegistry.set(token, resolvedDir);
    }
    const encodedRel = entryRelPath
      .split(/[\\/]+/)
      .filter(Boolean)
      .map((seg) => encodeURIComponent(seg))
      .join('/');
    const dirUrl = `http://${LOCAL_SERVER_HOST}:${this.activePort}/model-dir/${token}/`;
    return {
      url: `${dirUrl}${encodedRel}`,
      dirUrl,
      token,
    };
  }

  public start(port = LOCAL_SERVER_PORT): Promise<void> {
    this.activePort = port;
    return new Promise((resolve, reject) => {
      this.httpServer = http.createServer((req, res) => {
        this.handleHttp(req, res);
      });

      this.wss = new WebSocketServer({
        server: this.httpServer,
        verifyClient: (info, cb) => {
          const origin = info.origin ?? info.req.headers.origin;
          if (this.isAllowedOrigin(origin)) {
            cb(true);
          } else {
            cb(false, 403, 'Forbidden Origin');
          }
        },
      });
      this.wss.on('error', () => {
        // Handled via httpServer error listener
      });

      this.wss.on('connection', (ws: WebSocket) => {
        const snapshot = this.callbacks.getSnapshot();
        this.sendToClient(ws, { type: 'init', payload: snapshot });

        ws.on('message', (raw) => {
          try {
            const msg = JSON.parse(raw.toString('utf8')) as WsClientMessage;
            if (msg.type === 'update_settings' && msg.payload) {
              this.callbacks.onSettingsPatch(msg.payload);
            } else if (msg.type === 'trigger_event' && msg.payload) {
              this.callbacks.onEventReceived(msg.payload);
            }
          } catch {
            // Ignore malformed client WS messages
          }
        });
      });

      this.httpServer.on('error', (err) => {
        reject(err);
      });

      this.httpServer.listen(this.activePort, LOCAL_SERVER_HOST, () => {
        this.startedAt = Date.now();
        resolve();
      });
    });
  }

  public stop(): Promise<void> {
    return new Promise((resolve) => {
      if (this.wss) {
        for (const client of this.wss.clients) {
          client.close();
        }
        this.wss.close();
        this.wss = null;
      }
      if (this.httpServer) {
        this.httpServer.close(() => resolve());
        this.httpServer = null;
      } else {
        resolve();
      }
    });
  }

  public broadcast(message: WsServerMessage): void {
    if (!this.wss) return;
    const encoded = JSON.stringify(message);
    for (const client of this.wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(encoded);
      }
    }
  }

  private sendToClient(ws: WebSocket, message: WsServerMessage): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(message));
    }
  }

  private setCorsHeaders(req: http.IncomingMessage, res: http.ServerResponse): void {
    const origin = req.headers.origin;
    if (origin && this.isAllowedOrigin(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    }
  }

  private sendJson(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    status: number,
    body: unknown,
    extraHeaders?: http.OutgoingHttpHeaders
  ): void {
    if (res.writableEnded) return;
    this.setCorsHeaders(req, res);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      ...extraHeaders,
    });
    res.end(JSON.stringify(body));
  }

  private resolveSafeSubpath(rootDir: string, rawSegments: string[]): string | null {
    const cleanParts: string[] = [];
    for (const rawSeg of rawSegments) {
      if (!rawSeg) continue;
      let decoded: string;
      try {
        decoded = decodeURIComponent(rawSeg);
      } catch {
        return null;
      }
      if (decoded.includes('\0')) return null;
      // Normalize embedded Windows backslashes from PMX texture references
      const subParts = decoded.split(/[\\/]+/).filter(Boolean);
      for (const sp of subParts) {
        if (sp === '..' || sp === '.') return null;
        cleanParts.push(sp);
      }
    }
    if (cleanParts.length === 0) return null;
    const resolved = path.resolve(rootDir, ...cleanParts);
    if (!resolved.startsWith(rootDir + path.sep)) {
      return null;
    }
    return resolved;
  }

  private streamStaticFile(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    filePath: string,
    allowMissingImageFallback = false
  ): void {
    const ext = path.extname(filePath).toLowerCase();
    let stat: fs.Stats | null = null;
    try {
      if (fs.existsSync(filePath)) {
        const st = fs.statSync(filePath);
        if (st.isFile()) stat = st;
      }
    } catch {
      stat = null;
    }

    if (!stat) {
      if (allowMissingImageFallback && IMAGE_FALLBACK_EXTS.has(ext)) {
        // Return 1x1 white PNG for missing MMD built-in toon01..toon10.bmp / toon_defo.bmp
        this.setCorsHeaders(req, res);
        res.writeHead(200, {
          'Content-Type': 'image/png',
          'Content-Length': ONE_BY_ONE_WHITE_PNG.length,
        });
        res.end(ONE_BY_ONE_WHITE_PNG);
        return;
      }
      this.sendJson(req, res, 404, { ok: false, error: 'File not found' });
      return;
    }

    this.setCorsHeaders(req, res);
    const mime = getMimeForExt(ext);
    const fileSize = stat.size;
    const rangeHeader = req.headers.range;

    if (rangeHeader && fileSize > 0) {
      const m = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
      if (m) {
        const start = m[1] ? parseInt(m[1], 10) : 0;
        const end = m[2] ? Math.min(fileSize - 1, parseInt(m[2], 10)) : fileSize - 1;
        if (start >= 0 && start <= end && start < fileSize) {
          res.writeHead(206, {
            'Content-Type': mime,
            'Content-Range': `bytes ${start}-${end}/${fileSize}`,
            'Accept-Ranges': 'bytes',
            'Content-Length': end - start + 1,
          });
          const stream = fs.createReadStream(filePath, { start, end });
          stream.on('error', () => {
            if (!res.writableEnded) res.end();
          });
          stream.pipe(res);
          return;
        }
      }
    }

    res.writeHead(200, {
      'Content-Type': mime,
      'Content-Length': fileSize,
      'Accept-Ranges': 'bytes',
    });
    const stream = fs.createReadStream(filePath);
    stream.on('error', () => {
      if (!res.writableEnded) res.end();
    });
    stream.pipe(res);
  }

  private handleHttp(req: http.IncomingMessage, res: http.ServerResponse): void {
    const origin = req.headers.origin;
    if (!this.isAllowedOrigin(origin)) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'Forbidden origin' }));
      return;
    }

    const method = (req.method || 'GET').toUpperCase();
    const urlStr = req.url || '/';
    const parsedUrl = new URL(urlStr, `http://${LOCAL_SERVER_HOST}:${LOCAL_SERVER_PORT}`);
    const pathname = parsedUrl.pathname;

    if (method === 'OPTIONS') {
      this.setCorsHeaders(req, res);
      res.writeHead(204);
      res.end();
      return;
    }

    if (method === 'GET' && pathname === '/health') {
      this.sendJson(req, res, 200, {
        ok: true,
        service: 'kemi-holo',
        host: LOCAL_SERVER_HOST,
        port: LOCAL_SERVER_PORT,
        uptimeSec: Math.floor((Date.now() - this.startedAt) / 1000),
        wsClients: this.wss ? this.wss.clients.size : 0,
      });
      return;
    }

    if (method === 'GET' && pathname === '/state') {
      const snapshot = this.callbacks.getSnapshot();
      this.sendJson(req, res, 200, snapshot);
      return;
    }

    if (method === 'GET' && pathname === '/window-state') {
      const snapshot = this.callbacks.getSnapshot();
      const windowState = this.callbacks.getWindowState ? this.callbacks.getWindowState() : null;
      if (this.callbacks.getRendererDiagnostics) {
        this.callbacks
          .getRendererDiagnostics()
          .then((rendererDiagnostics) => {
            this.sendJson(req, res, 200, {
              ok: true,
              windowState,
              rendererDiagnostics,
              settings: snapshot.settings,
              displays: snapshot.displays,
            });
          })
          .catch(() => {
            this.sendJson(req, res, 200, {
              ok: true,
              windowState,
              rendererDiagnostics: null,
              settings: snapshot.settings,
              displays: snapshot.displays,
            });
          });
        return;
      }
      this.sendJson(req, res, 200, {
        ok: true,
        windowState,
        settings: snapshot.settings,
        displays: snapshot.displays,
      });
      return;
    }

    const readJsonBody = (onBody: (parsed: Record<string, unknown>) => void): void => {
      const chunks: Buffer[] = [];
      let totalBytes = 0;
      let tooLarge = false;

      req.on('data', (chunk: Buffer) => {
        if (tooLarge) return;
        totalBytes += chunk.length;
        if (totalBytes > MAX_EVENT_BODY_BYTES) {
          tooLarge = true;
          req.pause();
          res.on('finish', () => {
            req.destroy();
          });
          this.sendJson(
            req,
            res,
            413,
            { ok: false, error: 'Payload too large' },
            { Connection: 'close' }
          );
          return;
        }
        chunks.push(chunk);
      });

      req.on('end', () => {
        if (tooLarge) return;
        try {
          const body = Buffer.concat(chunks).toString('utf8');
          const parsed = body.trim() ? (JSON.parse(body) as Record<string, unknown>) : {};
          onBody(parsed);
        } catch (err) {
          this.sendJson(req, res, 400, {
            ok: false,
            error: err instanceof Error ? err.message : 'Invalid JSON',
          });
        }
      });
    };

    if (method === 'POST' && pathname === '/settings') {
      readJsonBody((parsed) => {
        const updated = this.callbacks.onSettingsPatch(parsed as SettingsPatch);
        const snapshot = this.callbacks.getSnapshot();
        const windowState = this.callbacks.getWindowState ? this.callbacks.getWindowState() : null;
        this.sendJson(req, res, 200, {
          ok: true,
          settings: updated ?? snapshot.settings,
          windowState,
        });
      });
      return;
    }

    if (method === 'POST' && pathname === '/snap-display') {
      readJsonBody((parsed) => {
        if (!this.callbacks.onSnapDisplay) {
          this.sendJson(req, res, 501, { ok: false, error: 'Snap handler unavailable' });
          return;
        }
        const rawTarget = parsed.displayId;
        const target: number | 'c1' | 'auto' =
          rawTarget === 'c1' || rawTarget === 'auto'
            ? rawTarget
            : typeof rawTarget === 'number'
              ? rawTarget
              : Number(rawTarget);
        const result = this.callbacks.onSnapDisplay(target);
        const snapshot = this.callbacks.getSnapshot();
        const windowState = this.callbacks.getWindowState ? this.callbacks.getWindowState() : null;
        this.sendJson(req, res, result.ok ? 200 : 404, {
          ...result,
          settings: snapshot.settings,
          displays: snapshot.displays,
          windowState,
        });
      });
      return;
    }

    if (method === 'POST' && pathname === '/simulate-c1-unplug') {
      readJsonBody((parsed) => {
        if (!this.callbacks.onSimulateC1Unplug) {
          this.sendJson(req, res, 501, { ok: false, error: 'Simulate handler unavailable' });
          return;
        }
        const unplugged = Boolean(parsed.unplugged);
        const result = this.callbacks.onSimulateC1Unplug(unplugged);
        this.sendJson(req, res, 200, result);
      });
      return;
    }

    if (method === 'POST' && pathname === '/quick-ask') {
      readJsonBody((parsed) => {
        if (!this.callbacks.onQuickAskSend) {
          this.sendJson(req, res, 501, { ok: false, error: 'Quick-Ask handler unavailable' });
          return;
        }
        const text = typeof parsed.text === 'string' ? parsed.text : '';
        const conversationId =
          typeof parsed.conversationId === 'string' ? parsed.conversationId : null;
        const model = typeof parsed.model === 'string' ? parsed.model : undefined;
        const useRoleCard = typeof parsed.useRoleCard === 'boolean' ? parsed.useRoleCard : false;
        const characterName =
          typeof parsed.characterName === 'string' ? parsed.characterName : null;
        this.callbacks
          .onQuickAskSend({ text, conversationId, model, useRoleCard, characterName })
          .then((result) => this.sendJson(req, res, result.ok ? 200 : 502, result))
          .catch((err) =>
            this.sendJson(req, res, 500, {
              ok: false,
              conversationId,
              model: model || 'gemini-helium-medium',
              runState: 'RUN_STATE_IDLE',
              messages: [],
              error: err instanceof Error ? err.message : String(err),
            })
          );
      });
      return;
    }

    if (method === 'POST' && pathname === '/trigger-win-voice') {
      readJsonBody((parsed) => {
        if (!this.callbacks.onTriggerWinVoice) {
          this.sendJson(req, res, 501, {
            ok: false,
            error: 'Windows 11 Voice Typing handler unavailable',
          });
          return;
        }
        const target =
          parsed.target === 'session'
            ? 'session'
            : parsed.target === 'quick-ask'
              ? 'quick-ask'
              : undefined;
        this.callbacks
          .onTriggerWinVoice({ target })
          .then((result) => this.sendJson(req, res, result.ok ? 200 : 500, result))
          .catch((err) =>
            this.sendJson(req, res, 500, {
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            })
          );
      });
      return;
    }

    if (method === 'GET' && pathname === '/agy-session-detail') {
      if (!this.callbacks.onGetAgySessionDetail) {
        this.sendJson(req, res, 501, { ok: false, error: 'AGY session detail unavailable' });
        return;
      }
      const conversationId = parsedUrl.searchParams.get('conversationId') || '';
      const deviceId = parsedUrl.searchParams.get('deviceId') || '';
      const isLocalParam = parsedUrl.searchParams.get('isLocal');
      const isLocal = isLocalParam === null ? true : isLocalParam !== '0' && isLocalParam !== 'false';
      this.callbacks
        .onGetAgySessionDetail({ conversationId, deviceId, isLocal })
        .then((result) => this.sendJson(req, res, result.ok ? 200 : 404, result))
        .catch((err) =>
          this.sendJson(req, res, 500, {
            ok: false,
            conversationId,
            isLocal,
            runState: 'RUN_STATE_IDLE',
            messages: [],
            error: err instanceof Error ? err.message : String(err),
          })
        );
      return;
    }

    if (method === 'POST' && pathname === '/agy-session-reply') {
      readJsonBody((parsed) => {
        if (!this.callbacks.onAgySessionReply) {
          this.sendJson(req, res, 501, { ok: false, error: 'AGY session reply unavailable' });
          return;
        }
        const conversationId = typeof parsed.conversationId === 'string' ? parsed.conversationId : '';
        const deviceId = typeof parsed.deviceId === 'string' ? parsed.deviceId : null;
        const isLocal = parsed.isLocal !== false;
        const text = typeof parsed.text === 'string' ? parsed.text : '';
        this.callbacks
          .onAgySessionReply({ conversationId, deviceId, isLocal, text })
          .then((result) => this.sendJson(req, res, result.ok ? 200 : 502, result))
          .catch((err) =>
            this.sendJson(req, res, 500, {
              ok: false,
              conversationId,
              runState: 'RUN_STATE_IDLE',
              error: err instanceof Error ? err.message : String(err),
            })
          );
      });
      return;
    }

    if (method === 'POST' && pathname === '/agy-session-manage') {
      readJsonBody((parsed) => {
        if (!this.callbacks.onManageAgySession) {
          this.sendJson(req, res, 501, { ok: false, message: 'AGY session manage unavailable' });
          return;
        }
        const actionRaw = String(parsed.action || '').trim().toLowerCase();
        const action =
          actionRaw === 'archive' || actionRaw === 'unarchive' || actionRaw === 'delete'
            ? actionRaw
            : ('archive' as const);
        const conversationId = typeof parsed.conversationId === 'string' ? parsed.conversationId : '';
        const deviceId = typeof parsed.deviceId === 'string' ? parsed.deviceId : null;
        const isLocal = parsed.isLocal !== false;
        this.callbacks
          .onManageAgySession({ action, conversationId, deviceId, isLocal })
          .then((result) => this.sendJson(req, res, result.ok ? 200 : 502, result))
          .catch((err) =>
            this.sendJson(req, res, 500, {
              ok: false,
              message: err instanceof Error ? err.message : String(err),
            })
          );
      });
      return;
    }

    if (method === 'GET' && pathname === '/agy-hud-status') {
      if (!this.callbacks.onGetAgyHudStatus) {
        this.sendJson(req, res, 501, { ok: false, error: 'AGY HUD status handler unavailable' });
        return;
      }
      this.callbacks
        .onGetAgyHudStatus()
        .then((result) => this.sendJson(req, res, 200, result))
        .catch((err) =>
          this.sendJson(req, res, 500, {
            ok: false,
            lsConnected: false,
            quotas: [],
            conversations: [],
            updatedAt: Date.now(),
            error: err instanceof Error ? err.message : String(err),
          })
        );
      return;
    }

    if (method === 'POST' && pathname === '/test-spectrum-tone') {
      readJsonBody((parsed) => {
        if (!this.callbacks.onTestSpectrumTone) {
          this.sendJson(req, res, 501, { ok: false, error: 'Spectrum tone test handler unavailable' });
          return;
        }
        this.callbacks
          .onTestSpectrumTone(parsed)
          .then((result) => this.sendJson(req, res, 200, { ok: true, result }))
          .catch((err) =>
            this.sendJson(req, res, 500, {
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            })
          );
      });
      return;
    }

    if (method === 'POST' && pathname === '/ui-overlay') {
      readJsonBody((parsed) => {
        if (!this.callbacks.onUiOverlayAction) {
          this.sendJson(req, res, 501, { ok: false, error: 'UI overlay handler unavailable' });
          return;
        }
        this.callbacks
          .onUiOverlayAction(parsed)
          .then((result) => this.sendJson(req, res, 200, { ok: true, result }))
          .catch((err) =>
            this.sendJson(req, res, 500, {
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            })
          );
      });
      return;
    }

    if (method === 'POST' && pathname === '/capture-holo-screenshot') {
      readJsonBody((parsed) => {
        if (!this.callbacks.onCaptureHoloScreenshot) {
          this.sendJson(req, res, 501, { ok: false, error: 'Screenshot capture unavailable' });
          return;
        }
        const outPath = typeof parsed.path === 'string' ? parsed.path : undefined;
        this.callbacks
          .onCaptureHoloScreenshot(outPath)
          .then((result) => this.sendJson(req, res, result.ok ? 200 : 500, result))
          .catch((err) =>
            this.sendJson(req, res, 500, {
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            })
          );
      });
      return;
    }

    if (method === 'GET' && pathname === '/quick-ask-poll') {
      if (!this.callbacks.onQuickAskPoll) {
        this.sendJson(req, res, 501, { ok: false, error: 'Quick-Ask poll unavailable' });
        return;
      }
      const convId = parsedUrl.searchParams.get('conversationId') || '';
      this.callbacks
        .onQuickAskPoll(convId)
        .then((result) => this.sendJson(req, res, result.ok ? 200 : 404, result))
        .catch((err) =>
          this.sendJson(req, res, 500, {
            ok: false,
            conversationId: convId,
            model: 'gemini-helium-medium',
            runState: 'RUN_STATE_IDLE',
            messages: [],
            error: err instanceof Error ? err.message : String(err),
          })
        );
      return;
    }

    if (method === 'POST' && pathname === '/now-playing-override') {
      readJsonBody((parsed) => {
        if (!this.callbacks.onNowPlayingOverride) {
          this.sendJson(req, res, 501, { ok: false, error: 'Now-playing override unavailable' });
          return;
        }
        const clear = parsed.clear === true || parsed.override === null;
        const next = this.callbacks.onNowPlayingOverride(
          clear ? null : ((parsed.override as Partial<NowPlayingInfo>) ?? (parsed as Partial<NowPlayingInfo>))
        );
        this.sendJson(req, res, 200, { ok: true, nowPlaying: next });
      });
      return;
    }

    if (method === 'POST' && pathname === '/trigger-random-showcase') {
      if (!this.callbacks.onTriggerRandomShowcase) {
        this.sendJson(req, res, 501, { ok: false, error: 'Showcase handler unavailable' });
        return;
      }
      this.callbacks
        .onTriggerRandomShowcase()
        .then((chosen) => this.sendJson(req, res, 200, { ok: true, chosen }))
        .catch((err) =>
          this.sendJson(req, res, 500, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          })
        );
      return;
    }

    if (method === 'GET' && pathname === '/local-model-presets') {
      if (!this.callbacks.onGetLocalModelPresets) {
        this.sendJson(req, res, 501, { ok: false, error: 'Presets handler unavailable' });
        return;
      }
      this.sendJson(req, res, 200, { ok: true, presets: this.callbacks.onGetLocalModelPresets() });
      return;
    }

    if (method === 'POST' && pathname === '/apply-model-preset') {
      readJsonBody((parsed) => {
        if (!this.callbacks.onApplyModelPresetOrPath) {
          this.sendJson(req, res, 501, { ok: false, error: 'Apply model handler unavailable' });
          return;
        }
        const presetId = typeof parsed.presetId === 'string' ? parsed.presetId : undefined;
        const filePath = typeof parsed.filePath === 'string' ? parsed.filePath : undefined;
        const result = this.callbacks.onApplyModelPresetOrPath({ presetId, filePath });
        this.sendJson(req, res, 200, result);
      });
      return;
    }

    if (method === 'POST' && pathname === '/set-custom-background') {
      readJsonBody((parsed) => {
        if (!this.callbacks.onSetCustomBackgroundPath) {
          this.sendJson(req, res, 501, { ok: false, error: 'Custom background handler unavailable' });
          return;
        }
        const filePath = typeof parsed.filePath === 'string' ? parsed.filePath : null;
        const result = this.callbacks.onSetCustomBackgroundPath({ filePath });
        this.sendJson(req, res, 200, result);
      });
      return;
    }

    if (method === 'POST' && pathname === '/rebind-audio') {
      if (!this.callbacks.onRebindAudioLoopback) {
        this.sendJson(req, res, 501, { ok: false, error: 'Audio rebind handler unavailable' });
        return;
      }
      this.callbacks
        .onRebindAudioLoopback()
        .then((result) => this.sendJson(req, res, 200, { ok: true, result }))
        .catch((err) =>
          this.sendJson(req, res, 500, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          })
        );
      return;
    }

    if (method === 'POST' && pathname === '/open-context-menu') {
      readJsonBody((parsed) => {
        if (!this.callbacks.onOpenContextMenu) {
          this.sendJson(req, res, 501, { ok: false, error: 'Context menu handler unavailable' });
          return;
        }
        const x = typeof parsed.x === 'number' ? parsed.x : 120;
        const y = typeof parsed.y === 'number' ? parsed.y : 220;
        this.callbacks
          .onOpenContextMenu(x, y)
          .then((diag) => this.sendJson(req, res, 200, { ok: true, contextMenu: diag }))
          .catch((err) =>
            this.sendJson(req, res, 500, {
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            })
          );
      });
      return;
    }

    if (method === 'POST' && pathname === '/event') {
      readJsonBody((rawParsed) => {
        const parsed = rawParsed as EventPayload;
        if (parsed.state && !PET_STATES.includes(parsed.state as PetState)) {
          this.sendJson(req, res, 400, {
            ok: false,
            error: `Invalid state "${parsed.state}". Valid states: ${PET_STATES.join(', ')}`,
          });
          return;
        }
        const updated = this.callbacks.onEventReceived({
          source: 'agy-hook',
          ...parsed,
        });
        this.sendJson(req, res, 200, { ok: true, petState: updated });
      });
      return;
    }

    // 1. Single registered model/motion file: /models/<token>/<filename>
    if (method === 'GET' && pathname.startsWith('/models/')) {
      const parts = pathname.split('/').filter(Boolean);
      if (parts.length < 2 || parts.length > 3) {
        this.sendJson(req, res, 400, { ok: false, error: 'Invalid model path' });
        return;
      }

      const token = parts[1];
      if (!TOKEN_HEX_RE.test(token)) {
        this.sendJson(req, res, 400, { ok: false, error: 'Invalid model token' });
        return;
      }

      if (parts[2] !== undefined) {
        let decodedName: string;
        try {
          decodedName = decodeURIComponent(parts[2]);
        } catch {
          this.sendJson(req, res, 400, { ok: false, error: 'Invalid filename encoding' });
          return;
        }
        if (
          !decodedName ||
          decodedName.includes('..') ||
          decodedName.includes('/') ||
          decodedName.includes('\\') ||
          decodedName.includes('\0') ||
          path.basename(decodedName) !== decodedName
        ) {
          this.sendJson(req, res, 400, { ok: false, error: 'Invalid model filename' });
          return;
        }
      }

      const filePath = this.modelRegistry.get(token);
      if (!filePath) {
        this.sendJson(req, res, 404, { ok: false, error: 'Model not found' });
        return;
      }
      this.streamStaticFile(req, res, filePath, false);
      return;
    }

    // 2. Directory-scoped model serving (MMD .pmx + sub-textures): /model-dir/<token>/<rel-path...>
    if (method === 'GET' && pathname.startsWith('/model-dir/')) {
      const parts = pathname.split('/').filter(Boolean); // ['model-dir', token, ...rel]
      if (parts.length < 3) {
        this.sendJson(req, res, 400, { ok: false, error: 'Invalid model-dir path' });
        return;
      }
      const token = parts[1];
      if (!TOKEN_HEX_RE.test(token)) {
        this.sendJson(req, res, 400, { ok: false, error: 'Invalid directory token' });
        return;
      }
      const rootDir = this.dirRegistry.get(token);
      if (!rootDir) {
        this.sendJson(req, res, 404, { ok: false, error: 'Registered model directory not found' });
        return;
      }
      const resolvedFile = this.resolveSafeSubpath(rootDir, parts.slice(2));
      if (!resolvedFile) {
        this.sendJson(req, res, 403, { ok: false, error: 'Forbidden model-dir subpath' });
        return;
      }
      this.streamStaticFile(req, res, resolvedFile, true);
      return;
    }

    // 3. Bundled High-Aesthetic VRM library: /library/<rel-path...>
    if (method === 'GET' && pathname.startsWith('/library/')) {
      if (!this.modelsLibraryDir || !fs.existsSync(this.modelsLibraryDir)) {
        this.sendJson(req, res, 404, { ok: false, error: 'Models library not available' });
        return;
      }
      const parts = pathname.split('/').filter(Boolean); // ['library', ...rel]
      const resolvedFile = this.resolveSafeSubpath(this.modelsLibraryDir, parts.slice(1));
      if (!resolvedFile) {
        this.sendJson(req, res, 403, { ok: false, error: 'Forbidden library subpath' });
        return;
      }
      this.streamStaticFile(req, res, resolvedFile, false);
      return;
    }

    // 4. Local PlayMate .vmd 7-state motions: /playmate-vmd/<rel-path...>
    if (method === 'GET' && pathname.startsWith('/playmate-vmd/')) {
      if (!fs.existsSync(PLAYMATE_PUBLIC_DIR)) {
        this.sendJson(req, res, 404, { ok: false, error: 'Local PlayMate motions not installed' });
        return;
      }
      const parts = pathname.split('/').filter(Boolean); // ['playmate-vmd', ...rel]
      const resolvedFile = this.resolveSafeSubpath(PLAYMATE_PUBLIC_DIR, parts.slice(1));
      if (!resolvedFile || path.extname(resolvedFile).toLowerCase() !== '.vmd') {
        this.sendJson(req, res, 403, { ok: false, error: 'Forbidden VMD path' });
        return;
      }
      this.streamStaticFile(req, res, resolvedFile, false);
      return;
    }

    this.sendJson(req, res, 404, { ok: false, error: 'Not found' });
  }
}
