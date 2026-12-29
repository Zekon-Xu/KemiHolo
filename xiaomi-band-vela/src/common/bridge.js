import interconnect from '@system.interconnect'
import vibrator from '@system.vibrator'
import storage from '@system.storage'
import prompt from '@system.prompt'
import brightness from '@system.brightness'

const STORAGE_QUOTA_KEY = 'kemiholo_quota_lite_v4'

function pad2(n) {
  return n < 10 ? `0${n}` : `${n}`
}

function nowHm() {
  const d = new Date()
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

function nowHms() {
  const d = new Date()
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
}

function clampPct(v, fallback) {
  const num = Number(v)
  if (isNaN(num)) return fallback !== undefined ? fallback : 100
  if (num < 0) return 0
  if (num > 100) return 100
  return Math.round(num)
}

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

/**
 * Decodes UTF-8 Uint8Array to JS string without relying on TextDecoder (missing on Band 9 Pro QuickJS).
 * Proven critical for Xiaomi Band 9 Pro where `MessageApi.sendMessage(nodeId, byte[])` via
 * `com.mi.health` XMS delivers `evt.data` as `ArrayBuffer` instead of a JS string!
 */
export function decodeUtf8Bytes(bytes) {
  if (!bytes || typeof bytes.length !== 'number') return ''
  const len = bytes.length
  if (len === 0 || len > 16384) return ''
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

export function decodeInterconnectPayload(rawData) {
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
      if (typeof parsed === 'string') {
        return JSON.parse(parsed.trim())
      }
      return parsed
    } catch (e) {
      return null
    }
  }

  if (typeof input === 'object') {
    if (input.type !== undefined || input.cmd !== undefined) {
      return input
    }
    if (input.data !== undefined && input.data !== input) {
      return decodeInterconnectPayload(input.data)
    }
  }
  return null
}

function createLiteBridge() {
  const state = {
    bleConnected: false,
    bleConnecting: false,
    received: false,
    lastOkAt: 0,
    lastSendOkAt: 0,
    rxSeq: 0,
    ok: true,
    devs: 0,
    st: 'idle',
    sub: 0,
    top: '',
    g5: 100,
    gw: 100,
    c5: 100,
    cw: 100,
    g5r: '',
    gwr: '',
    c5r: '',
    cwr: '',
    gpt: -1,
    bat: -1,
    chg: false,
    syncHm: '',
    syncHms: ''
  }

  let conn = null
  let cacheLoaded = false
  let seq = 1
  let lastDiagAt = 0
  const listeners = {}
  const lastHapticAt = {}
  let celebrateTimer = null
  let pendingFailTimer = null

  function clearPendingFailTimer() {
    if (pendingFailTimer) {
      clearTimeout(pendingFailTimer)
      pendingFailTimer = null
    }
  }

  function markPacketReceived() {
    clearPendingFailTimer()
    state.bleConnected = true
    state.bleConnecting = false
    state.received = true
    state.lastOkAt = Date.now()
    state.rxSeq = (state.rxSeq || 0) + 1
  }

  function notify() {
    const keys = Object.keys(listeners)
    for (let i = 0; i < keys.length; i++) {
      const fn = listeners[keys[i]]
      if (typeof fn === 'function') {
        try {
          fn(state)
        } catch (e) {
          // ignore
        }
      }
    }
  }

  function hapticTap(mode) {
    try {
      vibrator.vibrate({ mode: mode === 'long' ? 'long' : 'short' })
    } catch (e) {
      // ignore
    }
  }

  function toast(msg, longDur) {
    const clean = sanitizeVelaText(msg)
    if (!clean) return
    try {
      prompt.showToast({
        message: clean,
        duration: longDur ? 1 : 0
      })
    } catch (e) {
      // ignore
    }
  }

  function setKeepScreenOn(keepOn) {
    try {
      brightness.setKeepScreenOn({ keepScreenOn: !!keepOn })
    } catch (e) {
      // ignore
    }
  }

  function persistCache() {
    try {
      storage.set({
        key: STORAGE_QUOTA_KEY,
        value: JSON.stringify({
          ok: state.ok ? 1 : 0,
          devs: state.devs,
          st: state.st,
          sub: state.sub,
          top: state.top,
          g5: state.g5,
          gw: state.gw,
          c5: state.c5,
          cw: state.cw,
          g5r: state.g5r,
          gwr: state.gwr,
          c5r: state.c5r,
          cwr: state.cwr,
          gpt: state.gpt,
          bat: state.bat,
          syncHm: state.syncHm,
          syncHms: state.syncHms
        })
      })
    } catch (e) {
      // ignore
    }
  }

  function hydrateCache() {
    if (cacheLoaded) return
    cacheLoaded = true
    try {
      storage.get({
        key: STORAGE_QUOTA_KEY,
        success(raw) {
          if (!raw || state.received) return
          try {
            const c = JSON.parse(raw)
            if (c && typeof c === 'object') {
              state.ok = c.ok === undefined ? true : (Number(c.ok) === 1 || c.ok === true)
              state.devs = Number(c.devs) || 0
              state.st = String(c.st || 'idle')
              state.sub = Number(c.sub) || 0
              state.top = sanitizeVelaText(c.top || '')
              state.g5 = clampPct(c.g5, 100)
              state.gw = clampPct(c.gw, 100)
              state.c5 = clampPct(c.c5, 100)
              state.cw = clampPct(c.cw, 100)
              state.g5r = sanitizeVelaText(c.g5r || '')
              state.gwr = sanitizeVelaText(c.gwr || '')
              state.c5r = sanitizeVelaText(c.c5r || '')
              state.cwr = sanitizeVelaText(c.cwr || '')
              state.gpt = typeof c.gpt === 'number' ? c.gpt : -1
              if (typeof c.bat === 'number' && c.bat >= 1 && c.bat <= 100) {
                state.bat = Math.round(c.bat)
              }
              state.syncHm = String(c.syncHm || '')
              state.syncHms = String(c.syncHms || c.syncHm || '')
              notify()
            }
          } catch (err) {
            // ignore
          }
        }
      })
    } catch (e) {
      // ignore
    }
  }

  function scheduleCelebrateReset() {
    if (celebrateTimer) clearTimeout(celebrateTimer)
    celebrateTimer = setTimeout(() => {
      celebrateTimer = null
      if (state.st === 'celebrate' || state.st === 'done') {
        state.st = state.sub > 0 ? 'subagents' : 'idle'
        if (state.st === 'idle') state.top = ''
        persistCache()
        notify()
      }
    }, 5500)
  }

  function clearCelebrateReset() {
    if (celebrateTimer) {
      clearTimeout(celebrateTimer)
      celebrateTimer = null
    }
  }

  function applyQuota(msg) {
    markPacketReceived()
    state.ok = msg.ok === undefined ? true : (Number(msg.ok) === 1 || msg.ok === true)
    state.devs = Math.max(0, Number(msg.devs) || 0)
    state.sub = Math.max(0, Number(msg.sub) || 0)
    const rawSt = String(msg.st || 'idle').toLowerCase()
    state.st = state.sub > 0 && rawSt !== 'waiting_input' && rawSt !== 'error' ? 'subagents' : rawSt
    state.top = msg.top ? sanitizeVelaText(msg.top) : ''
    state.g5 = clampPct(msg.g5, state.g5)
    state.gw = clampPct(msg.gw, state.gw)
    state.c5 = clampPct(msg.c5, state.c5)
    state.cw = clampPct(msg.cw, state.cw)
    if (msg.g5r !== undefined && msg.g5r !== null) {
      state.g5r = sanitizeVelaText(msg.g5r)
    }
    if (msg.gwr !== undefined && msg.gwr !== null) {
      state.gwr = sanitizeVelaText(msg.gwr)
    }
    if (msg.c5r !== undefined && msg.c5r !== null) {
      state.c5r = sanitizeVelaText(msg.c5r)
    }
    if (msg.cwr !== undefined && msg.cwr !== null) {
      state.cwr = sanitizeVelaText(msg.cwr)
    }
    if (msg.gpt !== undefined && msg.gpt !== null && Number(msg.gpt) >= 0) {
      state.gpt = clampPct(msg.gpt, -1)
    } else {
      state.gpt = -1
    }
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
    state.syncHm = nowHm()
    state.syncHms = nowHms()
    if (state.st === 'celebrate' || state.st === 'done') {
      scheduleCelebrateReset()
    } else {
      clearCelebrateReset()
    }
    persistCache()
    notify()
  }

  function applyLegacySnapshot(msg) {
    let g5 = state.g5
    let gw = state.gw
    let c5 = state.c5
    let cw = state.cw
    let g5r = state.g5r
    let gwr = state.gwr
    let c5r = state.c5r
    let cwr = state.cwr
    let gpt = -1
    if (Array.isArray(msg.quotas)) {
      for (let i = 0; i < msg.quotas.length; i++) {
        const q = msg.quotas[i] || {}
        const nm = String(q.name || '').toLowerCase()
        if (nm.indexOf('gemini') >= 0) {
          g5 = clampPct(q.h5, g5)
          gw = clampPct(q.w, gw)
          if (q.h5r) g5r = sanitizeVelaText(q.h5r)
          if (q.wr) gwr = sanitizeVelaText(q.wr)
        } else if (nm.indexOf('claude') >= 0) {
          c5 = clampPct(q.h5, c5)
          cw = clampPct(q.w, cw)
          if (q.h5r) c5r = sanitizeVelaText(q.h5r)
          if (q.wr) cwr = sanitizeVelaText(q.wr)
        } else if (nm.indexOf('gpt') >= 0) {
          gpt = clampPct(q.h5 !== undefined ? q.h5 : q.w, -1)
        }
      }
    }
    let top = ''
    if (Array.isArray(msg.active) && msg.active.length > 0) {
      const first = msg.active[0] || {}
      if (first.title) {
        const dv = sanitizeVelaText(first.dev || '主机')
        top = `[${dv}] ${sanitizeVelaText(first.title)}`.slice(0, 18)
      }
    }
    applyQuota({
      ok: msg.hubConnected !== false ? 1 : 0,
      devs: typeof msg.onlineDevicesCount === 'number' ? msg.onlineDevicesCount : (Array.isArray(msg.devices) ? msg.devices.length : 0),
      st: msg.petState || 'idle',
      sub: Number(msg.subagents) || 0,
      top,
      g5,
      gw,
      c5,
      cw,
      g5r,
      gwr,
      c5r,
      cwr,
      gpt,
      bat: msg.bat,
      chg: msg.chg
    })
  }

  function applyHapticAlert(msg) {
    markPacketReceived()
    state.syncHm = nowHm()
    state.syncHms = nowHms()
    const ev = String(msg.event || 'celebrate').toLowerCase()
    const now = Date.now()
    if (ev === 'celebrate' || ev === 'error' || ev === 'waiting_input') {
      state.st = ev
      if (msg.title) {
        state.top = sanitizeVelaText(msg.title).slice(0, 18)
      }
      if (ev === 'celebrate') {
        scheduleCelebrateReset()
      } else {
        clearCelebrateReset()
      }
    }
    const prev = lastHapticAt[ev] || 0
    if (prev > 0 && now - prev < 5000) {
      notify()
      return
    }
    lastHapticAt[ev] = now
    hapticTap('long')
    if (ev === 'error') {
      setTimeout(() => hapticTap('long'), 350)
    }
    const tag = ev === 'error' ? '[异常] ' : ev === 'waiting_input' ? '[待确认] ' : '[完成] '
    const ttl = sanitizeVelaText(msg.title) || (ev === 'error' ? '会话执行异常' : ev === 'waiting_input' ? '等待你的确认' : '任务已完成')
    toast(`${tag}${ttl}`, 1)
    notify()
  }

  function handleIncoming(rawData) {
    const msg = decodeInterconnectPayload(rawData)
    if (!msg || typeof msg !== 'object') return

    const tp = String(msg.type || '').toUpperCase()
    if (tp === 'QUOTA') {
      applyQuota(msg)
    } else if (tp === 'HAPTIC_ALERT') {
      applyHapticAlert(msg)
    } else if (tp === 'SNAPSHOT') {
      applyLegacySnapshot(msg)
    } else if (tp === 'PONG') {
      markPacketReceived()
      state.syncHm = nowHm()
      state.syncHms = nowHms()
      notify()
    }
  }

  function attachCallbacks(target) {
    if (!target) return
    target.onopen = () => {
      state.bleConnecting = true
      notify()
      sendGetQuotaNow(true)
    }
    target.onclose = () => {
      if (state.lastOkAt === 0 && (state.bleConnected || state.bleConnecting)) {
        state.bleConnected = false
        state.bleConnecting = false
        notify()
      }
    }
    target.onerror = () => {
      if (state.lastOkAt === 0 && (state.bleConnected || state.bleConnecting)) {
        state.bleConnected = false
        state.bleConnecting = false
        notify()
      }
    }
    target.onmessage = evt => {
      const payload = evt && evt.data !== undefined ? evt.data : evt
      handleIncoming(payload)
    }
  }

  function ensureConnection(rebindCallbacks) {
    hydrateCache()
    try {
      if (!conn) {
        conn = interconnect.instance()
        attachCallbacks(conn)
      } else if (rebindCallbacks) {
        attachCallbacks(conn)
      }
    } catch (e) {
      conn = null
    }
    return conn
  }

  function sendRaw(payload, opts) {
    const options = opts || {}
    const activeConn = ensureConnection(false)
    if (!activeConn) {
      if (!options.silent) toast('请确认小米运动健康已连接')
      if (typeof options.onFail === 'function') options.onFail('no_conn', -1)
      return false
    }

    const sendAt = Date.now()
    // CRITICAL: Always serialize to JSON string! Passing a raw JS Object to Vela
    // `@system.interconnect` conn.send fires success() while transmitting "[object Object]"!
    const jsonText = typeof payload === 'string' ? payload : JSON.stringify(payload)

    function handleFinalFail(errData, errCode) {
      clearPendingFailTimer()
      pendingFailTimer = setTimeout(() => {
        pendingFailTimer = null
        if (state.lastOkAt >= sendAt) {
          return
        }
        if (state.lastOkAt === 0 && (state.bleConnected || state.bleConnecting)) {
          state.bleConnected = false
          state.bleConnecting = false
          notify()
        }
        if (typeof options.onFail === 'function') {
          options.onFail(errData, errCode)
        }
      }, 1500)
    }

    try {
      activeConn.send({
        data: jsonText,
        success() {
          clearPendingFailTimer()
          state.lastSendOkAt = Date.now()
          if (!state.bleConnected && !state.bleConnecting) {
            state.bleConnecting = true
            notify()
          }
          if (typeof options.onSuccess === 'function') options.onSuccess()
        },
        fail(errData, errCode) {
          handleFinalFail(errData, errCode)
        }
      })
      return true
    } catch (e) {
      handleFinalFail(e, -1)
      return false
    }
  }

  function sendGetQuotaNow(silent, opts) {
    const options = Object.assign({}, opts || {}, { silent: silent !== false })
    return sendRaw({ cmd: 'GET_QUOTA', ts: Date.now() }, options)
  }

  /**
   * Actively wakes up Xiaomi Health (`com.mi.health`) XMS interconnect session on Band 9 Pro
   * (following both `Gu-Mie/wrist-navigation` `getReadyState` and Xiaomi official `conn.diagnosis`)
   * and immediately dispatches `GET_QUOTA`.
   */
  function wakeAndRequestQuota(silent, opts) {
    const activeConn = ensureConnection(true)
    if (!activeConn) {
      if (opts && typeof opts.onFail === 'function') opts.onFail('no_conn', -1)
      return false
    }
    const requestedAt = Date.now()
    try {
      if (typeof activeConn.getReadyState === 'function') {
        activeConn.getReadyState({
          success(res) {
            if (res && (Number(res.status) === 1 || Number(res) === 1)) {
              state.bleConnecting = true
              if (state.lastOkAt < requestedAt) {
                sendGetQuotaNow(true)
              }
            }
          },
          fail() {}
        })
      }
    } catch (e) {
      // ignore
    }

    try {
      if (typeof activeConn.diagnosis === 'function' && requestedAt - lastDiagAt >= 2500) {
        lastDiagAt = requestedAt
        activeConn.diagnosis({
          timeout: 3500,
          success() {
            if (state.lastOkAt < requestedAt) {
              sendGetQuotaNow(true)
            }
          },
          fail() {}
        })
      }
    } catch (e) {
      // ignore
    }

    return sendGetQuotaNow(silent, opts)
  }

  function requestQuota(silent) {
    return wakeAndRequestQuota(silent)
  }

  function init() {
    hydrateCache()
  }

  function connectReady() {
    wakeAndRequestQuota(true)
  }

  function subscribe(fn) {
    const id = String(seq++)
    listeners[id] = fn
    if (typeof fn === 'function') fn(state)
    return function unsubscribe() {
      delete listeners[id]
    }
  }

  return {
    state,
    init,
    connectReady,
    subscribe,
    requestQuota,
    wakeAndRequestQuota,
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
  if (!g.__kemiBandLiteBridge) {
    g.__kemiBandLiteBridge = createLiteBridge()
  }
  return g.__kemiBandLiteBridge
}

export default {
  getBridge,
  sanitizeVelaText,
  decodeUtf8Bytes,
  decodeInterconnectPayload
}
