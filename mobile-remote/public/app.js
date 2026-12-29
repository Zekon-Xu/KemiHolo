import {
  mountWebHoloStage,
  createCursorTrailOverlay,
  installGlobalTactileButtons,
} from '/holo-bundle/web-holo-stage.js?v=5.3';

const PIN_STORAGE_KEY = 'agy_mobile_remote_pin';
const PREFS_STORAGE_KEY = 'agy_holo_web_prefs_v1';
const PREFS_SCHEMA_VERSION = 3;
const CUSTOM_PIN_RE = /^[\x21-\x7E]{4,64}$/;

function normalizeWalkDelaySec(val, fallback = 0.75) {
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(5.0, Math.max(0.25, Number((Math.round(num * 20) / 20).toFixed(2))));
}

function normalizeCharacterOffsetY(val, fallback = 0.0) {
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(0.75, Math.max(-0.65, Number((Math.round(num * 50) / 50).toFixed(2))));
}

function resolveInitialPin() {
  const params = new URLSearchParams(window.location.search);
  const urlPin = params.get('pin');
  if (urlPin && urlPin.trim()) {
    const clean = urlPin.trim();
    localStorage.setItem(PIN_STORAGE_KEY, clean);
    params.delete('pin');
    const qs = params.toString();
    const cleanHref = `${window.location.pathname}${qs ? `?${qs}` : ''}${window.location.hash || ''}`;
    try {
      window.history.replaceState({}, '', cleanHref);
    } catch {}
    return clean;
  }
  const saved = localStorage.getItem(PIN_STORAGE_KEY);
  if (saved && saved.trim()) return saved.trim();
  return '';
}

function migrateWebPrefsIfNeeded(parsed) {
  if (!parsed || typeof parsed !== 'object') return {};
  const next = { ...parsed };
  const ver = Number(next.prefsSchemaVersion) || 0;
  if (ver < 2) {
    const sc = Number(next.characterScale);
    if (!Number.isFinite(sc) || (sc >= 1.26 && sc <= 1.38)) {
      next.characterScale = 1.12;
    }
  }
  if (ver < PREFS_SCHEMA_VERSION) {
    if (next.hudWalkDelaySec === undefined || Number(next.hudWalkDelaySec) === 3) {
      next.hudWalkDelaySec = 0.75;
    } else {
      next.hudWalkDelaySec = normalizeWalkDelaySec(next.hudWalkDelaySec, 0.75);
    }
    next.prefsSchemaVersion = PREFS_SCHEMA_VERSION;
  } else {
    next.hudWalkDelaySec = normalizeWalkDelaySec(next.hudWalkDelaySec, 0.75);
  }
  if (next.characterOffsetY !== undefined) {
    next.characterOffsetY = normalizeCharacterOffsetY(next.characterOffsetY, 0.0);
  }
  return next;
}

function loadLocalPrefsCache() {
  try {
    const raw = localStorage.getItem(PREFS_STORAGE_KEY);
    if (!raw) return {};
    const migrated = migrateWebPrefsIfNeeded(JSON.parse(raw));
    localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(migrated));
    return migrated;
  } catch {
    return {};
  }
}

function saveLocalPrefsCache(prefs) {
  try {
    localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {}
}

const DEFAULT_PREFS = {
  prefsSchemaVersion: PREFS_SCHEMA_VERSION,
  selectedModelSlug: 'firefly-3-0',
  hiddenModelSlugs: [],
  characterVisible: true,
  pedestalVisible: true,
  spectrumEnabled: true,
  dioramaEnabled: true,
  lightingPreset: 'hsr-figurine',
  shadingMode: 'soft',
  sceneBrightness: 0.76,
  characterScale: 1.12,
  characterOffsetY: 0.0,
  backgroundMode: 'default',
  backgroundColor: '#070b19',
  backgroundGradientEnd: '#161b33',
  customWallpaperUrl: null,
  quickAskFamily: 'helium',
  quickAskEffort: 'medium',
  quickAskUseRoleCard: true,
  hudClickAction: 'walk_away',
  hudWalkDelaySec: 0.75,
  cursorTrailMode: 'fluorescence',
  cursorTrailColor: '#4fd1c5',
};

const state = {
  pin: resolveInitialPin(),
  prefs: { ...DEFAULT_PREFS, ...loadLocalPrefsCache() },
  webModels: [
    {
      slug: 'firefly-3-0',
      name: '流萤 3.0',
      fullName: '流萤 3.0 (Firefly)',
      personaName: '流萤',
      format: 'pmx',
      tag: '★ 默认高精模 · 星穹铁道',
      modelUrl: '/models/firefly-3-0/%E6%B5%81%E8%90%A43.0.pmx',
      pmxUrl: '/models/firefly-3-0/%E6%B5%81%E8%90%A43.0.pmx',
    },
  ],
  nodes: [],
  sessions: [],
  quotaGroups: [],
  planName: (() => {
    try {
      return window.localStorage.getItem('agy_holo_plan_name_v1') || null;
    } catch {
      return null;
    }
  })(),
  planTier: (() => {
    try {
      return window.localStorage.getItem('agy_holo_plan_tier_v1') || null;
    } catch {
      return null;
    }
  })(),
  quotaSourceDevice: null,
  desktopAudio: null,
  selectedDevice: 'all',
  sessionArchiveView: 'active', // 'active' | 'archived'
  pendingDeleteConfirms: new Map(), // Map<sessionKey, timeoutId>
  managingSessionKeys: new Set(),
  // In-session multi-turn chat state
  activeSessionKey: null,
  activeSessionId: '',
  activeSessionDevice: '',
  activeSessionTitle: '',
  sessionDetails: new Map(),
  optimisticMessages: new Map(),
  lastRenderedThreadSig: '',
  isSendingSessionReply: false,
  // Quick-Ask floating mini chat window state
  qaOpen: false,
  qaBusy: false,
  qaDeviceId: '',
  qaConvId: null,
  qaConvDevice: '',
  qaSignature: '',
  qaPriorMessages: [],
  qaActiveMessages: [],
  qaMessages: [],
  qaPollTimer: null,
  // Sheets & UI state
  quotaSheetOpen: false,
  modelsDrawerOpen: false,
  contextMenuOpen: false,
  listeningTarget: null, // 'qa' | 'session' | null
};

const els = {
  customBgLayer: document.getElementById('customBgLayer'),
  customBgImg: document.getElementById('customBgImg'),
  customBgDim: document.getElementById('customBgDim'),
  holoStageContainer: document.getElementById('holoStageContainer'),
  stageTopHud: document.querySelector('.stage-top-hud'),
  stageBottomBar: document.querySelector('.stage-bottom-bar'),
  modelLoadingPill: document.getElementById('modelLoadingPill'),
  modelLoadingText: document.getElementById('modelLoadingText'),
  touchHoldRipple: document.getElementById('touchHoldRipple'),
  deviceStatusPill: document.getElementById('deviceStatusPill'),
  connDot: document.getElementById('connDot'),
  connText: document.getElementById('connText'),
  topPlanBadge: document.getElementById('topPlanBadge'),
  activeModelBadge: document.getElementById('activeModelBadge'),
  liveHookPill: document.getElementById('liveHookPill'),
  topQuickAskBtn: document.getElementById('topQuickAskBtn'),
  topSessionsQuotaBtn: document.getElementById('topSessionsQuotaBtn'),
  topModelsSettingsBtn: document.getElementById('topModelsSettingsBtn'),
  topAudioMenuBtn: document.getElementById('topAudioMenuBtn'),
  topAudioBtnLabel: document.getElementById('topAudioBtnLabel'),
  audioPopover: document.getElementById('audioPopover'),
  toggleTabAudioBtn: document.getElementById('toggleTabAudioBtn'),
  playLocalAudioBtn: document.getElementById('playLocalAudioBtn'),
  toggleLocalPauseBtn: document.getElementById('toggleLocalPauseBtn'),
  toggleMicAudioBtn: document.getElementById('toggleMicAudioBtn'),
  toggleDemoChordBtn: document.getElementById('toggleDemoChordBtn'),
  localAudioFileInput: document.getElementById('localAudioFileInput'),
  nowPlayingCapsule: document.getElementById('nowPlayingCapsule'),
  nowPlayingText: document.getElementById('nowPlayingText'),
  stageContextMenu: document.getElementById('stageContextMenu'),
  ctxQuickAskBtn: document.getElementById('ctxQuickAskBtn'),
  ctxRandomMotionBtn: document.getElementById('ctxRandomMotionBtn'),
  ctxSwitchModelBtn: document.getElementById('ctxSwitchModelBtn'),
  ctxQuotaSessionsBtn: document.getElementById('ctxQuotaSessionsBtn'),
  ctxToggleCharBtn: document.getElementById('ctxToggleCharBtn'),
  ctxToggleCharLabel: document.getElementById('ctxToggleCharLabel'),
  ctxTogglePedestalBtn: document.getElementById('ctxTogglePedestalBtn'),
  ctxTogglePedestalLabel: document.getElementById('ctxTogglePedestalLabel'),
  ctxToggleSpecBtn: document.getElementById('ctxToggleSpecBtn'),
  ctxToggleSpecLabel: document.getElementById('ctxToggleSpecLabel'),
  quickAskWindow: document.getElementById('quickAskWindow'),
  qaWindowTitle: document.getElementById('qaWindowTitle'),
  qaDeviceSelect: document.getElementById('qaDeviceSelect'),
  qaNewConvBtn: document.getElementById('qaNewConvBtn'),
  qaCloseBtn: document.getElementById('qaCloseBtn'),
  qaFamilySelect: document.getElementById('qaFamilySelect'),
  qaEffortSelect: document.getElementById('qaEffortSelect'),
  qaOptXHigh: document.getElementById('qaOptXHigh'),
  qaRoleCardBtn: document.getElementById('qaRoleCardBtn'),
  qaMessages: document.getElementById('qaMessages'),
  qaSlashPopup: document.getElementById('qaSlashPopup'),
  qaVoiceBtn: document.getElementById('qaVoiceBtn'),
  qaInput: document.getElementById('qaInput'),
  qaSendBtn: document.getElementById('qaSendBtn'),
  quotaSessionsSheet: document.getElementById('quotaSessionsSheet'),
  planNameBadge: document.getElementById('planNameBadge'),
  lastUpdatedText: document.getElementById('lastUpdatedText'),
  refreshBtn: document.getElementById('refreshBtn'),
  openNodesBtn: document.getElementById('openNodesBtn'),
  closeQuotaSheetBtn: document.getElementById('closeQuotaSheetBtn'),
  dashboardMain: document.getElementById('dashboardMain'),
  bannerSlot: document.getElementById('bannerSlot'),
  quotaSourceText: document.getElementById('quotaSourceText'),
  quotaGroupsGrid: document.getElementById('quotaGroupsGrid'),
  activeSessionPanel: document.getElementById('activeSessionPanel'),
  activeThreadDevice: document.getElementById('activeThreadDevice'),
  activeThreadState: document.getElementById('activeThreadState'),
  activeThreadTitle: document.getElementById('activeThreadTitle'),
  refreshThreadBtn: document.getElementById('refreshThreadBtn'),
  closeThreadBtn: document.getElementById('closeThreadBtn'),
  chatThreadBody: document.getElementById('chatThreadBody'),
  chatThreadLiveBar: document.getElementById('chatThreadLiveBar'),
  chatThreadLiveText: document.getElementById('chatThreadLiveText'),
  sessionSlashPopup: document.getElementById('sessionSlashPopup'),
  sessionVoiceBtn: document.getElementById('sessionVoiceBtn'),
  sessionReplyInput: document.getElementById('sessionReplyInput'),
  sessionReplySendBtn: document.getElementById('sessionReplySendBtn'),
  sessionCountText: document.getElementById('sessionCountText'),
  openNewTaskComposerBtn: document.getElementById('openNewTaskComposerBtn'),
  deviceChips: document.getElementById('deviceChips'),
  sessionArchiveSwitch: document.getElementById('sessionArchiveSwitch'),
  tabActiveSessions: document.getElementById('tabActiveSessions'),
  tabArchivedSessions: document.getElementById('tabArchivedSessions'),
  activeSessionsBadge: document.getElementById('activeSessionsBadge'),
  archivedSessionsBadge: document.getElementById('archivedSessionsBadge'),
  sessionList: document.getElementById('sessionList'),
  modelsSettingsDrawer: document.getElementById('modelsSettingsDrawer'),
  restoreHiddenModelsBtn: document.getElementById('restoreHiddenModelsBtn'),
  closeModelsDrawerBtn: document.getElementById('closeModelsDrawerBtn'),
  uploadModelBtn: document.getElementById('uploadModelBtn'),
  uploadModelFileInput: document.getElementById('uploadModelFileInput'),
  modelCardsGrid: document.getElementById('modelCardsGrid'),
  prefCharVisible: document.getElementById('prefCharVisible'),
  prefPedestalVisible: document.getElementById('prefPedestalVisible'),
  prefSpectrumEnabled: document.getElementById('prefSpectrumEnabled'),
  prefDioramaEnabled: document.getElementById('prefDioramaEnabled'),
  prefWalkAway: document.getElementById('prefWalkAway'),
  prefLightingSelect: document.getElementById('prefLightingSelect'),
  prefShadingSelect: document.getElementById('prefShadingSelect'),
  prefScaleRange: document.getElementById('prefScaleRange'),
  prefScaleVal: document.getElementById('prefScaleVal'),
  prefBrightnessRange: document.getElementById('prefBrightnessRange'),
  prefBrightnessVal: document.getElementById('prefBrightnessVal'),
  prefOffsetYRange: document.getElementById('prefOffsetYRange'),
  prefOffsetYVal: document.getElementById('prefOffsetYVal'),
  prefOffsetYResetBtn: document.getElementById('prefOffsetYResetBtn'),
  prefWalkDelayRange: document.getElementById('prefWalkDelayRange'),
  prefWalkDelayVal: document.getElementById('prefWalkDelayVal'),
  uploadWallpaperBtn: document.getElementById('uploadWallpaperBtn'),
  wallpaperFileInput: document.getElementById('wallpaperFileInput'),
  colorPickersRow: document.getElementById('colorPickersRow'),
  prefBgColor1: document.getElementById('prefBgColor1'),
  prefBgColor2: document.getElementById('prefBgColor2'),
  prefTrailColor: document.getElementById('prefTrailColor'),
  webCursorTrailCanvas: document.getElementById('webCursorTrailCanvas'),
  nodesModal: document.getElementById('nodesModal'),
  addNodeForm: document.getElementById('addNodeForm'),
  nodeNameInput: document.getElementById('nodeNameInput'),
  nodeUrlInput: document.getElementById('nodeUrlInput'),
  nodePinInput: document.getElementById('nodePinInput'),
  scanLanBtn: document.getElementById('scanLanBtn'),
  modalNodeList: document.getElementById('modalNodeList'),
  pinModal: document.getElementById('pinModal'),
  pinForm: document.getElementById('pinForm'),
  pinInput: document.getElementById('pinInput'),
  togglePinModalEyeBtn: document.getElementById('togglePinModalEyeBtn'),
  webNewPinInput: document.getElementById('webNewPinInput'),
  webToggleNewPinBtn: document.getElementById('webToggleNewPinBtn'),
  webChangePinBtn: document.getElementById('webChangePinBtn'),
  toast: document.getElementById('toast'),
};

let toastTimer = null;
function showToast(msg, isError = false, duration = 3000) {
  els.toast.textContent = msg;
  els.toast.classList.toggle('error', isError);
  els.toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.add('hidden'), duration);
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function stripRoleCardPrefix(text) {
  return String(text || '')
    .replace(/\[KEMI_ROLE_CARD_START\][\s\S]*?\[KEMI_ROLE_CARD_END\]\s*/g, '')
    .replace(/\[KEMI_ROLE_CARD_START\][\s\S]*$/g, '')
    .trim();
}

function formatRelativeTime(iso) {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 45) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

async function apiFetch(url, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (state.pin) headers['X-Remote-Pin'] = state.pin;
  const res = await fetch(url, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (res.status === 429) {
    const msg = data.error || 'PIN 验证失败次数过多，请稍后再试';
    showToast(msg, true, 4500);
    throw new Error(msg);
  }
  if (res.status === 401 && data.authRequired) {
    state.pin = '';
    localStorage.removeItem(PIN_STORAGE_KEY);
    els.pinModal.classList.remove('hidden');
    els.pinInput.focus();
    throw new Error('需要输入访问 PIN 码');
  }
  return { ok: res.ok, status: res.status, data };
}

// ============================================================================
// 1. Mount Client-Side WebGL2 3D Stage & Sync Persistent Model / Stage Prefs
// ============================================================================

const initialModel =
  state.webModels.find((m) => m.slug === state.prefs.selectedModelSlug) || state.webModels[0];

const holoStage = mountWebHoloStage(els.holoStageContainer, {
  modelUrl: initialModel.pmxUrl,
  modelSlug: initialModel.slug,
  characterVisible: state.prefs.characterVisible !== false,
  pedestalVisible: state.prefs.pedestalVisible !== false,
  spectrumEnabled: state.prefs.spectrumEnabled !== false,
  dioramaEnabled: state.prefs.dioramaEnabled !== false,
  lightingPreset: state.prefs.lightingPreset || 'hsr-figurine',
  shadingMode: state.prefs.shadingMode || 'soft',
  sceneBrightness: Number(state.prefs.sceneBrightness) || 0.76,
  characterScale: Number(state.prefs.characterScale) || 1.12,
  characterOffsetY: normalizeCharacterOffsetY(state.prefs.characterOffsetY, 0.0),
  customBackgroundActive: state.prefs.backgroundMode !== 'default',
  walkAwayEnabled: state.prefs.hudClickAction !== 'none',
  walkDelaySec: normalizeWalkDelaySec(state.prefs.hudWalkDelaySec, 0.75),
});

function syncViewportSafeInsetsToStage() {
  const vh = Math.max(1, els.holoStageContainer?.clientHeight || window.innerHeight || 800);
  let safeTopRatio = 0.115;
  let safeBottomRatio = 0.07;
  if (els.stageTopHud) {
    const r = els.stageTopHud.getBoundingClientRect();
    if (r.height > 0 && r.bottom > 0) {
      safeTopRatio = Math.min(0.28, Math.max(0.04, r.bottom / vh));
      document.documentElement.style.setProperty('--hud-bottom', `${Math.ceil(r.bottom + 8)}px`);
    }
  }
  if (els.stageBottomBar) {
    const r = els.stageBottomBar.getBoundingClientRect();
    if (r.height > 0 && r.top < vh) {
      safeBottomRatio = Math.min(0.22, Math.max(0.03, (vh - r.top) / vh));
    }
  }
  holoStage.applyConfig({ safeTopRatio, safeBottomRatio });
}

syncViewportSafeInsetsToStage();
window.addEventListener('resize', syncViewportSafeInsetsToStage);
window.visualViewport?.addEventListener('resize', syncViewportSafeInsetsToStage);
if (typeof ResizeObserver === 'function') {
  const hudRo = new ResizeObserver(() => syncViewportSafeInsetsToStage());
  if (els.stageTopHud) hudRo.observe(els.stageTopHud);
  if (els.stageBottomBar) hudRo.observe(els.stageBottomBar);
  if (els.holoStageContainer) hudRo.observe(els.holoStageContainer);
}

installGlobalTactileButtons(document);

holoStage.getAudioEngine().onSourceEnded = () => {
  syncAudioAndNowPlayingUI();
  showToast('⏹️ 已停止网页标签页音频内录（频谱归零）');
};

const cursorTrail = els.webCursorTrailCanvas
  ? createCursorTrailOverlay(els.webCursorTrailCanvas, {
      mode: state.prefs.cursorTrailMode || 'fluorescence',
      color: state.prefs.cursorTrailColor || '#4fd1c5',
    })
  : null;

function getCurrentCharacterMeta() {
  return (
    state.webModels.find((m) => m.slug === state.prefs.selectedModelSlug) ||
    state.webModels[0] || {
      slug: 'firefly-3-0',
      name: '流萤 3.0',
      fullName: '流萤 3.0 (Firefly)',
      personaName: '流萤',
      pmxUrl: '/models/firefly-3-0/%E6%B5%81%E8%90%A43.0.pmx',
    }
  );
}

function syncBackgroundDOM() {
  const mode = state.prefs.backgroundMode || 'default';
  const useCustom = mode === 'color' || (mode === 'image' && Boolean(state.prefs.customWallpaperUrl));
  els.customBgLayer.classList.toggle('hidden', !useCustom);

  if (useCustom) {
    const c1 = state.prefs.backgroundColor || '#070b19';
    const c2 = state.prefs.backgroundGradientEnd || '#161b33';
    els.customBgLayer.style.background = `linear-gradient(155deg, ${c1} 0%, ${c2} 100%)`;
    const showImg = mode === 'image' && Boolean(state.prefs.customWallpaperUrl);
    els.customBgImg.classList.toggle('hidden', !showImg);
    if (showImg && els.customBgImg.getAttribute('data-src') !== state.prefs.customWallpaperUrl) {
      els.customBgImg.setAttribute('data-src', state.prefs.customWallpaperUrl);
      els.customBgImg.src = state.prefs.customWallpaperUrl;
    }
  }

  document.querySelectorAll('.bg-pill[data-bg-mode]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.bgMode === mode);
  });
  els.uploadWallpaperBtn.classList.toggle('active', mode === 'image');
  els.colorPickersRow.classList.toggle('hidden', mode !== 'color');
}

function syncOverlayWalkAwayState() {
  const anyOverlayPanelOpen = Boolean(
    state.qaOpen || state.quotaSheetOpen || state.modelsDrawerOpen,
  );
  document.body?.classList.toggle('overlay-panel-open', anyOverlayPanelOpen);

  // Strictly & ONLY the Left-Click / Single-Tap Realtime Quota & Multi-Device Sessions sheet (#quotaSessionsSheet)
  // triggers character dissolve! Stage Settings / Brightness Drawer, Quick-Ask Mini Chat, and Context Menu keep her 100% visible.
  const isQuotaSheetOpen = Boolean(
    state.quotaSheetOpen &&
      els.quotaSessionsSheet &&
      !els.quotaSessionsSheet.classList.contains('hidden'),
  );
  holoStage.setOverlayOpen(isQuotaSheetOpen);
}

function syncAllPreferenceControlsUI() {
  const charMeta = getCurrentCharacterMeta();
  els.activeModelBadge.textContent = `✨ ${charMeta.name}`;
  syncPlanTierBadgesUI();

  els.prefCharVisible.checked = state.prefs.characterVisible !== false;
  if (els.prefPedestalVisible) {
    els.prefPedestalVisible.checked = state.prefs.pedestalVisible !== false;
  }
  els.prefSpectrumEnabled.checked = state.prefs.spectrumEnabled !== false;
  els.prefDioramaEnabled.checked = state.prefs.dioramaEnabled !== false;
  els.prefWalkAway.checked = state.prefs.hudClickAction !== 'none';
  els.prefLightingSelect.value = state.prefs.lightingPreset || 'hsr-figurine';
  els.prefShadingSelect.value = state.prefs.shadingMode || 'soft';
  els.prefScaleRange.value = String(state.prefs.characterScale ?? 1.12);
  els.prefScaleVal.textContent = `${Number(state.prefs.characterScale ?? 1.12).toFixed(2)}x`;
  els.prefBrightnessRange.value = String(state.prefs.sceneBrightness ?? 0.76);
  els.prefBrightnessVal.textContent = Number(state.prefs.sceneBrightness ?? 0.76).toFixed(2);
  const offsetY = normalizeCharacterOffsetY(state.prefs.characterOffsetY, 0.0);
  if (els.prefOffsetYRange) els.prefOffsetYRange.value = String(offsetY);
  if (els.prefOffsetYVal) {
    els.prefOffsetYVal.textContent = `${offsetY > 0 ? '+' : ''}${offsetY.toFixed(2)}`;
  }
  const walkDelay = normalizeWalkDelaySec(state.prefs.hudWalkDelaySec, 0.75);
  if (els.prefWalkDelayRange) els.prefWalkDelayRange.value = String(walkDelay);
  if (els.prefWalkDelayVal) els.prefWalkDelayVal.textContent = `${walkDelay.toFixed(2)}s`;
  els.prefBgColor1.value = state.prefs.backgroundColor || '#070b19';
  els.prefBgColor2.value = state.prefs.backgroundGradientEnd || '#161b33';

  const trailMode = state.prefs.cursorTrailMode || 'fluorescence';
  const trailColor = (state.prefs.cursorTrailColor || '#4fd1c5').toLowerCase();
  if (els.prefTrailColor) els.prefTrailColor.value = trailColor;
  document.querySelectorAll('#trailModePills [data-trail-mode]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.trailMode === trailMode);
  });
  document.querySelectorAll('#trailSwatchesRow [data-trail-color]').forEach((btn) => {
    btn.classList.toggle('active', (btn.dataset.trailColor || '').toLowerCase() === trailColor);
  });
  cursorTrail?.setConfig({ mode: trailMode, color: trailColor });

  els.ctxToggleCharLabel.textContent =
    state.prefs.characterVisible !== false ? '👤 隐藏 3D 角色模型' : '👤 显示 3D 角色模型';
  if (els.ctxTogglePedestalLabel) {
    els.ctxTogglePedestalLabel.textContent =
      state.prefs.pedestalVisible !== false ? '💿 隐藏角色脚下底座' : '💿 显示角色脚下底座';
  }
  els.ctxToggleSpecLabel.textContent =
    state.prefs.spectrumEnabled !== false ? '📊 关闭背景频谱特效' : '📊 开启背景频谱特效';

  syncBackgroundDOM();
  syncQuickAskOptionsUI();
  renderModelCardsGrid();

  holoStage.applyConfig({
    characterVisible: state.prefs.characterVisible !== false,
    pedestalVisible: state.prefs.pedestalVisible !== false,
    spectrumEnabled: state.prefs.spectrumEnabled !== false,
    dioramaEnabled: state.prefs.dioramaEnabled !== false,
    lightingPreset: state.prefs.lightingPreset || 'hsr-figurine',
    shadingMode: state.prefs.shadingMode || 'soft',
    sceneBrightness: Number(state.prefs.sceneBrightness) || 0.76,
    characterScale: Number(state.prefs.characterScale) || 1.12,
    characterOffsetY: offsetY,
    customBackgroundActive:
      state.prefs.backgroundMode === 'color' ||
      (state.prefs.backgroundMode === 'image' && Boolean(state.prefs.customWallpaperUrl)),
    walkAwayEnabled: state.prefs.hudClickAction !== 'none',
    walkDelaySec: walkDelay,
  });
}

let prefSaveTimer = null;
async function updatePreferences(patch, immediateServerSync = false) {
  state.prefs = { ...state.prefs, ...patch };
  saveLocalPrefsCache(state.prefs);
  syncAllPreferenceControlsUI();

  const pushToServer = async () => {
    try {
      await apiFetch('/api/preferences', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ preferences: patch }),
      });
    } catch {}
  };

  if (immediateServerSync) {
    clearTimeout(prefSaveTimer);
    await pushToServer();
  } else {
    clearTimeout(prefSaveTimer);
    prefSaveTimer = setTimeout(pushToServer, 280);
  }
}

async function selectCharacterBySlug(slug, persist = true) {
  const target = state.webModels.find((m) => m.slug === slug) || state.webModels[0];
  if (!target) return;

  state.prefs.selectedModelSlug = target.slug;
  saveLocalPrefsCache(state.prefs);
  syncAllPreferenceControlsUI();

  els.modelLoadingText.textContent = `正在召唤 ${target.fullName || target.name}…`;
  els.modelLoadingPill.classList.remove('hidden');

  const persistPromise = persist
    ? apiFetch('/api/preferences', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ preferences: { selectedModelSlug: target.slug } }),
      }).catch(() => {})
    : Promise.resolve();

  const targetUrl = target.modelUrl || target.pmxUrl;
  const targetFmt =
    target.format === 'vrm' || /\.vrm(\?|#|$)/i.test(String(targetUrl || ''))
      ? 'vrm'
      : 'pmx';

  try {
    const [ok] = await Promise.all([
      holoStage.loadCharacterModel(targetUrl, target.slug, targetFmt),
      persistPromise,
    ]);
    if (ok && persist) {
      showToast(`✨ 已切换角色：${target.fullName || target.name} [${targetFmt.toUpperCase()}]（已自动记忆）`);
    }
  } finally {
    els.modelLoadingPill.classList.add('hidden');
  }
}

async function initModelsAndPreferences() {
  syncAllPreferenceControlsUI();
  try {
    const [modelsRes, prefsRes] = await Promise.all([
      apiFetch('/api/web-models'),
      apiFetch('/api/preferences'),
    ]);

    if (modelsRes.ok && Array.isArray(modelsRes.data?.models) && modelsRes.data.models.length > 0) {
      state.webModels = modelsRes.data.models;
    }

    if (prefsRes.ok && prefsRes.data?.preferences) {
      const srvRaw = prefsRes.data.preferences;
      // Server-persisted preferences on the Hub are authoritative across close & reopen / new contexts!
      if (srvRaw.updatedAt) {
        const hadOldSchema = (Number(srvRaw.prefsSchemaVersion) || 0) < PREFS_SCHEMA_VERSION;
        const srv = migrateWebPrefsIfNeeded(srvRaw);
        state.prefs = { ...DEFAULT_PREFS, ...state.prefs, ...srv };
        saveLocalPrefsCache(state.prefs);
        if (hadOldSchema) {
          apiFetch('/api/preferences', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              preferences: {
                characterScale: state.prefs.characterScale,
                hudWalkDelaySec: normalizeWalkDelaySec(state.prefs.hudWalkDelaySec, 0.75),
                prefsSchemaVersion: PREFS_SCHEMA_VERSION,
              },
            }),
          }).catch(() => {});
        }
      }
    }

    syncAllPreferenceControlsUI();
    const chosen =
      state.webModels.find((m) => m.slug === state.prefs.selectedModelSlug) || state.webModels[0];
    if (chosen) {
      await selectCharacterBySlug(chosen.slug, false);
    }
  } catch {
    // Keep rendering default model smoothly if offline
  }
}

function renderModelCardsGrid() {
  const hiddenSet = new Set(Array.isArray(state.prefs.hiddenModelSlugs) ? state.prefs.hiddenModelSlugs : []);
  els.restoreHiddenModelsBtn.classList.toggle('hidden', hiddenSet.size === 0);

  const visibleModels = state.webModels.filter(
    (m) => !hiddenSet.has(m.slug) || m.slug === state.prefs.selectedModelSlug,
  );

  els.modelCardsGrid.innerHTML = visibleModels
    .map((m) => {
      const isSelected = m.slug === state.prefs.selectedModelSlug;
      const fmt =
        m.format === 'vrm' || /\.vrm(\?|#|$)/i.test(String(m.modelUrl || m.pmxUrl || ''))
          ? 'vrm'
          : 'pmx';
      const fmtUpper = fmt.toUpperCase();
      const isUserUploaded = Boolean(m.isUserUploaded || /^user-(vrm|pmx)-/i.test(m.slug));
      const canHide = m.slug !== 'firefly-3-0' && !isSelected && !isUserUploaded;
      const canDeleteUpload = isUserUploaded;
      return `
        <div class="model-card ${isSelected ? 'selected' : ''}" data-select-model="${escapeHtml(m.slug)}" data-model-format="${fmt}" role="button" tabindex="0">
          <span class="model-corner-badge is-${fmt}">${fmtUpper}</span>
          <div class="model-card-head">
            <span class="model-card-name">${isSelected ? '🌟 ' : ''}${escapeHtml(m.name)}</span>
            ${
              canDeleteUpload
                ? `<button class="model-hide-btn" data-delete-uploaded-model="${escapeHtml(m.slug)}" type="button" title="删除此上传的模型">删除</button>`
                : canHide
                  ? `<button class="model-hide-btn" data-hide-model="${escapeHtml(m.slug)}" type="button" title="从列表中隐藏">隐藏</button>`
                  : ''
            }
          </div>
          <div class="model-card-tag">${escapeHtml(m.tag || m.fullName)}</div>
        </div>
      `;
    })
    .join('');
}

// ============================================================================
// 2. Intuitive Mouse & Mobile Touch Gesture Engine on the 3D Stage
//    - Single Click / Finger Tap -> Toggles Quota + Multi-Device Sessions Sheet
//    - Right-Click / Finger Long-Press (~450ms) -> Opens Context Menu at (x,y)
// ============================================================================

const LONG_PRESS_MS = 450;
const MOVE_CANCEL_PX = 12;

let holdTimer = null;
let pointerActive = false;
let startX = 0;
let startY = 0;
let downTime = 0;
let longPressFired = false;
let suppressTrailingClickUntil = 0;

function showHoldRipple(x, y) {
  els.touchHoldRipple.style.left = `${x}px`;
  els.touchHoldRipple.style.top = `${y}px`;
  els.touchHoldRipple.classList.remove('hidden');
}

function hideHoldRipple() {
  els.touchHoldRipple.classList.add('hidden');
}

const GAZE_HOLD_MS = 220;
let gazeHoldTimer = null;
let touchSessionActive = false;
let touchTrackingEngaged = false;
let touchDraggedBeyondThreshold = false;
let lastTouchClientX = 0;
let lastTouchClientY = 0;

function cancelHoldTimer() {
  if (holdTimer !== null) {
    clearTimeout(holdTimer);
    holdTimer = null;
  }
  if (gazeHoldTimer !== null) {
    clearTimeout(gazeHoldTimer);
    gazeHoldTimer = null;
  }
  hideHoldRipple();
}

function engageTouchGazeAndTrail(x, y) {
  touchTrackingEngaged = true;
  holoStage.setPointerGaze(x, y, window.innerWidth, window.innerHeight, 'touch');
  cursorTrail?.pushPoint(x, y, 'touch');
}

function openContextMenuAt(x, y) {
  els.audioPopover.classList.add('hidden');
  state.contextMenuOpen = true;
  els.stageContextMenu.classList.remove('hidden');

  const rect = els.stageContextMenu.getBoundingClientRect();
  const menuW = rect.width || 242;
  const menuH = rect.height || 240;
  const clampedX = Math.max(10, Math.min(x, window.innerWidth - menuW - 10));
  const clampedY = Math.max(10, Math.min(y, window.innerHeight - menuH - 10));
  els.stageContextMenu.style.left = `${clampedX}px`;
  els.stageContextMenu.style.top = `${clampedY}px`;
}

function closeContextMenu() {
  state.contextMenuOpen = false;
  els.stageContextMenu.classList.add('hidden');
}

function handleStagePressStart(x, y, isTouchLike) {
  cancelHoldTimer();
  pointerActive = true;
  longPressFired = false;
  startX = x;
  startY = y;
  downTime = Date.now();

  if (isTouchLike) {
    touchSessionActive = true;
    touchTrackingEngaged = false;
    touchDraggedBeyondThreshold = false;
    lastTouchClientX = x;
    lastTouchClientY = y;
    showHoldRipple(x, y);

    // Engage character eye/head gaze + fingertip trail once finger holds >= 220ms!
    gazeHoldTimer = window.setTimeout(() => {
      gazeHoldTimer = null;
      if (!touchSessionActive) return;
      engageTouchGazeAndTrail(lastTouchClientX, lastTouchClientY);
    }, GAZE_HOLD_MS);
  }

  holdTimer = window.setTimeout(() => {
    holdTimer = null;
    hideHoldRipple();
    if (!pointerActive || touchDraggedBeyondThreshold) return;
    longPressFired = true;
    suppressTrailingClickUntil = Date.now() + 650;
    try {
      navigator.vibrate?.(20);
    } catch {}
    if (isTouchLike) {
      holoStage.setPointerGaze(startX, startY, window.innerWidth, window.innerHeight, 'touch');
    }
    openContextMenuAt(startX, startY);
  }, LONG_PRESS_MS);
}

function handleStagePressMove(x, y, isTouchLike = false) {
  if (isTouchLike && touchSessionActive) {
    lastTouchClientX = x;
    lastTouchClientY = y;
    const dx = x - startX;
    const dy = y - startY;
    if (dx * dx + dy * dy > MOVE_CANCEL_PX * MOVE_CANCEL_PX) {
      touchDraggedBeyondThreshold = true;
      pointerActive = false;
      // Cancel context-menu popup once drag > 14px, but keep touch gaze & finger trail alive!
      if (holdTimer !== null) {
        clearTimeout(holdTimer);
        holdTimer = null;
      }
      hideHoldRipple();
    }
    if (touchTrackingEngaged || Date.now() - downTime >= GAZE_HOLD_MS) {
      engageTouchGazeAndTrail(x, y);
    }
    return;
  }

  if (!pointerActive) return;
  const dx = x - startX;
  const dy = y - startY;
  if (dx * dx + dy * dy > MOVE_CANCEL_PX * MOVE_CANCEL_PX) {
    pointerActive = false;
    cancelHoldTimer();
  }
}

function handleStagePressEnd(isTouchEvent = false) {
  const wasActive = pointerActive;
  const wasTouchDragged = touchDraggedBeyondThreshold;
  const wasTouchTracking = touchTrackingEngaged;
  const elapsed = Date.now() - downTime;
  const didFireLong = longPressFired;
  pointerActive = false;
  cancelHoldTimer();

  if (isTouchEvent) {
    touchSessionActive = false;
    touchTrackingEngaged = false;
    touchDraggedBeyondThreshold = false;
    cursorTrail?.endStroke();
    // Smoothly return gaze to (0, 0) on finger release (unless context menu just popped up, wait 600ms then relax)
    if (didFireLong) {
      window.setTimeout(() => {
        if (!touchSessionActive) holoStage.clearPointerGaze();
      }, 650);
    } else {
      holoStage.clearPointerGaze();
    }
  }

  if (didFireLong || wasTouchDragged) {
    suppressTrailingClickUntil = Date.now() + 650;
    return;
  }

  // Stationary quick tap (< LONG_PRESS_MS and < 14px movement) toggles Quota/Sessions sheet
  if (isTouchEvent && wasActive && !wasTouchDragged && !wasTouchTracking && elapsed < LONG_PRESS_MS) {
    suppressTrailingClickUntil = Date.now() + 450;
    handleStageSingleTap();
  } else if (isTouchEvent && wasActive && !wasTouchDragged && elapsed < GAZE_HOLD_MS) {
    suppressTrailingClickUntil = Date.now() + 450;
    handleStageSingleTap();
  }
}

function handleStageSingleTap() {
  els.audioPopover.classList.add('hidden');
  if (state.contextMenuOpen) {
    closeContextMenu();
    return;
  }
  if (state.modelsDrawerOpen) {
    closeModelsDrawer();
    return;
  }
  toggleQuotaSessionsSheet();
}

// Desktop right-click -> sleek Context Menu
els.holoStageContainer.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  cancelHoldTimer();
  if (Date.now() < suppressTrailingClickUntil && state.contextMenuOpen) return;
  openContextMenuAt(e.clientX, e.clientY);
});

// Touch events (works seamlessly on iOS Safari, Android Chrome, AND headless Chromium touchstart!)
els.holoStageContainer.addEventListener(
  'touchstart',
  (e) => {
    if (e.touches.length !== 1) {
      pointerActive = false;
      cancelHoldTimer();
      return;
    }
    const t = e.touches[0];
    handleStagePressStart(t.clientX, t.clientY, true);
  },
  { passive: true },
);

els.holoStageContainer.addEventListener(
  'touchmove',
  (e) => {
    if (!e.touches[0]) return;
    handleStagePressMove(e.touches[0].clientX, e.touches[0].clientY, true);
  },
  { passive: true },
);

els.holoStageContainer.addEventListener('touchend', () => {
  handleStagePressEnd(true);
});

els.holoStageContainer.addEventListener('touchcancel', () => {
  pointerActive = false;
  touchSessionActive = false;
  touchTrackingEngaged = false;
  touchDraggedBeyondThreshold = false;
  cancelHoldTimer();
  cursorTrail?.endStroke();
  holoStage.clearPointerGaze();
});

// Pointer events (handles mouse & pen & synthetic pointerType === 'touch' holds when touchstart isn't dispatched)
els.holoStageContainer.addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'touch') {
    if (!touchSessionActive) {
      handleStagePressStart(e.clientX, e.clientY, true);
    }
    return;
  }
  if (e.button !== 0) return;
  handleStagePressStart(e.clientX, e.clientY, false);
});

els.holoStageContainer.addEventListener('pointermove', (e) => {
  handleStagePressMove(e.clientX, e.clientY, e.pointerType === 'touch');
});

els.holoStageContainer.addEventListener('pointerup', (e) => {
  if (e.pointerType === 'touch') {
    if (touchSessionActive || pointerActive || longPressFired) {
      handleStagePressEnd(true);
    }
    return;
  }
  handleStagePressEnd(false);
});

els.holoStageContainer.addEventListener('pointercancel', (e) => {
  if (e.pointerType === 'touch') {
    pointerActive = false;
    touchSessionActive = false;
    touchTrackingEngaged = false;
    touchDraggedBeyondThreshold = false;
    cancelHoldTimer();
    cursorTrail?.endStroke();
    holoStage.clearPointerGaze();
  }
});

// Desktop / PC Mouse Live Gaze Tracking & Continuous Particle Trail across the webpage
window.addEventListener(
  'pointermove',
  (e) => {
    if (e.pointerType === 'touch') return;
    holoStage.setPointerGaze(e.clientX, e.clientY, window.innerWidth, window.innerHeight, 'mouse');
    cursorTrail?.pushPoint(e.clientX, e.clientY, 'mouse');
  },
  { passive: true },
);

document.documentElement.addEventListener('mouseleave', () => {
  holoStage.clearPointerGaze();
  cursorTrail?.endStroke();
});

window.addEventListener('blur', () => {
  holoStage.clearPointerGaze();
  cursorTrail?.endStroke();
});

els.holoStageContainer.addEventListener('click', (e) => {
  if (e.button && e.button !== 0) return;
  if (Date.now() < suppressTrailingClickUntil) return;
  handleStageSingleTap();
});

// Mouse wheel zoom on 3D stage
els.holoStageContainer.addEventListener(
  'wheel',
  (e) => {
    e.preventDefault();
    const cur = Number(state.prefs.characterScale) || 1.12;
    const next = Math.min(2.2, Math.max(0.85, Number((cur - e.deltaY * 0.0008).toFixed(2))));
    if (next !== cur) {
      updatePreferences({ characterScale: next }, false);
    }
  },
  { passive: false },
);

// Close context menu & audio popover when clicking outside
window.addEventListener('pointerdown', (e) => {
  const t = e.target;
  if (state.contextMenuOpen && !t.closest('#stageContextMenu')) {
    // Let holoStageContainer's own click handler close it cleanly without double-toggling
    if (!t.closest('#holoStageContainer')) {
      closeContextMenu();
    }
  }
  if (!els.audioPopover.classList.contains('hidden') && !t.closest('#audioPopover') && !t.closest('#topAudioMenuBtn')) {
    els.audioPopover.classList.add('hidden');
  }
});

// ============================================================================
// 3. Quota + Multi-Device Sessions Sheet & In-Session Multi-Turn Chat
// ============================================================================

function openQuotaSessionsSheet() {
  closeContextMenu();
  closeModelsDrawer();
  state.quotaSheetOpen = true;
  els.quotaSessionsSheet.classList.remove('hidden');
  syncOverlayWalkAwayState();
  void loadSessions(false);
}

function closeQuotaSessionsSheet() {
  state.quotaSheetOpen = false;
  els.quotaSessionsSheet.classList.add('hidden');
  syncOverlayWalkAwayState();
}

function toggleQuotaSessionsSheet() {
  if (state.quotaSheetOpen) closeQuotaSessionsSheet();
  else openQuotaSessionsSheet();
}

function openModelsDrawer() {
  closeContextMenu();
  closeQuotaSessionsSheet();
  state.modelsDrawerOpen = true;
  els.modelsSettingsDrawer.classList.remove('hidden');
  renderModelCardsGrid();
  syncOverlayWalkAwayState();
}

function closeModelsDrawer() {
  state.modelsDrawerOpen = false;
  els.modelsSettingsDrawer.classList.add('hidden');
  syncOverlayWalkAwayState();
}

function syncPlanTierBadgesUI() {
  const rawName = String(state.planName || '').trim();
  const isUltra =
    state.planTier === 'ultra' || (rawName ? /\bultra\b/i.test(rawName) : false);

  if (els.planNameBadge) {
    if (rawName) {
      els.planNameBadge.classList.toggle('tier-ultra', isUltra);
      els.planNameBadge.textContent = isUltra ? '✦ ULTRA · Google AI Ultra' : rawName;
      els.planNameBadge.title = rawName;
      els.planNameBadge.classList.remove('hidden');
    } else {
      els.planNameBadge.classList.remove('tier-ultra');
      els.planNameBadge.classList.add('hidden');
    }
  }

  if (els.topPlanBadge) {
    if (rawName) {
      els.topPlanBadge.classList.toggle('tier-ultra', isUltra);
      els.topPlanBadge.textContent = isUltra ? '✦ ULTRA' : rawName;
      els.topPlanBadge.title = `当前订阅等级：${rawName}`;
      els.topPlanBadge.classList.remove('hidden');
    } else {
      els.topPlanBadge.classList.remove('tier-ultra');
      els.topPlanBadge.classList.add('hidden');
    }
  }
}

function renderQuotaGroups() {
  syncPlanTierBadgesUI();

  els.quotaSourceText.textContent = state.quotaSourceDevice
    ? `实时同步自 ${state.quotaSourceDevice}`
    : '';

  if (!Array.isArray(state.quotaGroups) || state.quotaGroups.length === 0) {
    els.quotaGroupsGrid.innerHTML = `
      <div class="quota-group-card">
        <div class="muted-mini">正在等待在线 AGY 终端上报额度（请确认电脑端 Antigravity 正在运行）…</div>
      </div>`;
    return;
  }

  els.quotaGroupsGrid.innerHTML = state.quotaGroups
    .map(
      (grp) => `
      <div class="quota-group-card" data-quota-group="${escapeHtml(grp.groupId)}">
        <div class="quota-group-head">
          <span class="quota-group-title">${escapeHtml(grp.title)}</span>
          <span class="quota-group-sub">${escapeHtml(grp.zhSubtitle || '')}</span>
        </div>
        ${(grp.buckets || [])
          .map((b) => {
            const pct = Math.max(0, Math.min(100, Number(b.remainingPercent) || 0));
            const tier = b.tier || (pct > 50 ? 'high' : pct >= 20 ? 'medium' : 'low');
            const resetStr = b.resetEnText ? `${b.resetEnText} · ${b.resetText}` : b.resetText;
            return `
              <div class="quota-bucket-row">
                <div class="quota-bucket-top">
                  <div>
                    <span class="quota-bucket-name">${escapeHtml(b.shortLabel)}</span>
                    <span class="quota-bucket-zh">${escapeHtml(b.zhLabel)}</span>
                    <span class="quota-bucket-reset">${escapeHtml(resetStr)}</span>
                  </div>
                  <span class="quota-pct-pill tier-${tier}">剩余 ${pct}%</span>
                </div>
                <div class="quota-bar-track">
                  <div class="quota-bar-fill tier-${tier}" style="width:${Math.max(2, pct)}%"></div>
                </div>
              </div>
            `;
          })
          .join('')}
      </div>
    `,
    )
    .join('');
}

function normalizeLiveActivity(s) {
  const act = s?.liveActivity;
  if (act) {
    if (act.state === 'celebrate' && act.updatedAt) {
      const updMs = Date.parse(act.updatedAt);
      if (Number.isFinite(updMs) && Date.now() - updMs >= 5500) {
        return null;
      }
    }
    if (act.label) return { state: act.state || 'working', icon: act.icon || '🧠', label: act.label };
    if (act.badge) return { state: act.state || 'working', icon: '', label: act.badge };
  }
  if (s?.activityBadge) {
    return { state: s.hookState || 'working', icon: '', label: s.activityBadge };
  }
  return null;
}

function renderSessionStatePill(s) {
  if (s?.cachedOffline) return '<span class="state-pill state-idle">离线缓存</span>';
  const act = normalizeLiveActivity(s);
  if (act && act.label) {
    let cls = 'state-running';
    if (act.state === 'waiting_input') cls = 'state-waiting';
    else if (act.state === 'error') cls = 'state-error';
    else if (act.state === 'celebrate') cls = 'state-celebrate';
    const text = act.icon ? `${escapeHtml(act.icon)} ${escapeHtml(act.label)}` : escapeHtml(act.label);
    return `<span class="state-pill ${cls}">${text}</span>`;
  }
  if (s?.runState === 'RUN_STATE_RUNNING') {
    return '<span class="state-pill state-running">🧠 思考中</span>';
  }
  return '<span class="state-pill state-idle">空闲</span>';
}

let lastAppliedStageSubagentCount = -1;
let lastCelebrateEnteredAt = 0;
let lastStageWaitingInputAt = 0;
let stageCelebrateReturnTimer = null;

function clearStageCelebrateReturnTimer() {
  if (stageCelebrateReturnTimer) {
    clearTimeout(stageCelebrateReturnTimer);
    stageCelebrateReturnTimer = null;
  }
}

function applyAutoSyncedPetState(nextState, subCount = 0) {
  window.__kemiInAutoStageSync = true;
  try {
    holoStage.setPetState(nextState, subCount);
  } finally {
    window.__kemiInAutoStageSync = false;
  }
}

function scheduleStageCelebrateAutoReturn() {
  clearStageCelebrateReturnTimer();
  lastCelebrateEnteredAt = Date.now();
  stageCelebrateReturnTimer = setTimeout(() => {
    stageCelebrateReturnTimer = null;
    if (!state.qaBusy) {
      syncStageWithLiveAgentActivity();
      if (holoStage.getPetState() === 'celebrate' && Date.now() - lastCelebrateEnteredAt >= 5250) {
        lastAppliedStageSubagentCount = 0;
        els.liveHookPill.dataset.sessionSummary = '';
        els.liveHookPill.classList.add('hidden');
        applyAutoSyncedPetState('idle', 0);
      }
    }
  }, 5300);
}

function syncStageWithLiveAgentActivity() {
  if (state.qaBusy) return; // Quick-Ask keeps character in focused thinking until answer lands
  const STAGE_PRIORITY = {
    error: 6,
    waiting_input: 5,
    subagents: 4,
    working: 3,
    thinking: 2,
    celebrate: 1,
    idle: 0,
  };

  let runningSess = null;
  let bestPrio = -1;
  let liveSubCount = 0;

  for (const s of state.sessions) {
    if (!s || s.archived || s.cachedOffline) continue;
    const act = normalizeLiveActivity(s);
    const isRunning = Boolean(act) || s.runState === 'RUN_STATE_RUNNING';
    if (!isRunning) continue;

    const sessSub = Math.max(
      0,
      Math.round(Number(s?.liveActivity?.subagentCount ?? s?.subagentCount ?? 0)),
    );
    if (!act || (act.state !== 'idle' && act.state !== 'celebrate')) {
      liveSubCount += sessSub;
    }

    const effState =
      act?.state === 'error' || act?.state === 'waiting_input'
        ? act.state
        : sessSub > 0
          ? 'subagents'
          : act?.state || (s.runState === 'RUN_STATE_RUNNING' ? 'thinking' : 'idle');
    const prio = STAGE_PRIORITY[effState] ?? 0;
    if (prio > bestPrio) {
      bestPrio = prio;
      runningSess = s;
    }
  }

  if (runningSess) {
    const now = Date.now();
    const act = normalizeLiveActivity(runningSess);
    if (act?.state === 'waiting_input') {
      if (holoStage.getPetState() !== 'waiting_input' || lastStageWaitingInputAt === 0) {
        lastStageWaitingInputAt = now;
      }
    }
    const holdStickyWaiting =
      lastStageWaitingInputAt > 0 &&
      now - lastStageWaitingInputAt < 2500 &&
      act?.state !== 'error' &&
      act?.state !== 'celebrate';
    const st = holdStickyWaiting
      ? 'waiting_input'
      : act?.state === 'error' || act?.state === 'waiting_input'
        ? act.state
        : liveSubCount > 0
          ? 'subagents'
          : act?.state || 'thinking';
    if (st !== 'waiting_input') {
      lastStageWaitingInputAt = 0;
    }
    const validStates = new Set(['idle', 'thinking', 'working', 'subagents', 'waiting_input', 'error', 'celebrate']);
    const mapped = validStates.has(st) ? st : 'working';
    if (mapped === 'celebrate' && holoStage.getPetState() === 'celebrate' && lastCelebrateEnteredAt > 0 && Date.now() - lastCelebrateEnteredAt >= 5300) {
      clearStageCelebrateReturnTimer();
      lastAppliedStageSubagentCount = 0;
      els.liveHookPill.dataset.sessionSummary = '';
      els.liveHookPill.classList.add('hidden');
      applyAutoSyncedPetState('idle', 0);
      return;
    }
    const rawDev = String(runningSess.deviceName || '主机').replace(/^[^の]{1,10}の/, '').trim().slice(0, 6) || '主机';
    const rawTitle = String(runningSess.title || runningSess.summary || '').trim();
    els.liveHookPill.dataset.sessionSummary = rawTitle ? `[${rawDev}] ${rawTitle}` : '';
    const labelText =
      mapped === 'subagents' && liveSubCount > 0
        ? `🐝 ${liveSubCount} 个子代理协作`
        : act
          ? `${act.icon || '🧠'} ${act.label}`
          : '🧠 思考中';
    els.liveHookPill.textContent = labelText;
    els.liveHookPill.classList.remove('hidden');
    if (holoStage.getPetState() !== mapped || liveSubCount !== lastAppliedStageSubagentCount) {
      lastAppliedStageSubagentCount = liveSubCount;
      applyAutoSyncedPetState(mapped, liveSubCount);
      if (mapped === 'celebrate') {
        scheduleStageCelebrateAutoReturn();
      } else {
        clearStageCelebrateReturnTimer();
      }
    }
  } else {
    els.liveHookPill.dataset.sessionSummary = '';
    els.liveHookPill.classList.add('hidden');
    const curStageState = holoStage.getPetState();
    const celebrateExpired =
      curStageState === 'celebrate' &&
      (lastCelebrateEnteredAt <= 0 || Date.now() - lastCelebrateEnteredAt >= 5300);
    if (curStageState !== 'idle' && (curStageState !== 'celebrate' || celebrateExpired)) {
      clearStageCelebrateReturnTimer();
      lastAppliedStageSubagentCount = 0;
      applyAutoSyncedPetState('idle', 0);
    }
  }
}

function syncAudioAndNowPlayingUI() {
  const audDiag = holoStage.getAudioEngine().getDiagnostics();
  const isBrowserAudioActive =
    audDiag.mode === 'tab_audio' ||
    audDiag.mode === 'local_file' ||
    audDiag.mode === 'mic' ||
    audDiag.mode === 'demo_chord';

  els.topAudioMenuBtn.classList.toggle('active-audio', isBrowserAudioActive);
  if (els.toggleTabAudioBtn) {
    els.toggleTabAudioBtn.classList.toggle('active-capture', Boolean(audDiag.tabAudioActive));
    els.toggleTabAudioBtn.textContent = audDiag.tabAudioActive
      ? '⏹️ 停止网页标签页音频内录'
      : '🖥️ 捕获其他网页标签页音频律动 (Chrome/Edge)';
  }
  els.toggleLocalPauseBtn.classList.toggle('hidden', !audDiag.localFileName);
  els.toggleMicAudioBtn.textContent = audDiag.micActive
    ? '⏹️ 关闭麦克风环境音律动'
    : '🎙️ 开启麦克风环境音律动';
  els.toggleDemoChordBtn.textContent = audDiag.demoActive
    ? '⏹️ 停止内置和弦频谱试听'
    : '🎹 试听内置和弦频谱律动';

  // Strictly ONLY activate #nowPlayingCapsule and 3D spectrum when THIS Web Hub browser has an active audio source!
  // Never display relayed desktop NetEase Cloud Music or relayed desktop bands32 on the Web Hub.
  if (audDiag.mode === 'tab_audio') {
    els.nowPlayingText.textContent = `🖥️ 网页音频内录 · ${audDiag.tabAudioLabel || '网页标签页音频'}`;
    els.nowPlayingCapsule.classList.remove('hidden');
    return;
  }
  if (audDiag.mode === 'local_file' && audDiag.localFileName) {
    els.nowPlayingText.textContent = `▶ 本地播放 · ${audDiag.localFileName}`;
    els.nowPlayingCapsule.classList.remove('hidden');
    return;
  }
  if (audDiag.mode === 'mic') {
    els.nowPlayingText.textContent = '🎙️ 麦克风实时环境音律动中';
    els.nowPlayingCapsule.classList.remove('hidden');
    return;
  }
  if (audDiag.mode === 'demo_chord') {
    els.nowPlayingText.textContent = '🎹 128段全频和弦激光频谱试听中';
    els.nowPlayingCapsule.classList.remove('hidden');
    return;
  }

  els.nowPlayingCapsule.classList.add('hidden');
}

async function loadSessions(manual = false) {
  if (manual) els.refreshBtn.classList.add('spinning');
  try {
    const { ok, data } = await apiFetch('/api/sessions');
    if (!ok) throw new Error(data.error || '拉取会话失败');

    state.nodes = Array.isArray(data.nodes) ? data.nodes : [];
    state.sessions = Array.isArray(data.sessions) ? data.sessions : [];
    if (Array.isArray(data.quotaGroups) && data.quotaGroups.length > 0) {
      state.quotaGroups = data.quotaGroups;
    }
    if (data.planName) {
      state.planName = data.planName;
      state.planTier =
        data.planTier || (/\bultra\b/i.test(String(data.planName)) ? 'ultra' : 'standard');
      try {
        window.localStorage.setItem('agy_holo_plan_name_v1', state.planName);
        window.localStorage.setItem('agy_holo_plan_tier_v1', state.planTier);
      } catch {}
    }
    syncPlanTierBadgesUI();
    if (data.quotaSourceDevice) state.quotaSourceDevice = data.quotaSourceDevice;
    state.desktopAudio = data.desktopAudio || null;

    if (state.activeSessionKey) {
      const match = state.sessions.find((s) => `${s.deviceId}:${s.id}` === state.activeSessionKey);
      if (match) {
        state.activeSessionTitle = match.title || state.activeSessionTitle;
        const cached = state.sessionDetails.get(state.activeSessionKey);
        if (!cached || (match.recentMessages?.length || 0) >= (cached.recentMessages?.length || 0)) {
          state.sessionDetails.set(state.activeSessionKey, { ...(cached || {}), ...match });
        } else if (cached) {
          state.sessionDetails.set(state.activeSessionKey, {
            ...cached,
            runState: match.runState,
            liveActivity: match.liveActivity,
            updateTime: match.updateTime,
          });
        }
      }
    }

    const onlineNodes = state.nodes.filter((n) => n.online);
    const lsCount = onlineNodes.filter((n) => n.lsConnected).length;
    els.connDot.className = `dot ${lsCount > 0 ? 'dot-online' : onlineNodes.length > 0 ? 'dot-warn' : 'dot-offline'}`;
    els.connText.textContent =
      onlineNodes.length > 0 ? `${onlineNodes.length}台设备在线` : '等待设备上线';

    if (onlineNodes.length === 0) {
      els.bannerSlot.innerHTML = '暂未发现活跃的 AGY 终端：在电脑 Antigravity 输入 <code>/上线</code> 即可一键连接！';
      els.bannerSlot.classList.remove('hidden');
    } else {
      els.bannerSlot.classList.add('hidden');
    }

    els.lastUpdatedText.textContent = new Date().toLocaleTimeString('zh-CN', { hour12: false });

    renderQuotaGroups();
    renderDeviceChips();
    renderQaDeviceSelector();
    renderActiveSessionThread();
    renderSessions();
    syncStageWithLiveAgentActivity();
    syncAudioAndNowPlayingUI();

    if (!els.nodesModal.classList.contains('hidden')) {
      renderModalNodes();
    }
  } catch (err) {
    els.connDot.className = 'dot dot-offline';
    els.connText.textContent = '连接断开';
    if (manual) showToast(err.message || '刷新失败', true);
  } finally {
    els.refreshBtn.classList.remove('spinning');
  }
}

function isServerDeviceSession(s) {
  const name = String(s?.deviceName || '');
  return (
    s?.source === 'agy_cli' ||
    /ai196|服务器|server|linux|中枢/i.test(name) ||
    (s?.deviceId === 'local' && state.nodes.find((n) => n.id === 'local')?.isHubServer)
  );
}

function renderDeviceChips() {
  const activeCounts = new Map();
  const archivedCounts = new Map();
  let totalActive = 0;
  let totalArchived = 0;

  for (const s of state.sessions) {
    if (s.archived) {
      totalArchived += 1;
      archivedCounts.set(s.deviceId, (archivedCounts.get(s.deviceId) || 0) + 1);
    } else {
      totalActive += 1;
      activeCounts.set(s.deviceId, (activeCounts.get(s.deviceId) || 0) + 1);
    }
  }

  const allChipCount = state.sessionArchiveView === 'archived' ? totalArchived : totalActive;
  const chips = [
    `<button class="chip ${state.selectedDevice === 'all' ? 'active' : ''}" data-device="all" type="button" title="活跃 ${totalActive} · 已归档 ${totalArchived}">
      <span>🌐 全部设备</span>
      <span class="chip-count">${allChipCount}</span>
    </button>`,
  ];

  for (const node of state.nodes) {
    const active = state.selectedDevice === node.id ? 'active' : '';
    const dotClass = node.online ? (node.lsConnected ? 'dot-online' : 'dot-warn') : 'dot-offline';
    const actCnt = activeCounts.get(node.id) || 0;
    const archCnt = archivedCounts.get(node.id) || 0;
    const displayCnt = state.sessionArchiveView === 'archived' ? archCnt : actCnt;
    chips.push(
      `<button class="chip ${active}" data-device="${escapeHtml(node.id)}" type="button" title="活跃 ${actCnt} · 已归档 ${archCnt}">
        <span class="dot ${dotClass}"></span>
        <span>${escapeHtml(node.name)}</span>
        <span class="chip-count">${displayCnt}</span>
      </button>`,
    );
  }
  els.deviceChips.innerHTML = chips.join('');
}

function syncArchiveSwitchUI(deviceScopedSessions) {
  const actCount = deviceScopedSessions.filter((s) => !s.archived).length;
  const archCount = deviceScopedSessions.filter((s) => Boolean(s.archived)).length;
  const isArchivedView = state.sessionArchiveView === 'archived';

  if (els.activeSessionsBadge) els.activeSessionsBadge.textContent = String(actCount);
  if (els.archivedSessionsBadge) els.archivedSessionsBadge.textContent = String(archCount);
  if (els.tabActiveSessions) {
    els.tabActiveSessions.classList.toggle('active', !isArchivedView);
    els.tabActiveSessions.setAttribute('aria-selected', !isArchivedView ? 'true' : 'false');
  }
  if (els.tabArchivedSessions) {
    els.tabArchivedSessions.classList.toggle('active', isArchivedView);
    els.tabArchivedSessions.setAttribute('aria-selected', isArchivedView ? 'true' : 'false');
  }
}

function renderSessions() {
  const deviceScoped =
    state.selectedDevice === 'all'
      ? state.sessions
      : state.sessions.filter((s) => s.deviceId === state.selectedDevice);

  syncArchiveSwitchUI(deviceScoped);

  const wantArchived = state.sessionArchiveView === 'archived';
  const filtered = deviceScoped.filter((s) => Boolean(s.archived) === wantArchived);

  els.sessionCountText.textContent = wantArchived
    ? `📦 已归档会话 (${filtered.length} 个 · 顶部高亮标注归属设备)`
    : `💬 活跃会话 (${filtered.length} 个 · 点击进入会话内对话)`;

  if (filtered.length === 0) {
    els.sessionList.innerHTML = `<div class="qa-empty">${
      wantArchived ? '当前筛选设备下暂无已归档会话' : '当前筛选设备下暂无活跃会话'
    }</div>`;
    return;
  }

  els.sessionList.innerHTML = filtered
    .map((s) => {
      const key = `${s.deviceId}:${s.id}`;
      const isSelected = state.activeSessionKey === key;
      const isArchived = Boolean(s.archived);
      const isServer = isServerDeviceSession(s);
      const devIcon = isServer ? '🖥️' : '💻';
      const isConfirmingDelete = state.pendingDeleteConfirms.has(key);
      const isBusy = state.managingSessionKeys.has(key);
      const sourceBadge =
        s.source === 'ls'
          ? '<span class="badge badge-source">AGY 直连</span>'
          : s.source === 'agy_cli'
            ? '<span class="badge badge-source">AGY CLI</span>'
            : '<span class="badge">本地日志</span>';

      const archivedOwnershipHeader = isArchived
        ? `<div class="card-archived-banner">
            <span class="archived-tag-pill">📦 已归档</span>
            <span class="device-owner-pill ${isServer ? 'owner-server' : 'owner-pc'}" title="该归档会话归属设备：${escapeHtml(s.deviceName)}">
              ${devIcon} ${escapeHtml(s.deviceName)}
            </span>
          </div>`
        : '';

      const archiveBtn = isArchived
        ? `<button class="sess-act-btn unarchive" data-session-action="unarchive" data-session-key="${escapeHtml(key)}" type="button" ${isBusy ? 'disabled' : ''} title="恢复到活跃会话列表">↩️ 恢复</button>`
        : `<button class="sess-act-btn" data-session-action="archive" data-session-key="${escapeHtml(key)}" type="button" ${isBusy ? 'disabled' : ''} title="归档此会话（保留记录）">📦 归档</button>`;

      const deleteBtn = `<button class="sess-act-btn danger ${isConfirmingDelete ? 'confirming' : ''}" data-session-action="delete" data-session-key="${escapeHtml(key)}" type="button" ${isBusy ? 'disabled' : ''} title="${isConfirmingDelete ? '再次点击永久删除此会话' : '删除此会话（需二次确认）'}">${
        isConfirmingDelete ? '确认删除?' : '🗑️ 删除'
      }</button>`;

      return `
        <article class="session-card ${isSelected ? 'selected' : ''} ${isArchived ? 'is-archived' : ''}" data-key="${escapeHtml(key)}" data-conv-id="${escapeHtml(s.id)}">
          ${archivedOwnershipHeader}
          <div class="card-top">
            <h3 class="card-title">${escapeHtml(s.title)}</h3>
            ${renderSessionStatePill(s)}
          </div>
          ${s.summary ? `<p class="card-summary">${escapeHtml(stripRoleCardPrefix(s.summary))}</p>` : ''}
          <div class="card-footer-row">
            <div class="card-badges" style="margin-top:0;">
              ${!isArchived ? `<span class="badge">${devIcon} ${escapeHtml(s.deviceName)}</span>` : ''}
              ${sourceBadge}
              <span class="card-time">${formatRelativeTime(s.updateTime)}</span>
            </div>
            <div class="card-actions">
              ${archiveBtn}
              ${deleteBtn}
            </div>
          </div>
        </article>
      `;
    })
    .join('');
}

async function manageSessionLifecycle(action, session) {
  if (!session || !session.id) return;
  const key = `${session.deviceId}:${session.id}`;
  if (state.managingSessionKeys.has(key)) return;

  if (action === 'delete') {
    if (!state.pendingDeleteConfirms.has(key)) {
      const timer = window.setTimeout(() => {
        state.pendingDeleteConfirms.delete(key);
        renderSessions();
      }, 3000);
      state.pendingDeleteConfirms.set(key, timer);
      renderSessions();
      return;
    }
    const prevTimer = state.pendingDeleteConfirms.get(key);
    if (prevTimer) clearTimeout(prevTimer);
    state.pendingDeleteConfirms.delete(key);
  }

  state.managingSessionKeys.add(key);
  renderSessions();

  try {
    const { ok, data } = await apiFetch('/api/sessions/manage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action,
        conversationId: session.id,
        targetDevice: session.deviceId,
      }),
    });
    if (!ok || !data.ok) {
      throw new Error(data.error || '会话操作失败');
    }

    // Optimistic immediate UI update before refresh
    if (action === 'delete') {
      state.sessions = state.sessions.filter((s) => `${s.deviceId}:${s.id}` !== key);
      state.sessionDetails.delete(key);
      if (state.activeSessionKey === key) exitActiveSession();
      showToast(data.message || `🗑️ 已永久删除会话「${session.title}」`);
    } else if (action === 'archive') {
      const found = state.sessions.find((s) => `${s.deviceId}:${s.id}` === key);
      if (found) found.archived = true;
      showToast(data.message || `📦 已归档会话「${session.title}」`);
    } else if (action === 'unarchive') {
      const found = state.sessions.find((s) => `${s.deviceId}:${s.id}` === key);
      if (found) found.archived = false;
      showToast(data.message || `↩️ 已恢复会话「${session.title}」`);
    }
    renderDeviceChips();
    renderSessions();
    setTimeout(() => void loadSessions(false), 450);
  } catch (err) {
    showToast(err.message || '操作会话失败', true);
  } finally {
    state.managingSessionKeys.delete(key);
    renderSessions();
  }
}

function selectSessionForChat(session) {
  if (!session) return;
  const key = `${session.deviceId}:${session.id}`;
  state.activeSessionKey = key;
  state.activeSessionId = session.id;
  state.activeSessionDevice = session.deviceId;
  state.activeSessionTitle = session.title || `会话 ${session.id.slice(0, 8)}`;
  state.lastRenderedThreadSig = '';

  if (!state.sessionDetails.has(key)) {
    state.sessionDetails.set(key, session);
  }
  renderActiveSessionThread(true);
  renderSessions();
  els.dashboardMain.scrollTo({ top: 0, behavior: 'smooth' });
  void pollActiveSessionDetail(true);
}

function exitActiveSession() {
  state.activeSessionKey = null;
  state.activeSessionId = '';
  state.activeSessionDevice = '';
  state.activeSessionTitle = '';
  state.lastRenderedThreadSig = '';
  renderActiveSessionThread();
  renderSessions();
}

async function pollActiveSessionDetail(fresh = false) {
  if (!state.activeSessionKey || !state.activeSessionId || !state.activeSessionDevice) return;
  const key = state.activeSessionKey;
  if (fresh) els.refreshThreadBtn.classList.add('spinning');
  try {
    const qs = new URLSearchParams({ device: state.activeSessionDevice });
    if (fresh) qs.set('fresh', '1');
    const { ok, data } = await apiFetch(
      `/api/sessions/${encodeURIComponent(state.activeSessionId)}?${qs.toString()}`,
    );
    if (ok && data.session && state.activeSessionKey === key) {
      state.sessionDetails.set(key, data.session);
      const realMsgs = Array.isArray(data.session.recentMessages) ? data.session.recentMessages : [];
      const optList = state.optimisticMessages.get(key) || [];
      if (optList.length > 0 && realMsgs.length > 0) {
        const remaining = optList.filter(
          (om) => !realMsgs.some((rm) => rm.role === 'user' && stripRoleCardPrefix(rm.text) === om.text.trim()),
        );
        if (remaining.length > 0) state.optimisticMessages.set(key, remaining);
        else state.optimisticMessages.delete(key);
      }
      renderActiveSessionThread();
      renderSessions();
    }
  } catch {
  } finally {
    els.refreshThreadBtn.classList.remove('spinning');
  }
}

function renderActiveSessionThread(forceScrollBottom = false) {
  if (!state.activeSessionKey || !state.activeSessionId) {
    els.activeSessionPanel.classList.add('hidden');
    return;
  }
  const key = state.activeSessionKey;
  const detail =
    state.sessionDetails.get(key) ||
    state.sessions.find((s) => `${s.deviceId}:${s.id}` === key);
  if (!detail) {
    els.activeSessionPanel.classList.add('hidden');
    return;
  }

  els.activeSessionPanel.classList.remove('hidden');
  els.activeThreadDevice.textContent = detail.deviceName || 'AGY 终端';
  els.activeThreadTitle.textContent = detail.title || state.activeSessionTitle;
  els.activeThreadState.innerHTML = renderSessionStatePill(detail);

  const realMsgs = Array.isArray(detail.recentMessages) ? detail.recentMessages : [];
  const optMsgs = state.optimisticMessages.get(key) || [];
  const combined = [
    ...realMsgs,
    ...optMsgs.filter(
      (om) => !realMsgs.some((rm) => rm.role === 'user' && stripRoleCardPrefix(rm.text) === om.text.trim()),
    ),
  ];

  const act = normalizeLiveActivity(detail);
  const isRunning =
    detail.runState === 'RUN_STATE_RUNNING' ||
    Boolean(act && ['thinking', 'working', 'subagents'].includes(act.state)) ||
    optMsgs.length > 0;

  els.chatThreadLiveBar.classList.toggle('hidden', !isRunning);
  if (isRunning) {
    els.chatThreadLiveText.textContent = act?.label
      ? `${act.icon || '🧠'} Antigravity 正在${act.label}（自动同步回复中）…`
      : '🧠 Antigravity 正在思考与生成回复…';
  }

  const sig = JSON.stringify({
    key,
    len: combined.length,
    last: combined[combined.length - 1]?.text || '',
    running: isRunning,
  });

  if (sig !== state.lastRenderedThreadSig) {
    state.lastRenderedThreadSig = sig;
    if (combined.length === 0) {
      els.chatThreadBody.innerHTML = `<div class="qa-empty">暂无消息气泡，直接在下方输入或语音追问即可！</div>`;
    } else {
      els.chatThreadBody.innerHTML = combined
        .map((m) => {
          const isUser = m.role === 'user';
          return `
            <div class="chat-row ${isUser ? 'chat-row-user' : 'chat-row-assistant'}">
              <div class="msg-bubble ${isUser ? 'msg-user' : 'msg-assistant'}">
                <div class="msg-role">
                  <span>${isUser ? '🧑 你' : '🤖 Antigravity'}</span>
                  <span>${formatRelativeTime(m.timestamp)}</span>
                </div>
                <div class="msg-content">${escapeHtml(stripRoleCardPrefix(m.text))}</div>
              </div>
            </div>
          `;
        })
        .join('');
    }
    if (forceScrollBottom || els.chatThreadBody.scrollHeight - els.chatThreadBody.scrollTop - els.chatThreadBody.clientHeight < 100) {
      requestAnimationFrame(() => {
        els.chatThreadBody.scrollTop = els.chatThreadBody.scrollHeight;
      });
    }
  }
}

async function sendInSessionReply() {
  const text = els.sessionReplyInput.value.trim();
  if (!text || !state.activeSessionId || !state.activeSessionDevice || state.isSendingSessionReply) {
    return;
  }
  if (state.listeningTarget) stopVoiceRecognition();
  sessionSlashHelper.close();

  const key = state.activeSessionKey;
  state.isSendingSessionReply = true;
  els.sessionReplySendBtn.disabled = true;

  const list = state.optimisticMessages.get(key) || [];
  list.push({ role: 'user', text, timestamp: new Date().toISOString(), optimistic: true });
  state.optimisticMessages.set(key, list);
  els.sessionReplyInput.value = '';
  renderActiveSessionThread(true);

  try {
    const { ok, data } = await apiFetch('/api/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text,
        mode: 'reply_conversation',
        targetDevice: state.activeSessionDevice,
        conversationId: state.activeSessionId,
      }),
    });
    if (!ok || !data.ok) throw new Error(data.error || '发送追问失败');
    showToast(data.message || '已发送至当前会话');
    setTimeout(() => pollActiveSessionDetail(false), 750);
    setTimeout(() => loadSessions(false), 1800);
  } catch (err) {
    state.optimisticMessages.delete(key);
    renderActiveSessionThread();
    showToast(err.message || '发送失败', true);
  } finally {
    state.isSendingSessionReply = false;
    els.sessionReplySendBtn.disabled = false;
  }
}

// ============================================================================
// 4. Floating Quick-Ask Mini Chat Window (快问 · Gemini Model + Effort + Role Card)
// ============================================================================

function renderQaDeviceSelector() {
  if (state.nodes.length === 0) {
    els.qaDeviceSelect.innerHTML = '<option value="">等待设备…</option>';
    return;
  }
  const prev = state.qaDeviceId;
  els.qaDeviceSelect.innerHTML = state.nodes
    .map((n) => {
      const tag = !n.online ? ' (离线)' : n.lsConnected ? '' : ' (待机)';
      return `<option value="${escapeHtml(n.id)}">${escapeHtml(n.name)}${tag}</option>`;
    })
    .join('');

  if (prev && state.nodes.some((n) => n.id === prev && n.online)) {
    state.qaDeviceId = prev;
  } else {
    const preferred =
      state.nodes.find((n) => n.online && n.lsConnected) ||
      state.nodes.find((n) => n.online) ||
      state.nodes[0];
    state.qaDeviceId = preferred ? preferred.id : '';
  }
  els.qaDeviceSelect.value = state.qaDeviceId;
}

function resolveQuickAskModelId(family, effort) {
  if (family === 'carbon') {
    const eff = effort === 'xhigh' ? 'high' : effort;
    return `gemini-4-carbon-${eff}`;
  }
  if (family === 'hydrogen') return `gemini-4-hydrogen-${effort}`;
  if (family === 'neon') return `gemini-4-neon-${effort}`;
  return `gemini-helium-${effort}`;
}

function getQuickAskFamilyLabel(family) {
  if (family === 'hydrogen') return 'Hydrogen 氢 (极速)';
  if (family === 'helium') return 'Helium 氦 (均衡)';
  if (family === 'neon') return 'Neon 氖 (编码)';
  if (family === 'carbon') return 'Carbon 碳 (旗舰)';
  return 'Helium 氦 (均衡)';
}

function syncQuickAskOptionsUI() {
  let fam = state.prefs.quickAskFamily || 'helium';
  let eff = state.prefs.quickAskEffort || 'medium';
  const useRole = state.prefs.quickAskUseRoleCard !== false;

  if (fam === 'carbon' && eff === 'xhigh') {
    eff = 'high';
    state.prefs.quickAskEffort = 'high';
  }
  els.qaOptXHigh.disabled = fam === 'carbon';
  els.qaFamilySelect.value = fam;
  els.qaEffortSelect.value = eff;
  if (els.qaWindowTitle) {
    els.qaWindowTitle.textContent = `⚡ 快问 · ${getQuickAskFamilyLabel(fam)}`;
  }

  const charMeta = getCurrentCharacterMeta();
  const rawFullName = charMeta.fullName || charMeta.name || '流萤 3.0';
  const roleDisplayName =
    rawFullName
      .replace(/\s*\([A-Za-z\s.-]+\)\s*$/, '')
      .replace(/_/g, ' · ')
      .trim() || '流萤 3.0';
  const stateSuffix = useRole ? '（已启用）' : '（已关闭）';
  els.qaRoleCardBtn.classList.toggle('active', useRole);
  els.qaRoleCardBtn.setAttribute('aria-pressed', useRole ? 'true' : 'false');
  els.qaRoleCardBtn.innerHTML = `🎭 角色卡：${escapeHtml(roleDisplayName)}<span class="qa-role-state">${stateSuffix}</span>`;
  els.qaRoleCardBtn.title = useRole
    ? `角色卡已开启：以「${roleDisplayName}」口吻回答（点击关闭）`
    : `角色卡已关闭：点击开启「${roleDisplayName}」沉浸角色卡口吻`;

  renderQuickAskMessages();
}

function renderQuickAskMessages() {
  const charMeta = getCurrentCharacterMeta();
  const actorName =
    state.prefs.quickAskUseRoleCard !== false
      ? charMeta.personaName || charMeta.name
      : getQuickAskFamilyLabel(state.prefs.quickAskFamily || 'helium');

  if (state.qaMessages.length === 0 && !state.qaBusy) {
    els.qaMessages.innerHTML = `
      <div class="qa-empty">
        向 <strong>${escapeHtml(charMeta.fullName || charMeta.name)}</strong> 发起临时快问对话吧～<br/>
        支持语音/文字输入、切换 Gemini 模型思考强度与沉浸角色卡
      </div>`;
    return;
  }

  let html = state.qaMessages
    .map(
      (m) =>
        `<div class="qa-bubble ${m.role === 'user' ? 'user' : 'assistant'}">${escapeHtml(stripRoleCardPrefix(m.text))}</div>`,
    )
    .join('');

  if (state.qaBusy) {
    html += `<div class="qa-bubble assistant pending">✦ ${escapeHtml(actorName)} 正在思考回复中…</div>`;
  }
  els.qaMessages.innerHTML = html;
  els.qaMessages.scrollTop = els.qaMessages.scrollHeight;
}

function openQuickAskWindow() {
  closeContextMenu();
  closeQuotaSessionsSheet();
  closeModelsDrawer();
  state.qaOpen = true;
  els.quickAskWindow.classList.remove('hidden');
  renderQaDeviceSelector();
  syncQuickAskOptionsUI();
  syncOverlayWalkAwayState();
  setTimeout(() => els.qaInput.focus(), 40);
}

function closeQuickAskWindow() {
  state.qaOpen = false;
  if (state.qaPollTimer) {
    clearTimeout(state.qaPollTimer);
    state.qaPollTimer = null;
  }
  els.quickAskWindow.classList.add('hidden');
  syncOverlayWalkAwayState();
}

function resetQuickAskConversation() {
  if (state.qaPollTimer) {
    clearTimeout(state.qaPollTimer);
    state.qaPollTimer = null;
  }
  state.qaConvId = null;
  state.qaConvDevice = '';
  state.qaSignature = '';
  state.qaPriorMessages = [];
  state.qaActiveMessages = [];
  state.qaMessages = [];
  state.qaBusy = false;
  els.qaSendBtn.disabled = false;
  renderQuickAskMessages();
  els.qaInput.focus();
}

async function sendQuickAskPrompt(overrideText) {
  const text = (overrideText !== undefined ? String(overrideText) : els.qaInput.value).trim();
  if (!text || state.qaBusy) return;
  if (overrideText === undefined) els.qaInput.value = '';
  if (state.listeningTarget) stopVoiceRecognition();
  qaSlashHelper.close();

  if (!state.qaDeviceId) renderQaDeviceSelector();
  const targetDevice = state.qaDeviceId;
  if (!targetDevice) {
    showToast('当前没有在线的 AGY 电脑节点可接收提问', true);
    return;
  }

  const family = state.prefs.quickAskFamily || 'helium';
  const effort = state.prefs.quickAskEffort || 'medium';
  const resolvedModel = resolveQuickAskModelId(family, effort);
  const useRoleCard = state.prefs.quickAskUseRoleCard !== false;
  const charMeta = getCurrentCharacterMeta();
  const nextSig = `${targetDevice}|${resolvedModel}|${useRoleCard ? charMeta.slug : 'plain'}`;

  if (state.qaConvId && state.qaSignature !== nextSig) {
    state.qaPriorMessages = [...state.qaMessages];
    state.qaActiveMessages = [];
    state.qaConvId = null;
  }
  state.qaSignature = nextSig;

  const prevAssistantCount = state.qaActiveMessages.filter((m) => m.role === 'assistant').length;
  state.qaActiveMessages.push({ role: 'user', text });
  state.qaMessages = [...state.qaPriorMessages, ...state.qaActiveMessages];
  state.qaBusy = true;
  els.qaSendBtn.disabled = true;
  renderQuickAskMessages();

  holoStage.setPetState('thinking');

  try {
    const isFollowUp = Boolean(state.qaConvId && state.qaConvDevice === targetDevice);
    const { ok, data } = await apiFetch('/api/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text,
        targetDevice,
        mode: isFollowUp ? 'reply_conversation' : 'new_conversation',
        ...(isFollowUp ? { conversationId: state.qaConvId } : {}),
        model: resolvedModel,
        useRoleCard,
        characterName: charMeta.fullName || charMeta.name,
        tags: ['kemi-quick-ask', 'mobile-remote'],
      }),
    });

    if (!ok || !data.ok || !data.conversationId) {
      throw new Error(data.error || '未能创建快问会话（请确认目标电脑 AGY 正在运行）');
    }

    const convId = data.conversationId;
    state.qaConvId = convId;
    state.qaConvDevice = targetDevice;
    const startedAt = Date.now();

    const pollReply = async () => {
      if (!state.qaBusy || state.qaConvId !== convId) return;
      try {
        const pollRes = await apiFetch(
          `/api/sessions/${encodeURIComponent(convId)}?device=${encodeURIComponent(targetDevice)}&fresh=1`,
        );
        if (pollRes.ok && pollRes.data?.session) {
          const sess = pollRes.data.session;
          const msgs = Array.isArray(sess.recentMessages)
            ? sess.recentMessages.map((m) => ({ role: m.role, text: stripRoleCardPrefix(m.text) }))
            : [];
          if (msgs.length > 0) {
            state.qaActiveMessages = msgs;
            state.qaMessages = [...state.qaPriorMessages, ...state.qaActiveMessages];
            renderQuickAskMessages();
          }
          const assistantMsgs = msgs.filter((m) => m.role === 'assistant');
          if (assistantMsgs.length > prevAssistantCount && sess.runState === 'RUN_STATE_IDLE') {
            state.qaBusy = false;
            els.qaSendBtn.disabled = false;
            holoStage.setPetState('celebrate');
            lastCelebrateEnteredAt = Date.now();
            setTimeout(() => {
              if (!state.qaBusy) holoStage.setPetState('idle');
            }, 3800);
            renderQuickAskMessages();
            void loadSessions(false);
            return;
          }
        }
      } catch {}

      if (Date.now() - startedAt > 60_000) {
        state.qaBusy = false;
        els.qaSendBtn.disabled = false;
        holoStage.setPetState('idle');
        if (state.qaActiveMessages.filter((m) => m.role === 'assistant').length <= prevAssistantCount) {
          state.qaActiveMessages.push({
            role: 'assistant',
            text: '⏳ 等待响应较久，可稍后在会话看板中继续查看该对话回复。',
          });
          state.qaMessages = [...state.qaPriorMessages, ...state.qaActiveMessages];
        }
        renderQuickAskMessages();
        return;
      }

      state.qaPollTimer = setTimeout(pollReply, 1350);
    };

    state.qaPollTimer = setTimeout(pollReply, 1150);
  } catch (err) {
    state.qaBusy = false;
    els.qaSendBtn.disabled = false;
    holoStage.setPetState('idle');
    state.qaActiveMessages.push({
      role: 'assistant',
      text: `⚠️ 发送失败：${err.message || '请检查目标电脑连接'}`,
    });
    state.qaMessages = [...state.qaPriorMessages, ...state.qaActiveMessages];
    renderQuickAskMessages();
  }
}

// ============================================================================
// 5. Shared Web Speech Voice Input (for BOTH Quick-Ask & In-Session Chat)
// ============================================================================

const SpeechRecognitionCtor = window.SpeechRecognition || window.webkitSpeechRecognition || null;
let recognition = null;
let voicePrefix = '';

function setVoiceButtonsState(target) {
  state.listeningTarget = target;
  els.qaVoiceBtn.classList.toggle('listening', target === 'qa');
  els.sessionVoiceBtn.classList.toggle('listening', target === 'session');
}

function startVoiceRecognition(target) {
  const inputEl = target === 'qa' ? els.qaInput : els.sessionReplyInput;
  if (!SpeechRecognitionCtor) {
    showToast('当前浏览器不支持网页语音 API，请点击输入框使用手机/系统键盘自带语音听写', true, 4000);
    inputEl.focus();
    return;
  }
  if (state.listeningTarget === target) {
    stopVoiceRecognition();
    return;
  }
  stopVoiceRecognition();

  try {
    recognition = new SpeechRecognitionCtor();
    recognition.lang = 'zh-CN';
    recognition.continuous = true;
    recognition.interimResults = true;
    voicePrefix = inputEl.value.trim();
    if (voicePrefix) voicePrefix += ' ';

    recognition.onstart = () => setVoiceButtonsState(target);
    recognition.onresult = (event) => {
      let finalChunk = '';
      let interimChunk = '';
      for (let i = 0; i < event.results.length; i += 1) {
        const tr = event.results[i][0]?.transcript || '';
        if (event.results[i].isFinal) finalChunk += tr;
        else interimChunk += tr;
      }
      inputEl.value = `${voicePrefix}${finalChunk}${interimChunk}`.trimStart();
    };
    recognition.onerror = () => setVoiceButtonsState(null);
    recognition.onend = () => setVoiceButtonsState(null);
    recognition.start();
  } catch {
    setVoiceButtonsState(null);
  }
}

function stopVoiceRecognition() {
  if (recognition) {
    try {
      recognition.stop();
    } catch {}
    recognition = null;
  }
  setVoiceButtonsState(null);
}

// ============================================================================
// 6. Nodes Modal & Event Bindings
// ============================================================================

async function openNodesModal() {
  els.nodesModal.classList.remove('hidden');
  try {
    const { ok, data } = await apiFetch('/api/nodes');
    if (ok && Array.isArray(data.nodes)) {
      state.nodes = data.nodes;
    }
  } catch {}
  renderModalNodes();
}

function renderModalNodes() {
  if (state.nodes.length === 0) {
    els.modalNodeList.innerHTML = '<div class="muted-mini">暂未发现终端节点</div>';
    return;
  }
  els.modalNodeList.innerHTML = state.nodes
    .map((node) => {
      const dotClass = node.online ? (node.lsConnected ? 'dot-online' : 'dot-warn') : 'dot-offline';
      const statusLabel = node.online
        ? node.lsConnected
          ? 'AGY 直连在线'
          : '在线 (历史日志)'
        : '离线';
      return `
        <div class="node-row">
          <div>
            <div class="node-row-name">
              <span class="dot ${dotClass}"></span>
              <span>${escapeHtml(node.name)}</span>
            </div>
            <div class="node-row-url">${escapeHtml(node.url)} · ${escapeHtml(statusLabel)}</div>
          </div>
          ${node.isLocal ? '' : `<button class="danger-btn" data-delete-node="${escapeHtml(node.id)}" type="button">移除</button>`}
        </div>
      `;
    })
    .join('');
}

// Top HUD buttons
els.deviceStatusPill.addEventListener('click', toggleQuotaSessionsSheet);
els.topQuickAskBtn.addEventListener('click', () => {
  if (state.qaOpen) closeQuickAskWindow();
  else openQuickAskWindow();
});
els.topSessionsQuotaBtn.addEventListener('click', toggleQuotaSessionsSheet);
els.topModelsSettingsBtn.addEventListener('click', () => {
  if (state.modelsDrawerOpen) closeModelsDrawer();
  else openModelsDrawer();
});
els.topAudioMenuBtn.addEventListener('click', () => {
  closeContextMenu();
  els.audioPopover.classList.toggle('hidden');
});

// Audio Spectrum Reactive controls
if (els.toggleTabAudioBtn && !navigator.mediaDevices?.getDisplayMedia && /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent)) {
  els.toggleTabAudioBtn.classList.add('hidden');
}
els.toggleTabAudioBtn?.addEventListener('click', async () => {
  if (!navigator.mediaDevices || typeof navigator.mediaDevices.getDisplayMedia !== 'function') {
    showToast('当前浏览器不支持网页标签页音频共享，请使用电脑端 Chrome / Edge', true, 4200);
    return;
  }
  const res = await holoStage.getAudioEngine().toggleTabAudio();
  syncAudioAndNowPlayingUI();
  if (!res.ok) {
    if (res.reason === 'no_audio_track') {
      showToast('请勾选弹窗左下角的【同时共享标签页音频】', true, 4800);
    } else if (res.reason === 'unsupported') {
      showToast('当前浏览器不支持网页标签页音频共享，请使用电脑端 Chrome / Edge', true, 4200);
    }
    return;
  }
  els.audioPopover.classList.add('hidden');
  if (res.active) {
    showToast(`🖥️ 已开启网页音频内录 · ${res.label || '标签页音频'}`);
  } else {
    showToast('⏹️ 已停止网页标签页音频内录（频谱归零）');
  }
});
els.playLocalAudioBtn.addEventListener('click', () => {
  els.localAudioFileInput.click();
});
els.localAudioFileInput.addEventListener('change', async () => {
  const file = els.localAudioFileInput.files?.[0];
  if (!file) return;
  const ok = await holoStage.getAudioEngine().playLocalAudioFile(file);
  els.audioPopover.classList.add('hidden');
  syncAudioAndNowPlayingUI();
  if (ok) showToast(`🎵 正在播放并驱动 128 段激光频谱：${file.name}`);
});
els.toggleLocalPauseBtn.addEventListener('click', () => {
  const playing = holoStage.getAudioEngine().toggleLocalAudioPause();
  syncAudioAndNowPlayingUI();
  showToast(playing ? '▶️ 继续播放音乐' : '⏸️ 已暂停音乐（频谱归零）');
});
els.toggleMicAudioBtn.addEventListener('click', async () => {
  const active = await holoStage.getAudioEngine().toggleMicrophone();
  els.audioPopover.classList.add('hidden');
  syncAudioAndNowPlayingUI();
  showToast(active ? '🎙️ 已开启麦克风实时激光频谱律动' : '⏹️ 已关闭麦克风律动');
});
els.toggleDemoChordBtn.addEventListener('click', () => {
  const engine = holoStage.getAudioEngine();
  if (engine.getDiagnostics().demoActive) {
    engine.stopDemoChord();
    showToast('⏹️ 已停止频谱试听（频谱平滑归零）');
  } else {
    engine.startDemoChord(true);
    showToast('🎹 正在演示 20Hz–20kHz 128段背墙激光频谱');
  }
  els.audioPopover.classList.add('hidden');
  syncAudioAndNowPlayingUI();
});

// Context Menu Actions
els.ctxQuickAskBtn.addEventListener('click', openQuickAskWindow);
els.ctxRandomMotionBtn.addEventListener('click', () => {
  closeContextMenu();
  const chosen = holoStage.triggerRandomShowcase();
  if (chosen) showToast(`🎲 随机动作演出：${chosen.label}`);
});
els.ctxSwitchModelBtn.addEventListener('click', openModelsDrawer);
els.ctxQuotaSessionsBtn.addEventListener('click', openQuotaSessionsSheet);
els.ctxToggleCharBtn.addEventListener('click', () => {
  closeContextMenu();
  const next = !(state.prefs.characterVisible !== false);
  void updatePreferences({ characterVisible: next }, true);
  showToast(next ? '👤 已显示 3D 角色模型' : '👤 已隐藏 3D 角色模型');
});
els.ctxTogglePedestalBtn?.addEventListener('click', () => {
  closeContextMenu();
  const next = !(state.prefs.pedestalVisible !== false);
  void updatePreferences({ pedestalVisible: next }, true);
  showToast(next ? '💿 已显示角色脚下底座' : '💿 已隐藏角色脚下底座');
});
els.ctxToggleSpecBtn.addEventListener('click', () => {
  closeContextMenu();
  const next = !(state.prefs.spectrumEnabled !== false);
  void updatePreferences({ spectrumEnabled: next }, true);
  showToast(next ? '📊 已开启 128 段背景激光频谱' : '📊 已关闭背景激光频谱');
});

// Quick-Ask Mini Window Events & Slash Command (`/命令`) Autocomplete Popup
const WEB_SLASH_COMMAND_HINTS = [
  { cmd: '/上线', desc: '刷新 AGY 连接并注册多端全息中枢' },
  { cmd: '/compact', desc: '压缩当前会话上下文，释放窗口空间' },
  { cmd: '/plan', desc: '先制定清晰方案再动手执行' },
  { cmd: '/goal', desc: '围绕目标自主推进与端到端验证' },
  { cmd: '/boost', desc: '深度强化分析与高质量实现' },
  { cmd: '/teamwork', desc: '多子智能体分工协作并行执行' },
  { cmd: '/grill-me', desc: '深度追问澄清需求边界与细节' },
  { cmd: '/learn', desc: '归纳提炼当前项目经验或新技能' },
  { cmd: '/automation', desc: '创建或诊断定时后台自动化任务' },
  { cmd: '/plugin', desc: '管理与配置 Antigravity 插件' },
  { cmd: '/theme', desc: '切换或定制界面主题风格' },
];

function bindWebSlashAutocomplete(inputEl, popupEl) {
  if (!inputEl || !popupEl) return { close: () => {} };
  let filtered = [];
  let activeIdx = 0;
  let arrowSelected = false;

  const close = () => {
    filtered = [];
    activeIdx = 0;
    arrowSelected = false;
    popupEl.classList.add('hidden');
    popupEl.innerHTML = '';
  };

  const applyCmd = (cmd) => {
    inputEl.value = `${cmd} `;
    close();
    inputEl.focus();
    try {
      const len = inputEl.value.length;
      inputEl.setSelectionRange(len, len);
    } catch {}
  };

  const render = () => {
    const trimmedLeft = String(inputEl.value || '').replace(/^\s+/, '');
    if (!trimmedLeft.startsWith('/') || /\s/.test(trimmedLeft)) {
      close();
      return;
    }
    const q = trimmedLeft.toLowerCase();
    filtered = WEB_SLASH_COMMAND_HINTS.filter((item) => item.cmd.toLowerCase().startsWith(q));
    if (filtered.length === 0) {
      close();
      return;
    }
    if (activeIdx >= filtered.length) activeIdx = 0;
    popupEl.innerHTML =
      `<div class="slash-cmd-header">⚡ 斜杠技能命令（点击填入，任意 /命令 均直通触发）</div>` +
      filtered
        .map(
          (item, idx) =>
            `<button type="button" class="slash-cmd-item ${idx === activeIdx ? 'active' : ''}" data-slash-cmd="${escapeHtml(item.cmd)}" role="option" aria-selected="${idx === activeIdx ? 'true' : 'false'}">` +
            `<span class="slash-cmd-token">${escapeHtml(item.cmd)}</span>` +
            `<span class="slash-cmd-desc">${escapeHtml(item.desc)}</span>` +
            `</button>`,
        )
        .join('');
    popupEl.classList.remove('hidden');
  };

  inputEl.addEventListener('input', () => {
    arrowSelected = false;
    render();
  });
  inputEl.addEventListener('focus', render);
  inputEl.addEventListener(
    'keydown',
    (e) => {
      if (popupEl.classList.contains('hidden') || filtered.length === 0) return;
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        activeIdx = (activeIdx + 1) % filtered.length;
        arrowSelected = true;
        render();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        activeIdx = (activeIdx - 1 + filtered.length) % filtered.length;
        arrowSelected = true;
        render();
      } else if (e.key === 'Tab') {
        e.preventDefault();
        applyCmd(filtered[activeIdx].cmd);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        close();
      } else if (e.key === 'Enter' && !e.shiftKey) {
        const val = String(inputEl.value || '').trim();
        if (val === '/' || arrowSelected) {
          e.preventDefault();
          e.stopImmediatePropagation();
          applyCmd(filtered[activeIdx].cmd);
        } else {
          close();
        }
      }
    },
    true,
  );

  popupEl.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    const btn = e.target.closest('[data-slash-cmd]');
    if (btn?.dataset.slashCmd) applyCmd(btn.dataset.slashCmd);
  });

  window.addEventListener('pointerdown', (e) => {
    if (!popupEl.classList.contains('hidden') && !popupEl.contains(e.target) && e.target !== inputEl) {
      close();
    }
  });

  return { close };
}

const qaSlashHelper = bindWebSlashAutocomplete(els.qaInput, els.qaSlashPopup);
const sessionSlashHelper = bindWebSlashAutocomplete(els.sessionReplyInput, els.sessionSlashPopup);

els.qaCloseBtn.addEventListener('click', closeQuickAskWindow);
els.qaNewConvBtn.addEventListener('click', resetQuickAskConversation);
els.qaDeviceSelect.addEventListener('change', () => {
  state.qaDeviceId = els.qaDeviceSelect.value;
});
els.qaFamilySelect.addEventListener('change', () => {
  void updatePreferences({ quickAskFamily: els.qaFamilySelect.value }, true);
});
els.qaEffortSelect.addEventListener('change', () => {
  void updatePreferences({ quickAskEffort: els.qaEffortSelect.value }, true);
});
els.qaRoleCardBtn.addEventListener('click', () => {
  const next = !(state.prefs.quickAskUseRoleCard !== false);
  void updatePreferences({ quickAskUseRoleCard: next }, true);
});
els.qaSendBtn.addEventListener('click', () => void sendQuickAskPrompt());
els.qaInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    void sendQuickAskPrompt();
  }
});
els.qaVoiceBtn.addEventListener('click', () => startVoiceRecognition('qa'));

// Quota & Multi-Device Sessions Sheet Events
els.closeQuotaSheetBtn.addEventListener('click', closeQuotaSessionsSheet);
els.refreshBtn.addEventListener('click', () => {
  void loadSessions(true);
  if (state.activeSessionKey) void pollActiveSessionDetail(true);
});
els.openNodesBtn.addEventListener('click', openNodesModal);
els.openNewTaskComposerBtn.addEventListener('click', openQuickAskWindow);
els.deviceChips.addEventListener('click', (e) => {
  const chip = e.target.closest('.chip');
  if (!chip) return;
  state.selectedDevice = chip.dataset.device || 'all';
  renderDeviceChips();
  renderSessions();
});
els.sessionArchiveSwitch?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-archive-view]');
  if (!btn) return;
  const nextView = btn.dataset.archiveView === 'archived' ? 'archived' : 'active';
  if (state.sessionArchiveView !== nextView) {
    state.sessionArchiveView = nextView;
    renderDeviceChips();
    renderSessions();
  }
});
els.sessionList.addEventListener('click', (e) => {
  const actBtn = e.target.closest('[data-session-action]');
  if (actBtn) {
    e.preventDefault();
    e.stopPropagation();
    const action = actBtn.dataset.sessionAction;
    const key = actBtn.dataset.sessionKey;
    const found = state.sessions.find((s) => `${s.deviceId}:${s.id}` === key);
    if (found && action) {
      void manageSessionLifecycle(action, found);
    }
    return;
  }
  const card = e.target.closest('.session-card');
  if (!card) return;
  const found = state.sessions.find((s) => `${s.deviceId}:${s.id}` === card.dataset.key);
  if (found) selectSessionForChat(found);
});
els.refreshThreadBtn.addEventListener('click', () => void pollActiveSessionDetail(true));
els.closeThreadBtn.addEventListener('click', exitActiveSession);
els.sessionReplySendBtn.addEventListener('click', () => void sendInSessionReply());
els.sessionReplyInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    void sendInSessionReply();
  }
});
els.sessionVoiceBtn.addEventListener('click', () => startVoiceRecognition('session'));

// Character Switcher & Stage Settings Drawer Events
els.closeModelsDrawerBtn.addEventListener('click', closeModelsDrawer);
els.uploadModelBtn?.addEventListener('click', () => els.uploadModelFileInput?.click());
els.uploadModelFileInput?.addEventListener('change', async () => {
  const file = els.uploadModelFileInput.files?.[0];
  els.uploadModelFileInput.value = '';
  if (!file) return;
  const lower = file.name.toLowerCase();
  if (!lower.endsWith('.vrm') && !lower.endsWith('.pmx')) {
    showToast('仅支持上传 .vrm 或 .pmx 3D 角色模型文件', true);
    return;
  }
  try {
    showToast(`📂 正在上传模型 ${file.name}…`, false, 6000);
    const headers = {
      'Content-Type': 'application/octet-stream',
      'X-Model-Filename': encodeURIComponent(file.name),
    };
    if (state.pin) headers['X-Remote-Pin'] = state.pin;
    const res = await fetch('/api/models/upload', {
      method: 'POST',
      headers,
      body: file,
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) {
      els.pinModal.classList.remove('hidden');
      els.pinInput.focus();
      throw new Error('需要输入有效 PIN 密钥');
    }
    if (!res.ok || !data.ok) {
      throw new Error(data.error || `上传失败 (HTTP ${res.status})`);
    }
    if (Array.isArray(data.models) && data.models.length > 0) {
      state.webModels = data.models;
    }
    renderModelCardsGrid();
    if (data.slug) {
      await selectCharacterBySlug(data.slug, true);
    }
    showToast(`✨ 已上传并切换模型：${file.name}`);
  } catch (err) {
    showToast(err.message || '模型上传失败', true);
  }
});

els.modelCardsGrid.addEventListener('click', async (e) => {
  const delBtn = e.target.closest('[data-delete-uploaded-model]');
  if (delBtn) {
    e.stopPropagation();
    const slug = delBtn.dataset.deleteUploadedModel;
    try {
      const { ok, data } = await apiFetch(`/api/models/${encodeURIComponent(slug)}`, {
        method: 'DELETE',
      });
      if (!ok || !data.ok) throw new Error(data.error || '删除失败');
      if (Array.isArray(data.models)) state.webModels = data.models;
      if (state.prefs.selectedModelSlug === slug) {
        await selectCharacterBySlug('firefly-3-0', true);
      } else {
        renderModelCardsGrid();
      }
      showToast('已删除该上传模型');
    } catch (err) {
      showToast(err.message || '删除失败', true);
    }
    return;
  }
  const hideBtn = e.target.closest('[data-hide-model]');
  if (hideBtn) {
    e.stopPropagation();
    const slug = hideBtn.dataset.hideModel;
    const nextHidden = Array.from(new Set([...(state.prefs.hiddenModelSlugs || []), slug]));
    void updatePreferences({ hiddenModelSlugs: nextHidden }, true);
    showToast('已隐藏该角色（可点击右上角恢复）');
    return;
  }
  const card = e.target.closest('[data-select-model]');
  if (!card) return;
  void selectCharacterBySlug(card.dataset.selectModel, true);
});
els.restoreHiddenModelsBtn.addEventListener('click', () => {
  void updatePreferences({ hiddenModelSlugs: [] }, true);
  showToast('✨ 已恢复显示全部 3D 角色');
});

els.prefCharVisible.addEventListener('change', () => {
  void updatePreferences({ characterVisible: els.prefCharVisible.checked }, true);
});
els.prefPedestalVisible?.addEventListener('change', () => {
  const checked = Boolean(els.prefPedestalVisible.checked);
  void updatePreferences({ pedestalVisible: checked }, true);
  showToast(checked ? '💿 已显示角色脚下底座' : '💿 已隐藏角色脚下底座');
});
els.prefSpectrumEnabled.addEventListener('change', () => {
  void updatePreferences({ spectrumEnabled: els.prefSpectrumEnabled.checked }, true);
});
els.prefDioramaEnabled.addEventListener('change', () => {
  void updatePreferences({ dioramaEnabled: els.prefDioramaEnabled.checked }, true);
});
els.prefWalkAway.addEventListener('change', () => {
  void updatePreferences({ hudClickAction: els.prefWalkAway.checked ? 'walk_away' : 'none' }, true);
});
els.prefLightingSelect.addEventListener('change', () => {
  void updatePreferences({ lightingPreset: els.prefLightingSelect.value }, true);
});
els.prefShadingSelect.addEventListener('change', () => {
  void updatePreferences({ shadingMode: els.prefShadingSelect.value }, true);
});
els.prefScaleRange.addEventListener('input', () => {
  void updatePreferences({ characterScale: Number(els.prefScaleRange.value) }, false);
});
els.prefBrightnessRange.addEventListener('input', () => {
  void updatePreferences({ sceneBrightness: Number(els.prefBrightnessRange.value) }, false);
});
els.prefOffsetYRange?.addEventListener('input', () => {
  void updatePreferences(
    { characterOffsetY: normalizeCharacterOffsetY(els.prefOffsetYRange.value, 0.0) },
    false,
  );
});
els.prefOffsetYRange?.addEventListener('change', () => {
  void updatePreferences(
    { characterOffsetY: normalizeCharacterOffsetY(els.prefOffsetYRange.value, 0.0) },
    true,
  );
});
els.prefOffsetYResetBtn?.addEventListener('click', () => {
  void updatePreferences({ characterOffsetY: 0.0 }, true);
  showToast('↕️ 已重置角色上下高度为默认 (0.00)');
});
els.prefWalkDelayRange?.addEventListener('input', () => {
  void updatePreferences(
    { hudWalkDelaySec: normalizeWalkDelaySec(els.prefWalkDelayRange.value, 0.75) },
    false,
  );
});
document.querySelectorAll('.bg-pill[data-bg-mode]').forEach((btn) => {
  btn.addEventListener('click', () => {
    void updatePreferences({ backgroundMode: btn.dataset.bgMode }, true);
  });
});
els.prefBgColor1.addEventListener('input', () => {
  void updatePreferences({ backgroundMode: 'color', backgroundColor: els.prefBgColor1.value }, false);
});
els.prefBgColor2.addEventListener('input', () => {
  void updatePreferences({ backgroundMode: 'color', backgroundGradientEnd: els.prefBgColor2.value }, false);
});
document.querySelectorAll('#trailModePills [data-trail-mode]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const nextMode = btn.dataset.trailMode;
    void updatePreferences({ cursorTrailMode: nextMode }, true);
    if (nextMode !== 'off') {
      const r = btn.getBoundingClientRect();
      cursorTrail?.emitDemoBurst(r.left + r.width * 0.5, r.top);
    }
  });
});
els.prefTrailColor?.addEventListener('input', () => {
  void updatePreferences({ cursorTrailColor: els.prefTrailColor.value }, false);
});
document.querySelectorAll('#trailSwatchesRow [data-trail-color]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const hex = btn.dataset.trailColor;
    void updatePreferences({ cursorTrailColor: hex }, true);
    const r = btn.getBoundingClientRect();
    cursorTrail?.emitDemoBurst(r.left + r.width * 0.5, r.top);
  });
});
els.uploadWallpaperBtn.addEventListener('click', () => els.wallpaperFileInput.click());
els.wallpaperFileInput.addEventListener('change', () => {
  const file = els.wallpaperFileInput.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = async () => {
    try {
      const { ok, data } = await apiFetch('/api/wallpaper', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dataUrl: reader.result }),
      });
      if (!ok || !data.ok) throw new Error(data.error || '上传壁纸失败');
      state.prefs.backgroundMode = 'image';
      state.prefs.customWallpaperUrl = data.wallpaperUrl;
      saveLocalPrefsCache(state.prefs);
      syncAllPreferenceControlsUI();
      showToast('🖼️ 已应用并持久保存自定义舞台壁纸');
    } catch (err) {
      showToast(err.message || '上传壁纸失败', true);
    }
  };
  reader.readAsDataURL(file);
});

// Nodes & PIN Modals
document.querySelectorAll('[data-close-modal]').forEach((el) => {
  el.addEventListener('click', () => {
    document.getElementById(el.dataset.closeModal)?.classList.add('hidden');
  });
});

els.addNodeForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = els.nodeNameInput.value.trim();
  const url = els.nodeUrlInput.value.trim();
  const pin = els.nodePinInput.value.trim();
  if (!url) return;
  try {
    const { ok, data } = await apiFetch('/api/nodes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, url, pin }),
    });
    if (!ok || !data.ok) throw new Error(data.error || '添加节点失败');
    els.nodeNameInput.value = '';
    els.nodeUrlInput.value = '';
    els.nodePinInput.value = '';
    showToast(`已添加节点：${data.node?.name || name}`);
    await loadSessions(false);
    renderModalNodes();
  } catch (err) {
    showToast(err.message || '添加节点失败', true);
  }
});

els.scanLanBtn.addEventListener('click', async () => {
  try {
    await apiFetch('/api/discover', { method: 'POST' });
    await new Promise((r) => setTimeout(r, 600));
    await loadSessions(false);
    renderModalNodes();
    showToast('已广播唤醒局域网终端节点');
  } catch {}
});

els.modalNodeList.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-delete-node]');
  if (!btn) return;
  try {
    await apiFetch(`/api/nodes/${encodeURIComponent(btn.dataset.deleteNode)}`, { method: 'DELETE' });
    await loadSessions(false);
    renderModalNodes();
  } catch {}
});

els.togglePinModalEyeBtn?.addEventListener('click', () => {
  if (!els.pinInput) return;
  const showing = els.pinInput.type === 'text';
  els.pinInput.type = showing ? 'password' : 'text';
  els.togglePinModalEyeBtn.textContent = showing ? '👁️' : '🙈';
});

els.webToggleNewPinBtn?.addEventListener('click', () => {
  if (!els.webNewPinInput) return;
  const showing = els.webNewPinInput.type === 'text';
  els.webNewPinInput.type = showing ? 'password' : 'text';
  els.webToggleNewPinBtn.textContent = showing ? '👁️' : '🙈';
});

els.webChangePinBtn?.addEventListener('click', async () => {
  const nextPin = (els.webNewPinInput?.value || '').trim();
  if (!CUSTOM_PIN_RE.test(nextPin)) {
    showToast('新 PIN 密钥需为 4~64 位英文大小写、数字或可见符号（不含空格）', true);
    return;
  }
  try {
    const { ok, data } = await apiFetch('/api/admin/change-pin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ currentPin: state.pin, newPin: nextPin }),
    });
    if (!ok || !data.ok) throw new Error(data.error || '修改 PIN 失败');
    state.pin = nextPin;
    localStorage.setItem(PIN_STORAGE_KEY, nextPin);
    if (els.webNewPinInput) els.webNewPinInput.value = '';
    showToast('✅ 中枢 PIN 密钥已更新并自动同步至当前设备！');
  } catch (err) {
    showToast(err.message || '修改 PIN 失败', true);
  }
});

els.pinForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const pin = els.pinInput.value.trim();
  if (!pin) return;
  state.pin = pin;
  localStorage.setItem(PIN_STORAGE_KEY, pin);
  els.pinModal.classList.add('hidden');
  els.pinInput.value = '';
  await initModelsAndPreferences();
  await loadSessions(true);
});

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (state.contextMenuOpen) closeContextMenu();
    else if (state.qaOpen) closeQuickAskWindow();
    else if (state.modelsDrawerOpen) closeModelsDrawer();
    else if (state.quotaSheetOpen) closeQuotaSessionsSheet();
  }
});

// Expose unified diagnostics & programmatic hooks for verification
window.__agyWebApp = {
  getState: () => ({
    selectedModelSlug: state.prefs.selectedModelSlug,
    activeCharacter: getCurrentCharacterMeta(),
    quotaSheetOpen: state.quotaSheetOpen,
    qaOpen: state.qaOpen,
    modelsDrawerOpen: state.modelsDrawerOpen,
    contextMenuOpen: state.contextMenuOpen,
    onlineNodes: state.nodes.filter((n) => n.online).map((n) => n.name),
    quotaGroupCount: state.quotaGroups.length,
    sessionCount: state.sessions.length,
    qaMessages: state.qaMessages,
    stage: holoStage.getDiagnostics(),
    cursorTrail: cursorTrail ? cursorTrail.getDiagnostics() : null,
    mmdBones: holoStage.getMmdBoneDiagnostics(),
  }),
  selectCharacterBySlug,
  updatePreferences,
  setPointerGaze: (x, y, source = 'mouse') => {
    holoStage.setPointerGaze(x, y, window.innerWidth, window.innerHeight, source);
    cursorTrail?.pushPoint(x, y, source);
  },
  clearPointerGaze: () => {
    holoStage.clearPointerGaze();
    cursorTrail?.endStroke();
  },
  openQuickAskWindow,
  closeQuickAskWindow,
  sendQuickAskPrompt,
  openQuotaSessionsSheet,
  closeQuotaSessionsSheet,
};

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js?v=5.3').catch(() => {});
}

// Boot sequence
if (window.KemiAndroidBridge && typeof window.KemiAndroidBridge.openBandInstaller === 'function') {
  const quickActions = document.querySelector('.stage-quick-actions');
  if (quickActions && !document.getElementById('kemiTopBandInstallBtn')) {
    const bandBtn = document.createElement('button');
    bandBtn.id = 'kemiTopBandInstallBtn';
    bandBtn.type = 'button';
    bandBtn.className = 'quick-glass-btn accent';
    bandBtn.title = '小米手环 9 Pro 一键拉取 AuthKey 与蓝牙直装 .rpk';
    bandBtn.innerHTML = '<span>⌚ 手环直装</span>';
    bandBtn.addEventListener('click', () => {
      window.KemiAndroidBridge.openBandInstaller();
    });
    quickActions.appendChild(bandBtn);
  }
}

void initModelsAndPreferences();
void loadSessions(false);

setInterval(() => {
  if (document.hidden || state.listeningTarget) return;
  if (state.activeSessionKey && state.quotaSheetOpen) {
    void pollActiveSessionDetail(false);
  }
  void loadSessions(false);
}, 3000);
