import interconnect from '@system.interconnect'
import vibrator from '@system.vibrator'
import storage from '@system.storage'
import prompt from '@system.prompt'
import brightness from '@system.brightness'

const STORAGE_QUOTA_KEY = 'kemiholo_quota_lite_v2'

function pad2(n) {
  return n < 10 ? `0${n}` : `${n}`
}

function nowHm() {
  const d = new Date()
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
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

function createLiteBridge() {
  const state = {
    bleConnected: false,
    ok: false,
    devs: 0,
    st: 'idle',
    sub: 0,
    g5: 100,
    gw: 100,
    c5: 100,
    cw: 100,
    gpt: -1,
    syncHm: '',
    voiceListening: false,
    voiceNotice: '',
    voiceTone: ''
  }

  let conn = null
  let initialized = false
  let seq = 1
  const listeners = {}
  const lastHapticAt = {}
  let celebrateTimer = null
  let voiceNoticeTimer = null
  let voiceSafetyTimer = null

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
          g5: state.g5,
          gw: state.gw,
          c5: state.c5,
          cw: state.cw,
          gpt: state.gpt,
          syncHm: state.syncHm
        })
      })
    } catch (e) {
      // ignore
    }
  }

  function hydrateCache() {
    try {
      storage.get({
        key: STORAGE_QUOTA_KEY,
        success(raw) {
          if (!raw || state.syncHm) return
          try {
            const c = JSON.parse(raw)
            if (c && typeof c === 'object') {
              state.ok = Number(c.ok) === 1 || c.ok === true
              state.devs = Number(c.devs) || 0
              state.st = String(c.st || 'idle')
              state.sub = Number(c.sub) || 0
              state.g5 = clampPct(c.g5, 100)
              state.gw = clampPct(c.gw, 100)
              state.c5 = clampPct(c.c5, 100)
              state.cw = clampPct(c.cw, 100)
              state.gpt = typeof c.gpt === 'number' ? c.gpt : -1
              state.syncHm = String(c.syncHm || '')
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
        persistCache()
        notify()
      }
    }, 5500)
  }

  function setTransientVoiceNotice(text, tone, durationMs) {
    if (voiceNoticeTimer) {
      clearTimeout(voiceNoticeTimer)
      voiceNoticeTimer = null
    }
    state.voiceNotice = text
    state.voiceTone = tone || ''
    notify()
    if (durationMs > 0) {
      voiceNoticeTimer = setTimeout(() => {
        voiceNoticeTimer = null
        state.voiceNotice = ''
        state.voiceTone = ''
        notify()
      }, durationMs)
    }
  }

  function clearVoiceSafetyTimer() {
    if (voiceSafetyTimer) {
      clearTimeout(voiceSafetyTimer)
      voiceSafetyTimer = null
    }
  }

  function applyQuota(msg) {
    state.bleConnected = true
    state.ok = msg.ok === undefined ? true : (Number(msg.ok) === 1 || msg.ok === true)
    state.devs = Math.max(0, Number(msg.devs) || 0)
    state.sub = Math.max(0, Number(msg.sub) || 0)
    const rawSt = String(msg.st || 'idle').toLowerCase()
    state.st = state.sub > 0 && rawSt !== 'waiting_input' && rawSt !== 'error' ? 'subagents' : rawSt
    state.g5 = clampPct(msg.g5, state.g5)
    state.gw = clampPct(msg.gw, state.gw)
    state.c5 = clampPct(msg.c5, state.c5)
    state.cw = clampPct(msg.cw, state.cw)
    if (msg.gpt !== undefined && msg.gpt !== null && Number(msg.gpt) >= 0) {
      state.gpt = clampPct(msg.gpt, -1)
    }
    state.syncHm = nowHm()
    if (state.st === 'celebrate' || state.st === 'done') {
      scheduleCelebrateReset()
    }
    persistCache()
    notify()
  }

  function applyLegacySnapshot(msg) {
    let g5 = state.g5
    let gw = state.gw
    let c5 = state.c5
    let cw = state.cw
    let gpt = -1
    if (Array.isArray(msg.quotas)) {
      for (let i = 0; i < msg.quotas.length; i++) {
        const q = msg.quotas[i] || {}
        const nm = String(q.name || '').toLowerCase()
        if (nm.indexOf('gemini') >= 0) {
          g5 = clampPct(q.h5, g5)
          gw = clampPct(q.w, gw)
        } else if (nm.indexOf('claude') >= 0) {
          c5 = clampPct(q.h5, c5)
          cw = clampPct(q.w, cw)
        } else if (nm.indexOf('gpt') >= 0) {
          gpt = clampPct(q.h5 !== undefined ? q.h5 : q.w, -1)
        }
      }
    }
    applyQuota({
      ok: msg.hubConnected !== false ? 1 : 0,
      devs: typeof msg.onlineDevicesCount === 'number' ? msg.onlineDevicesCount : (Array.isArray(msg.devices) ? msg.devices.length : 0),
      st: msg.petState || 'idle',
      sub: Number(msg.subagents) || 0,
      g5,
      gw,
      c5,
      cw,
      gpt
    })
  }

  function applyVoiceReply(msg) {
    state.bleConnected = true
    const st = String(msg.st || '').toLowerCase()
    if (st === 'listening') {
      state.voiceListening = true
      setTransientVoiceNotice('手机收音中...', 'cyan', 0)
      return
    }
    clearVoiceSafetyTimer()
    state.voiceListening = false
    if (st === 'sent') {
      hapticTap('short')
      setTransientVoiceNotice('已发至手机端查看', 'emerald', 4000)
    } else if (st === 'unlock') {
      hapticTap('short')
      setTransientVoiceNotice('请解锁手机屏幕说话', 'amber', 5000)
    } else if (st === 'perm') {
      hapticTap('short')
      setTransientVoiceNotice('请在手机授权麦克风', 'amber', 5000)
    } else {
      setTransientVoiceNotice('手机未听清 请重试', 'rose', 4000)
    }
  }

  function applyHapticAlert(msg) {
    state.bleConnected = true
    const ev = String(msg.event || 'celebrate').toLowerCase()
    const now = Date.now()
    if (ev === 'celebrate' || ev === 'error' || ev === 'waiting_input') {
      state.st = ev
      if (ev === 'celebrate') {
        scheduleCelebrateReset()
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

    const tp = String(msg.type || '').toUpperCase()
    if (tp === 'QUOTA') {
      applyQuota(msg)
    } else if (tp === 'V') {
      applyVoiceReply(msg)
    } else if (tp === 'HAPTIC_ALERT') {
      applyHapticAlert(msg)
    } else if (tp === 'SNAPSHOT') {
      applyLegacySnapshot(msg)
    } else if (tp === 'VOICE_STATE') {
      if (msg.listening) {
        applyVoiceReply({ st: 'listening' })
      } else if (msg.final) {
        applyVoiceReply({ st: 'sent' })
      } else if (msg.error) {
        applyVoiceReply({ st: String(msg.error).indexOf('权限') >= 0 ? 'unlock' : 'err' })
      }
    } else if (tp === 'PONG') {
      state.bleConnected = true
      notify()
    }
  }

  function sendRaw(payload, opts) {
    const options = opts || {}
    if (!conn) init()
    if (!conn) {
      if (!options.silent) toast('请确认小米运动健康已连接')
      return false
    }
    try {
      conn.send({
        data: JSON.stringify(payload),
        success() {
          if (!state.bleConnected) {
            state.bleConnected = true
            notify()
          }
          if (typeof options.onSuccess === 'function') options.onSuccess()
        },
        fail() {
          if (!options.silent) toast('未连手机 请开小米运动健康')
          if (typeof options.onFail === 'function') options.onFail()
        }
      })
      return true
    } catch (e) {
      if (!options.silent) toast('蓝牙通道未就绪')
      return false
    }
  }

  function requestQuota(silent) {
    return sendRaw({ cmd: 'GET_QUOTA' }, { silent: silent !== false })
  }

  function togglePhoneVoice() {
    if (state.voiceListening) {
      clearVoiceSafetyTimer()
      state.voiceListening = false
      setTransientVoiceNotice('正在识别发送...', 'cyan', 5000)
      return sendRaw({ cmd: 'VOICE_PTT_STOP', phoneOnly: 1 }, { silent: true })
    }

    state.voiceListening = true
    setTransientVoiceNotice('手机收音中...', 'cyan', 0)
    clearVoiceSafetyTimer()
    voiceSafetyTimer = setTimeout(() => {
      voiceSafetyTimer = null
      if (state.voiceListening) {
        state.voiceListening = false
        setTransientVoiceNotice('收音超时 请重试', 'amber', 3500)
      }
    }, 24000)

    return sendRaw(
      { cmd: 'VOICE_PTT_START', phoneOnly: 1, autoSend: 1 },
      {
        onFail() {
          clearVoiceSafetyTimer()
          state.voiceListening = false
          setTransientVoiceNotice('未连手机 点刷新', 'rose', 4000)
        }
      }
    )
  }

  function init() {
    if (initialized && conn) return
    initialized = true
    hydrateCache()

    try {
      conn = interconnect.instance()
      if (conn) {
        conn.onopen = () => {
          state.bleConnected = true
          notify()
          requestQuota(true)
        }
        conn.onclose = () => {
          state.bleConnected = false
          notify()
        }
        conn.onerror = () => {
          state.bleConnected = false
          notify()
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
                notify()
                requestQuota(true)
              }
            }
          })
        }
        requestQuota(true)
      }
    } catch (e) {
      conn = null
    }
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
    subscribe,
    requestQuota,
    togglePhoneVoice,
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
  sanitizeVelaText
}
