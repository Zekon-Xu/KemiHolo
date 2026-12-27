import { contextBridge, ipcRenderer } from 'electron';
import {
  KemiElectronAPI,
  SettingsPatch,
  EventPayload,
  AppSettings,
  PetRuntimeState,
  DisplayInfo,
  AgyStatus,
  NowPlayingInfo,
  ChangeRemoteHubPinPayload,
} from '../src/shared/protocol';

const api: KemiElectronAPI & {
  triggerWinVoiceTyping: (
    target?: 'quick-ask' | 'session'
  ) => Promise<{ ok: boolean; triggerMs?: number; elapsedMs?: number; error?: string }>;
} = {
  getInitState: () => ipcRenderer.invoke('kemi:get-init-state'),
  getDisplays: () => ipcRenderer.invoke('kemi:get-displays'),
  updateSettings: (patch: SettingsPatch) => ipcRenderer.invoke('kemi:update-settings', patch),
  resetCalibration: () => ipcRenderer.invoke('kemi:reset-calibration'),
  autoDetectCalibration: () => ipcRenderer.invoke('kemi:auto-detect-calibration'),
  triggerEvent: (payload: EventPayload) => ipcRenderer.invoke('kemi:trigger-event', payload),
  snapToCompanion1: () => ipcRenderer.invoke('kemi:snap-to-c1'),
  snapToDisplay: (displayId: number) => ipcRenderer.invoke('kemi:snap-to-display', displayId),
  toggleHoloWindow: () => ipcRenderer.invoke('kemi:toggle-holo'),
  openControlPanel: () => ipcRenderer.invoke('kemi:open-control-panel'),
  startWindowDrag: () => ipcRenderer.send('kemi:start-window-drag'),
  stopWindowDrag: () => ipcRenderer.send('kemi:stop-window-drag'),
  getHoloWindowState: () => ipcRenderer.invoke('kemi:get-holo-window-state'),
  simulateCompanion1Unplugged: (unplugged: boolean) =>
    ipcRenderer.invoke('kemi:simulate-c1-unplug', unplugged),
  selectCustomModel: () => ipcRenderer.invoke('kemi:select-custom-model'),
  getLocalModelPresets: () => ipcRenderer.invoke('kemi:get-local-model-presets'),
  applyLocalModelPreset: (presetId: string) =>
    ipcRenderer.invoke('kemi:apply-local-model-preset', presetId),
  resetToKemi: () => ipcRenderer.invoke('kemi:reset-to-kemi'),
  selectCustomVrma: () => ipcRenderer.invoke('kemi:select-custom-vrma'),
  resetCustomVrma: () => ipcRenderer.invoke('kemi:reset-custom-vrma'),
  selectCustomBackground: () => ipcRenderer.invoke('kemi:select-custom-background'),
  resetCustomBackground: () => ipcRenderer.invoke('kemi:reset-custom-background'),
  rebindAudioLoopback: () => ipcRenderer.invoke('kemi:rebind-audio-loopback'),
  installAgyPlugin: () => ipcRenderer.invoke('kemi:install-agy-plugin'),
  checkAgyPluginStatus: () => ipcRenderer.invoke('kemi:check-agy-plugin'),
  quickAskSend: (payload) => ipcRenderer.invoke('kemi:quick-ask-send', payload),
  quickAskPoll: (conversationId: string) =>
    ipcRenderer.invoke('kemi:quick-ask-poll', conversationId),
  quickAskStt: () =>
    ipcRenderer.invoke('kemi:quick-ask-stt'),
  triggerWinVoiceTyping: (target?: 'quick-ask' | 'session') =>
    ipcRenderer.invoke('kemi:trigger-win-voice-typing', { target }),
  getAgyHudStatus: () => ipcRenderer.invoke('kemi:get-agy-hud-status'),
  getAgySessionDetail: (payload) =>
    ipcRenderer.invoke('kemi:get-agy-session-detail', payload),
  sendAgySessionReply: (payload) =>
    ipcRenderer.invoke('kemi:agy-session-reply', payload),
  manageAgySession: (payload) =>
    ipcRenderer.invoke('kemi:manage-agy-session', payload),
  getNowPlaying: () => ipcRenderer.invoke('kemi:get-now-playing'),
  launchAgy: () => ipcRenderer.invoke('kemi:launch-agy'),
  discoverAgyExecutables: () => ipcRenderer.invoke('kemi:discover-agy-executables'),
  selectCustomAgyExecutable: () => ipcRenderer.invoke('kemi:select-custom-agy-exe'),
  changeRemoteHubPin: (payload: ChangeRemoteHubPinPayload) =>
    ipcRenderer.invoke('kemi:change-remote-hub-pin', payload),
  probeRemoteHubStatus: (payload?: { hubUrl?: string; hubPin?: string }) =>
    ipcRenderer.invoke('kemi:probe-remote-hub', payload),
  goOnlineToWebHub: () => ipcRenderer.invoke('kemi:go-online-hub'),
  openRemoteHubInBrowser: (hubUrl?: string) =>
    ipcRenderer.invoke('kemi:open-hub-browser', hubUrl),
  syncStageToWebHubNow: () => ipcRenderer.invoke('kemi:sync-stage-to-web-hub'),
  syncModelToWebHubNow: () => ipcRenderer.invoke('kemi:sync-model-to-web-hub'),

  onSettingsChanged: (cb: (settings: AppSettings) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: AppSettings) => cb(data);
    ipcRenderer.on('kemi:settings-changed', listener);
    return () => ipcRenderer.removeListener('kemi:settings-changed', listener);
  },
  onPetStateChanged: (cb: (state: PetRuntimeState) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: PetRuntimeState) => cb(data);
    ipcRenderer.on('kemi:pet-state-changed', listener);
    return () => ipcRenderer.removeListener('kemi:pet-state-changed', listener);
  },
  onDisplaysChanged: (cb: (displays: DisplayInfo[]) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: DisplayInfo[]) => cb(data);
    ipcRenderer.on('kemi:displays-changed', listener);
    return () => ipcRenderer.removeListener('kemi:displays-changed', listener);
  },
  onAgyStatusChanged: (cb: (status: AgyStatus) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: AgyStatus) => cb(data);
    ipcRenderer.on('kemi:agy-status-changed', listener);
    return () => ipcRenderer.removeListener('kemi:agy-status-changed', listener);
  },
  onNowPlayingChanged: (cb: (info: NowPlayingInfo) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: NowPlayingInfo) => cb(data);
    ipcRenderer.on('kemi:now-playing-changed', listener);
    return () => ipcRenderer.removeListener('kemi:now-playing-changed', listener);
  },
};

contextBridge.exposeInMainWorld('kemiAPI', api);
