import interconnect from '@system.interconnect'
import vibrator from '@system.vibrator'
import storage from '@system.storage'
import prompt from '@system.prompt'
import brightness from '@system.brightness'

const STORAGE_SNAPSHOT_KEY = 'kemiholo_snapshot_cache_v2'
const STORAGE_THREADS_KEY = 'kemiholo_threads_cache_v2'

export function sanitizeVelaText(raw) {
  if (raw === null || raw === undefined) return ''
  const str = String(raw)
  let out = ''
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i)
    if (code === 0x2026) {
      out += '...'
    } else if (code === 0x00b7) {
      out += ' | '
    } else if (code === 0x00d7) {
      out += 'x'
    } else if (code === 0x2014 || code === 0x2013) {
      out += '-'
    } else if (
      code === 0x09 ||
      code === 0x0a ||
      code === 0x0d ||
      (code >= 0x20 && code <= 0x7e) ||
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      out += str.charAt(i)
    }
  }
  return out.replace(/\s+/g, ' ').trim()
}

const PET_STATE_MAP = {
  idle: { badge: '[待机中]', sub: '全端就绪 | 轻触即刻派单', tone: 'cyan' },
  thinking: { badge: '[思考中]', sub: '正在深度推理与规划方案...', tone: 'violet' },
  coding: { badge: '[输出执行]', sub: '正在高速生成代码与调用工具', tone: 'teal' },
  executing: { badge: '[输出执行]', sub: '正在高速生成代码与调用工具', tone: 'teal' },
  output: { badge: '[输出执行]', sub: '正在高速生成代码与调用工具', tone: 'teal' },
  running: { badge: '[输出执行]', sub: '任务正在持续执行中...', tone: 'teal' },
  working: { badge: '[输出执行]', sub: '任务正在持续执行中...', tone: 'teal' },
  subagents: { badge: '[多代理]', sub: 'Swarm 子智能体并发协作中', tone: 'magenta' },
  multi_agent: { badge: '[多代理]', sub: 'Swarm 子智能体并发协作中', tone: 'magenta' },
  waiting_input: { badge: '[等待确认]', sub: '需要你的批准或进一步指示', tone: 'amber' },
  waiting: { badge: '[等待确认]', sub: '需要你的批准或进一步指示', tone: 'amber' },
  error: { badge: '[报错异常]', sub: '执行遇到异常 | 点击会话排查', tone: 'rose' },
  celebrate: { badge: '[任务完成]', sub: '本轮任务目标已顺利达成!', tone: 'emerald' },
  done: { badge: '[任务完成]', sub: '本轮任务目标已顺利达成!', tone: 'emerald' }
}

export function resolvePetVisual(petState, subagents) {
  const count = Number(subagents) || 0
  const raw = String(petState || 'idle').toLowerCase()
  if ((raw === 'subagents' || raw === 'multi_agent') || (count > 0 && (raw === 'thinking' || raw === 'coding' || raw === 'executing' || raw === 'running' || raw === 'working'))) {
    const n = count > 0 ? count : 1
    return {
      badge: `[多代理 x${n}]`,
      sub: `${n} 个子智能体正在并发执行`,
      tone: 'magenta'
    }
  }
  return PET_STATE_MAP[raw] || PET_STATE_MAP.idle
}

export function resolveDeviceTone(devName) {
  const raw = String(devName || '').trim()
  const lower = raw.toLowerCase()
  if (lower.indexOf('196') >= 0 || lower.indexOf('ai196') >= 0) {
    return 'cyan'
  }
  if (raw.indexOf('性能') >= 0 || lower.indexOf('pro') >= 0 || lower.indexOf('workstation') >= 0) {
    return 'emerald'
  }
  if (raw.indexOf('迷你') >= 0 || lower.indexOf('mini') >= 0 || lower.indexOf('nuc') >= 0) {
    return 'violet'
  }
  return 'cyan'
}

export function formatDeviceLabel(devName) {
  const raw = sanitizeVelaText(devName)
  if (!raw) return '主机'
  if (raw.toLowerCase() === 'ai196') return 'AI196'
  return raw
}

export function resolveSessionStateLabel(st, sub) {
  const n = Number(sub) || 0
  const s = String(st || 'idle').toLowerCase()
  if (s === 'subagents' || s === 'multi_agent') {
    return n > 0 ? `多代理 x${n}` : '多代理协作'
  }
  if (n > 0 && (s === 'running' || s === 'thinking' || s === 'coding' || s === 'executing' || s === 'working')) {
    return `多代理 x${n}`
  }
  if (s === 'thinking') return '思考中'
  if (s === 'coding' || s === 'executing' || s === 'output' || s === 'running' || s === 'working') return '执行中'
  if (s === 'waiting_input' || s === 'waiting') return '待确认'
  if (s === 'error') return '报错'
  if (s === 'celebrate' || s === 'done') return '已完成'
  return '待机'
}

function clampPct(v) {
  const num = Number(v)
  if (isNaN(num)) return 100
  if (num < 0) return 0
  if (num > 100) return 100
  return Math.round(num)
}

function normalizeQuotas(list) {
  let gemini = { name: 'Gemini', w: 100, h5: 100, wr: '', h5r: '' }
  let claude = { name: 'Claude', w: 100, h5: 100, wr: '', h5r: '' }
  if (Array.isArray(list)) {
    for (let i = 0; i < list.length; i++) {
      const item = list[i] || {}
      const nm = String(item.name || '').toLowerCase()
      if (nm.indexOf('gemini') >= 0) {
        gemini = {
          name: 'Gemini',
          w: clampPct(item.w),
          h5: clampPct(item.h5),
          wr: sanitizeVelaText(item.wr || ''),
          h5r: sanitizeVelaText(item.h5r || '')
        }
      } else if (nm.indexOf('claude') >= 0 || nm.indexOf('gpt') >= 0) {
        claude = {
          name: 'Claude',
          w: clampPct(item.w),
          h5: clampPct(item.h5),
          wr: sanitizeVelaText(item.wr || ''),
          h5r: sanitizeVelaText(item.h5r || '')
        }
      }
    }
  }
  return [gemini, claude]
}

function createBridgeInstance() {
  const state = {
    bleConnected: false,
    lastBleOkAt: 0,
    bat: -1,
    chg: false,
    online: false,
    hubConnected: false,
    onlineDevicesCount: 0,
    petState: 'idle',
    subagents: 0,
    quotas: [
      { name: 'Gemini', w: 100, h5: 100 },
      { name: 'Claude', w: 100, h5: 100 }
    ],
    devices: [],
    active: [],
    archived: [],
    activeCount: 0,
    archivedCount: 0,
    threads: {},
    voice: {
      listening: false,
      partial: '',
      final: '',
      error: '',
      updatedAt: 0
    },
    lastSyncTs: 0,
    cacheHydrated: false
  }

  let conn = null
  let initialized = false
  let listenerSeq = 1
  const listeners = {}
  const lastHapticByType = {}
  let celebrateReturnTimer = null
  let lastWaitingInputAt = 0
  let pendingSendFailTimer = null

  function clearPendingSendFail() {
    if (pendingSendFailTimer) {
      clearTimeout(pendingSendFailTimer)
      pendingSendFailTimer = null
    }
  }

  function markBleAlive() {
    clearPendingSendFail()
    state.bleConnected = true
    state.lastBleOkAt = Date.now()
  }

  function clearCelebrateAutoReturn() {
    if (celebrateReturnTimer) {
      clearTimeout(celebrateReturnTimer)
      celebrateReturnTimer = null
    }
  }

  function scheduleCelebrateAutoReturn() {
    clearCelebrateAutoReturn()
    celebrateReturnTimer = setTimeout(() => {
      celebrateReturnTimer = null
      if (state.petState === 'celebrate' || state.petState === 'done') {
        state.petState = state.subagents > 0 ? 'subagents' : 'idle'
        persistSnapshotCache()
        notify('STATE')
      }
    }, 5500)
  }

  function notify(eventType, payload) {
    const keys = Object.keys(listeners)
    for (let i = 0; i < keys.length; i++) {
      const fn = listeners[keys[i]]
      if (typeof fn === 'function') {
        try {
          fn(state, eventType || 'STATE', payload)
        } catch (err) {
          // ignore listener error
        }
      }
    }
  }

  function hapticTap(mode) {
    try {
      vibrator.vibrate({ mode: mode === 'long' ? 'long' : 'short' })
    } catch (e) {
      // ignore on unsupported preview env
    }
  }

  function hapticAlertPattern(eventName) {
    hapticTap('long')
    if (eventName === 'error') {
      setTimeout(() => {
        hapticTap('long')
      }, 360)
    }
  }

  function toast(message, duration) {
    const clean = sanitizeVelaText(message)
    if (!clean) return
    try {
      prompt.showToast({
        message: clean,
        duration: duration ? 1 : 0
      })
    } catch (e) {
      // ignore
    }
  }

  function setKeepScreenOn(keepOn) {
    try {
      brightness.setKeepScreenOn({
        keepScreenOn: !!keepOn
      })
    } catch (e) {
      // ignore
    }
  }

  function persistSnapshotCache() {
    try {
      const slim = {
        online: state.online,
        hubConnected: state.hubConnected,
        onlineDevicesCount: state.onlineDevicesCount,
        petState: state.petState,
        subagents: state.subagents,
        quotas: state.quotas,
        devices: state.devices.slice(0, 8),
        active: state.active.slice(0, 20),
        archived: state.archived.slice(0, 20),
        activeCount: state.activeCount,
        archivedCount: state.archivedCount,
        bat: state.bat,
        lastSyncTs: state.lastSyncTs
      }
      storage.set({
        key: STORAGE_SNAPSHOT_KEY,
        value: JSON.stringify(slim)
      })
    } catch (e) {
      // ignore storage write errors
    }
  }

  function persistThreadsCache() {
    try {
      const keys = Object.keys(state.threads).slice(-6)
      const slim = {}
      for (let i = 0; i < keys.length; i++) {
        slim[keys[i]] = state.threads[keys[i]]
      }
      storage.set({
        key: STORAGE_THREADS_KEY,
        value: JSON.stringify(slim)
      })
    } catch (e) {
      // ignore
    }
  }

  function hydrateFromCache() {
    try {
      storage.get({
        key: STORAGE_SNAPSHOT_KEY,
        success(raw) {
          if (!raw || state.lastSyncTs > 0) {
            state.cacheHydrated = true
            return
          }
          try {
            const cached = JSON.parse(raw)
            if (cached && typeof cached === 'object') {
              state.online = !!cached.online
              state.hubConnected = !!cached.hubConnected
              state.onlineDevicesCount = Number(cached.onlineDevicesCount) || 0
              state.petState = cached.petState || 'idle'
              state.subagents = Number(cached.subagents) || 0
              state.quotas = normalizeQuotas(cached.quotas)
              state.devices = Array.isArray(cached.devices) ? cached.devices : []
              state.active = Array.isArray(cached.active) ? cached.active : []
              state.archived = Array.isArray(cached.archived) ? cached.archived : []
              state.activeCount = typeof cached.activeCount === 'number' ? cached.activeCount : state.active.length
              state.archivedCount = typeof cached.archivedCount === 'number' ? cached.archivedCount : state.archived.length
              if (typeof cached.bat === 'number' && cached.bat >= 1 && cached.bat <= 100) {
                state.bat = Math.round(cached.bat)
              }
              state.cacheHydrated = true
              notify('CACHE_HYDRATED')
            }
          } catch (err) {
            state.cacheHydrated = true
          }
        },
        fail() {
          state.cacheHydrated = true
        }
      })

      storage.get({
        key: STORAGE_THREADS_KEY,
        success(raw) {
          if (!raw) return
          try {
            const cachedThreads = JSON.parse(raw)
            if (cachedThreads && typeof cachedThreads === 'object') {
              const keys = Object.keys(cachedThreads)
              for (let i = 0; i < keys.length; i++) {
                if (!state.threads[keys[i]]) {
                  state.threads[keys[i]] = cachedThreads[keys[i]]
                }
              }
              notify('THREADS_HYDRATED')
            }
          } catch (err) {
            // ignore
          }
        }
      })
    } catch (e) {
      state.cacheHydrated = true
    }
  }

  function applyQuotaPacket(msg) {
    markBleAlive()
    const ok = Number(msg.ok) === 1 || msg.ok === true
    state.hubConnected = ok
    state.online = ok
    if (typeof msg.devs === 'number') {
      state.onlineDevicesCount = msg.devs
    }
    if (msg.sub !== undefined) {
      state.subagents = Math.max(0, Number(msg.sub) || 0)
    }
    if (msg.st) {
      state.petState = String(msg.st)
      if (state.petState === 'celebrate' || state.petState === 'done') {
        scheduleCelebrateAutoReturn()
      } else {
        clearCelebrateAutoReturn()
      }
    }
    state.quotas = [
      {
        name: 'Gemini',
        h5: clampPct(msg.g5 !== undefined ? msg.g5 : state.quotas[0].h5),
        w: clampPct(msg.gw !== undefined ? msg.gw : state.quotas[0].w),
        h5r: msg.g5r !== undefined ? sanitizeVelaText(msg.g5r) : (state.quotas[0].h5r || ''),
        wr: msg.gwr !== undefined ? sanitizeVelaText(msg.gwr) : (state.quotas[0].wr || '')
      },
      {
        name: 'Claude',
        h5: clampPct(msg.c5 !== undefined ? msg.c5 : state.quotas[1].h5),
        w: clampPct(msg.cw !== undefined ? msg.cw : state.quotas[1].w),
        h5r: msg.c5r !== undefined ? sanitizeVelaText(msg.c5r) : (state.quotas[1].h5r || ''),
        wr: msg.cwr !== undefined ? sanitizeVelaText(msg.cwr) : (state.quotas[1].wr || '')
      }
    ]
    if (msg.bat !== undefined && msg.bat !== null) {
      const b = Number(msg.bat)
      if (!isNaN(b) && b >= 1 && b <= 100) {
        state.bat = Math.round(b)
      }
    }
    if (msg.chg !== undefined && msg.chg !== null) {
      state.chg = Number(msg.chg) === 1 || msg.chg === true
    } else {
      state.chg = false
    }
    state.lastSyncTs = Date.now()
    persistSnapshotCache()
    notify('QUOTA', msg)
  }

  function sanitizeSessionList(arr) {
    if (!Array.isArray(arr)) return []
    const out = []
    for (let i = 0; i < arr.length; i++) {
      const it = arr[i] || {}
      out.push({
        id: String(it.id || ''),
        title: sanitizeVelaText(it.title || '未命名会话') || '未命名会话',
        dev: sanitizeVelaText(it.dev || '主机') || '主机',
        devId: String(it.devId || ''),
        st: String(it.st || 'idle'),
        sub: Number(it.sub) || 0
      })
    }
    return out
  }

  function applySnapshot(msg) {
    const now = Date.now()
    markBleAlive()
    if (msg.bat !== undefined && msg.bat !== null) {
      const b = Number(msg.bat)
      if (!isNaN(b) && b >= 1 && b <= 100) {
        state.bat = Math.round(b)
      }
    }
    if (msg.chg !== undefined && msg.chg !== null) {
      state.chg = Number(msg.chg) === 1 || msg.chg === true
    } else {
      state.chg = false
    }
    state.online = msg.online !== undefined ? !!msg.online : true
    state.hubConnected = msg.hubConnected !== undefined ? !!msg.hubConnected : !!msg.online
    state.quotas = normalizeQuotas(msg.quotas)
    state.devices = Array.isArray(msg.devices) ? msg.devices : []
    state.active = sanitizeSessionList(msg.active)
    state.archived = sanitizeSessionList(msg.archived)
    const summedActiveSubs = state.active.reduce((acc, item) => {
      const st = String((item && item.st) || 'idle').toLowerCase()
      if (st === 'idle' || st === 'celebrate' || st === 'done') return acc
      const n = Number(item && item.sub) || 0
      return acc + (n > 0 ? n : 0)
    }, 0)
    const explicitSubs = Number(msg.subagents)
    state.subagents =
      !isNaN(explicitSubs) && explicitSubs > 0
        ? Math.max(explicitSubs, summedActiveSubs)
        : summedActiveSubs

    const incomingState = String(msg.petState || 'idle').toLowerCase()
    if (incomingState === 'waiting_input' || incomingState === 'waiting') {
      if (state.petState !== 'waiting_input') {
        lastWaitingInputAt = now
      }
      state.petState = 'waiting_input'
    } else if (
      lastWaitingInputAt > 0 &&
      now - lastWaitingInputAt < 2500 &&
      (incomingState === 'thinking' || incomingState === 'coding' || incomingState === 'executing' || incomingState === 'running' || incomingState === 'working')
    ) {
      state.petState = 'waiting_input'
    } else {
      lastWaitingInputAt = 0
      state.petState =
        state.subagents > 0 && (incomingState === 'thinking' || incomingState === 'coding' || incomingState === 'executing' || incomingState === 'running' || incomingState === 'working' || incomingState === 'idle')
          ? 'subagents'
          : (msg.petState || 'idle')
    }

    if (state.petState === 'celebrate' || state.petState === 'done') {
      scheduleCelebrateAutoReturn()
    } else {
      clearCelebrateAutoReturn()
    }

    state.activeCount = typeof msg.activeCount === 'number' ? Math.max(msg.activeCount, state.active.length) : state.active.length
    state.archivedCount = typeof msg.archivedCount === 'number' ? Math.max(msg.archivedCount, state.archived.length) : state.archived.length

    if (typeof msg.onlineDevicesCount === 'number') {
      state.onlineDevicesCount = msg.onlineDevicesCount
    } else if (state.devices.length > 0) {
      let onlineCnt = 0
      for (let i = 0; i < state.devices.length; i++) {
        const d = state.devices[i]
        if (typeof d === 'string' || (d && d.online !== false)) {
          onlineCnt++
        }
      }
      state.onlineDevicesCount = onlineCnt
    } else {
      const uniq = {}
      for (let i = 0; i < state.active.length; i++) {
        const dv = state.active[i] && state.active[i].dev
        if (dv) uniq[dv] = true
      }
      state.onlineDevicesCount = Object.keys(uniq).length
    }

    state.lastSyncTs = Date.now()
    persistSnapshotCache()
    notify('SNAPSHOT', msg)
  }

  function applyThread(msg) {
    markBleAlive()
    const convId = String(msg.convId || '')
    if (!convId) return
    const rawMsgs = Array.isArray(msg.msgs) ? msg.msgs : []
    const cleanMsgs = []
    const startIdx = rawMsgs.length > 4 ? rawMsgs.length - 4 : 0
    for (let i = startIdx; i < rawMsgs.length; i++) {
      const m = rawMsgs[i] || {}
      const r = String(m.role || '').toLowerCase()
      const isUser = r === 'user' || r === 'human' || r === '你'
      cleanMsgs.push({
        idx: i,
        isUser,
        speaker: isUser ? '你:' : 'AI:',
        text: sanitizeVelaText(m.text) || '（空消息）'
      })
    }
    const threadObj = {
      convId,
      title: sanitizeVelaText(msg.title),
      dev: sanitizeVelaText(msg.dev),
      runState: msg.runState || 'idle',
      msgs: cleanMsgs,
      ts: Date.now()
    }
    state.threads[convId] = threadObj
    persistThreadsCache()
    notify('THREAD', threadObj)
  }

  function applyVoiceState(msg) {
    markBleAlive()
    const prevFinal = state.voice.final
    state.voice = {
      listening: !!msg.listening,
      partial: sanitizeVelaText(msg.partial || ''),
      final: sanitizeVelaText(msg.final || ''),
      error: sanitizeVelaText(msg.error || ''),
      updatedAt: Date.now()
    }
    if (state.voice.final && state.voice.final !== prevFinal) {
      hapticTap('short')
    }
    notify('VOICE_STATE', state.voice)
  }

  function applyCompactVoiceStatus(msg) {
    markBleAlive()
    const st = String(msg.st || '')
    if (st === 'listening') {
      state.voice = {
        listening: true,
        partial: state.voice.partial,
        final: state.voice.final,
        error: '',
        updatedAt: Date.now()
      }
    } else if (st === 'unlock') {
      state.voice = {
        listening: false,
        partial: '',
        final: '',
        error: '请解锁手机屏幕说话',
        updatedAt: Date.now()
      }
    } else if (st === 'sent') {
      hapticTap('short')
      state.voice = {
        listening: false,
        partial: '',
        final: state.voice.final || '已发至手机端查看',
        error: '',
        updatedAt: Date.now()
      }
    }
    notify('VOICE_STATE', state.voice)
  }

  function applyHapticAlert(msg) {
    markBleAlive()
    const ev = String(msg.event || 'celebrate').toLowerCase()
    const now = Date.now()
    if (ev === 'waiting_input') {
      lastWaitingInputAt = now
    }
    if (ev === 'celebrate' || ev === 'error' || ev === 'waiting_input') {
      state.petState = ev
      if (ev === 'celebrate') {
        scheduleCelebrateAutoReturn()
      } else {
        clearCelebrateAutoReturn()
      }
    }
    const lastTs = lastHapticByType[ev] || 0
    if (lastTs > 0 && now - lastTs < 5000) {
      notify('HAPTIC_ALERT_DEDUPED', msg)
      return
    }
    lastHapticByType[ev] = now
    hapticAlertPattern(ev)
    const prefix = ev === 'error' ? '[异常] ' : ev === 'waiting_input' ? '[待确认] ' : '[完成] '
    const label = sanitizeVelaText(msg.title) || (ev === 'error' ? '任务执行报错' : ev === 'waiting_input' ? '等待你的确认' : '任务已完成!')
    toast(`${prefix}${label}`, 1)
    notify('HAPTIC_ALERT', msg)
  }

  function decodeUtf8Bytes(bytes) {
    if (!bytes || typeof bytes.length !== 'number') return ''
    const len = bytes.length
    if (len === 0 || len > 32768) return ''
    try {
      let escaped = ''
      for (let i = 0; i < len; i++) {
        const b = bytes[i] & 0xff
        escaped += '%' + (b < 16 ? '0' : '') + b.toString(16)
      }
      return decodeURIComponent(escaped)
    } catch (e) {
      let out = ''
      let i = 0
      while (i < len) {
        const c = bytes[i++] & 0xff
        if (c < 0x80) {
          out += String.fromCharCode(c)
        } else if ((c & 0xe0) === 0xc0 && i < len) {
          const c2 = bytes[i++] & 0x3f
          out += String.fromCharCode(((c & 0x1f) << 6) | c2)
        } else if ((c & 0xf0) === 0xe0 && i + 1 < len) {
          const c2 = bytes[i++] & 0x3f
          const c3 = bytes[i++] & 0x3f
          out += String.fromCharCode(((c & 0x0f) << 12) | (c2 << 6) | c3)
        } else if ((c & 0xf8) === 0xf0 && i + 2 < len) {
          i += 3
        }
      }
      return out
    }
  }

  function decodeWatchPayload(rawData) {
    if (rawData === null || rawData === undefined) return null
    let input = rawData
    if (typeof ArrayBuffer !== 'undefined') {
      if (input instanceof ArrayBuffer) {
        input = decodeUtf8Bytes(new Uint8Array(input))
      } else if (typeof ArrayBuffer.isView === 'function' && ArrayBuffer.isView(input)) {
        input = decodeUtf8Bytes(new Uint8Array(input.buffer, input.byteOffset, input.byteLength))
      } else if (input && typeof input === 'object' && input.buffer instanceof ArrayBuffer) {
        const off = Number(input.byteOffset) || 0
        const len = Number(input.byteLength) || input.buffer.byteLength
        input = decodeUtf8Bytes(new Uint8Array(input.buffer, off, len))
      }
    }
    if (Array.isArray(input)) {
      input = decodeUtf8Bytes(input)
    }
    if (typeof input === 'string') {
      const trimmed = input.trim()
      if (!trimmed) return null
      try {
        const parsed = JSON.parse(trimmed)
        return typeof parsed === 'string' ? JSON.parse(parsed.trim()) : parsed
      } catch (e) {
        return null
      }
    }
    if (typeof input === 'object') {
      if (input.type !== undefined || input.cmd !== undefined) return input
      if (input.data !== undefined && input.data !== input) return decodeWatchPayload(input.data)
    }
    return null
  }

  function handleIncoming(rawData) {
    const msg = decodeWatchPayload(rawData)
    if (!msg || typeof msg !== 'object') return

    const msgType = String(msg.type || '').toUpperCase()
    if (msgType === 'SNAPSHOT') {
      applySnapshot(msg)
    } else if (msgType === 'QUOTA') {
      applyQuotaPacket(msg)
    } else if (msgType === 'THREAD') {
      applyThread(msg)
    } else if (msgType === 'VOICE_STATE') {
      applyVoiceState(msg)
    } else if (msgType === 'V') {
      applyCompactVoiceStatus(msg)
    } else if (msgType === 'HAPTIC_ALERT') {
      applyHapticAlert(msg)
    } else if (msgType === 'PONG') {
      markBleAlive()
      notify('PONG', msg)
    }
  }

  function sendRaw(payload, opts) {
    const options = opts || {}
    if (!conn) {
      init()
    }
    if (!conn) {
      if (!options.silent) {
        toast('请确认小米运动健康已连接')
      }
      return false
    }

    const sendAt = Date.now()
    // CRITICAL: Always serialize to JSON string! Passing a raw JS Object to Vela
    // `@system.interconnect` conn.send fires success() while transmitting "[object Object]"!
    const jsonText = typeof payload === 'string' ? payload : JSON.stringify(payload)

    function handleDelayedFail(errData, errCode) {
      clearPendingSendFail()
      pendingSendFailTimer = setTimeout(() => {
        pendingSendFailTimer = null
        if (state.lastBleOkAt >= sendAt) {
          return
        }
        if (state.lastBleOkAt === 0 && state.bleConnected) {
          state.bleConnected = false
          notify('BLE_CLOSE')
        }
        if (!options.silent) {
          toast('请确认小米运动健康与手机KemiHolo已开启')
        }
        if (typeof options.onFail === 'function') {
          options.onFail(errData, errCode)
        }
      }, 1600)
    }

    try {
      conn.send({
        data: jsonText,
        success() {
          clearPendingSendFail()
          if (typeof options.onSuccess === 'function') {
            options.onSuccess()
          }
        },
        fail(errData, errCode) {
          handleDelayedFail(errData, errCode)
        }
      })
      return true
    } catch (e) {
      handleDelayedFail(e, -1)
      return false
    }
  }

  function wakeInterconnect() {
    if (!conn) init()
    if (!conn) return
    try {
      if (typeof conn.getReadyState === 'function') {
        conn.getReadyState({
          success(res) {
            if (res && (Number(res.status) === 1 || Number(res) === 1)) {
              markBleAlive()
              requestSnapshot(true)
            }
          },
          fail() {}
        })
      }
      if (typeof conn.diagnosis === 'function') {
        conn.diagnosis({
          timeout: 3500,
          success() {
            requestSnapshot(true)
          },
          fail() {}
        })
      }
    } catch (e) {
      // ignore
    }
  }

  function ping() {
    wakeInterconnect()
    return sendRaw({ cmd: 'PING', ts: Date.now() }, { silent: true })
  }

  function requestSnapshot(includeArchived) {
    return sendRaw(
      {
        cmd: 'GET_SNAPSHOT',
        includeArchived: includeArchived !== false
      },
      { silent: true }
    )
  }

  function requestThread(convId, device) {
    if (!convId) return false
    return sendRaw(
      {
        cmd: 'GET_THREAD',
        convId: String(convId),
        device: String(device || '')
      },
      { silent: true }
    )
  }

  function createNewSession(params) {
    const p = params || {}
    const text = String(p.text || '').trim()
    if (!text) return false
    return sendRaw({
      cmd: 'NEW_SESSION',
      family: String(p.family || 'helium'),
      effort: String(p.effort || 'medium'),
      useRoleCard: p.useRoleCard !== false,
      text
    })
  }

  function replySession(params) {
    const p = params || {}
    const convId = String(p.convId || '')
    const text = String(p.text || '').trim()
    if (!convId || !text) return false

    const existing = state.threads[convId] || {
      convId,
      title: sanitizeVelaText(p.title || ''),
      dev: sanitizeVelaText(p.device || ''),
      runState: 'running',
      msgs: []
    }
    const nextMsgs = existing.msgs.slice(-3)
    nextMsgs.push({
      idx: Date.now(),
      isUser: true,
      speaker: '你:',
      text: sanitizeVelaText(text)
    })
    state.threads[convId] = {
      convId: existing.convId,
      title: existing.title,
      dev: existing.dev,
      runState: 'thinking',
      msgs: nextMsgs,
      ts: Date.now()
    }
    notify('THREAD', state.threads[convId])

    return sendRaw({
      cmd: 'REPLY_SESSION',
      convId,
      device: String(p.device || ''),
      text
    })
  }

  function manageSession(params) {
    const p = params || {}
    const action = String(p.action || '')
    const convId = String(p.convId || '')
    const device = String(p.device || '')
    if (!convId || !action) return false

    if (action === 'archive') {
      let moved = null
      state.active = state.active.filter(item => {
        if (item.id === convId) {
          moved = item
          return false
        }
        return true
      })
      if (moved) {
        state.archived.unshift({ id: moved.id, title: moved.title, dev: moved.dev })
        state.activeCount = Math.max(state.active.length, state.activeCount - 1)
        state.archivedCount = Math.max(state.archived.length, state.archivedCount + 1)
      }
      persistSnapshotCache()
      notify('SNAPSHOT', state)
    } else if (action === 'unarchive') {
      let moved = null
      state.archived = state.archived.filter(item => {
        if (item.id === convId) {
          moved = item
          return false
        }
        return true
      })
      if (moved) {
        state.active.unshift({ id: moved.id, title: moved.title, dev: moved.dev, st: 'idle', sub: 0 })
        state.archivedCount = Math.max(state.archived.length, state.archivedCount - 1)
        state.activeCount = Math.max(state.active.length, state.activeCount + 1)
      }
      persistSnapshotCache()
      notify('SNAPSHOT', state)
    } else if (action === 'delete') {
      const hadAct = state.active.some(item => item.id === convId)
      const hadArch = state.archived.some(item => item.id === convId)
      state.active = state.active.filter(item => item.id !== convId)
      state.archived = state.archived.filter(item => item.id !== convId)
      if (hadAct) state.activeCount = Math.max(state.active.length, state.activeCount - 1)
      if (hadArch) state.archivedCount = Math.max(state.archived.length, state.archivedCount - 1)
      delete state.threads[convId]
      persistSnapshotCache()
      notify('SNAPSHOT', state)
    }

    return sendRaw({
      cmd: 'MANAGE_SESSION',
      action,
      convId,
      device
    })
  }

  function startVoicePtt(params) {
    const p = params || {}
    state.voice = {
      listening: true,
      partial: '',
      final: '',
      error: '',
      updatedAt: Date.now()
    }
    notify('VOICE_STATE', state.voice)

    return sendRaw(
      {
        cmd: 'VOICE_PTT_START',
        mode: p.mode === 'reply' ? 'reply' : 'new',
        convId: String(p.convId || ''),
        device: String(p.device || ''),
        family: String(p.family || 'helium'),
        useRoleCard: p.useRoleCard !== false
      },
      {
        onFail() {
          state.voice = {
            listening: false,
            partial: '',
            final: '',
            error: '未连接手机网关，请开启手机端 KemiHolo',
            updatedAt: Date.now()
          }
          notify('VOICE_STATE', state.voice)
        }
      }
    )
  }

  function stopVoicePtt() {
    state.voice.listening = false
    notify('VOICE_STATE', state.voice)
    return sendRaw({ cmd: 'VOICE_PTT_STOP' }, { silent: true })
  }

  function cancelVoicePtt() {
    state.voice = {
      listening: false,
      partial: '',
      final: '',
      error: '',
      updatedAt: Date.now()
    }
    notify('VOICE_STATE', state.voice)
    return sendRaw({ cmd: 'VOICE_PTT_CANCEL' }, { silent: true })
  }

  function init() {
    if (initialized && conn) return
    initialized = true
    hydrateFromCache()

    try {
      conn = interconnect.instance()
      if (conn) {
        conn.onopen = () => {
          markBleAlive()
          notify('BLE_OPEN')
          ping()
          requestSnapshot(true)
        }
        conn.onclose = () => {
          if (state.lastBleOkAt === 0 && state.bleConnected) {
            state.bleConnected = false
            notify('BLE_CLOSE')
          }
        }
        conn.onerror = () => {
          if (state.lastBleOkAt === 0 && state.bleConnected) {
            state.bleConnected = false
            notify('BLE_ERROR')
          }
        }
        conn.onmessage = evt => {
          const payload = evt && evt.data !== undefined ? evt.data : evt
          handleIncoming(payload)
        }
        if (typeof conn.getReadyState === 'function') {
          conn.getReadyState({
            success(res) {
              if (res && (Number(res.status) === 1 || Number(res) === 1)) {
                markBleAlive()
                notify('BLE_OPEN')
                ping()
                requestSnapshot(true)
              }
            }
          })
        }
        ping()
        requestSnapshot(true)
      }
    } catch (e) {
      conn = null
    }
  }

  function subscribe(fn) {
    const id = String(listenerSeq++)
    listeners[id] = fn
    if (typeof fn === 'function') {
      fn(state, 'INIT')
    }
    return function unsubscribe() {
      delete listeners[id]
    }
  }

  return {
    state,
    init,
    subscribe,
    ping,
    requestSnapshot,
    requestThread,
    createNewSession,
    replySession,
    manageSession,
    startVoicePtt,
    stopVoicePtt,
    cancelVoicePtt,
    hapticTap,
    toast,
    setKeepScreenOn
  }
}

export function getBridge(ctx) {
  if (ctx && ctx.$app && ctx.$app.$def && ctx.$app.$def.bridge) {
    return ctx.$app.$def.bridge
  }
  const g = typeof globalThis !== 'undefined' ? globalThis : typeof global !== 'undefined' ? global : {}
  if (!g.__kemiVelaBridge) {
    g.__kemiVelaBridge = createBridgeInstance()
  }
  return g.__kemiVelaBridge
}

export default {
  getBridge,
  sanitizeVelaText,
  resolvePetVisual,
  resolveDeviceTone,
  formatDeviceLabel,
  resolveSessionStateLabel
}
