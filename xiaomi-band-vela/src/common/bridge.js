import interconnect from '@system.interconnect'
import vibrator from '@system.vibrator'
import storage from '@system.storage'
import prompt from '@system.prompt'
import brightness from '@system.brightness'

const STORAGE_SNAPSHOT_KEY = 'kemiholo_snapshot_cache_v1'
const STORAGE_THREADS_KEY = 'kemiholo_threads_cache_v1'

const PET_STATE_MAP = {
  idle: { badge: '✨ 待机中', sub: '全端就绪 · 轻触即刻派单', tone: 'cyan' },
  thinking: { badge: '✦ 思考中', sub: '正在深度推理与规划方案…', tone: 'violet' },
  coding: { badge: '⌨️ 输出执行', sub: '正在高速生成代码与调用工具', tone: 'teal' },
  executing: { badge: '⌨️ 输出执行', sub: '正在高速生成代码与调用工具', tone: 'teal' },
  output: { badge: '⌨️ 输出执行', sub: '正在高速生成代码与调用工具', tone: 'teal' },
  running: { badge: '⌨️ 输出执行', sub: '任务正在持续执行中…', tone: 'teal' },
  subagents: { badge: '🪐 多代理', sub: 'Swarm 子智能体并发协作中', tone: 'magenta' },
  multi_agent: { badge: '🪐 多代理', sub: 'Swarm 子智能体并发协作中', tone: 'magenta' },
  waiting_input: { badge: '❓ 等待确认', sub: '需要你的批准或进一步指示', tone: 'amber' },
  waiting: { badge: '❓ 等待确认', sub: '需要你的批准或进一步指示', tone: 'amber' },
  error: { badge: '❗ 报错自闭!', sub: '执行遇到异常 · 点击会话排查', tone: 'rose' },
  celebrate: { badge: '🎉 任务完成!', sub: '本轮任务目标已顺利达成!', tone: 'emerald' },
  done: { badge: '🎉 任务完成!', sub: '本轮任务目标已顺利达成!', tone: 'emerald' }
}

export function resolvePetVisual(petState, subagents) {
  const count = Number(subagents) || 0
  const raw = String(petState || 'idle').toLowerCase()
  if ((raw === 'subagents' || raw === 'multi_agent') || (count > 0 && (raw === 'thinking' || raw === 'coding' || raw === 'executing' || raw === 'running'))) {
    const n = count > 0 ? count : 1
    return {
      badge: `🪐 多代理 ×${n}`,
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
  const raw = String(devName || '').trim()
  if (!raw) return '主机'
  if (raw.toLowerCase() === 'ai196') return 'AI196'
  return raw
}

export function resolveSessionStateLabel(st, sub) {
  const n = Number(sub) || 0
  const s = String(st || 'idle').toLowerCase()
  if (s === 'subagents' || s === 'multi_agent') {
    return n > 0 ? `🪐 ×${n}` : '🪐 协作'
  }
  if (n > 0 && (s === 'running' || s === 'thinking' || s === 'coding' || s === 'executing')) {
    return `🪐 ×${n}`
  }
  if (s === 'thinking') return '✦ 思考中'
  if (s === 'coding' || s === 'executing' || s === 'output' || s === 'running') return '⌨️ 执行中'
  if (s === 'waiting_input' || s === 'waiting') return '❓ 待确认'
  if (s === 'error') return '❗ 报错'
  if (s === 'celebrate' || s === 'done') return '🎉 完成'
  return '✨ 待机'
}

function clampPct(v) {
  const num = Number(v)
  if (isNaN(num)) return 100
  if (num < 0) return 0
  if (num > 100) return 100
  return Math.round(num)
}

function normalizeQuotas(list) {
  let gemini = { name: 'Gemini', w: 100, h5: 100 }
  let claude = { name: 'Claude', w: 100, h5: 100 }
  if (Array.isArray(list)) {
    for (let i = 0; i < list.length; i++) {
      const item = list[i] || {}
      const nm = String(item.name || '').toLowerCase()
      if (nm.indexOf('gemini') >= 0) {
        gemini = { name: 'Gemini', w: clampPct(item.w), h5: clampPct(item.h5) }
      } else if (nm.indexOf('claude') >= 0 || nm.indexOf('gpt') >= 0) {
        claude = { name: 'Claude', w: clampPct(item.w), h5: clampPct(item.h5) }
      }
    }
  }
  return [gemini, claude]
}

function createBridgeInstance() {
  const state = {
    bleConnected: false,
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
    if (!message) return
    try {
      prompt.showToast({
        message: String(message),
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

  function applySnapshot(msg) {
    const now = Date.now()
    state.bleConnected = true
    state.online = msg.online !== undefined ? !!msg.online : true
    state.hubConnected = msg.hubConnected !== undefined ? !!msg.hubConnected : !!msg.online
    state.quotas = normalizeQuotas(msg.quotas)
    state.devices = Array.isArray(msg.devices) ? msg.devices : []
    state.active = Array.isArray(msg.active) ? msg.active : []
    state.archived = Array.isArray(msg.archived) ? msg.archived : []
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
      (incomingState === 'thinking' || incomingState === 'coding' || incomingState === 'executing' || incomingState === 'running')
    ) {
      state.petState = 'waiting_input'
    } else {
      lastWaitingInputAt = 0
      state.petState =
        state.subagents > 0 && (incomingState === 'thinking' || incomingState === 'coding' || incomingState === 'executing' || incomingState === 'running' || incomingState === 'idle')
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
    state.bleConnected = true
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
        text: String(m.text || '').trim() || '（空消息）'
      })
    }
    const threadObj = {
      convId,
      title: msg.title || '',
      dev: msg.dev || '',
      runState: msg.runState || 'idle',
      msgs: cleanMsgs,
      ts: Date.now()
    }
    state.threads[convId] = threadObj
    persistThreadsCache()
    notify('THREAD', threadObj)
  }

  function applyVoiceState(msg) {
    state.bleConnected = true
    const prevFinal = state.voice.final
    state.voice = {
      listening: !!msg.listening,
      partial: String(msg.partial || ''),
      final: String(msg.final || ''),
      error: String(msg.error || ''),
      updatedAt: Date.now()
    }
    if (state.voice.final && state.voice.final !== prevFinal) {
      hapticTap('short')
    }
    notify('VOICE_STATE', state.voice)
  }

  function applyHapticAlert(msg) {
    state.bleConnected = true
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
    const prefix = ev === 'error' ? '❗ ' : ev === 'waiting_input' ? '❓ ' : '🎉 '
    const label = msg.title || (ev === 'error' ? '任务执行报错' : ev === 'waiting_input' ? '等待你的确认' : '任务已完成!')
    toast(`${prefix}${label}`, 1)
    notify('HAPTIC_ALERT', msg)
  }

  function handleIncoming(rawData) {
    if (!rawData) return
    let msg = rawData
    if (typeof rawData === 'string') {
      try {
        msg = JSON.parse(rawData)
      } catch (e) {
        return
      }
    }
    if (!msg || typeof msg !== 'object') return

    const msgType = String(msg.type || '').toUpperCase()
    if (msgType === 'SNAPSHOT') {
      applySnapshot(msg)
    } else if (msgType === 'THREAD') {
      applyThread(msg)
    } else if (msgType === 'VOICE_STATE') {
      applyVoiceState(msg)
    } else if (msgType === 'HAPTIC_ALERT') {
      applyHapticAlert(msg)
    } else if (msgType === 'PONG') {
      state.bleConnected = true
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
        toast('等待手机端 KemiHolo 连接…')
      }
      return false
    }
    try {
      const encoded = JSON.stringify(payload)
      conn.send({
        data: encoded,
        success() {
          if (!state.bleConnected) {
            state.bleConnected = true
            notify('BLE_OPEN')
          }
          if (typeof options.onSuccess === 'function') {
            options.onSuccess()
          }
        },
        fail(err) {
          if (!options.silent) {
            toast('蓝牙发送失败，请打开手机端 KemiHolo')
          }
          if (typeof options.onFail === 'function') {
            options.onFail(err)
          }
        }
      })
      return true
    } catch (e) {
      if (!options.silent) {
        toast('蓝牙通道未就绪')
      }
      return false
    }
  }

  function ping() {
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

    // Optimistic local thread preview append
    const existing = state.threads[convId] || {
      convId,
      title: p.title || '',
      dev: p.device || '',
      runState: 'running',
      msgs: []
    }
    const nextMsgs = existing.msgs.slice(-3)
    nextMsgs.push({
      idx: Date.now(),
      isUser: true,
      speaker: '你:',
      text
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

    // Optimistic local list update for snappy <16ms feedback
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
            error: '未连接手机网关，请先开启手机端 KemiHolo',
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
          state.bleConnected = true
          notify('BLE_OPEN')
          ping()
          requestSnapshot(true)
        }
        conn.onclose = () => {
          state.bleConnected = false
          notify('BLE_CLOSE')
        }
        conn.onerror = () => {
          state.bleConnected = false
          notify('BLE_ERROR')
        }
        conn.onmessage = evt => {
          const payload = evt && evt.data !== undefined ? evt.data : evt
          handleIncoming(payload)
        }
        if (typeof conn.getReadyState === 'function') {
          conn.getReadyState({
            success(res) {
              if (res && Number(res.status) === 1) {
                state.bleConnected = true
                notify('BLE_OPEN')
                ping()
                requestSnapshot(true)
              }
            }
          })
        }
        // Proactive initial handshake if tunnel is already warm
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
  resolvePetVisual,
  resolveDeviceTone,
  formatDeviceLabel,
  resolveSessionStateLabel
}
