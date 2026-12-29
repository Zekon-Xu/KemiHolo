import './styles.css';
import {
  CURSOR_TRAIL_PRESET_SWATCHES,
  installGlobalTactileButtons,
} from '../holo/interactivePolish';
import {
  AgentCompletionFeedbackMode,
  AgyExecutableDiscovery,
  AgyPlanTier,
  AgyStatus,
  AppSettings,
  BackgroundMode,
  CalibrationConfig,
  CursorTrailMode,
  DEFAULT_APP_SETTINGS,
  DEFAULT_CALIBRATION,
  DEFAULT_PET_STATE,
  DEFAULT_STUDIO_LIGHTING,
  DisplayInfo,
  EventPayload,
  HudClickActionMode,
  KemiElectronAPI,
  LOCAL_SERVER_HTTP_URL,
  LOCAL_SERVER_WS_URL,
  LocalModelPreset,
  NowPlayingInfo,
  OrientationMode,
  PetRuntimeState,
  PetState,
  RenderMode,
  SettingsPatch,
  STUDIO_LIGHTING_PRESETS,
  StudioLightChannel,
  StudioLightingPresetId,
  ToonShadingMode,
  WidgetSizePreset,
  WindowMode,
  WsServerMessage,
} from '../shared/protocol';

declare global {
  interface Window {
    kemiAPI?: KemiElectronAPI;
  }
}

interface StateMeta {
  id: PetState;
  label: string;
  desc: string;
  icon: string;
}

const STATE_METAS: StateMeta[] = [
  { id: 'idle', label: '待机 Idle', desc: '呼吸悬浮 · 眨眼摇尾', icon: '✨' },
  { id: 'thinking', label: '思考 Thinking', desc: '旋转星标 ✦ · 粒子聚合', icon: '✦' },
  { id: 'working', label: '工作中 Working', desc: '全息键盘 · 急速敲码', icon: '⌨️' },
  { id: 'subagents', label: '多代理 Subagents', desc: '星灵环绕 · 多层景深', icon: '🪐' },
  { id: 'waiting_input', label: '等待输入 Input', desc: '破屏前倾 · 大问号 ?', icon: '❓' },
  { id: 'error', label: '报错自闭 Error', desc: '抱头颤抖 · 感叹号 !', icon: '❗' },
  { id: 'celebrate', label: '任务完成 Celebrate', desc: '欢呼跳跃 · 星光礼花', icon: '🎉' },
];

let settings: AppSettings = {
  ...DEFAULT_APP_SETTINGS,
  calibration: { ...DEFAULT_CALIBRATION },
  studioLighting: {
    ...DEFAULT_STUDIO_LIGHTING,
    frontLight: { ...DEFAULT_STUDIO_LIGHTING.frontLight },
    leftLight: { ...DEFAULT_STUDIO_LIGHTING.leftLight },
    rightLight: { ...DEFAULT_STUDIO_LIGHTING.rightLight },
    backLight: { ...DEFAULT_STUDIO_LIGHTING.backLight },
  },
};
let petState: PetRuntimeState = { ...DEFAULT_PET_STATE };
let displays: DisplayInfo[] = [];
let agyStatus: AgyStatus = { connected: false, lastEventAt: null, pluginInstalled: false };
let detectedPlanName: string | null = null;
let detectedPlanTier: AgyPlanTier | null = null;
let nowPlaying: NowPlayingInfo = { playing: false, player: '', title: '', artist: '', updatedAt: 0 };
let localPresets: LocalModelPreset[] = [];
let galleryTab: 'pmx' | 'playmate' = 'pmx';
let gallerySearch = '';
let wsConnected = false;
let ws: WebSocket | null = null;
let toastTimer: number | null = null;
let agyDiscovery: AgyExecutableDiscovery | null = null;
let agyExeSelectSig = '';

function escapeHtmlText(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

async function refreshAgyDiscovery(): Promise<void> {
  if (!window.kemiAPI?.discoverAgyExecutables) return;
  try {
    agyDiscovery = await window.kemiAPI.discoverAgyExecutables();
  } catch {
    // keep previous discovery
  }
  syncAgyExeSelectorUI();
}

function syncAgyExeSelectorUI(): void {
  const sel = document.getElementById('select-agy-exe') as HTMLSelectElement | null;
  const hint = document.getElementById('agy-exe-hint');
  if (!sel) return;
  const candidates = agyDiscovery?.candidates ?? [];
  const autoPath = candidates[0]?.path ?? '';
  const configured = (settings.agyExecutablePath || '').trim();
  const options: Array<{ value: string; label: string }> = [
    {
      value: '',
      label: `✨ 自动默认（官方原生：${autoPath || (agyDiscovery ? '未检测到' : '检测中…')}）`,
    },
    ...candidates.map((c) => ({ value: c.path, label: c.label })),
  ];
  const matched = configured
    ? options.find((o) => o.value && o.value.toLowerCase() === configured.toLowerCase())
    : options[0];
  if (configured && !matched) {
    options.push({ value: configured, label: `📂 自定义 · ${configured}` });
  }
  const selectedValue = configured ? (matched?.value ?? configured) : '';
  const sig = JSON.stringify([options, selectedValue]);
  if (sig !== agyExeSelectSig) {
    agyExeSelectSig = sig;
    sel.innerHTML = options
      .map((o) => `<option value="${escapeHtmlText(o.value)}">${escapeHtmlText(o.label)}</option>`)
      .join('');
    sel.value = selectedValue;
  }
  if (hint) {
    const effective = agyDiscovery?.effectivePath ?? null;
    const configuredMissing = Boolean(configured) && Boolean(agyDiscovery) && effective !== configured &&
      effective?.toLowerCase() !== configured.toLowerCase();
    hint.textContent = !agyDiscovery
      ? '正在自动识别本机所有 Antigravity 程序…'
      : `当前启动目标：${effective || '未检测到 Antigravity.exe，请手动指定'}${
          configuredMissing ? '（自定义程序不存在，已回退官方默认）' : ''
        } · 共识别 ${candidates.length} 个官方程序`;
  }
}

function getDisplayShortLabel(d: DisplayInfo): string {
  if (d.isCompanion1) {
    return /^Display\s+\d+$/i.test(d.label) || /^显示器\s*\d+$/.test(d.label)
      ? 'OPC-0157-25'
      : d.label;
  }
  if (/^Display\s+(\d+)$/i.test(d.label)) {
    return d.label.replace(/^Display\s+(\d+)$/i, '显示器 $1');
  }
  return d.label || '显示器';
}

function getDisplayDropdownText(d: DisplayInfo): string {
  const shortName = getDisplayShortLabel(d);
  const pw = d.physicalSize?.width ?? Math.round(d.size.width * d.scaleFactor);
  const ph = d.physicalSize?.height ?? Math.round(d.size.height * d.scaleFactor);
  if (d.isCompanion1) {
    return `🌟 ${shortName} (裸眼3D专屏 · ${pw}×${ph})`;
  }
  const priTag = d.isPrimary ? '主屏 · ' : '';
  return `🖥️ ${shortName} (${pw}×${ph} · ${priTag}2D模式)`;
}

function getActiveModeBadgeSummary(): { text: string; is3d: boolean } {
  const activeDisp =
    displays.find((d) => d.id === (settings.activeDisplayId ?? settings.targetDisplayId)) ??
    displays.find((d) => d.isCompanion1) ??
    displays[0];
  const dispName =
    settings.activeDisplayLabel || (activeDisp ? getDisplayShortLabel(activeDisp) : '主显示器');
  const effWin =
    settings.effectiveWindowMode ??
    (settings.windowMode === 'windowed'
      ? 'windowed'
      : settings.windowMode === 'fullscreen'
        ? 'fullscreen'
        : activeDisp?.isCompanion1
          ? 'fullscreen'
          : 'windowed');
  const effRender = settings.effectiveRenderMode ?? settings.renderMode;

  if (effWin === 'fullscreen' && effRender === 'swizzle') {
    return { text: `🌟 当前：裸眼3D全屏 (${dispName})`, is3d: true };
  }
  if (effWin === 'fullscreen' && effRender === 'sbs') {
    return { text: `🥽 当前：SBS立体全屏 (${dispName})`, is3d: true };
  }
  if (effWin === 'fullscreen') {
    return { text: `⛶ 当前：2D高清全屏 (${dispName})`, is3d: false };
  }
  if (effRender === 'preview2d') {
    return { text: `🪟 当前：2D高清小窗 (${dispName})`, is3d: false };
  }
  return {
    text: `🪟 当前：${effRender === 'swizzle' ? 'Swizzle 3D' : 'SBS'}小窗 (${dispName})`,
    is3d: true,
  };
}

function showToast(msg: string): void {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    el.classList.remove('show');
  }, 3200);
}

async function patchSettings(patch: SettingsPatch): Promise<void> {
  if (window.kemiAPI) {
    settings = await window.kemiAPI.updateSettings(patch);
    syncUI();
    return;
  }
  const baseStudio = settings.studioLighting ?? DEFAULT_STUDIO_LIGHTING;
  const patchStudio = patch.studioLighting;
  const nextPatch: SettingsPatch = { ...patch };
  const wasPedestalVisible = settings.pedestalVisible !== false;
  const prevAudioReactive = Boolean(settings.audioReactive);
  const prevSavedAudioReactive =
    typeof settings.audioReactiveBeforePedestalOff === 'boolean'
      ? settings.audioReactiveBeforePedestalOff
      : wasPedestalVisible
        ? prevAudioReactive
        : true;
  if ('pedestalVisible' in nextPatch && nextPatch.pedestalVisible !== undefined) {
    const nextPed = Boolean(nextPatch.pedestalVisible);
    nextPatch.pedestalVisible = nextPed;
    if (!nextPed) {
      nextPatch.audioReactiveBeforePedestalOff = wasPedestalVisible
        ? prevAudioReactive
        : prevSavedAudioReactive;
      nextPatch.audioReactive = false;
    } else if (!wasPedestalVisible) {
      const restored =
        typeof nextPatch.audioReactive === 'boolean'
          ? nextPatch.audioReactive
          : prevSavedAudioReactive;
      nextPatch.audioReactive = restored;
      nextPatch.audioReactiveBeforePedestalOff = restored;
    } else if ('audioReactive' in nextPatch && nextPatch.audioReactive !== undefined) {
      const explicitAudio = Boolean(nextPatch.audioReactive);
      nextPatch.audioReactive = explicitAudio;
      nextPatch.audioReactiveBeforePedestalOff = explicitAudio;
    }
  } else if ('audioReactive' in nextPatch && nextPatch.audioReactive !== undefined) {
    if (!wasPedestalVisible) {
      nextPatch.audioReactive = false;
    } else {
      const nextAudio = Boolean(nextPatch.audioReactive);
      nextPatch.audioReactive = nextAudio;
      nextPatch.audioReactiveBeforePedestalOff = nextAudio;
    }
  }
  settings = {
    ...settings,
    ...nextPatch,
    calibration: { ...settings.calibration, ...(nextPatch.calibration || {}) },
    studioLighting: patchStudio
      ? {
          ...baseStudio,
          ...patchStudio,
          frontLight: { ...baseStudio.frontLight, ...(patchStudio.frontLight || {}) },
          leftLight: { ...baseStudio.leftLight, ...(patchStudio.leftLight || {}) },
          rightLight: { ...baseStudio.rightLight, ...(patchStudio.rightLight || {}) },
          backLight: { ...baseStudio.backLight, ...(patchStudio.backLight || {}) },
        }
      : baseStudio,
  };
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: 'update_settings', payload: patch }));
  }
  syncUI();
}

async function sendStateEvent(payload: EventPayload): Promise<void> {
  if (window.kemiAPI) {
    petState = await window.kemiAPI.triggerEvent(payload);
    syncUI();
    return;
  }
  try {
    const res = await fetch(`${LOCAL_SERVER_HTTP_URL}/event`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source: 'control', ...payload }),
    });
    const data = await res.json();
    if (data.petState) {
      petState = data.petState;
      syncUI();
    }
  } catch {
    showToast('无法连接到本地服务 127.0.0.1:19540');
  }
}

function connectWebSocketFallback(): void {
  try {
    ws = new WebSocket(LOCAL_SERVER_WS_URL);
    ws.onopen = () => {
      wsConnected = true;
      syncUI();
    };
    ws.onclose = () => {
      wsConnected = false;
      syncUI();
      window.setTimeout(connectWebSocketFallback, 2500);
    };
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data) as WsServerMessage;
        if (msg.type === 'init') {
          petState = msg.payload.petState;
          settings = msg.payload.settings;
          displays = msg.payload.displays;
          agyStatus = msg.payload.agyStatus;
          if (msg.payload.nowPlaying) nowPlaying = msg.payload.nowPlaying;
        } else if (msg.type === 'event') {
          petState = msg.payload;
        } else if (msg.type === 'settings') {
          settings = msg.payload;
        } else if (msg.type === 'displays') {
          displays = msg.payload;
        } else if (msg.type === 'agy_status') {
          agyStatus = msg.payload;
        } else if (msg.type === 'now_playing') {
          nowPlaying = msg.payload;
        }
        syncUI();
      } catch {
        // ignore
      }
    };
  } catch {
    // ignore
  }
}

function renderShell(): void {
  const root = document.getElementById('control-root');
  if (!root) return;

  root.innerHTML = `
    <header class="topbar">
      <div class="brand">
        <div class="brand-star">✦</div>
        <div>
          <h1>KemiHolo 哈基米全息桌宠</h1>
          <div class="subtitle">OpenstageAI Companion 1 · 裸眼 3D AI 伴侣控制台</div>
        </div>
      </div>
      <div class="status-bar">
        <span class="pill" id="pill-server"><span class="dot"></span>127.0.0.1:19540</span>
        <span class="pill" id="pill-agy"><span class="dot"></span>AGY 未连接</span>
        <span class="pill pill-plan" id="pill-plan-tier" style="display: none;">✦ ULTRA</span>
        <span class="pill active-state" id="pill-state">状态: idle</span>
        <button class="btn btn-ghost" id="btn-toggle-holo">隐藏全息窗</button>
      </div>
    </header>

    <main class="grid">
      <!-- Display, Smart 3D/2D Auto-Switching & Floating 2D Widget -->
      <section class="card span-2">
        <div class="card-header">
          <div class="card-title">
            <span class="accent">▣</span> 显示器选择 · 3D/2D 智能切换与桌面悬浮小窗
            <span class="pill mode-3d" id="pill-active-mode" style="margin-left: 6px;">当前：检测中...</span>
          </div>
          <div class="row">
            <button class="btn btn-primary" id="btn-snap-c1">⚡ 一键吸附 Companion 1</button>
            <button class="btn btn-ghost" id="btn-refresh-displays">刷新屏幕</button>
          </div>
        </div>

        <div class="row">
          <span class="sub-label">目标显示屏幕:</span>
          <select id="select-display" class="full"></select>
          <button class="btn" id="btn-snap-selected">移至所选屏幕</button>
        </div>

        <div style="display: flex; flex-direction: column; gap: 6px;">
          <div class="sub-label">窗口形态 (Window Mode · 拔掉3D屏或切至普通显示器自动切换高清 2D 小窗):</div>
          <div class="segmented" id="window-mode-switcher">
            <button data-window-mode="auto">🤖 智能自适应 (3D全屏 / 拔屏自动2D小窗)</button>
            <button data-window-mode="windowed">🪟 桌面悬浮小窗 (2D挂件)</button>
            <button data-window-mode="fullscreen">⛶ 全屏展柜</button>
          </div>
        </div>

        <div class="window-controls-bar">
          <div class="size-presets" id="widget-size-switcher">
            <span class="sub-label">小窗快捷尺寸:</span>
            <button class="btn btn-size" data-size-preset="small" type="button">小窗 320×560</button>
            <button class="btn btn-size" data-size-preset="medium" type="button">中窗 420×740</button>
            <button class="btn btn-size" data-size-preset="large" type="button">大窗 540×940</button>
            <button class="btn btn-size btn-size-custom" data-size-preset="custom" id="btn-size-custom" type="button" title="用鼠标拖拽小窗边缘/角落即可自定义尺寸，重启后自动保留">自定义 460×780</button>
          </div>

          <div class="row" style="gap: 14px;">
            <label class="row" style="cursor: pointer; gap: 8px; font-size: 12.5px; color: #dce8ff;" title="登录 Windows 时自动启动 KemiHolo（仅打包版 exe 生效）">
              <span>🚀 开机自动启动 KemiHolo</span>
              <span class="switch">
                <input type="checkbox" id="chk-launch-at-startup" />
                <span class="switch-slider"></span>
              </span>
            </label>

            <label class="row" style="cursor: pointer; gap: 8px; font-size: 12.5px; color: #dce8ff;">
              <span>📌 小窗始终置顶</span>
              <span class="switch">
                <input type="checkbox" id="chk-always-on-top" />
                <span class="switch-slider"></span>
              </span>
            </label>

            <div class="row" style="gap: 6px;">
              <span style="color: var(--text-muted); font-size: 12px;">方向:</span>
              <select id="select-orientation">
                <option value="auto">自动检测 (Auto)</option>
                <option value="portrait">竖屏 (Portrait)</option>
                <option value="landscape">横屏 (Landscape)</option>
              </select>
            </div>
          </div>
        </div>
      </section>

      <!-- Render Mode & Quick Toggles -->
      <section class="card span-2">
        <div class="card-header">
          <div class="card-title"><span class="accent">◈</span> 渲染输出与全息舞台氛围</div>
          <span style="color: var(--text-muted); font-size: 11.5px;" id="render-mode-hint">
            普通 2D 屏幕与小窗模式已自动启用高清 2D 防花屏保护
          </span>
        </div>
        <div class="segmented" id="mode-switcher">
          <button data-mode="swizzle">Swizzle 裸眼3D (专屏)</button>
          <button data-mode="sbs">SBS 左右立体</button>
          <button data-mode="preview2d">2D 高清直出</button>
        </div>
        <div class="toggle-grid-2">
          <div class="toggle-row">
            <span>👤 显示 3D 角色模型 (关闭后仅展示背景+频谱 / 纯背景)</span>
            <label class="switch">
              <input type="checkbox" id="chk-character-visible" />
              <span class="switch-slider"></span>
            </label>
          </div>
          <div class="toggle-row">
            <span>💿 显示角色脚下底座 (关闭后隐藏脚下黑曜石展台与光环)</span>
            <label class="switch">
              <input type="checkbox" id="chk-pedestal-visible" />
              <span class="switch-slider"></span>
            </label>
          </div>
          <div class="toggle-row">
            <span>📊 背景音乐频谱特效 (128段超清激光频谱 · 20Hz–20kHz)</span>
            <label class="switch">
              <input type="checkbox" id="chk-spectrum" />
              <span class="switch-slider"></span>
            </label>
          </div>
          <div class="toggle-row">
            <span>🎬 底部正在播放标题显示 (<span id="now-playing-inline-hint">B站/网易云/QQ音乐</span>)</span>
            <label class="switch">
              <input type="checkbox" id="chk-music-bar" />
              <span class="switch-slider"></span>
            </label>
          </div>
          <div class="toggle-row">
            <span>🧊 3D 展柜空间参照框 (Diorama Showcase Box)</span>
            <label class="switch">
              <input type="checkbox" id="chk-diorama" />
              <span class="switch-slider"></span>
            </label>
          </div>
          <div class="toggle-row">
            <span>🔊 状态与完成提示音效总开关</span>
            <label class="switch">
              <input type="checkbox" id="chk-sound" />
              <span class="switch-slider"></span>
            </label>
          </div>
          <div class="toggle-row" id="row-audio-reactive">
            <span>💫 底座音频呼吸律动光环 (<span id="hint-audio-reactive">随底座关闭自动联动关闭</span>)</span>
            <label class="switch" id="lbl-switch-audio-reactive" title="底座音频呼吸律动光环">
              <input type="checkbox" id="chk-audio-reactive" />
              <span class="switch-slider"></span>
            </label>
          </div>
          <div class="toggle-row" id="row-daynight">
            <span>🌙 昼夜曝光自动切换 (19:00–06:00 夜间微降 6% 护眼)</span>
            <label class="switch" title="昼夜曝光自动切换 (19:00–06:00 夜间微降 6% 护眼)">
              <input type="checkbox" id="chk-daynight" />
              <span class="switch-slider"></span>
            </label>
          </div>
        </div>

        <div class="brightness-bar" style="margin-top: 2px; gap: 16px;">
          <div class="slider-item" style="flex: 1; min-width: 210px;">
            <div class="slider-label">
              <span>🎚️ 频谱灵敏度 (默认均衡 1.00x)</span>
              <strong id="val-spectrumSensitivity">1.00x</strong>
            </div>
            <input type="range" id="rng-spectrumSensitivity" min="0.20" max="2.20" step="0.05" />
          </div>
          <div class="slider-item" style="flex: 1; min-width: 210px;">
            <div class="slider-label">
              <span>📏 频谱最大高度上限 (可拉满至 100% 全屏高度)</span>
              <strong id="val-spectrumMaxHeight">68%</strong>
            </div>
            <input type="range" id="rng-spectrumMaxHeight" min="0.30" max="1.00" step="0.02" />
          </div>
          <button class="btn btn-ghost" id="btn-reset-spectrum-sens" type="button" style="padding: 5px 10px; font-size: 11.5px;">
            重置频谱参数
          </button>
        </div>

        <div class="window-controls-bar" style="margin-top: 2px;">
          <div style="display: flex; flex-direction: column; gap: 2px;">
            <span style="font-size: 12px; color: #e2f1ff; font-weight: 600;" id="audio-loopback-status">
              🎧 系统音频内录：自动跟随 Windows 当前默认输出声卡 (支持蓝牙 / Realtek有线耳机 / USB 96–192kHz 声卡热切)
            </span>
            <span style="font-size: 11px; color: var(--text-muted);">
              提示：请确保网易云/QQ音乐输出设备选为「系统默认设备」或与当前 Windows 默认扬声器一致（避免输出到 UU远程虚拟音频设备）。
            </span>
          </div>
          <button class="btn btn-primary" id="btn-rebind-audio" type="button" style="padding: 6px 11px; font-size: 12px;">
            🔄 重新捕获当前播放声卡
          </button>
        </div>
      </section>

      <!-- Left-Click HUD Character Fluorescent Particle Dissolve & Custom Stage Background -->
      <section class="card span-2">
        <div class="card-header">
          <div class="card-title">
            <span class="accent">✨</span> 左键展开面板角色响应 &amp; 🖼️ 自定义舞台背景
          </div>
          <div class="row">
            <button class="btn btn-primary" id="btn-upload-bg" type="button">🖼️ 上传自定义背景图/视频</button>
            <button class="btn btn-ghost" id="btn-reset-bg" type="button">恢复默认深空背景</button>
          </div>
        </div>

        <div class="feedback-policy-row">
          <div class="sub-label">🖱️ 左键展开「实时用量 &amp; 会话面板 / 快问抽屉」时的角色动作：</div>
          <div class="segmented" id="hud-click-action-switcher">
            <button data-hud-action="walk_away" type="button">✨ 化作荧光粒子消散 / 凝聚回场</button>
            <button data-hud-action="random_motion" type="button">🎲 随机互动动作</button>
            <button data-hud-action="none" type="button">🔕 关闭角色响应动作</button>
          </div>
        </div>

        <div class="brightness-bar">
          <div class="slider-item" style="flex: 1; min-width: 240px;">
            <div class="slider-label">
              <span>⏱️ 消散 / 回场防抖延迟 (频繁开关不触发 · 保持打开 N 秒后化作荧光消散，关闭 N 秒后荧光凝聚回场)</span>
              <strong id="val-hudWalkDelaySec">0.75s</strong>
            </div>
            <input type="range" id="rng-hudWalkDelaySec" min="0.25" max="5.0" step="0.05" />
          </div>
          <button class="btn btn-ghost" id="btn-reset-walk-delay" type="button" style="padding: 5px 10px; font-size: 11.5px;">
            默认 0.75s
          </button>
        </div>

        <div class="feedback-policy-row" style="margin-top: 2px;">
          <div class="sub-label">🎨 舞台背景模式 (<span id="bg-current-summary">当前：默认深空黑</span>)：</div>
          <div class="segmented" id="bg-mode-switcher">
            <button data-bg-mode="default" type="button">🌌 默认深空黑</button>
            <button data-bg-mode="color" type="button">🎨 自定义渐变 / 纯色</button>
            <button data-bg-mode="media" type="button">🖼️ 自定义壁纸 (图片 / GIF / 视频)</button>
          </div>
        </div>

        <div class="brightness-bar">
          <div class="row" style="gap: 14px;">
            <label class="row" style="gap: 6px; font-size: 12px; color: #dce8ff; cursor: pointer;">
              <span>渐变主色</span>
              <input type="color" class="color-swatch-input" id="clr-bg-start" value="#070b19" />
            </label>
            <label class="row" style="gap: 6px; font-size: 12px; color: #dce8ff; cursor: pointer;">
              <span>渐变副色</span>
              <input type="color" class="color-swatch-input" id="clr-bg-end" value="#161b33" />
            </label>
          </div>
          <div class="slider-item" style="flex: 1; min-width: 200px;">
            <div class="slider-label">
              <span>🌘 背景压暗遮罩 (突出前景频谱与角色)</span>
              <strong id="val-backgroundDim">18%</strong>
            </div>
            <input type="range" id="rng-backgroundDim" min="0.00" max="0.85" step="0.01" />
          </div>
        </div>

        <div class="feedback-policy-row" style="margin-top: 6px; padding-top: 10px; border-top: 1px solid rgba(125, 175, 245, 0.14);">
          <div class="sub-label">🪄 鼠标移动粒子拖尾特效 (眼神与头部实时跟随鼠标 · 3 种风格 + 自定义配色)：</div>
          <div class="segmented" id="cursor-trail-mode-switcher">
            <button data-trail-mode="fluorescence" type="button">✨ 荧光星尘</button>
            <button data-trail-mode="flame" type="button">🔥 流光火焰</button>
            <button data-trail-mode="bubble" type="button">🫧 幻彩泡泡</button>
            <button data-trail-mode="off" type="button">🔕 关闭拖尾</button>
          </div>
        </div>

        <div class="brightness-bar">
          <div class="row" style="gap: 12px; flex-wrap: wrap;">
            <label class="row" style="gap: 6px; font-size: 12px; color: #dce8ff; cursor: pointer;">
              <span>🎨 拖尾自定义主色</span>
              <input type="color" class="color-swatch-input" id="clr-cursor-trail" value="#4fd1c5" />
            </label>
            <div class="trail-swatches-row" id="cursor-trail-swatches">
              ${CURSOR_TRAIL_PRESET_SWATCHES.map(
                (sw) =>
                  `<button type="button" class="trail-swatch-btn" data-trail-color="${sw.hex}" title="${sw.label} (${sw.hex})" style="background: ${sw.hex};"></button>`
              ).join('')}
            </div>
          </div>
        </div>
      </section>

      <!-- 4080 Omnidirectional 5-Channel Studio Lighting Rig -->
      <section class="card span-2">
        <div class="card-header">
          <div class="card-title">
            <span class="accent">🎬</span> 4080 影棚级全向多灯光工作台 (正面 / 左侧 / 右侧 / 背面 / 环境底光)
          </div>
          <button class="btn btn-ghost" id="btn-reset-studio-lights" type="button">重置默认打光</button>
        </div>

        <div class="preset-pills" id="studio-preset-switcher">
          <button class="btn preset-pill-btn" data-light-preset="hsr-figurine" type="button">✨ 星铁手办柔光 (默认)</button>
          <button class="btn preset-pill-btn" data-light-preset="cool-warm-studio" type="button">🎭 冷暖双侧轮廓棚拍</button>
          <button class="btn preset-pill-btn" data-light-preset="warm-skin" type="button">🌸 通透暖肤补光</button>
          <button class="btn preset-pill-btn" data-light-preset="deep-space-rim" type="button">🌙 深空逆光氛围</button>
        </div>

        <div class="studio-global-bar">
          <div class="slider-item">
            <div class="slider-label">
              <span>☁️ 环境柔光托底 (暗部通透度)</span>
              <div class="row" style="gap: 6px;">
                <input type="color" class="color-swatch-input" id="clr-ambient" value="#fff6f0" title="环境底光颜色" />
                <strong id="val-ambientIntensity">0.56</strong>
              </div>
            </div>
            <input type="range" id="rng-ambientIntensity" min="0.00" max="1.50" step="0.02" />
          </div>

          <div class="slider-item">
            <div class="slider-label">
              <span>💡 总曝光微调 (Global Exposure)</span>
              <strong id="val-sceneBrightness">0.76 (76%)</strong>
            </div>
            <input type="range" id="rng-sceneBrightness" min="0.40" max="1.30" step="0.02" />
          </div>

          <div class="slider-item">
            <div class="slider-label">
              <span>🎨 PMX 材质色阶过渡</span>
              <strong id="val-shadingMode">柔光手办</strong>
            </div>
            <select id="select-shading-mode">
              <option value="soft">✨ 64阶柔光手办过渡 (防过暗/防过曝)</option>
              <option value="cel">🎞️ 赛璐璐动画三色阶</option>
            </select>
          </div>
        </div>

        <div class="studio-lights-grid">
          ${(
            [
              { key: 'frontLight', icon: '☀️', name: '正面主光 (Front)', max: '2.50' },
              { key: 'leftLight', icon: '◀️', name: '左侧补光/轮廓 (Left)', max: '2.50' },
              { key: 'rightLight', icon: '▶️', name: '右侧补光/轮廓 (Right)', max: '2.50' },
              { key: 'backLight', icon: '🌙', name: '背面逆光/发丝光 (Back)', max: '3.00' },
            ] as const
          )
            .map(
              (ch) => `
            <div class="light-channel-box" id="box-${ch.key}">
              <div class="light-channel-head">
                <div class="light-channel-title">${ch.icon} ${ch.name}</div>
                <div class="row" style="gap: 8px;">
                  <input type="color" class="color-swatch-input" id="clr-${ch.key}" title="${ch.name}颜色" />
                  <label class="switch">
                    <input type="checkbox" id="chk-${ch.key}" />
                    <span class="switch-slider"></span>
                  </label>
                </div>
              </div>
              <div class="slider-item">
                <div class="slider-label"><span>光强 (Intensity)</span><strong id="val-${ch.key}-intensity">0.80</strong></div>
                <input type="range" id="rng-${ch.key}-intensity" min="0.00" max="${ch.max}" step="0.02" />
              </div>
              <div class="slider-grid" style="grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px;">
                <div class="slider-item">
                  <div class="slider-label"><span>水平环绕角</span><strong id="val-${ch.key}-azimuth">0°</strong></div>
                  <input type="range" id="rng-${ch.key}-azimuth" min="-180" max="180" step="1" />
                </div>
                <div class="slider-item">
                  <div class="slider-label"><span>俯仰高度角</span><strong id="val-${ch.key}-elevation">20°</strong></div>
                  <input type="range" id="rng-${ch.key}-elevation" min="-60" max="85" step="1" />
                </div>
              </div>
            </div>
          `
            )
            .join('')}
        </div>
      </section>

      <!-- Main Agent vs. Subagent Completion Feedback Policy -->
      <section class="card span-2">
        <div class="card-header">
          <div class="card-title">
            <span class="accent">🔔</span> 主代理 / 子代理 完成反馈策略 (防子代理打扰)
          </div>
          <div class="row">
            <button class="btn btn-primary" id="btn-test-main-done" type="button">▶ 测试主代理完成</button>
            <button class="btn" id="btn-test-subagent-done" type="button">▶ 测试子代理完成</button>
          </div>
        </div>
        <div class="feedback-policy-row">
          <div class="sub-label">👑 主代理完成进度时 (主会话任务完成):</div>
          <div class="segmented seg-4" id="main-done-mode-switcher">
            <button data-done-mode="both" type="button">🔊+💃 声音+动作 (默认)</button>
            <button data-done-mode="sound_only" type="button">🔊 仅声音</button>
            <button data-done-mode="motion_only" type="button">💃 仅动作</button>
            <button data-done-mode="off" type="button">🔕 关闭</button>
          </div>
        </div>
        <div class="feedback-policy-row">
          <div class="sub-label">🐝 子代理完成进度时 (/swarm 协作员 · subagent 阶段汇报):</div>
          <div class="segmented seg-4" id="subagent-done-mode-switcher">
            <button data-done-mode="sound_only" type="button">🔊 仅提示音·无动作 (默认)</button>
            <button data-done-mode="both" type="button">🔊+💃 动作+声音</button>
            <button data-done-mode="motion_only" type="button">💃 仅动作</button>
            <button data-done-mode="off" type="button">🔕 完全关闭</button>
          </div>
        </div>
      </section>

      <!-- Lenticular Calibration -->
      <section class="card span-2">
        <div class="card-header">
          <div class="card-title">
            <span class="accent">⊞</span> 裸眼 3D 光栅实时校准 (Lenticular Swizzle)
            <span class="pill" id="pill-cal-source" style="margin-left: 6px;">本机出厂校准</span>
          </div>
          <div class="row">
            <label class="row" style="font-size: 12px; color: var(--text-muted); cursor: pointer;">
              <input type="checkbox" id="chk-invert-views" /> 反转左右视点
            </label>
            <button class="btn btn-primary" id="btn-auto-cal">🔍 读取本机硬件校准</button>
            <button class="btn btn-ghost" id="btn-reset-cal">重置校准</button>
          </div>
        </div>
        <div class="slider-grid">
          <div class="slider-item">
            <div class="slider-label"><span>Pitch (光栅节距 lineNumber)</span><strong id="val-pitch">19.6145</strong></div>
            <input type="range" id="rng-pitch" min="18.5" max="20.8" step="0.0001" />
          </div>
          <div class="slider-item">
            <div class="slider-label"><span>Slope (光栅斜率 obliquity)</span><strong id="val-slope">0.1066</strong></div>
            <input type="range" id="rng-slope" min="-0.2" max="0.2" step="0.0001" />
          </div>
          <div class="slider-item">
            <div class="slider-label"><span>Center (中心相位 x0)</span><strong id="val-center">4.6482</strong></div>
            <input type="range" id="rng-center" min="-20" max="20" step="0.01" />
            <div class="row" style="margin-top: 4px; gap: 6px;">
              <button class="btn btn-primary" id="btn-shift-half-period" style="padding: 4px 9px; font-size: 11.5px;">✨ 移走正前方跳变缝 (+半周期)</button>
              <button class="btn btn-ghost" id="btn-preset-origin" style="padding: 4px 8px; font-size: 11px;">出厂正视 4.65</button>
              <button class="btn btn-ghost" id="btn-preset-platform" style="padding: 4px 8px; font-size: 11px;">平台校准 -0.65</button>
            </div>
          </div>
          <div class="slider-item">
            <div class="slider-label"><span>View Count (视点数 Quilt)</span><strong id="val-viewCount">40</strong></div>
            <input type="range" id="rng-viewCount" min="8" max="45" step="1" />
          </div>
          <div class="slider-item">
            <div class="slider-label"><span>Depth Strength (3D 景深强度)</span><strong id="val-depthStrength">1.00</strong></div>
            <input type="range" id="rng-depthStrength" min="0" max="2.5" step="0.05" />
          </div>
          <div class="slider-item">
            <div class="slider-label"><span>Focal Offset (零视差焦面偏移 ΔZ)</span><strong id="val-focalPlane">0.00</strong></div>
            <input type="range" id="rng-focalPlane" min="-1.0" max="1.0" step="0.02" />
          </div>
        </div>
      </section>

      <!-- Character Size & Position (Framing) -->
      <section class="card span-2">
        <div class="card-header">
          <div class="card-title">
            <span class="accent">📐</span> 角色大小与位置 (画面构图 · 无损零视差缩放)
          </div>
          <div class="row">
            <button class="btn btn-primary" id="btn-frame-full">全身适中留白 1.12x</button>
            <button class="btn btn-primary" id="btn-frame-bust">半身特写 2.05x</button>
            <button class="btn btn-ghost" id="btn-frame-wide">标准全景 1.00x</button>
            <button class="btn btn-ghost" id="btn-frame-reset">重置位置</button>
          </div>
        </div>
        <div class="slider-grid" style="grid-template-columns: repeat(3, minmax(0, 1fr));">
          <div class="slider-item">
            <div class="slider-label"><span>角色大小 (Zoom / Scale)</span><strong id="val-charScale">1.12x</strong></div>
            <input type="range" id="rng-charScale" min="0.60" max="2.80" step="0.02" />
          </div>
          <div class="slider-item">
            <div class="slider-label"><span>左右位置 (X 水平偏移)</span><strong id="val-charOffsetX">0.00</strong></div>
            <input type="range" id="rng-charOffsetX" min="-1.50" max="1.50" step="0.01" />
          </div>
          <div class="slider-item">
            <div class="slider-label"><span>上下位置 (Y 垂直偏移)</span><strong id="val-charOffsetY">+0.30</strong></div>
            <input type="range" id="rng-charOffsetY" min="-1.80" max="1.80" step="0.01" />
          </div>
        </div>
      </section>

      <!-- 7 States + Auto-Recognition Switcher (8-Button Grid) -->
      <section class="card span-2">
        <div class="card-header">
          <div class="card-title"><span class="accent">✦</span> Kemi 哈基米状态 (7 种全息演出+自动识别)</div>
          <div class="pill active-state" title="自动实时汇总所有正在运行会话的活跃 Subagents 总数">
            <span>🪐 所有运行会话活跃 Subagents：<strong id="val-live-subagents">0</strong> 个（自动实时汇总）</span>
          </div>
        </div>
        <div class="state-grid" id="state-buttons">
          ${STATE_METAS.map(
            (s) => `
            <button class="state-btn" data-state="${s.id}" type="button">
              <span class="st-top">${s.icon} ${s.label}</span>
              <span class="st-sub">${s.desc}</span>
            </button>
          `
          ).join('')}
          <button class="state-btn state-btn-auto active" id="btn-state-auto" data-state-mode="auto" type="button">
            <span class="st-top">🤖 自动识别 Auto <span class="auto-live-badge" id="badge-state-auto">实时联动</span></span>
            <span class="st-sub" id="sub-state-auto">当前识别：✨ 待机 Idle（点击左侧可切手动）</span>
          </button>
        </div>
      </section>

      <!-- Unified High-Aesthetic 3D Character Switcher (PMX + VRM Unified Page with Corner Badges) -->
      <section class="card span-2">
        <div class="card-header">
          <div class="card-title"><span class="accent">❖</span> 3D 角色模型切换库 (统一支持 PMX / VRM 模型上传与角标切换)</div>
          <div class="row">
            <button class="btn btn-primary" id="btn-load-model">📂 上传 / 导入模型 (.pmx / .vrm)</button>
            <button class="btn btn-ghost" id="btn-reset-model">恢复默认流萤 3.0</button>
            <button class="btn" id="btn-load-vrma">🎞️ 加载 .vrma / .vmd 动作</button>
            <button class="btn btn-ghost" id="btn-reset-vrma">恢复默认动作</button>
          </div>
        </div>
        <div class="info-box" id="model-info">
          当前模型：<strong>🌟 流萤 3.0 (默认精模 · 流萤3.0.pmx)</strong> [PMX] · 当前动作：<strong>60FPS VRMA 光学动捕重定向库</strong>
        </div>
        <div class="gallery-toolbar">
          <div class="gallery-tabs" id="gallery-tabs">
            <button class="gallery-tab active" data-tab="pmx" id="tab-pmx">💎 角色模型库 · PMX / VRM</button>
            <button class="gallery-tab" data-tab="playmate" id="tab-playmate">🐾 官方萌宠 GLB</button>
          </div>
          <input
            type="text"
            class="gallery-search"
            id="gallery-search-input"
            placeholder="🔍 搜索 PMX / VRM 角色模型..."
          />
        </div>
        <div class="gallery-grid" id="local-model-presets"></div>
      </section>

      <!-- AGY Plugin Integration & Remote Hub Custom PIN -->
      <section class="card span-2">
        <div class="card-header">
          <div class="card-title"><span class="accent">⚡</span> Antigravity (AGY) 联动插件</div>
        </div>
        <div class="info-box" id="agy-info">
          插件状态：<strong>检测中...</strong>
        </div>
        <div class="row">
          <button class="btn btn-primary" id="btn-install-agy">🚀 一键安装 AGY 插件</button>
          <button class="btn btn-ghost" id="btn-check-agy">检查状态</button>
        </div>
        <div class="agy-exe-row">
          <span class="sub-label">🚀 启动目标程序 (Antigravity.exe):</span>
          <select id="select-agy-exe" class="agy-exe-select" title="默认自动使用本机检测到的官方原生 Antigravity.exe">
            <option value="">✨ 自动默认（官方原生：检测中…）</option>
          </select>
          <div class="row" style="gap: 6px;">
            <button class="btn" id="btn-pick-agy-exe" type="button">📂 手动指定程序...</button>
            <button class="btn btn-ghost" id="btn-reset-agy-exe" type="button">↺ 恢复默认官方</button>
            <button class="btn btn-primary" id="btn-launch-agy-ctrl" type="button">🚀 启动 / 唤起 AGY</button>
          </div>
          <div class="agy-exe-hint" id="agy-exe-hint">正在自动识别本机所有 Antigravity 程序…</div>
        </div>

        <div class="hub-pin-subsection">
          <div class="row" style="justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 6px;">
            <div class="sub-label" style="color: #dce8ff; font-size: 12.5px;">🌐 远端语音中枢与三端联动配置（支持纯桌面 / 纯网页 / 三端全联动）</div>
            <div class="row" style="gap: 6px;">
              <button class="btn" id="btn-probe-hub" type="button" style="padding: 4px 10px; font-size: 11.5px;">🔍 测试中枢连接</button>
              <button class="btn" id="btn-open-hub-browser" type="button" style="padding: 4px 10px; font-size: 11.5px;">🌐 浏览器打开网页中枢</button>
            </div>
          </div>

          <div class="tri-link-strip">
            <div class="tri-link-card">
              <div class="tri-link-title">① 本机 AGY ↔ 桌面端</div>
              <div class="tri-link-status" id="tri-link-local">🟢 本机直连稳定（无需远端即可独立联动）</div>
            </div>
            <div class="tri-link-card">
              <div class="tri-link-title">② 本机 AGY ↔ 网页中枢</div>
              <div class="tri-link-status" id="tri-link-agent">检测中…</div>
              <div>
                <button class="btn btn-primary" id="btn-go-online-hub" type="button" style="padding: 4px 9px; font-size: 11px; margin-top: 2px;">⚡ 一键将本机 AGY 上线至网页中枢</button>
              </div>
            </div>
            <div class="tri-link-card">
              <div class="tri-link-title">③ 桌面端 ↔ 网页中枢</div>
              <div class="tri-link-status" id="tri-link-hub">⚪ 未配置远端（纯本地桌面模式）</div>
            </div>
          </div>

          <div class="hub-pin-grid" style="margin-top: 2px;">
            <div class="hub-pin-field">
              <label for="input-hub-url">远端中枢地址 (Hub URL)</label>
              <input
                type="text"
                id="input-hub-url"
                class="hub-text-input"
                placeholder="例如 https://192.168.x.x:19541（未部署可留空）"
                autocomplete="off"
              />
            </div>
            <div class="hub-pin-field">
              <label for="input-hub-pin">当前连接 PIN 密钥</label>
              <div class="hub-pin-input-wrap">
                <input
                  type="password"
                  id="input-hub-pin"
                  class="hub-text-input"
                  maxlength="64"
                  placeholder="当前服务器 PIN（默认 123456）"
                  autocomplete="current-password"
                />
                <button class="btn btn-ghost hub-pin-eye-btn" id="btn-toggle-hub-pin" type="button" title="显示 / 隐藏当前连接 PIN">👁️</button>
                <button class="btn" id="btn-save-local-hub" type="button" style="flex-shrink: 0;">💾 保存本机连接配置</button>
              </div>
            </div>
          </div>

          <div class="hub-pin-field" style="margin-top: 4px; padding-top: 8px; border-top: 1px dashed rgba(125, 185, 255, 0.16);">
            <label for="input-hub-new-pin">修改远端服务器新 PIN（同步更新服务器 + 本机 + AGY /上线 插件）</label>
            <div class="hub-pin-input-wrap">
              <input
                type="password"
                id="input-hub-new-pin"
                class="hub-text-input"
                maxlength="64"
                placeholder="输入要改的新 PIN（4~64位英文+数字+符号）"
                autocomplete="new-password"
              />
              <button class="btn btn-ghost hub-pin-eye-btn" id="btn-toggle-hub-new-pin" type="button" title="显示 / 隐藏新 PIN">👁️</button>
              <button class="btn btn-primary" id="btn-sync-remote-pin" type="button" style="flex-shrink: 0;">🔐 一键修改服务器与本机 PIN</button>
            </div>
          </div>

          <div class="web-linkage-bar">
            <label class="row" style="gap: 7px; font-size: 12px; color: #dce8ff; cursor: pointer;">
              <input type="checkbox" id="chk-syncStageToWebHub" checked />
              <span>🔗 调整桌面灯光 / 频谱 / 背景 / 拖尾时自动同步联动网页端舞台</span>
            </label>
            <div class="row" style="gap: 6px; flex-wrap: wrap;">
              <button class="btn" id="btn-push-stage-web" type="button" style="padding: 5px 10px; font-size: 11.5px;">🔄 立即将桌面舞台配置同步到网页端</button>
              <button class="btn btn-primary" id="btn-push-model-web" type="button" style="padding: 5px 10px; font-size: 11.5px;">🎭 将当前角色同步至网页端</button>
            </div>
          </div>

          <div class="agy-exe-hint" id="hub-pin-hint">默认初始 PIN 为 123456；只装桌面端或只装网页端均可与 AGY 稳定连接，三端同装时支持桌面端实时联动控制网页端舞台与角色。</div>
        </div>
      </section>
    </main>

    <div class="toast" id="toast"></div>
  `;

  bindEvents();
}

function bindEvents(): void {
  // Display actions
  document.getElementById('btn-refresh-displays')?.addEventListener('click', async () => {
    if (window.kemiAPI) {
      displays = await window.kemiAPI.getDisplays();
      syncUI();
      showToast(`已刷新 ${displays.length} 个显示器`);
    }
  });

  document.getElementById('btn-snap-c1')?.addEventListener('click', async () => {
    if (window.kemiAPI) {
      const res = await window.kemiAPI.snapToCompanion1();
      showToast(res.message);
      return;
    }
    try {
      const resp = await fetch(`${LOCAL_SERVER_HTTP_URL}/snap-display`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ displayId: 'c1' }),
      });
      const data = await resp.json();
      showToast(data.message || '未检测到 Companion 1 裸眼3D显示器，当前保持 2D 高清小窗模式');
    } catch {
      showToast('未检测到 Companion 1 裸眼3D显示器，当前保持 2D 高清小窗模式');
    }
  });

  const moveHoloToSelectedDisplay = async (): Promise<void> => {
    const sel = document.getElementById('select-display') as HTMLSelectElement | null;
    if (!sel || !sel.value) return;
    const targetId = Number(sel.value);
    if (window.kemiAPI) {
      const res = await window.kemiAPI.snapToDisplay(targetId);
      showToast(res.message);
    } else {
      await patchSettings({ targetDisplayId: targetId, holoVisible: true });
      showToast('已切换目标显示屏幕');
    }
  };

  // Selecting ANY monitor in the dropdown immediately moves the holo window onto that chosen monitor!
  document.getElementById('select-display')?.addEventListener('change', () => {
    void moveHoloToSelectedDisplay();
  });

  document.getElementById('btn-snap-selected')?.addEventListener('click', () => {
    void moveHoloToSelectedDisplay();
  });

  // Window mode switcher ('auto' | 'windowed' | 'fullscreen')
  document.querySelectorAll('#window-mode-switcher button').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const mode = btn.getAttribute('data-window-mode') as WindowMode;
      if (!mode) return;
      await patchSettings({ windowMode: mode, holoVisible: true });
      const label =
        mode === 'auto'
          ? '🤖 智能自适应 (3D专屏全屏 / 普通屏幕自动2D小窗)'
          : mode === 'windowed'
            ? '🪟 桌面悬浮小窗 (2D高清挂件)'
            : '⛶ 全屏展柜模式';
      showToast(`已切换窗口形态：${label}`);
    });
  });

  // Widget quick size presets ('small' | 'medium' | 'large' | 'custom')
  document.querySelectorAll('#widget-size-switcher button[data-size-preset]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const preset = btn.getAttribute('data-size-preset') as WidgetSizePreset;
      if (!preset) return;
      await patchSettings({ widgetSizePreset: preset, holoVisible: true });
      showToast(`已调整 2D 小窗尺寸：${btn.textContent || preset}`);
    });
  });

  document.getElementById('chk-launch-at-startup')?.addEventListener('change', async (e) => {
    const checked = (e.target as HTMLInputElement).checked;
    await patchSettings({ launchAtStartup: checked });
    showToast(
      checked
        ? '🚀 已开启开机自动启动 KemiHolo（打包版 exe 生效）'
        : '已关闭开机自动启动'
    );
  });

  document.getElementById('select-orientation')?.addEventListener('change', (e) => {
    const val = (e.target as HTMLSelectElement).value as OrientationMode;
    patchSettings({ calibration: { orientation: val } });
  });

  document.getElementById('chk-always-on-top')?.addEventListener('change', (e) => {
    patchSettings({ alwaysOnTop: (e.target as HTMLInputElement).checked });
  });

  document.getElementById('btn-toggle-holo')?.addEventListener('click', async () => {
    if (window.kemiAPI) {
      const res = await window.kemiAPI.toggleHoloWindow();
      settings.holoVisible = res.visible;
      syncUI();
    } else {
      patchSettings({ holoVisible: !settings.holoVisible });
    }
  });

  // Render mode switcher
  document.querySelectorAll('#mode-switcher button').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.getAttribute('data-mode') as RenderMode;
      patchSettings({ renderMode: mode });
    });
  });

  // Scene & Character Brightness + 5-Channel Studio Lighting Rig
  document.getElementById('rng-sceneBrightness')?.addEventListener('input', (e) => {
    const val = Number((e.target as HTMLInputElement).value);
    patchSettings({ sceneBrightness: val });
  });

  document.getElementById('chk-character-visible')?.addEventListener('change', (e) => {
    const checked = (e.target as HTMLInputElement).checked;
    void patchSettings({ characterVisible: checked });
    showToast(
      checked
        ? '👤 已恢复显示 3D 角色模型'
        : '👤 已隐藏 3D 角色模型（纯背景 / 纯音乐频谱模式）'
    );
  });

  document.getElementById('chk-pedestal-visible')?.addEventListener('change', async (e) => {
    const checked = (e.target as HTMLInputElement).checked;
    await patchSettings({ pedestalVisible: checked });
    if (!checked) {
      showToast('💿 已隐藏角色脚下底座（💫 底座音频呼吸律动光环已一并关闭）');
    } else {
      showToast(
        settings.audioReactive
          ? '💿 已显示角色脚下底座（💫 已同步恢复底座音频呼吸律动光环）'
          : '💿 已显示角色脚下底座'
      );
    }
  });

  document.getElementById('chk-spectrum')?.addEventListener('change', (e) => {
    patchSettings({ spectrumEnabled: (e.target as HTMLInputElement).checked });
  });
  document.getElementById('rng-spectrumSensitivity')?.addEventListener('input', (e) => {
    const val = Number((e.target as HTMLInputElement).value);
    patchSettings({ spectrumSensitivity: val });
  });
  document.getElementById('rng-spectrumMaxHeight')?.addEventListener('input', (e) => {
    const val = Number((e.target as HTMLInputElement).value);
    patchSettings({ spectrumMaxHeight: val });
  });
  document.getElementById('btn-reset-spectrum-sens')?.addEventListener('click', async () => {
    await patchSettings({ spectrumSensitivity: 1.0, spectrumMaxHeight: 0.68 });
    showToast('已恢复默认频谱灵敏度 (1.00x) 与高度上限 (68%)');
  });
  document.getElementById('btn-rebind-audio')?.addEventListener('click', async () => {
    const statusEl = document.getElementById('audio-loopback-status');
    if (window.kemiAPI) {
      const res = await window.kemiAPI.rebindAudioLoopback();
      if (statusEl && res.ok) {
        statusEl.textContent = `🎧 系统音频内录：已绑定当前默认声卡 (${res.sampleRate || 48000} Hz)`;
      }
      showToast(res.message || '已触发声卡重新捕获');
      return;
    }
    try {
      const resp = await fetch(`${LOCAL_SERVER_HTTP_URL}/rebind-audio`, { method: 'POST' });
      const data = await resp.json();
      const sr = data?.result?.sampleRate || 48000;
      if (statusEl) {
        statusEl.textContent = `🎧 系统音频内录：已绑定当前默认声卡 (${sr} Hz)`;
      }
      showToast(`已重新捕获当前系统输出声卡 (${sr} Hz)`);
    } catch {
      showToast('重新捕获声卡失败，请确认本地服务在线');
    }
  });
  document.getElementById('chk-music-bar')?.addEventListener('change', (e) => {
    patchSettings({ musicBarEnabled: (e.target as HTMLInputElement).checked });
  });

  // Left-click HUD character response & debounce controls
  document.querySelectorAll('#hud-click-action-switcher button[data-hud-action]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const action = btn.getAttribute('data-hud-action') as HudClickActionMode;
      if (!action) return;
      await patchSettings({ hudClickAction: action });
      showToast(`已更新左键面板角色响应：${btn.textContent}`);
    });
  });

  document.getElementById('rng-hudWalkDelaySec')?.addEventListener('input', (e) => {
    const val = Number((e.target as HTMLInputElement).value);
    patchSettings({ hudWalkDelaySec: val });
  });

  document.getElementById('btn-reset-walk-delay')?.addEventListener('click', async () => {
    await patchSettings({ hudWalkDelaySec: 0.75 });
    showToast('已恢复默认消散/回场防抖延迟 (0.75s)');
  });

  installGlobalTactileButtons(document);

  // Cursor Trail VFX controls
  document.querySelectorAll('#cursor-trail-mode-switcher button[data-trail-mode]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const mode = btn.getAttribute('data-trail-mode') as CursorTrailMode | null;
      if (!mode) return;
      await patchSettings({ cursorTrailMode: mode });
      const labelMap: Record<CursorTrailMode, string> = {
        fluorescence: '✨ 荧光星尘',
        flame: '🔥 流光火焰',
        bubble: '🫧 幻彩泡泡',
        off: '🔕 已关闭拖尾',
      };
      showToast(`鼠标粒子拖尾：${labelMap[mode]}`);
    });
  });

  document.getElementById('clr-cursor-trail')?.addEventListener('input', (e) => {
    const color = (e.target as HTMLInputElement).value;
    patchSettings({ cursorTrailColor: color });
  });

  document.querySelectorAll('#cursor-trail-swatches button[data-trail-color]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const hex = btn.getAttribute('data-trail-color');
      if (!hex) return;
      await patchSettings({ cursorTrailColor: hex });
      showToast(`已切换拖尾主色：${hex}`);
    });
  });

  // Custom Background controls
  document.querySelectorAll('#bg-mode-switcher button[data-bg-mode]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const rawMode = btn.getAttribute('data-bg-mode');
      if (rawMode === 'default') {
        await patchSettings({ backgroundMode: 'default' });
        showToast('已切换至默认深空黑背景');
      } else if (rawMode === 'color') {
        await patchSettings({ backgroundMode: 'color' });
        showToast('已启用自定义渐变/纯色背景');
      } else if (rawMode === 'media') {
        if (settings.customBackgroundUrl) {
          const isVid = /\.(mp4|webm|mov)(\?|$)/i.test(settings.customBackgroundName || settings.customBackgroundUrl);
          await patchSettings({ backgroundMode: isVid ? 'video' : 'image' });
          showToast(`已启用自定义壁纸：${settings.customBackgroundName || '自定义媒体'}`);
        } else if (window.kemiAPI) {
          const res = await window.kemiAPI.selectCustomBackground();
          if (res.ok && res.message) showToast(res.message);
        } else {
          showToast('请先点击右上角「🖼️ 上传自定义背景图/视频」');
        }
      }
    });
  });

  document.getElementById('btn-upload-bg')?.addEventListener('click', async () => {
    if (!window.kemiAPI) {
      showToast('上传本地图片/视频背景需在 Electron 桌面端运行');
      return;
    }
    const res = await window.kemiAPI.selectCustomBackground();
    if (res.ok) {
      showToast(res.message || `已应用自定义背景: ${res.name}`);
    } else if (res.message) {
      showToast(res.message);
    }
  });

  document.getElementById('btn-reset-bg')?.addEventListener('click', async () => {
    if (window.kemiAPI) {
      settings = await window.kemiAPI.resetCustomBackground();
      syncUI();
    } else {
      await patchSettings({
        backgroundMode: 'default',
        customBackgroundUrl: null,
        customBackgroundName: null,
      });
    }
    showToast('已恢复默认深空黑背景');
  });

  document.getElementById('clr-bg-start')?.addEventListener('input', (e) => {
    const val = (e.target as HTMLInputElement).value;
    patchSettings({ backgroundMode: 'color', backgroundColor: val });
  });

  document.getElementById('clr-bg-end')?.addEventListener('input', (e) => {
    const val = (e.target as HTMLInputElement).value;
    patchSettings({ backgroundMode: 'color', backgroundGradientEnd: val });
  });

  document.getElementById('rng-backgroundDim')?.addEventListener('input', (e) => {
    const val = Number((e.target as HTMLInputElement).value);
    patchSettings({ backgroundDim: val });
  });

  // Studio Lighting Presets
  document.querySelectorAll('#studio-preset-switcher button[data-light-preset]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const pid = btn.getAttribute('data-light-preset') as Exclude<StudioLightingPresetId, 'custom'>;
      const preset = STUDIO_LIGHTING_PRESETS[pid];
      if (!preset) return;
      await patchSettings({
        studioLighting: {
          ...preset,
          frontLight: { ...preset.frontLight },
          leftLight: { ...preset.leftLight },
          rightLight: { ...preset.rightLight },
          backLight: { ...preset.backLight },
        },
      });
      showToast(`已应用影棚灯光预设：${btn.textContent || pid}`);
    });
  });

  document.getElementById('btn-reset-studio-lights')?.addEventListener('click', async () => {
    await patchSettings({
      sceneBrightness: 0.76,
      studioLighting: {
        ...DEFAULT_STUDIO_LIGHTING,
        frontLight: { ...DEFAULT_STUDIO_LIGHTING.frontLight },
        leftLight: { ...DEFAULT_STUDIO_LIGHTING.leftLight },
        rightLight: { ...DEFAULT_STUDIO_LIGHTING.rightLight },
        backLight: { ...DEFAULT_STUDIO_LIGHTING.backLight },
      },
    });
    showToast('已恢复默认「星铁手办柔光」全向灯光配置');
  });

  document.getElementById('rng-ambientIntensity')?.addEventListener('input', (e) => {
    const val = Number((e.target as HTMLInputElement).value);
    patchSettings({ studioLighting: { presetId: 'custom', ambientIntensity: val } });
  });

  document.getElementById('clr-ambient')?.addEventListener('input', (e) => {
    const val = (e.target as HTMLInputElement).value;
    patchSettings({ studioLighting: { presetId: 'custom', ambientColor: val } });
  });

  document.getElementById('select-shading-mode')?.addEventListener('change', (e) => {
    const mode = (e.target as HTMLSelectElement).value as ToonShadingMode;
    patchSettings({ studioLighting: { shadingMode: mode } });
  });

  const lightKeys = ['frontLight', 'leftLight', 'rightLight', 'backLight'] as const;
  for (const key of lightKeys) {
    const patchChannel = (chPatch: Partial<StudioLightChannel>) => {
      patchSettings({
        studioLighting: {
          presetId: 'custom',
          [key]: chPatch,
        },
      });
    };
    document.getElementById(`chk-${key}`)?.addEventListener('change', (e) => {
      patchChannel({ enabled: (e.target as HTMLInputElement).checked });
    });
    document.getElementById(`clr-${key}`)?.addEventListener('input', (e) => {
      patchChannel({ color: (e.target as HTMLInputElement).value });
    });
    document.getElementById(`rng-${key}-intensity`)?.addEventListener('input', (e) => {
      patchChannel({ intensity: Number((e.target as HTMLInputElement).value) });
    });
    document.getElementById(`rng-${key}-azimuth`)?.addEventListener('input', (e) => {
      patchChannel({ azimuthDeg: Number((e.target as HTMLInputElement).value) });
    });
    document.getElementById(`rng-${key}-elevation`)?.addEventListener('input', (e) => {
      patchChannel({ elevationDeg: Number((e.target as HTMLInputElement).value) });
    });
  }

  // Main Agent vs. Subagent Completion Feedback Policy controls
  document.querySelectorAll('#main-done-mode-switcher button[data-done-mode]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const mode = btn.getAttribute('data-done-mode') as AgentCompletionFeedbackMode;
      if (!mode) return;
      await patchSettings({ mainAgentDoneMode: mode });
      showToast(`已更新主代理完成反馈：${btn.textContent}`);
    });
  });

  document.querySelectorAll('#subagent-done-mode-switcher button[data-done-mode]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const mode = btn.getAttribute('data-done-mode') as AgentCompletionFeedbackMode;
      if (!mode) return;
      await patchSettings({ subagentDoneMode: mode });
      showToast(`已更新子代理完成反馈：${btn.textContent}`);
    });
  });

  document.getElementById('btn-test-main-done')?.addEventListener('click', () => {
    void sendStateEvent({
      state: 'celebrate',
      actorRole: 'main',
      icon: 'confetti',
      source: 'control-test',
      message: '主代理任务完成！',
    });
    showToast('已发送「主代理完成」测试信号');
  });

  document.getElementById('btn-test-subagent-done')?.addEventListener('click', () => {
    void sendStateEvent({
      state: 'celebrate',
      actorRole: 'subagent',
      icon: 'confetti',
      source: 'control-test',
      message: '子代理阶段进度汇报完成',
    });
    showToast('已发送「子代理完成」测试信号');
  });

  // Diorama, Audio & Day/Night toggles
  document.getElementById('chk-diorama')?.addEventListener('change', (e) => {
    const checked = (e.target as HTMLInputElement).checked;
    patchSettings({ dioramaEnabled: checked, showStageBox: checked });
  });
  document.getElementById('chk-sound')?.addEventListener('change', (e) => {
    patchSettings({ soundEnabled: (e.target as HTMLInputElement).checked });
  });
  document.getElementById('chk-audio-reactive')?.addEventListener('change', (e) => {
    const input = e.target as HTMLInputElement;
    if (settings.pedestalVisible === false) {
      input.checked = false;
      showToast('💿 当前脚下底座已关闭，开启底座后即可控制底座律动光环');
      return;
    }
    void patchSettings({ audioReactive: input.checked });
  });
  document.getElementById('chk-daynight')?.addEventListener('change', (e) => {
    const checked = (e.target as HTMLInputElement).checked;
    patchSettings({ dayNightAuto: checked, dayNightOverride: checked ? 'auto' : 'night' });
  });

  // Calibration sliders
  const sliderKeys: (keyof CalibrationConfig)[] = [
    'pitch',
    'slope',
    'center',
    'viewCount',
    'depthStrength',
    'focalPlane',
  ];

  for (const key of sliderKeys) {
    const input = document.getElementById(`rng-${key}`) as HTMLInputElement | null;
    input?.addEventListener('input', () => {
      const num = Number(input.value);
      const isOpticalKey = key === 'pitch' || key === 'slope' || key === 'center';
      patchSettings({
        ...(isOpticalKey ? { calibrationSource: 'manual' } : {}),
        calibration: { [key]: num },
      });
    });
  }

  document.getElementById('chk-invert-views')?.addEventListener('change', (e) => {
    patchSettings({ calibration: { invertViews: (e.target as HTMLInputElement).checked } });
  });

  document.getElementById('btn-shift-half-period')?.addEventListener('click', async () => {
    const p = settings.calibration.pitch || 19.6145;
    let nextCenter = settings.calibration.center + p * 0.5;
    nextCenter = ((((nextCenter + p * 0.5) % p) + p) % p) - p * 0.5;
    await patchSettings({
      calibrationSource: 'manual',
      calibration: { center: Number(nextCenter.toFixed(6)) },
    });
    showToast(`已将跳变缝移走半个光栅周期 (Center = ${nextCenter.toFixed(4)})`);
  });

  document.getElementById('btn-preset-origin')?.addEventListener('click', async () => {
    const originVal = settings.calibrationOriginCenter ?? 4.6481875;
    await patchSettings({
      calibrationSource: 'manual',
      calibration: { center: originVal },
    });
    showToast(`已切换至出厂 0° 正视中心 (Center = ${originVal.toFixed(4)})`);
  });

  document.getElementById('btn-preset-platform')?.addEventListener('click', async () => {
    const platVal = settings.calibrationPlatformCenter ?? -0.6477275;
    await patchSettings({
      calibrationSource: 'manual',
      calibration: { center: platVal },
    });
    showToast(`已切换至平台保存相位 (Center = ${platVal.toFixed(4)})`);
  });

  document.getElementById('btn-auto-cal')?.addEventListener('click', async () => {
    if (!window.kemiAPI) {
      await patchSettings({ calibrationSource: 'default', calibration: { ...DEFAULT_CALIBRATION } });
      showToast('浏览器模式已应用主机出厂校准参数');
      return;
    }
    const res = await window.kemiAPI.autoDetectCalibration();
    settings = res.settings;
    syncUI();
    showToast(res.message);
  });

  document.getElementById('btn-reset-cal')?.addEventListener('click', async () => {
    if (window.kemiAPI) {
      settings = await window.kemiAPI.resetCalibration();
      syncUI();
    } else {
      await patchSettings({ calibrationSource: 'default', calibration: { ...DEFAULT_CALIBRATION } });
    }
    showToast('已恢复本机 Companion 1 硬件光栅校准参数');
  });

  // Character framing sliders & presets
  document.getElementById('rng-charScale')?.addEventListener('input', (e) => {
    const val = Number((e.target as HTMLInputElement).value);
    patchSettings({ characterScale: val });
  });
  document.getElementById('rng-charOffsetX')?.addEventListener('input', (e) => {
    const val = Number((e.target as HTMLInputElement).value);
    patchSettings({ characterOffsetX: val });
  });
  document.getElementById('rng-charOffsetY')?.addEventListener('input', (e) => {
    const val = Number((e.target as HTMLInputElement).value);
    patchSettings({ characterOffsetY: val });
  });

  document.getElementById('btn-frame-full')?.addEventListener('click', async () => {
    await patchSettings({ characterScale: 1.12, characterOffsetX: 0.0, characterOffsetY: 0.30 });
    showToast('已切换构图：全身适中留白 (1.12x)');
  });
  document.getElementById('btn-frame-bust')?.addEventListener('click', async () => {
    await patchSettings({ characterScale: 2.05, characterOffsetX: 0.0, characterOffsetY: -0.32 });
    showToast('已切换构图：半身特写 (2.05x · 540P 清晰度最佳)');
  });
  document.getElementById('btn-frame-wide')?.addEventListener('click', async () => {
    await patchSettings({ characterScale: 1.0, characterOffsetX: 0.0, characterOffsetY: 0.30 });
    showToast('已切换构图：标准全景 (1.00x)');
  });
  document.getElementById('btn-frame-reset')?.addEventListener('click', async () => {
    await patchSettings({
      characterScale: DEFAULT_APP_SETTINGS.characterScale,
      characterOffsetX: DEFAULT_APP_SETTINGS.characterOffsetX,
      characterOffsetY: DEFAULT_APP_SETTINGS.characterOffsetY,
    });
    showToast('已重置角色大小与位置');
  });

  // State performance buttons (7 manual performance states + 8th Auto-Recognition mode button)
  document.querySelectorAll('#state-buttons .state-btn[data-state]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const state = btn.getAttribute('data-state') as PetState;
      if (!state) return;
      if ((settings.stateControlMode ?? 'auto') !== 'manual') {
        await patchSettings({ stateControlMode: 'manual' });
      }
      const payload: EventPayload = {
        state,
        source: 'control',
        message: `手动演出预览: ${state}`,
      };
      if (state === 'waiting_input') {
        payload.icon = 'question';
      } else if (state === 'error') {
        payload.icon = 'alert';
      } else if (state === 'celebrate') {
        payload.icon = 'confetti';
      } else if (state === 'working') {
        payload.icon = 'keyboard';
      } else if (state === 'thinking' || state === 'subagents') {
        payload.icon = 'star';
      }
      await sendStateEvent(payload);
      showToast(`🎭 已锁定手动演出预览：${state}（点击「🤖 自动识别」恢复实时联动）`);
    });
  });

  document.getElementById('btn-state-auto')?.addEventListener('click', async () => {
    await patchSettings({ stateControlMode: 'auto' });
    showToast('🤖 已恢复「自动识别」模式：实时联动主会话与子代理状态');
  });

  // Custom model
  document.getElementById('btn-load-model')?.addEventListener('click', async () => {
    if (!window.kemiAPI) {
      showToast('本地文件选择需在 Electron 桌面端运行');
      return;
    }
    const res = await window.kemiAPI.selectCustomModel();
    if (res.ok) {
      localPresets = await window.kemiAPI.getLocalModelPresets().catch(() => localPresets);
      galleryTab = 'pmx';
      syncUI();
      showToast(`✨ 已导入并切换至模型: ${res.name}`);
    } else if (res.message) {
      showToast(res.message);
    }
  });

  document.getElementById('btn-reset-model')?.addEventListener('click', async () => {
    if (window.kemiAPI) {
      settings = await window.kemiAPI.resetToKemi();
      syncUI();
    } else {
      await patchSettings({ customModelUrl: null, customModelName: null, customModelFormat: null });
    }
    showToast('已恢复默认精模：🌟 流萤 3.0 (流萤3.0.pmx)');
  });

  // Gallery tabs & search
  document.querySelectorAll('#gallery-tabs .gallery-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      const next = tab.getAttribute('data-tab') as 'pmx' | 'playmate';
      if (next) {
        galleryTab = next;
        syncUI();
      }
    });
  });

  document.getElementById('gallery-search-input')?.addEventListener('input', (e) => {
    gallerySearch = (e.target as HTMLInputElement).value.trim().toLowerCase();
    syncUI();
  });

  // Custom VRMA motion
  document.getElementById('btn-load-vrma')?.addEventListener('click', async () => {
    if (!window.kemiAPI) {
      showToast('本地 .vrma 动作选择需在 Electron 桌面端运行');
      return;
    }
    const res = await window.kemiAPI.selectCustomVrma();
    if (res.ok) {
      showToast(`已加载自定义动作: ${res.name}`);
    } else if (res.message) {
      showToast(res.message);
    }
  });

  document.getElementById('btn-reset-vrma')?.addEventListener('click', async () => {
    if (window.kemiAPI) {
      settings = await window.kemiAPI.resetCustomVrma();
      syncUI();
    } else {
      await patchSettings({ customVrmaUrl: null, customVrmaName: null });
    }
    showToast('已恢复默认状态动作库 (.vrma)');
  });

  // AGY plugin
  document.getElementById('btn-install-agy')?.addEventListener('click', async () => {
    if (!window.kemiAPI) {
      showToast('一键安装 AGY 插件需在 Electron 桌面端运行');
      return;
    }
    showToast('正在安装 AGY 插件...');
    const res = await window.kemiAPI.installAgyPlugin();
    showToast(res.message);
    const status = await window.kemiAPI.checkAgyPluginStatus();
    agyStatus.pluginInstalled = status.installed;
    syncUI();
  });

  document.getElementById('btn-check-agy')?.addEventListener('click', async () => {
    if (!window.kemiAPI) return;
    const status = await window.kemiAPI.checkAgyPluginStatus();
    agyStatus.pluginInstalled = status.installed;
    syncUI();
    showToast(status.installed ? `AGY 插件已安装 (${status.targetPath})` : '尚未安装 AGY 插件');
  });

  // Antigravity launch target selector (auto official native / discovered / manual .exe)
  document.getElementById('select-agy-exe')?.addEventListener('change', async (e) => {
    const val = (e.target as HTMLSelectElement).value;
    await patchSettings({ agyExecutablePath: val });
    await refreshAgyDiscovery();
    showToast(val ? `已切换 AGY 启动程序：${val}` : '已恢复自动默认（官方原生 Antigravity.exe）');
  });

  document.getElementById('btn-pick-agy-exe')?.addEventListener('click', async () => {
    if (!window.kemiAPI) {
      showToast('手动指定程序需在 Electron 桌面端运行');
      return;
    }
    const res = await window.kemiAPI.selectCustomAgyExecutable();
    if (res.message) showToast(res.message);
    await refreshAgyDiscovery();
  });

  document.getElementById('btn-reset-agy-exe')?.addEventListener('click', async () => {
    await patchSettings({ agyExecutablePath: '' });
    await refreshAgyDiscovery();
    showToast('已恢复默认：自动使用官方原生 Antigravity.exe');
  });

  document.getElementById('btn-launch-agy-ctrl')?.addEventListener('click', async () => {
    if (!window.kemiAPI) {
      showToast('启动 Antigravity 需在 Electron 桌面端运行');
      return;
    }
    showToast('🚀 正在启动 / 唤起 Antigravity…');
    const res = await window.kemiAPI.launchAgy();
    if (res.ok && res.action === 'focused') {
      showToast('✨ 已唤起 Antigravity');
    } else if (res.ok) {
      showToast(`🚀 正在启动 Antigravity：${res.targetPath || ''}`);
    } else {
      showToast(`⚠️ ${res.error || '未能启动 Antigravity'}`);
    }
  });

  // Remote Voice Hub URL & Custom Alphanumeric+Symbol PIN controls
  document.getElementById('btn-toggle-hub-pin')?.addEventListener('click', () => {
    const pinInput = document.getElementById('input-hub-pin') as HTMLInputElement | null;
    const eyeBtn = document.getElementById('btn-toggle-hub-pin');
    if (!pinInput) return;
    const showing = pinInput.type === 'text';
    pinInput.type = showing ? 'password' : 'text';
    if (eyeBtn) eyeBtn.textContent = showing ? '👁️' : '🙈';
  });

  document.getElementById('btn-toggle-hub-new-pin')?.addEventListener('click', () => {
    const newPinInput = document.getElementById('input-hub-new-pin') as HTMLInputElement | null;
    const eyeBtn = document.getElementById('btn-toggle-hub-new-pin');
    if (!newPinInput) return;
    const showing = newPinInput.type === 'text';
    newPinInput.type = showing ? 'password' : 'text';
    if (eyeBtn) eyeBtn.textContent = showing ? '👁️' : '🙈';
  });

  document.getElementById('btn-save-local-hub')?.addEventListener('click', async () => {
    const urlInput = document.getElementById('input-hub-url') as HTMLInputElement | null;
    const pinInput = document.getElementById('input-hub-pin') as HTMLInputElement | null;
    const rawUrl = (urlInput?.value ?? '').trim();
    const rawPin = (pinInput?.value ?? '').trim();
    if (rawPin && !/^[\x21-\x7E]{4,64}$/.test(rawPin)) {
      showToast('⚠️ PIN 密钥需为 4~64 位英文大小写、数字或可见符号（不含空格）');
      return;
    }
    await patchSettings({
      hubUrl: rawUrl,
      hubPin: rawPin || DEFAULT_APP_SETTINGS.hubPin,
    });
    showToast('💾 已保存本机中枢连接地址与当前 PIN（已同步至 AGY /上线 插件）');
    void refreshTriLinkStatus(false);
  });

  document.getElementById('btn-sync-remote-pin')?.addEventListener('click', async () => {
    if (!window.kemiAPI?.changeRemoteHubPin) {
      showToast('一键修改服务器 PIN 需在 Electron 桌面端运行');
      return;
    }
    const urlInput = document.getElementById('input-hub-url') as HTMLInputElement | null;
    const curPinInput = document.getElementById('input-hub-pin') as HTMLInputElement | null;
    const newPinInput = document.getElementById('input-hub-new-pin') as HTMLInputElement | null;
    const targetUrl = (urlInput?.value ?? settings.hubUrl ?? '').trim();
    const typedCurPin = (curPinInput?.value ?? '').trim();
    const nextPin = (newPinInput?.value ?? '').trim();
    if (!nextPin) {
      newPinInput?.focus();
      showToast('⚠️ 请在「修改远端服务器新 PIN」输入框填写要设置的新 PIN（4~64位英文+数字+符号）');
      return;
    }
    if (!/^[\x21-\x7E]{4,64}$/.test(nextPin)) {
      newPinInput?.focus();
      showToast('⚠️ 新 PIN 密钥需为 4~64 位英文大小写、数字或可见符号（不含空格）');
      return;
    }
    showToast('🔐 正在同步修改远端服务器与本机 PIN 密钥…');
    const res = await window.kemiAPI.changeRemoteHubPin({
      hubUrl: targetUrl,
      currentPin: typedCurPin || settings.hubPin,
      newPin: nextPin,
    });
    if (res.ok) {
      if (newPinInput) newPinInput.value = '';
      if (curPinInput) curPinInput.value = nextPin;
    }
    showToast(res.message);
    void refreshTriLinkStatus(false);
  });

  document.getElementById('btn-probe-hub')?.addEventListener('click', async () => {
    await refreshTriLinkStatus(true);
  });

  document.getElementById('btn-open-hub-browser')?.addEventListener('click', async () => {
    const urlInput = document.getElementById('input-hub-url') as HTMLInputElement | null;
    const targetUrl = (urlInput?.value ?? settings.hubUrl ?? '').trim();
    if (window.kemiAPI?.openRemoteHubInBrowser) {
      const res = await window.kemiAPI.openRemoteHubInBrowser(targetUrl);
      showToast(res.message || '已打开浏览器');
    } else if (targetUrl) {
      window.open(targetUrl, '_blank');
    } else {
      showToast('⚠️ 请先填写远端网页中枢地址 (Hub URL)');
    }
  });

  document.getElementById('btn-go-online-hub')?.addEventListener('click', async () => {
    if (!window.kemiAPI?.goOnlineToWebHub) {
      showToast('该功能需在 Electron 桌面端运行');
      return;
    }
    const urlInput = document.getElementById('input-hub-url') as HTMLInputElement | null;
    const pinInput = document.getElementById('input-hub-pin') as HTMLInputElement | null;
    const rawUrl = (urlInput?.value ?? '').trim();
    const rawPin = (pinInput?.value ?? '').trim();
    if (rawUrl !== (settings.hubUrl || '') || (rawPin && rawPin !== settings.hubPin)) {
      await patchSettings({
        hubUrl: rawUrl,
        ...(rawPin && /^[\x21-\x7E]{4,64}$/.test(rawPin) ? { hubPin: rawPin } : {}),
      });
    }
    showToast('⚡ 正在将本机 Antigravity 上线至网页中枢…');
    const res = await window.kemiAPI.goOnlineToWebHub();
    showToast(res.message);
    void refreshTriLinkStatus(false);
  });

  document.getElementById('chk-syncStageToWebHub')?.addEventListener('change', async (e) => {
    const checked = (e.target as HTMLInputElement).checked;
    await patchSettings({ syncStageToWebHub: checked });
    showToast(
      checked
        ? '🔗 已开启桌面舞台配置自动同步至网页端'
        : '已关闭自动同步（仍可随时点击手动同步按钮）'
    );
  });

  document.getElementById('btn-push-stage-web')?.addEventListener('click', async () => {
    if (!window.kemiAPI?.syncStageToWebHubNow) {
      showToast('该功能需在 Electron 桌面端运行');
      return;
    }
    showToast('🔄 正在将桌面舞台灯光、频谱、背景与拖尾配置同步至网页端…');
    const res = await window.kemiAPI.syncStageToWebHubNow();
    showToast(res.message);
  });

  document.getElementById('btn-push-model-web')?.addEventListener('click', async () => {
    if (!window.kemiAPI?.syncModelToWebHubNow) {
      showToast('该功能需在 Electron 桌面端运行');
      return;
    }
    showToast('🎭 正在将当前 3D 角色模型同步至网页端…');
    const res = await window.kemiAPI.syncModelToWebHubNow();
    showToast(res.message);
  });

  void refreshTriLinkStatus(false);
}

let triLinkProbeInFlight = false;

async function refreshTriLinkStatus(showResultToast = false): Promise<void> {
  const localEl = document.getElementById('tri-link-local');
  const agentEl = document.getElementById('tri-link-agent');
  const hubEl = document.getElementById('tri-link-hub');

  if (localEl) {
    localEl.textContent = agyStatus.connected
      ? '🟢 本机直连稳定（实时 Subagents & 额度已同步）'
      : agyStatus.pluginInstalled
        ? '🟢 插件已就绪（无远端中枢亦可本机独立联动）'
        : '⚪ 待安装本机 AGY 插件';
  }

  if (!window.kemiAPI?.probeRemoteHubStatus || triLinkProbeInFlight) return;
  triLinkProbeInFlight = true;
  try {
    const urlInput = document.getElementById('input-hub-url') as HTMLInputElement | null;
    const pinInput = document.getElementById('input-hub-pin') as HTMLInputElement | null;
    const probe = await window.kemiAPI.probeRemoteHubStatus({
      hubUrl: urlInput ? urlInput.value.trim() : settings.hubUrl,
      hubPin: pinInput ? pinInput.value.trim() : settings.hubPin,
    });

    if (localEl) {
      localEl.textContent = probe.localLsConnected
        ? '🟢 本机直连稳定（AGY LS 已连通）'
        : probe.pluginInstalled
          ? '🟢 插件已就绪（启动 AGY 即自动联动）'
          : '⚪ 待安装 AGY 桥接插件';
    }
    if (agentEl) {
      if (!probe.configured) {
        agentEl.textContent = probe.localNodeAgentRunning
          ? '🟢 本地代理运行中（填写中枢地址即可跨端上线）'
          : '⚪ 纯本地桌面模式（按需点击下方一键上线）';
      } else if (probe.authValid && probe.localNodeAgentRunning) {
        agentEl.textContent = '🟢 已上线并保持双向心跳同步';
      } else if (probe.localNodeAgentRunning) {
        agentEl.textContent = '🟡 本地代理已启动，待与网页中枢对齐 PIN';
      } else {
        agentEl.textContent = '🟡 待上线（点击下方按钮或 AGY 输入 /上线）';
      }
    }
    if (hubEl) {
      if (!probe.configured) {
        hubEl.textContent = '⚪ 未配置远端（纯本地桌面模式，0 远端请求）';
      } else if (probe.authValid) {
        hubEl.textContent = `🟢 网页中枢已连通 · ${probe.nodeCount} 台设备 / ${probe.sessionCount} 个会话`;
      } else if (probe.hubReachable) {
        hubEl.textContent = '🔴 网页中枢在线，但 PIN 待校验';
      } else {
        hubEl.textContent = '🔴 网页中枢未连通（请检查地址或服务端）';
      }
    }
    if (showResultToast) {
      showToast(probe.message);
    }
  } catch {
    // ignore transient probe errors
  } finally {
    triLinkProbeInFlight = false;
  }
}

function syncUI(): void {
  // Server pill
  const serverPill = document.getElementById('pill-server');
  if (serverPill) {
    const ok = Boolean(window.kemiAPI) || wsConnected;
    serverPill.classList.toggle('online', ok);
    serverPill.innerHTML = `<span class="dot"></span>${ok ? '127.0.0.1:19540 在线' : '服务未连接'}`;
  }

  // AGY pill
  const agyPill = document.getElementById('pill-agy');
  if (agyPill) {
    agyPill.classList.toggle('online', agyStatus.connected);
    agyPill.innerHTML = `<span class="dot"></span>${
      agyStatus.connected ? 'AGY 已联动' : agyStatus.pluginInstalled ? 'AGY 插件就绪' : 'AGY 未安装'
    }`;
  }

  // Subscription Plan Tier badge (e.g. Google AI Ultra -> ✦ ULTRA)
  const planPill = document.getElementById('pill-plan-tier');
  const effPlanName = agyStatus.planName || detectedPlanName || null;
  const effPlanTier = agyStatus.planTier || detectedPlanTier || null;
  const isUltraPlan = effPlanTier === 'ultra' || (effPlanName ? /\bultra\b/i.test(effPlanName) : false);
  if (planPill) {
    if (effPlanName) {
      planPill.style.display = 'inline-flex';
      planPill.classList.toggle('tier-ultra', isUltraPlan);
      planPill.textContent = isUltraPlan ? '✦ ULTRA' : effPlanName;
      planPill.title = `当前订阅等级：${effPlanName}`;
    } else {
      planPill.style.display = 'none';
      planPill.classList.remove('tier-ultra');
    }
  }

  // State pill
  const isAutoStateMode = (settings.stateControlMode ?? 'auto') === 'auto';
  const statePill = document.getElementById('pill-state');
  if (statePill) {
    const modePrefix = isAutoStateMode ? '🤖 自动' : '🎭 手动';
    statePill.textContent = `${modePrefix}: ${petState.state}${petState.toolName ? ` (${petState.toolName})` : ''}`;
  }

  // Toggle holo button
  const toggleBtn = document.getElementById('btn-toggle-holo');
  if (toggleBtn) {
    toggleBtn.textContent = settings.holoVisible ? '隐藏全息窗' : '显示全息窗';
  }

  // Live active mode badge (3D Fullscreen vs 2D Floating Widget)
  const modeBadge = document.getElementById('pill-active-mode');
  if (modeBadge) {
    const summary = getActiveModeBadgeSummary();
    modeBadge.textContent = summary.text;
    modeBadge.className = `pill ${summary.is3d ? 'mode-3d' : 'mode-2d'}`;
  }

  // Displays dropdown
  const selDisp = document.getElementById('select-display') as HTMLSelectElement | null;
  if (selDisp) {
    const prevVal = selDisp.value;
    selDisp.innerHTML =
      displays.length === 0
        ? '<option value="">(未检测到显示器信息)</option>'
        : displays
            .map((d) => `<option value="${d.id}">${getDisplayDropdownText(d)}</option>`)
            .join('');
    const activeDispId = settings.activeDisplayId ?? settings.targetDisplayId;
    if (activeDispId !== null && activeDispId !== undefined) {
      selDisp.value = String(activeDispId);
    } else if (prevVal) {
      selDisp.value = prevVal;
    }
  }

  // Window mode segmented buttons
  const currentWinMode = settings.windowMode || 'auto';
  document.querySelectorAll('#window-mode-switcher button').forEach((btn) => {
    btn.classList.toggle('active', btn.getAttribute('data-window-mode') === currentWinMode);
  });

  // Widget size preset buttons
  const currentSizePreset = settings.widgetSizePreset || 'medium';
  document.querySelectorAll('#widget-size-switcher button[data-size-preset]').forEach((btn) => {
    btn.classList.toggle('active', btn.getAttribute('data-size-preset') === currentSizePreset);
  });
  const customSizeBtn = document.getElementById('btn-size-custom');
  if (customSizeBtn) {
    const cw = Math.round(settings.customWidgetSize?.width ?? DEFAULT_APP_SETTINGS.customWidgetSize.width);
    const ch = Math.round(settings.customWidgetSize?.height ?? DEFAULT_APP_SETTINGS.customWidgetSize.height);
    customSizeBtn.textContent = `自定义 ${cw}×${ch}`;
  }

  const chkLaunchAtStartup = document.getElementById('chk-launch-at-startup') as HTMLInputElement | null;
  if (chkLaunchAtStartup) chkLaunchAtStartup.checked = settings.launchAtStartup === true;

  const selOri = document.getElementById('select-orientation') as HTMLSelectElement | null;
  if (selOri) selOri.value = settings.calibration.orientation;

  const chkTop = document.getElementById('chk-always-on-top') as HTMLInputElement | null;
  if (chkTop) chkTop.checked = settings.alwaysOnTop;

  // Render mode buttons (reflect effectiveRenderMode)
  const effectiveRender = settings.effectiveRenderMode ?? settings.renderMode;
  document.querySelectorAll('#mode-switcher button').forEach((btn) => {
    btn.classList.toggle('active', btn.getAttribute('data-mode') === effectiveRender);
  });

  const renderHint = document.getElementById('render-mode-hint');
  if (renderHint) {
    if (settings.activeDisplayIsCompanion1 && settings.effectiveWindowMode === 'fullscreen') {
      renderHint.textContent = '🌟 已连接 Companion 1 裸眼 3D 全屏专屏 (40 视点光场输出)';
    } else if (effectiveRender === 'preview2d') {
      renderHint.textContent = '✨ 当前处于普通屏幕 / 悬浮小窗，已自动输出原生 2D 高清画面';
    } else {
      renderHint.textContent = '🔧 当前在 2D 屏幕/小窗启用了手动 3D 调试覆盖模式';
    }
  }

  // Scene brightness & 5-Channel Studio Lighting sync
  const brightness =
    typeof settings.sceneBrightness === 'number' && Number.isFinite(settings.sceneBrightness)
      ? settings.sceneBrightness
      : 0.76;
  const rngBright = document.getElementById('rng-sceneBrightness') as HTMLInputElement | null;
  const valBright = document.getElementById('val-sceneBrightness');
  if (rngBright) rngBright.value = String(brightness);
  if (valBright) {
    valBright.textContent = `${brightness.toFixed(2)} (${Math.round(brightness * 100)}%)`;
  }

  const studio = settings.studioLighting ?? DEFAULT_STUDIO_LIGHTING;
  document.querySelectorAll('#studio-preset-switcher button[data-light-preset]').forEach((btn) => {
    btn.classList.toggle('active', btn.getAttribute('data-light-preset') === studio.presetId);
  });

  const rngAmb = document.getElementById('rng-ambientIntensity') as HTMLInputElement | null;
  const valAmb = document.getElementById('val-ambientIntensity');
  const clrAmb = document.getElementById('clr-ambient') as HTMLInputElement | null;
  if (rngAmb) rngAmb.value = String(studio.ambientIntensity);
  if (valAmb) valAmb.textContent = studio.ambientIntensity.toFixed(2);
  if (clrAmb) clrAmb.value = studio.ambientColor || '#fff6f0';

  const selShading = document.getElementById('select-shading-mode') as HTMLSelectElement | null;
  const valShading = document.getElementById('val-shadingMode');
  if (selShading) selShading.value = studio.shadingMode || 'soft';
  if (valShading) valShading.textContent = studio.shadingMode === 'cel' ? '赛璐璐三色阶' : '柔光手办';

  for (const key of ['frontLight', 'leftLight', 'rightLight', 'backLight'] as const) {
    const ch = studio[key] ?? DEFAULT_STUDIO_LIGHTING[key];
    const box = document.getElementById(`box-${key}`);
    const chk = document.getElementById(`chk-${key}`) as HTMLInputElement | null;
    const clr = document.getElementById(`clr-${key}`) as HTMLInputElement | null;
    const rngInt = document.getElementById(`rng-${key}-intensity`) as HTMLInputElement | null;
    const valInt = document.getElementById(`val-${key}-intensity`);
    const rngAz = document.getElementById(`rng-${key}-azimuth`) as HTMLInputElement | null;
    const valAz = document.getElementById(`val-${key}-azimuth`);
    const rngEl = document.getElementById(`rng-${key}-elevation`) as HTMLInputElement | null;
    const valEl = document.getElementById(`val-${key}-elevation`);

    if (box) box.classList.toggle('disabled', !ch.enabled);
    if (chk) chk.checked = Boolean(ch.enabled);
    if (clr) clr.value = ch.color || '#ffffff';
    if (rngInt) rngInt.value = String(ch.intensity);
    if (valInt) valInt.textContent = ch.intensity.toFixed(2);
    if (rngAz) rngAz.value = String(ch.azimuthDeg);
    if (valAz) valAz.textContent = `${ch.azimuthDeg > 0 ? '+' : ''}${Math.round(ch.azimuthDeg)}°`;
    if (rngEl) rngEl.value = String(ch.elevationDeg);
    if (valEl) valEl.textContent = `${ch.elevationDeg > 0 ? '+' : ''}${Math.round(ch.elevationDeg)}°`;
  }

  // Main vs. Subagent completion feedback segmented buttons
  const mainDone = settings.mainAgentDoneMode ?? 'both';
  document.querySelectorAll('#main-done-mode-switcher button[data-done-mode]').forEach((btn) => {
    btn.classList.toggle('active', btn.getAttribute('data-done-mode') === mainDone);
  });
  const subDone = settings.subagentDoneMode ?? 'sound_only';
  document.querySelectorAll('#subagent-done-mode-switcher button[data-done-mode]').forEach((btn) => {
    btn.classList.toggle('active', btn.getAttribute('data-done-mode') === subDone);
  });

  // Character visibility, Spectrum, Sensitivity, MaxHeight, WalkAway, Background, Music Bar, Diorama, Audio & DayNight
  const chkCharVis = document.getElementById('chk-character-visible') as HTMLInputElement | null;
  if (chkCharVis) chkCharVis.checked = settings.characterVisible !== false;

  const chkPedestalVis = document.getElementById('chk-pedestal-visible') as HTMLInputElement | null;
  if (chkPedestalVis) chkPedestalVis.checked = settings.pedestalVisible !== false;

  const chkSpec = document.getElementById('chk-spectrum') as HTMLInputElement | null;
  if (chkSpec) chkSpec.checked = settings.spectrumEnabled !== false;
  const specSens =
    typeof settings.spectrumSensitivity === 'number' && Number.isFinite(settings.spectrumSensitivity)
      ? settings.spectrumSensitivity
      : 1.0;
  const rngSpecSens = document.getElementById('rng-spectrumSensitivity') as HTMLInputElement | null;
  const valSpecSens = document.getElementById('val-spectrumSensitivity');
  if (rngSpecSens) rngSpecSens.value = String(specSens);
  if (valSpecSens) valSpecSens.textContent = `${specSens.toFixed(2)}x`;

  const specMaxH =
    typeof settings.spectrumMaxHeight === 'number' && Number.isFinite(settings.spectrumMaxHeight)
      ? settings.spectrumMaxHeight
      : 0.68;
  const rngSpecMaxH = document.getElementById('rng-spectrumMaxHeight') as HTMLInputElement | null;
  const valSpecMaxH = document.getElementById('val-spectrumMaxHeight');
  if (rngSpecMaxH) rngSpecMaxH.value = String(specMaxH);
  if (valSpecMaxH) valSpecMaxH.textContent = `${Math.round(specMaxH * 100)}%`;

  const hudAction = settings.hudClickAction ?? 'walk_away';
  document.querySelectorAll('#hud-click-action-switcher button[data-hud-action]').forEach((btn) => {
    btn.classList.toggle('active', btn.getAttribute('data-hud-action') === hudAction);
  });

  const walkDelay =
    typeof settings.hudWalkDelaySec === 'number' && Number.isFinite(settings.hudWalkDelaySec)
      ? settings.hudWalkDelaySec
      : 0.75;
  const rngWalkDelay = document.getElementById('rng-hudWalkDelaySec') as HTMLInputElement | null;
  const valWalkDelay = document.getElementById('val-hudWalkDelaySec');
  if (rngWalkDelay) rngWalkDelay.value = String(walkDelay);
  if (valWalkDelay) valWalkDelay.textContent = `${walkDelay.toFixed(2)}s`;

  const bgMode: BackgroundMode = settings.backgroundMode ?? 'default';
  document.querySelectorAll('#bg-mode-switcher button[data-bg-mode]').forEach((btn) => {
    const m = btn.getAttribute('data-bg-mode');
    const isAct =
      m === 'media'
        ? bgMode === 'image' || bgMode === 'video'
        : m === bgMode;
    btn.classList.toggle('active', isAct);
  });
  const bgSummaryEl = document.getElementById('bg-current-summary');
  if (bgSummaryEl) {
    if (bgMode === 'image' || bgMode === 'video') {
      bgSummaryEl.textContent = `当前：${bgMode === 'video' ? '动态视频' : '图片'}壁纸 (${settings.customBackgroundName || '已加载'})`;
    } else if (bgMode === 'color') {
      bgSummaryEl.textContent = `当前：自定义渐变 (${settings.backgroundColor || '#070b19'} → ${settings.backgroundGradientEnd || '#161b33'})`;
    } else {
      bgSummaryEl.textContent = '当前：默认深空黑';
    }
  }
  const clrBgStart = document.getElementById('clr-bg-start') as HTMLInputElement | null;
  const clrBgEnd = document.getElementById('clr-bg-end') as HTMLInputElement | null;
  if (clrBgStart) clrBgStart.value = settings.backgroundColor || '#070b19';
  if (clrBgEnd) clrBgEnd.value = settings.backgroundGradientEnd || '#161b33';

  const bgDim =
    typeof settings.backgroundDim === 'number' && Number.isFinite(settings.backgroundDim)
      ? settings.backgroundDim
      : 0.18;
  const rngBgDim = document.getElementById('rng-backgroundDim') as HTMLInputElement | null;
  const valBgDim = document.getElementById('val-backgroundDim');
  if (rngBgDim) rngBgDim.value = String(bgDim);
  if (valBgDim) valBgDim.textContent = `${Math.round(bgDim * 100)}%`;

  const trailMode: CursorTrailMode = settings.cursorTrailMode ?? 'fluorescence';
  const trailColor = (settings.cursorTrailColor || '#4fd1c5').toLowerCase();
  document.querySelectorAll('#cursor-trail-mode-switcher button[data-trail-mode]').forEach((btn) => {
    btn.classList.toggle('active', btn.getAttribute('data-trail-mode') === trailMode);
  });
  const clrTrail = document.getElementById('clr-cursor-trail') as HTMLInputElement | null;
  if (clrTrail) clrTrail.value = trailColor;
  document.querySelectorAll('#cursor-trail-swatches button[data-trail-color]').forEach((btn) => {
    btn.classList.toggle(
      'active',
      (btn.getAttribute('data-trail-color') || '').toLowerCase() === trailColor
    );
  });

  const chkMusic = document.getElementById('chk-music-bar') as HTMLInputElement | null;
  if (chkMusic) chkMusic.checked = settings.musicBarEnabled !== false;
  const musicInlineHint = document.getElementById('now-playing-inline-hint');
  if (musicInlineHint) {
    musicInlineHint.textContent =
      nowPlaying.playing && nowPlaying.title
        ? `正在播放: ${nowPlaying.title}`
        : nowPlaying.title
          ? `已暂停: ${nowPlaying.title}`
          : 'B站/网易云/QQ音乐';
  }
  const chkDiorama = document.getElementById('chk-diorama') as HTMLInputElement | null;
  if (chkDiorama) chkDiorama.checked = (settings.showStageBox ?? settings.dioramaEnabled) !== false;
  const chkSound = document.getElementById('chk-sound') as HTMLInputElement | null;
  if (chkSound) chkSound.checked = settings.soundEnabled;
  const pedestalOn = settings.pedestalVisible !== false;
  const chkAudio = document.getElementById('chk-audio-reactive') as HTMLInputElement | null;
  const rowAudio = document.getElementById('row-audio-reactive');
  const hintAudio = document.getElementById('hint-audio-reactive');
  const lblSwitchAudio = document.getElementById('lbl-switch-audio-reactive');
  if (chkAudio) {
    chkAudio.disabled = !pedestalOn;
    chkAudio.checked = pedestalOn && Boolean(settings.audioReactive);
  }
  if (rowAudio) {
    rowAudio.classList.toggle('is-disabled', !pedestalOn);
  }
  if (hintAudio) {
    hintAudio.textContent = pedestalOn ? '随底座关闭自动联动关闭' : '已随底座一并关闭';
    hintAudio.classList.toggle('linked-off-hint', !pedestalOn);
  }
  if (lblSwitchAudio) {
    lblSwitchAudio.title = pedestalOn
      ? '底座音频呼吸律动光环'
      : '已随底座一并关闭（开启「显示角色脚下底座」后自动恢复）';
  }
  const chkDayNight = document.getElementById('chk-daynight') as HTMLInputElement | null;
  if (chkDayNight) chkDayNight.checked = settings.dayNightAuto;

  // Calibration sliders
  const cal = settings.calibration;
  const setSlider = (key: keyof CalibrationConfig, digits: number) => {
    const rng = document.getElementById(`rng-${key}`) as HTMLInputElement | null;
    const val = document.getElementById(`val-${key}`);
    const num = Number(cal[key]);
    if (rng) rng.value = String(num);
    if (val) val.textContent = digits === 0 ? String(Math.round(num)) : num.toFixed(digits);
  };
  setSlider('pitch', 4);
  setSlider('slope', 4);
  setSlider('center', 4);
  setSlider('viewCount', 0);
  setSlider('depthStrength', 2);
  setSlider('focalPlane', 2);

  const btnOrigin = document.getElementById('btn-preset-origin');
  if (btnOrigin) {
    const originVal = settings.calibrationOriginCenter ?? 4.6481875;
    btnOrigin.textContent = `出厂正视 ${originVal.toFixed(2)}`;
  }
  const btnPlat = document.getElementById('btn-preset-platform');
  if (btnPlat) {
    const platVal = settings.calibrationPlatformCenter ?? -0.6477275;
    btnPlat.textContent = `平台校准 ${platVal.toFixed(2)}`;
  }

  const calBadge = document.getElementById('pill-cal-source');
  if (calBadge) {
    const src = settings.calibrationSource;
    const dev = settings.calibrationDeviceId ? ` (${settings.calibrationDeviceId})` : '';
    if (src === 'openstage-pipe') {
      calBadge.className = 'pill online';
      calBadge.textContent = `OpenstageAI 实时硬件校准${dev}`;
    } else if (src === 'cubevi-log') {
      calBadge.className = 'pill online';
      calBadge.textContent = `本机硬件校准${dev}`;
    } else if (src === 'manual') {
      calBadge.className = 'pill active-state';
      calBadge.textContent = '手动微调';
    } else {
      calBadge.className = 'pill';
      calBadge.textContent = `出厂校准${dev}`;
    }
  }

  const chkInv = document.getElementById('chk-invert-views') as HTMLInputElement | null;
  if (chkInv) chkInv.checked = cal.invertViews;

  // Character framing controls
  const cScale = settings.characterScale ?? DEFAULT_APP_SETTINGS.characterScale;
  const cOffX = settings.characterOffsetX ?? DEFAULT_APP_SETTINGS.characterOffsetX;
  const cOffY = settings.characterOffsetY ?? DEFAULT_APP_SETTINGS.characterOffsetY;
  const rngScale = document.getElementById('rng-charScale') as HTMLInputElement | null;
  const valScale = document.getElementById('val-charScale');
  if (rngScale) rngScale.value = String(cScale);
  if (valScale) valScale.textContent = `${cScale.toFixed(2)}x`;

  const rngOffX = document.getElementById('rng-charOffsetX') as HTMLInputElement | null;
  const valOffX = document.getElementById('val-charOffsetX');
  if (rngOffX) rngOffX.value = String(cOffX);
  if (valOffX) valOffX.textContent = `${cOffX >= 0 ? '+' : ''}${cOffX.toFixed(2)}`;

  const rngOffY = document.getElementById('rng-charOffsetY') as HTMLInputElement | null;
  const valOffY = document.getElementById('val-charOffsetY');
  if (rngOffY) rngOffY.value = String(cOffY);
  if (valOffY) valOffY.textContent = `${cOffY >= 0 ? '+' : ''}${cOffY.toFixed(2)}`;

  // State buttons highlight (8-button strict single-selection group: 7 manual performance states + 8th Auto-Recognition mode)
  const autoStateActive = (settings.stateControlMode ?? 'auto') === 'auto';
  document.querySelectorAll('#state-buttons .state-btn[data-state]').forEach((btn) => {
    const isCurrentState = btn.getAttribute('data-state') === petState.state;
    btn.classList.toggle('active', !autoStateActive && isCurrentState);
    btn.classList.remove('auto-current');
  });
  const autoBtn = document.getElementById('btn-state-auto');
  if (autoBtn) {
    autoBtn.classList.toggle('active', autoStateActive);
  }
  const autoBadge = document.getElementById('badge-state-auto');
  if (autoBadge) {
    autoBadge.textContent = autoStateActive ? '实时联动' : '点击恢复';
  }
  const autoSub = document.getElementById('sub-state-auto');
  if (autoSub) {
    if (autoStateActive) {
      const recognizedMeta = STATE_METAS.find((m) => m.id === petState.state);
      const recognizedLabel = recognizedMeta
        ? `${recognizedMeta.icon} ${recognizedMeta.label}`
        : petState.state;
      autoSub.textContent = `当前识别：${recognizedLabel}（点击左侧可切手动）`;
    } else {
      autoSub.textContent = '点击恢复实时联动主会话与子代理';
    }
  }
  const liveSubEl = document.getElementById('val-live-subagents');
  if (liveSubEl) {
    liveSubEl.textContent = String(Math.max(0, Math.round(petState.subagentCount ?? 0)));
  }

  // Model & VRMA/VMD info
  const modelInfo = document.getElementById('model-info');
  if (modelInfo) {
    const activeFmt = settings.customModelFormat ?? 'pmx';
    const fmtStr = ` [${activeFmt.toUpperCase()}]`;
    const modelStr = settings.customModelName
      ? `<strong>${settings.customModelName}</strong>${fmtStr}`
      : `<strong>🌟 流萤 3.0 (默认精模 · 流萤3.0.pmx)</strong> [PMX]`;
    const motionDefault =
      activeFmt === 'glb'
        ? '模型内置 GLB 骨骼动画'
        : '60FPS VRMA 光学动捕重定向库 (+ VMD 兼容)';
    const vrmaStr = settings.customVrmaName
      ? `<strong>${settings.customVrmaName}</strong> (自定义)`
      : `<strong>${motionDefault}</strong>`;
    modelInfo.innerHTML = `当前模型：${modelStr} &nbsp;·&nbsp; 当前动作：${vrmaStr}`;
  }

  // Unified Character Gallery tab counts & active tab (PMX + VRM unified on the primary character switching page!)
  const hiddenIds = Array.isArray(settings.hiddenModelIds) ? settings.hiddenModelIds : [];
  const hiddenSet = new Set(hiddenIds);
  const visiblePresets = localPresets.filter((p) => !hiddenSet.has(p.id));

  const characterPresets = visiblePresets.filter(
    (p) => p.category === 'pmx' || p.category === 'vrm' || p.format === 'pmx' || p.format === 'vrm'
  );
  const petPresets = visiblePresets.filter((p) => p.category === 'playmate' && p.format === 'glb');

  const tabPmx = document.getElementById('tab-pmx');
  if (tabPmx) {
    tabPmx.textContent = `💎 角色模型库 · PMX / VRM (${characterPresets.length + 1})`;
    tabPmx.classList.toggle('active', galleryTab === 'pmx');
  }
  const tabPet = document.getElementById('tab-playmate');
  if (tabPet) {
    tabPet.textContent = `🐾 官方萌宠 GLB (${petPresets.length})`;
    tabPet.classList.toggle('active', galleryTab === 'playmate');
  }

  // Character Gallery cards
  const presetsWrap = document.getElementById('local-model-presets');
  if (presetsWrap) {
    const builtinFireflyPmx: LocalModelPreset = {
      id: '__builtin_firefly_pmx__',
      label: '🌟 流萤 3.0 (默认精模)',
      tag: '星穹铁道 · 内置高精 MMD (.pmx)',
      fileName: '流萤3.0.pmx',
      format: 'pmx',
      category: 'builtin',
      pinned: true,
    };

    let list: LocalModelPreset[] =
      galleryTab === 'pmx' ? [builtinFireflyPmx, ...characterPresets] : petPresets;

    if (gallerySearch) {
      list = [builtinFireflyPmx, ...visiblePresets].filter(
        (p) =>
          p.label.toLowerCase().includes(gallerySearch) ||
          (p.tag && p.tag.toLowerCase().includes(gallerySearch)) ||
          p.fileName.toLowerCase().includes(gallerySearch)
      );
    }

    if (list.length === 0) {
      presetsWrap.innerHTML = `<div style="color: var(--text-muted); padding: 10px; font-size: 12px;">未找到匹配角色</div>`;
    } else {
      const escapeHtml = (s: string) =>
        s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

      presetsWrap.innerHTML = list
        .map((p) => {
          const isBuiltin = p.id === '__builtin_firefly_pmx__';
          const isCurrent = isBuiltin
            ? !settings.customModelUrl
            : settings.customModelName === p.label;
          const monogram = escapeHtml(
            p.label.replace(/^[【\[★✨🌟💙🎀🐱🦊⚡🐾\s]+/, '').slice(0, 1) || '✦'
          );
          const thumbHtml = p.thumbnailUrl
            ? `<img class="gallery-thumb" src="${escapeHtml(p.thumbnailUrl)}" alt="" loading="lazy" />`
            : `<div class="gallery-thumb">${monogram}</div>`;
          const fmtClass = p.format === 'pmx' ? 'pmx' : p.format === 'vrm' ? 'vrm' : 'glb';
          const fmtUpper = escapeHtml(p.format.toUpperCase());
          const cornerBadgeHtml = `<span class="gallery-corner-badge is-${fmtClass} ${isBuiltin ? 'no-del' : ''}">${fmtUpper}</span>`;
          const deleteBtnHtml = isBuiltin
            ? ''
            : `<button type="button" class="gallery-delete-btn" data-delete-preset-id="${escapeHtml(p.id)}" title="从软件画廊移除此模型">✕</button>`;
          return `
            <div class="gallery-card ${isCurrent ? 'active' : ''}" role="button" tabindex="0" data-preset-id="${escapeHtml(p.id)}" data-model-format="${fmtClass}" title="${escapeHtml(p.label)} (${escapeHtml(p.fileName)})">
              ${cornerBadgeHtml}
              ${thumbHtml}
              <div class="gallery-meta">
                <div class="gallery-name">${escapeHtml(p.label)}</div>
                <div class="gallery-sub"><span class="fmt-badge ${fmtClass}">${fmtUpper}</span>${escapeHtml(p.tag || p.fileName)}</div>
              </div>
              ${deleteBtnHtml}
            </div>
          `;
        })
        .join('');

      const activatePresetCard = async (id: string): Promise<void> => {
        if (id === '__builtin_firefly_pmx__') {
          if (window.kemiAPI) {
            settings = await window.kemiAPI.resetToKemi();
            syncUI();
          } else {
            await patchSettings({ customModelUrl: null, customModelName: null, customModelFormat: null });
          }
          showToast('已切换至默认精模：🌟 流萤 3.0 (流萤3.0.pmx)');
          return;
        }
        if (!window.kemiAPI) {
          showToast('切换本地角色画廊需在 Electron 桌面端运行');
          return;
        }
        const res = await window.kemiAPI.applyLocalModelPreset(id);
        showToast(res.message);
      };

      presetsWrap.querySelectorAll('.gallery-card[data-preset-id]').forEach((card) => {
        card.addEventListener('click', () => {
          const id = card.getAttribute('data-preset-id');
          if (id) void activatePresetCard(id);
        });
        card.addEventListener('keydown', (ev) => {
          const ke = ev as KeyboardEvent;
          if (ke.key === 'Enter' || ke.key === ' ') {
            ke.preventDefault();
            const id = card.getAttribute('data-preset-id');
            if (id) void activatePresetCard(id);
          }
        });
      });

      presetsWrap.querySelectorAll('button[data-delete-preset-id]').forEach((delBtn) => {
        delBtn.addEventListener('click', async (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          const delId = delBtn.getAttribute('data-delete-preset-id');
          if (!delId || delId === '__builtin_firefly_pmx__') return;

          const target = localPresets.find((x) => x.id === delId);
          const wasActive = Boolean(target && settings.customModelName === target.label);
          const nextHidden = Array.from(new Set([...(settings.hiddenModelIds || []), delId]));

          if (wasActive) {
            if (window.kemiAPI) {
              await window.kemiAPI.resetToKemi();
            }
            await patchSettings({
              hiddenModelIds: nextHidden,
              customModelUrl: null,
              customModelName: null,
              customModelFormat: null,
            });
            if (window.kemiAPI) {
              localPresets = await window.kemiAPI.getLocalModelPresets().catch(() => localPresets);
              syncUI();
            }
            showToast(`已从画廊移除「${target?.label || delId}」，并自动切回默认流萤 3.0`);
          } else {
            await patchSettings({ hiddenModelIds: nextHidden });
            if (window.kemiAPI) {
              localPresets = await window.kemiAPI.getLocalModelPresets().catch(() => localPresets);
              syncUI();
            }
            showToast(`已从软件画廊移除「${target?.label || delId}」`);
          }
        });
      });
    }
  }

  // Sync Remote Hub URL & PIN inputs (without clobbering active typing)
  const hubUrlInput = document.getElementById('input-hub-url') as HTMLInputElement | null;
  if (hubUrlInput && document.activeElement !== hubUrlInput) {
    hubUrlInput.value = settings.hubUrl ?? '';
  }
  const hubPinInput = document.getElementById('input-hub-pin') as HTMLInputElement | null;
  if (hubPinInput && document.activeElement !== hubPinInput) {
    hubPinInput.value = settings.hubPin ?? DEFAULT_APP_SETTINGS.hubPin;
  }
  const syncWebChk = document.getElementById('chk-syncStageToWebHub') as HTMLInputElement | null;
  if (syncWebChk) {
    syncWebChk.checked = settings.syncStageToWebHub !== false;
  }
  const localTriEl = document.getElementById('tri-link-local');
  if (localTriEl && !triLinkProbeInFlight) {
    localTriEl.textContent = agyStatus.connected
      ? '🟢 本机直连稳定（实时 Subagents & 额度已同步）'
      : agyStatus.pluginInstalled
        ? '🟢 插件已就绪（无远端中枢亦可本机独立联动）'
        : '⚪ 待安装本机 AGY 插件';
  }
  const hubPinHint = document.getElementById('hub-pin-hint');
  if (hubPinHint) {
    const curUrl = (settings.hubUrl || '').trim();
    hubPinHint.textContent = curUrl
      ? `当前三端全联动中枢：${curUrl} · 桌面端可实时联动同步网页舞台配置与角色，也可在下方一键改密`
      : '当前为纯桌面本地模式（0 远端请求，本机 AGY ↔ KemiHolo 直连稳定）；填写网页中枢地址即可升级为三端全联动';
  }

  // AGY info
  syncAgyExeSelectorUI();
  const agyInfo = document.getElementById('agy-info');
  if (agyInfo) {
    const lastStr = agyStatus.lastEventAt
      ? new Date(agyStatus.lastEventAt).toLocaleTimeString()
      : '尚无事件';
    const planHtml = effPlanName
      ? ` &nbsp;·&nbsp; 订阅等级：<span class="ctrl-plan-tag ${isUltraPlan ? 'is-ultra' : ''}">${
          isUltraPlan ? `✦ ULTRA (${escapeHtmlText(effPlanName)})` : escapeHtmlText(effPlanName)
        }</span>`
      : '';
    agyInfo.innerHTML = `
      插件状态：<strong>${agyStatus.pluginInstalled ? '已安装 (kemi-holo-bridge)' : '未安装'}</strong>${planHtml}<br/>
      最近联动：<strong>${lastStr}</strong> ${petState.message ? `— ${escapeHtmlText(petState.message)}` : ''}
    `;
  }
}

async function refreshControlPlanTier(): Promise<void> {
  try {
    if (window.kemiAPI?.getAgyHudStatus) {
      const hud = await window.kemiAPI.getAgyHudStatus();
      if (hud?.planName) {
        detectedPlanName = hud.planName;
        detectedPlanTier = hud.planTier ?? (/\bultra\b/i.test(hud.planName) ? 'ultra' : 'standard');
        syncUI();
      }
      return;
    }
    const res = await fetch(`${LOCAL_SERVER_HTTP_URL}/agy-hud-status`);
    if (res.ok) {
      const hud = (await res.json()) as { planName?: string | null; planTier?: AgyPlanTier | null };
      if (hud?.planName) {
        detectedPlanName = hud.planName;
        detectedPlanTier = hud.planTier ?? (/\bultra\b/i.test(hud.planName) ? 'ultra' : 'standard');
        syncUI();
      }
    }
  } catch {
    // ignore transient offline state
  }
}

async function bootstrap(): Promise<void> {
  renderShell();

  if (window.kemiAPI) {
    const [init, presets] = await Promise.all([
      window.kemiAPI.getInitState(),
      window.kemiAPI.getLocalModelPresets().catch(() => []),
    ]);
    petState = init.petState;
    settings = init.settings;
    displays = init.displays;
    agyStatus = init.agyStatus;
    if (init.nowPlaying) nowPlaying = init.nowPlaying;
    localPresets = presets;
    syncUI();
    void refreshAgyDiscovery();
    void refreshControlPlanTier();

    window.kemiAPI.onSettingsChanged((s) => {
      settings = s;
      syncUI();
    });
    window.kemiAPI.onPetStateChanged((st) => {
      petState = st;
      syncUI();
    });
    window.kemiAPI.onDisplaysChanged((d) => {
      displays = d;
      syncUI();
    });
    window.kemiAPI.onAgyStatusChanged((a) => {
      agyStatus = a;
      syncUI();
    });
    window.kemiAPI.onNowPlayingChanged((np) => {
      nowPlaying = np;
      syncUI();
    });
  } else {
    syncUI();
    connectWebSocketFallback();
    void refreshControlPlanTier();
  }
}

bootstrap();
