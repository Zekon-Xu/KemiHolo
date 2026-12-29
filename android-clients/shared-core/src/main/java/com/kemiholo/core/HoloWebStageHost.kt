package com.kemiholo.core

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Color
import android.net.http.SslError
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.webkit.JavascriptInterface
import android.webkit.SslErrorHandler
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.net.URLDecoder
import java.util.Locale
import java.util.concurrent.Executors

/**
 * Hosts the bundled offline-capable WebGL2 3D Firefly/PMX/VRM + 128-band laser spectrum stage
 * (`assets/webhub/`, copied read-only from `mobile-remote/public/` during Gradle build)
 * on virtual HTTPS origin `https://kemiholo.local/`, injecting `window.KemiAndroidBridge`!
 */
class HoloWebStageHost(
    private val context: Context,
    val webView: WebView,
    private val prefs: HoloPrefsStore,
    private val hubClient: HubApiClient,
    private val clientFlavor: String, // "mobile" | "tv"
    private val callbacks: HostCallbacks
) {
    interface HostCallbacks {
        fun onRequestOpenSetupDialog()
        fun onRequestToggleSystemAudioCapture()
        fun onRequestNativeVoiceDictation(target: String)
        fun onRequestOpenBandInstaller() {}
        fun onRequestToggleKeepScreenOnClock() {}
        fun onPhoneStageStateChanged(
            petState: String,
            subagents: Int,
            summary: String,
            isManualOverride: Boolean
        ) {}
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private val apiExecutor = Executors.newFixedThreadPool(4)

    @Volatile
    private var lastPushedSpectrumMs: Long = 0L

    init {
        configureWebView()
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun configureWebView() {
        webView.setBackgroundColor(Color.parseColor("#03060C"))
        if (clientFlavor == "tv") {
            // Keep D-Pad focus on native TV HUD controls rather than trapping D-Pad inside WebView DOM
            webView.isFocusable = false
            webView.isFocusableInTouchMode = false
        }

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            allowFileAccess = false
            allowContentAccess = true
            mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
            cacheMode = WebSettings.LOAD_DEFAULT
            setSupportZoom(false)
            builtInZoomControls = false
            displayZoomControls = false
        }

        webView.addJavascriptInterface(KemiJsBridge(), "KemiAndroidBridge")

        webView.webChromeClient = object : WebChromeClient() {}

        webView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView?,
                request: WebResourceRequest?
            ): WebResourceResponse? {
                val url = request?.url ?: return null
                val host = url.host?.lowercase(Locale.ROOT).orEmpty()
                if (host != VIRTUAL_HOST) {
                    return null
                }
                return serveVirtualStageResource(url.encodedPath ?: "/", url.encodedQuery)
            }

            override fun onReceivedSslError(
                view: WebView?,
                handler: SslErrorHandler?,
                error: SslError?
            ) {
                if (handler == null) return
                // Host-pinned TOFU verification for self-signed LAN Hub HTTPS certificates
                if (hubClient.verifyOrTrustWebViewSsl(error?.url, error?.certificate)) {
                    handler.proceed()
                } else {
                    handler.cancel()
                }
            }
        }
    }

    fun loadStage() {
        webView.loadUrl("https://$VIRTUAL_HOST/index.html")
    }

    fun syncConnectionConfigToJs() {
        val cfg = JSONObject()
            .put("flavor", clientFlavor)
            .put("hubConfigured", prefs.isHubConfigured)
            .put("hubUrl", prefs.hubUrl)
            .put("standaloneMode", !prefs.isHubConfigured)
            .put("audioCapturing", HoloAudioCaptureBus.isCapturing)
            .put("audioLabel", HoloAudioCaptureBus.activeLabel)
            .put("keepScreenOnClock", prefs.mobileKeepScreenOnClock)
        evalJs("window.__kemiSyncNativeConfig && window.__kemiSyncNativeConfig($cfg);")
    }

    fun pushNativeSpectrumFrame(bins128: FloatArray, rmsEnergy: Float, label: String) {
        val now = System.currentTimeMillis()
        // Cap WebView JS evaluation to ~50-60 fps (~17ms) to avoid main-thread queue buildup
        if (rmsEnergy > 0f && now - lastPushedSpectrumMs < 16L) return
        lastPushedSpectrumMs = now

        val sb = StringBuilder(680)
        sb.append("window.__kemiIngestNativeSpectrum&&window.__kemiIngestNativeSpectrum([")
        for (i in 0 until minOf(128, bins128.size)) {
            if (i > 0) sb.append(',')
            sb.append(String.format(Locale.US, "%.3f", bins128[i]))
        }
        sb.append("],")
        sb.append(String.format(Locale.US, "%.4f", rmsEnergy))
        sb.append(',')
        sb.append(JSONObject.quote(label))
        sb.append(");")
        evalJs(sb.toString())
    }

    fun notifyNativeAudioCaptureState(active: Boolean, label: String) {
        evalJs(
            "window.__kemiSetNativeAudioState&&window.__kemiSetNativeAudioState($active,${JSONObject.quote(label)});"
        )
    }

    fun deliverNativeVoiceResult(target: String, text: String, isFinal: Boolean, listening: Boolean) {
        val payload = JSONObject()
            .put("target", target)
            .put("text", text)
            .put("isFinal", isFinal)
            .put("listening", listening)
        evalJs("window.__kemiOnNativeVoice&&window.__kemiOnNativeVoice($payload);")
    }

    /**
     * Opens the Quick-Ask window on the phone screen, streams recognized text live into `#qaInput`,
     * and auto-submits once final speech is recognized so the user views the full session on the phone!
     */
    fun deliverBandVoiceToQuickAsk(
        text: String,
        isFinal: Boolean,
        listening: Boolean,
        autoSubmit: Boolean
    ) {
        val quotedText = JSONObject.quote(text)
        val script = """
            (function(){
              var app = window.__agyWebApp;
              var win = document.getElementById('quickAskWindow');
              if (app && typeof app.openQuickAskWindow === 'function' && (!win || win.classList.contains('hidden'))) {
                app.openQuickAskWindow();
              }
              var btn = document.getElementById('qaVoiceBtn');
              if (btn) btn.classList.toggle('listening', $listening);
              var inp = document.getElementById('qaInput');
              var txt = $quotedText;
              if (inp && txt.length > 0) {
                inp.value = txt;
                inp.dispatchEvent(new Event('input', { bubbles: true }));
              }
              if ($isFinal && $autoSubmit && txt.trim().length > 0 && app && typeof app.sendQuickAskPrompt === 'function') {
                inp.value = '';
                app.sendQuickAskPrompt(txt.trim());
              }
            })();
        """.trimIndent()
        evalJs(script)
    }

    fun triggerRandomMotionShowcase() {
        evalJs("window.__webHoloStage&&window.__webHoloStage.triggerRandomShowcase();")
    }

    fun setStagePetState(petState: String, subagentCount: Int = 0) {
        evalJs("window.__webHoloStage&&window.__webHoloStage.setPetState(${JSONObject.quote(petState)},$subagentCount);")
    }

    fun selectCharacterOnStage(slug: String) {
        evalJs("window.__agyWebApp&&window.__agyWebApp.selectCharacterBySlug(${JSONObject.quote(slug)},true);")
    }

    fun updateStagePreferencesJson(patchJson: String) {
        evalJs("window.__agyWebApp&&window.__agyWebApp.updatePreferences($patchJson,true);")
    }

    fun setTvSafeBottomInset(ratio: Float) {
        val r = ratio.coerceIn(0.05f, 0.25f)
        evalJs(
            "window.__webHoloStage&&window.__webHoloStage.applyConfig({safeBottomRatio:${
                String.format(Locale.US, "%.3f", r)
            },safeTopRatio:0.085});"
        )
    }

    fun requestImmediatePhoneStageSync() {
        evalJs("window.__kemiForceReportStageState&&window.__kemiForceReportStageState();")
    }

    fun evalJs(script: String) {
        mainHandler.post {
            try {
                webView.evaluateJavascript(script, null)
            } catch (_: Throwable) {
            }
        }
    }

    fun destroy() {
        apiExecutor.shutdownNow()
        try {
            webView.destroy()
        } catch (_: Throwable) {
        }
    }

    private fun serveVirtualStageResource(encodedPath: String, encodedQuery: String?): WebResourceResponse? {
        val decodedPath = try {
            URLDecoder.decode(encodedPath, "UTF-8")
        } catch (_: Throwable) {
            encodedPath
        }.replace('\\', '/')

        if (decodedPath == "/__kemi_native_bootstrap.js") {
            val jsBytes = buildNativeBootstrapJs().toByteArray(Charsets.UTF_8)
            return WebResourceResponse(
                "application/javascript",
                "UTF-8",
                200,
                "OK",
                corsHeaders("application/javascript"),
                ByteArrayInputStream(jsBytes)
            )
        }

        if (decodedPath == "/" || decodedPath == "/index.html") {
            return try {
                val rawHtml = context.assets.open("webhub/index.html").bufferedReader(Charsets.UTF_8).use { it.readText() }
                val mobileHideVoiceCss = if (clientFlavor == "mobile") {
                    """  <style id="kemi-mobile-hide-voice">#qaVoiceBtn,#sessionVoiceBtn,.qa-composer .qa-mic-btn,.in-session-reply-bar .qa-mic-btn{display:none!important;visibility:hidden!important;pointer-events:none!important;width:0!important;height:0!important;padding:0!important;margin:0!important;border:0!important;}</style>${"\n"}"""
                } else {
                    ""
                }
                val injectedHtml = rawHtml.replaceFirst(
                    "</head>",
                    """$mobileHideVoiceCss  <script src="/__kemi_native_bootstrap.js"></script>${"\n"}</head>"""
                )
                WebResourceResponse(
                    "text/html",
                    "UTF-8",
                    200,
                    "OK",
                    corsHeaders("text/html; charset=utf-8"),
                    ByteArrayInputStream(injectedHtml.toByteArray(Charsets.UTF_8))
                )
            } catch (_: Throwable) {
                null
            }
        }

        // Proxy dynamic Hub-hosted assets (custom uploaded .pmx/.vrm models or custom wallpaper) when Hub is configured
        if (decodedPath.startsWith("/user-models/") ||
            decodedPath.startsWith("/models/user-") ||
            decodedPath.startsWith("/api/wallpaper")
        ) {
            if (prefs.isHubConfigured) {
                val pathAndQ = if (encodedQuery.isNullOrBlank()) encodedPath else "$encodedPath?$encodedQuery"
                val proxied = hubClient.proxyRequest("GET", pathAndQ)
                if (proxied.statusCode in 200..299) {
                    val mime = proxied.contentType.substringBefore(';').trim()
                    return WebResourceResponse(
                        mime,
                        null,
                        proxied.statusCode,
                        "OK",
                        corsHeaders(proxied.contentType),
                        ByteArrayInputStream(proxied.bodyBytes)
                    )
                }
            }
        }

        // Resolve local bundled asset path inside assets/webhub/
        val candidates = mutableListOf<String>()
        val rel = decodedPath.trimStart('/')
        candidates.add("webhub/$rel")

        // Out-of-the-box fallback matching server.mjs:
        // /models/firefly-3-0/* -> webhub/holo-bundle/models/default-firefly-pmx/*
        if (decodedPath.startsWith("/models/firefly-3-0/") || decodedPath.startsWith("/models/default-firefly-pmx/")) {
            val sub = decodedPath
                .removePrefix("/models/firefly-3-0/")
                .removePrefix("/models/default-firefly-pmx/")
            candidates.add("webhub/holo-bundle/models/default-firefly-pmx/$sub")
        }
        // /animations/* -> webhub/holo-bundle/animations/*
        if (decodedPath.startsWith("/animations/")) {
            val sub = decodedPath.removePrefix("/animations/")
            candidates.add("webhub/holo-bundle/animations/$sub")
        }

        for (assetPath in candidates) {
            try {
                val stream = context.assets.open(assetPath)
                val mime = guessMimeType(assetPath)
                return WebResourceResponse(
                    mime,
                    if (mime.startsWith("text/") || mime.contains("javascript") || mime.contains("json")) "UTF-8" else null,
                    200,
                    "OK",
                    corsHeaders(mime),
                    stream
                )
            } catch (_: Throwable) {
            }
        }

        // Fallback to remote Hub if a Hub-hosted character model exists on the server
        if (prefs.isHubConfigured && (decodedPath.startsWith("/models/") || decodedPath.startsWith("/animations/"))) {
            val pathAndQ = if (encodedQuery.isNullOrBlank()) encodedPath else "$encodedPath?$encodedQuery"
            val proxied = hubClient.proxyRequest("GET", pathAndQ)
            if (proxied.statusCode in 200..299) {
                val mime = proxied.contentType.substringBefore(';').trim()
                return WebResourceResponse(
                    mime,
                    null,
                    proxied.statusCode,
                    "OK",
                    corsHeaders(proxied.contentType),
                    ByteArrayInputStream(proxied.bodyBytes)
                )
            }
        }

        return WebResourceResponse(
            "text/plain",
            "UTF-8",
            404,
            "Not Found",
            corsHeaders("text/plain"),
            ByteArrayInputStream("Not Found".toByteArray(Charsets.UTF_8))
        )
    }

    private fun buildNativeBootstrapJs(): String {
        val initialCfg = JSONObject()
            .put("flavor", clientFlavor)
            .put("hubConfigured", prefs.isHubConfigured)
            .put("hubUrl", prefs.hubUrl)
            .put("standaloneMode", !prefs.isHubConfigured)
            .put("audioCapturing", HoloAudioCaptureBus.isCapturing)
            .put("audioLabel", HoloAudioCaptureBus.activeLabel)
            .put("keepScreenOnClock", prefs.mobileKeepScreenOnClock)

        val offlineBannerText = if (clientFlavor == "tv") {
            "🎵 离线全息舞台模式（电视自身不运行 AGY · 配置中枢服务器即可大屏操控全设备会话）"
        } else {
            "🎵 离线手办律动模式（手机自身不运行 AGY · 连接后端服务器即可操控全设备会话）"
        }

        val nativeCaptureBtnLabel = if (clientFlavor == "tv") {
            "🎵 电视音乐/B站真内录频谱 (48kHz 8192-FFT)"
        } else {
            "📱 手机音乐真内录 (48kHz 8192-FFT)"
        }

        return """
(function() {
  const nativeState = Object.assign({
    flavor: 'mobile',
    hubConfigured: false,
    hubUrl: '',
    standaloneMode: true,
    audioCapturing: false,
    audioLabel: '',
    hubReachable: true
  }, $initialCfg);

  const OFFLINE_BANNER_TEXT = ${JSONObject.quote(offlineBannerText)};
  const CAPTURE_BTN_LABEL = ${JSONObject.quote(nativeCaptureBtnLabel)};

  // 1. Async Promise Bridge for /api/* over Native Kotlin OkHttp (Self-Signed LAN TLS TOFU + PIN)
  let nextReqId = 1;
  const pendingFetches = new Map();

  window.__kemiResolveApiProxy = function(reqId, status, contentType, bodyBase64, hubReachable) {
    const entry = pendingFetches.get(reqId);
    if (!entry) return;
    pendingFetches.delete(reqId);
    nativeState.hubReachable = Boolean(hubReachable);
    updateOfflineBannerUI();
    try {
      const binary = atob(bodyBase64 || '');
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      const resp = new Response(bytes.buffer, {
        status: status || 200,
        headers: { 'Content-Type': contentType || 'application/json; charset=utf-8' }
      });
      entry.resolve(resp);
    } catch (err) {
      entry.reject(err);
    }
  };

  function makeOfflineJsonResponse(path) {
    let payload = { ok: true, offline: true };
    if (path.startsWith('/api/sessions')) {
      payload = {
        ok: true,
        offline: true,
        role: 'standalone',
        nodes: [],
        sessions: [],
        quotaGroups: [],
        activeSessionCount: 0,
        archivedCount: 0
      };
    } else if (path.startsWith('/api/web-models') || path.startsWith('/api/models')) {
      payload = {
        ok: true,
        defaultSlug: 'firefly-3-0',
        selectedModelSlug: 'firefly-3-0',
        hiddenModelSlugs: [],
        models: [
          {
            slug: 'firefly-3-0',
            name: '流萤 3.0',
            fullName: '流萤 3.0 (Firefly)',
            personaName: '流萤',
            format: 'pmx',
            tag: '★ 内置离线高精模 · 星穹铁道',
            modelUrl: '/models/firefly-3-0/%E6%B5%81%E8%90%A43.0.pmx',
            pmxUrl: '/models/firefly-3-0/%E6%B5%81%E8%90%A43.0.pmx'
          }
        ]
      };
    } else if (path.startsWith('/api/preferences')) {
      payload = { ok: true, preferences: {} };
    } else if (path.startsWith('/api/nodes')) {
      payload = { ok: true, nodes: [] };
    } else if (path.startsWith('/api/send') || path.startsWith('/api/sessions/manage')) {
      payload = {
        ok: false,
        error: '当前处于离线手办模式：请点击顶部「⚙️ 服务器」配置后端中枢地址后再派发 AGY 任务'
      };
    }
    return Promise.resolve(new Response(JSON.stringify(payload), {
      status: payload.ok === false ? 503 : 200,
      headers: { 'Content-Type': 'application/json; charset=utf-8' }
    }));
  }

  async function bodyToBase64(body) {
    if (!body) return { data: '', isBase64: false };
    if (typeof body === 'string') return { data: body, isBase64: false };
    const buf = body instanceof ArrayBuffer
      ? body
      : (ArrayBuffer.isView(body) ? body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength)
        : (typeof body.arrayBuffer === 'function' ? await body.arrayBuffer() : null));
    if (!buf) return { data: String(body), isBase64: false };
    const bytes = new Uint8Array(buf);
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return { data: btoa(binary), isBase64: true };
  }

  const origFetch = window.fetch.bind(window);
  window.fetch = async function(input, init) {
    const rawUrl = typeof input === 'string' ? input : (input && input.url ? input.url : String(input));
    let parsed;
    try {
      parsed = new URL(rawUrl, window.location.origin);
    } catch (_) {
      return origFetch(input, init);
    }
    if (parsed.origin === window.location.origin && parsed.pathname.startsWith('/api/')) {
      const pathAndQuery = parsed.pathname + (parsed.search || '');
      if (!nativeState.hubConfigured || nativeState.standaloneMode) {
        updateOfflineBannerUI();
        return makeOfflineJsonResponse(parsed.pathname);
      }
      const method = (init && init.method) || (typeof input === 'object' && input.method) || 'GET';
      const hdrs = {};
      const srcHeaders = (init && init.headers) || (typeof input === 'object' && input.headers) || {};
      if (srcHeaders instanceof Headers) {
        srcHeaders.forEach((v, k) => { hdrs[k] = v; });
      } else if (Array.isArray(srcHeaders)) {
        srcHeaders.forEach(([k, v]) => { hdrs[k] = v; });
      } else if (srcHeaders && typeof srcHeaders === 'object') {
        Object.keys(srcHeaders).forEach((k) => { hdrs[k] = srcHeaders[k]; });
      }
      const encodedBody = await bodyToBase64(init ? init.body : null);
      const reqId = nextReqId++;
      return new Promise((resolve, reject) => {
        pendingFetches.set(reqId, { resolve, reject });
        try {
          window.KemiAndroidBridge.proxyApiAsync(
            reqId,
            String(method).toUpperCase(),
            pathAndQuery,
            JSON.stringify(hdrs),
            encodedBody.data,
            Boolean(encodedBody.isBase64)
          );
        } catch (err) {
          pendingFetches.delete(reqId);
          reject(err);
        }
      });
    }
    return origFetch(input, init);
  };

  // Disable PWA service worker inside bundled native APK WebView
  if (navigator.serviceWorker) {
    try {
      navigator.serviceWorker.register = () => Promise.resolve({});
    } catch (_) {}
  }

  // 2. Native 60fps 8192-FFT 128-Band System Audio Loopback Injector
  const nativeTargetBins = new Float32Array(128);
  const nativeSmoothBins = new Float32Array(128);
  let nativeRms = 0;
  let nativeLastFrameAt = 0;
  let audioEnginePatched = false;

  function ensureAudioEnginePatched() {
    if (audioEnginePatched) return;
    const stage = window.__webHoloStage;
    if (!stage || typeof stage.getAudioEngine !== 'function') return;
    const eng = stage.getAudioEngine();
    if (!eng || eng.__kemiPatched) return;

    const origSample = eng.sampleSpectrumBins.bind(eng);
    const origDiag = eng.getDiagnostics.bind(eng);

    eng.sampleSpectrumBins = function(dt) {
      if (nativeState.audioCapturing) {
        const safeDt = Math.max(0.004, Math.min(0.08, Number(dt) || 0.016));
        const stale = (Date.now() - nativeLastFrameAt) > 450;
        let sumSq = 0;
        for (let i = 0; i < 128; i++) {
          const tgt = stale ? 0 : nativeTargetBins[i];
          const cur = nativeSmoothBins[i];
          const alpha = tgt > cur ? (1 - Math.exp(-safeDt * 34)) : (1 - Math.exp(-safeDt * 18));
          let next = cur + (tgt - cur) * alpha;
          if (next < 0.0015) next = 0;
          nativeSmoothBins[i] = next;
          sumSq += next * next;
        }
        const rms = Math.sqrt(sumSq / 128);
        return { bins: nativeSmoothBins, audioLevel: Math.min(1, rms * 1.38) };
      }
      return origSample(dt);
    };

    eng.getDiagnostics = function() {
      const base = origDiag();
      if (nativeState.audioCapturing) {
        return Object.assign({}, base, {
          mode: 'tab_audio',
          tabAudioActive: true,
          tabAudioLabel: nativeState.audioLabel || CAPTURE_BTN_LABEL,
          isAudioActive: nativeRms > 0.002,
          rmsEnergy: Number(nativeRms.toFixed(4)),
          sampleRate: 48000
        });
      }
      return base;
    };

    eng.__kemiPatched = true;
    audioEnginePatched = true;
  }

  window.__kemiIngestNativeSpectrum = function(binsArr, rms, label) {
    ensureAudioEnginePatched();
    nativeState.audioCapturing = true;
    if (label) nativeState.audioLabel = label;
    nativeRms = Number(rms) || 0;
    nativeLastFrameAt = Date.now();
    if (Array.isArray(binsArr)) {
      for (let i = 0; i < 128; i++) {
        nativeTargetBins[i] = Number(binsArr[i]) || 0;
      }
    }
    syncNativeAudioDOM();
  };

  window.__kemiSetNativeAudioState = function(active, label) {
    ensureAudioEnginePatched();
    nativeState.audioCapturing = Boolean(active);
    nativeState.audioLabel = label || '';
    if (!active) {
      nativeTargetBins.fill(0);
      nativeRms = 0;
    }
    syncNativeAudioDOM();
  };

  // 3. UI Enhancements: Server Setup Gear Button, Offline Figurine Pill & Native System Audio Button
  function updateOfflineBannerUI() {
    let banner = document.getElementById('kemiOfflineModePill');
    const showOffline = !nativeState.hubConfigured || nativeState.standaloneMode || !nativeState.hubReachable;
    if (!banner && document.body) {
      banner = document.createElement('button');
      banner.id = 'kemiOfflineModePill';
      banner.type = 'button';
      banner.style.cssText = [
        'position:fixed',
        'left:50%',
        'top:var(--hud-bottom, 108px)',
        'transform:translateX(-50%)',
        'z-index:38',
        'max-width:92vw',
        'padding:6px 14px',
        'border-radius:999px',
        'border:1px solid rgba(56,189,248,0.42)',
        'background:rgba(7,14,28,0.82)',
        'backdrop-filter:blur(12px)',
        'color:#bae6fd',
        'font-size:12px',
        'font-weight:500',
        'line-height:1.35',
        'box-shadow:0 6px 22px rgba(0,0,0,0.42)',
        'cursor:pointer',
        'text-align:center'
      ].join(';');
      banner.addEventListener('click', function() {
        window.KemiAndroidBridge && window.KemiAndroidBridge.openSetupDialog();
      });
      document.body.appendChild(banner);
    }
    if (!banner) return;

    if (nativeState.flavor === 'tv') {
      // TV uses its own high-contrast top-bar native living-room pill, hide duplicate WebView pill
      banner.style.display = 'none';
      return;
    }

    if (showOffline) {
      banner.textContent = OFFLINE_BANNER_TEXT;
      banner.style.display = 'inline-block';
      const connText = document.getElementById('connText');
      const connDot = document.getElementById('connDot');
      if (connText && (!nativeState.hubConfigured || nativeState.standaloneMode)) {
        connText.textContent = '离线手办模式';
      }
      if (connDot && (!nativeState.hubConfigured || nativeState.standaloneMode)) {
        connDot.className = 'dot dot-warn';
      }
    } else {
      banner.style.display = 'none';
    }
  }

  function syncNativeAudioDOM() {
    const nativeBtn = document.getElementById('kemiNativeLoopbackBtn');
    if (nativeBtn) {
      nativeBtn.textContent = nativeState.audioCapturing
        ? '⏹️ 停止系统音乐真内录（频谱归零）'
        : CAPTURE_BTN_LABEL;
      nativeBtn.classList.toggle('active-capture', nativeState.audioCapturing);
    }
    const topAudioBtn = document.getElementById('topAudioMenuBtn');
    if (topAudioBtn && nativeState.audioCapturing) {
      topAudioBtn.classList.add('active-audio');
    }
    const cap = document.getElementById('nowPlayingCapsule');
    const txt = document.getElementById('nowPlayingText');
    if (cap && txt) {
      if (nativeState.audioCapturing) {
        txt.textContent = (nativeState.flavor === 'tv' ? '🎵 电视内录 · ' : '📱 手机真内录 · ')
          + (nativeState.audioLabel || '48kHz 128段实时频谱');
        cap.classList.remove('hidden');
      }
    }
  }

  let voicePrefixCache = '';
  window.__kemiOnNativeVoice = function(evt) {
    if (!evt) return;
    const inputEl = evt.target === 'session'
      ? document.getElementById('sessionReplyInput')
      : document.getElementById('qaInput');
    const btnEl = evt.target === 'session'
      ? document.getElementById('sessionVoiceBtn')
      : document.getElementById('qaVoiceBtn');
    if (btnEl) btnEl.classList.toggle('listening', Boolean(evt.listening));
    if (inputEl && typeof evt.text === 'string' && evt.text.length > 0) {
      inputEl.value = (voicePrefixCache ? (voicePrefixCache + ' ') : '') + evt.text;
      inputEl.dispatchEvent(new Event('input', { bubbles: true }));
    }
  };

  window.__kemiSyncNativeConfig = function(nextCfg) {
    Object.assign(nativeState, nextCfg || {});
    updateOfflineBannerUI();
    syncNativeAudioDOM();
    syncKeepAwakeBtnDOM();
  };

  function syncKeepAwakeBtnDOM() {
    const awakeBtn = document.getElementById('kemiTopKeepAwakeBtn');
    if (awakeBtn) {
      awakeBtn.classList.toggle('accent', Boolean(nativeState.keepScreenOnClock));
      awakeBtn.innerHTML = nativeState.keepScreenOnClock
        ? '<span>👁️ 常亮:开</span>'
        : '<span>👁️ 常亮</span>';
    }
  }

  function applyMobileNoVoiceButtonMode() {
    if (nativeState.flavor !== 'mobile') return;
    if (document.head && !document.getElementById('kemi-mobile-hide-voice')) {
      const styleEl = document.createElement('style');
      styleEl.id = 'kemi-mobile-hide-voice';
      styleEl.textContent = '#qaVoiceBtn,#sessionVoiceBtn,.qa-composer .qa-mic-btn,.in-session-reply-bar .qa-mic-btn{display:none!important;visibility:hidden!important;pointer-events:none!important;width:0!important;height:0!important;padding:0!important;margin:0!important;border:0!important;}';
      document.head.appendChild(styleEl);
    }
    const micButtons = document.querySelectorAll('#qaVoiceBtn, #sessionVoiceBtn, .qa-composer .qa-mic-btn, .in-session-reply-bar .qa-mic-btn');
    micButtons.forEach(function(btn) {
      btn.style.setProperty('display', 'none', 'important');
      btn.hidden = true;
      btn.disabled = true;
      btn.tabIndex = -1;
      btn.setAttribute('aria-hidden', 'true');
      // Detach cleanly from DOM once app.js has finished top-level element binding
      if (window.__agyWebApp && btn.parentNode) {
        btn.parentNode.removeChild(btn);
      }
    });
    const qaInput = document.getElementById('qaInput');
    if (qaInput && qaInput.getAttribute('data-kemi-ph') !== '1') {
      qaInput.setAttribute('data-kemi-ph', '1');
      qaInput.setAttribute('placeholder', '输入提示词或使用键盘语音输入…');
    }
    const sessionReplyInput = document.getElementById('sessionReplyInput');
    if (sessionReplyInput && sessionReplyInput.getAttribute('data-kemi-ph') !== '1') {
      sessionReplyInput.setAttribute('data-kemi-ph', '1');
      sessionReplyInput.setAttribute('placeholder', '输入追问或使用键盘语音输入…');
    }
  }

  // 4. Live Phone Stage -> Band 9 Pro 100% Real-Time Mirror
  let lastReportedStageSig = '';
  let lastStageManualOverride = false;

  function readPhoneStageSummary(st) {
    const pill = document.getElementById('liveHookPill');
    if (pill) {
      const ds = String((pill.dataset && pill.dataset.sessionSummary) || pill.getAttribute('data-session-summary') || '').trim();
      if (ds) return ds;
      if (!pill.classList.contains('hidden')) {
        const txt = String(pill.textContent || '').trim();
        if (txt) return txt;
      }
    }
    const qaWin = document.getElementById('quickAskWindow');
    if (qaWin && !qaWin.classList.contains('hidden') && (st === 'thinking' || st === 'working')) {
      return '[手机] 快问小窗提问中';
    }
    return '';
  }

  function pushPhoneStageStateToNative(petState, subCount, isManual, forceSend) {
    if (nativeState.flavor !== 'mobile') return;
    if (!window.KemiAndroidBridge || typeof window.KemiAndroidBridge.reportPhoneStageState !== 'function') return;
    const st = String(petState || 'idle').trim().toLowerCase() || 'idle';
    let sub = Math.max(0, Math.round(Number(subCount) || 0));
    if (sub === 0 && st === 'subagents') {
      const pill = document.getElementById('liveHookPill');
      const m = pill ? /(\d+)/.exec(String(pill.textContent || '')) : null;
      sub = m ? Math.max(1, parseInt(m[1], 10) || 1) : 1;
    }
    if (st === 'idle' || st === 'celebrate') sub = 0;
    const summary = st === 'idle' ? '' : readPhoneStageSummary(st);
    const manual = Boolean(isManual);
    const sig = st + '|' + sub + '|' + summary + '|' + (manual ? '1' : '0');
    if (!forceSend && sig === lastReportedStageSig) return;
    lastReportedStageSig = sig;
    try {
      window.KemiAndroidBridge.reportPhoneStageState(st, sub, summary, manual);
    } catch (_) {}
  }

  function ensureStageStateObserverPatched(forceSend) {
    if (nativeState.flavor !== 'mobile') return;
    const stage = window.__webHoloStage;
    if (!stage || typeof stage.setPetState !== 'function' || typeof stage.getPetState !== 'function') return;
    if (!stage.__kemiStageMirrorPatched) {
      const origSetPetState = stage.setPetState.bind(stage);
      stage.setPetState = function(nextState, subagentCount) {
        const isAuto = Boolean(window.__kemiInAutoStageSync);
        lastStageManualOverride = !isAuto;
        stage.__kemiLastSubCount = Math.max(0, Math.round(Number(subagentCount) || 0));
        const res = origSetPetState(nextState, subagentCount);
        pushPhoneStageStateToNative(stage.getPetState(), stage.__kemiLastSubCount, lastStageManualOverride, false);
        return res;
      };
      stage.__kemiStageMirrorPatched = true;
    }
    pushPhoneStageStateToNative(
      stage.getPetState(),
      stage.__kemiLastSubCount || 0,
      lastStageManualOverride,
      Boolean(forceSend)
    );
  }

  window.__kemiForceReportStageState = function() {
    ensureStageStateObserverPatched(true);
  };

  function installDomEnhancements() {
    ensureAudioEnginePatched();
    ensureStageStateObserverPatched(false);
    updateOfflineBannerUI();
    applyMobileNoVoiceButtonMode();

    if (nativeState.flavor === 'tv') {
      // Hide WebView top/bottom chrome on TV so the native D-Pad HUD & Voice Remote Bar shine cleanly!
      const topHud = document.querySelector('.stage-top-hud');
      const botBar = document.querySelector('.stage-bottom-bar');
      if (topHud) topHud.style.display = 'none';
      if (botBar) botBar.style.display = 'none';
      return;
    }

    // Add ⌚ 手环直装, 👁️ 常亮, and ⚙️ 服务器 buttons to Mobile Top HUD
    const quickActions = document.querySelector('.stage-quick-actions');
    if (quickActions && !document.getElementById('kemiTopBandInstallBtn')) {
      const bandBtn = document.createElement('button');
      bandBtn.id = 'kemiTopBandInstallBtn';
      bandBtn.type = 'button';
      bandBtn.className = 'quick-glass-btn accent';
      bandBtn.title = '小米手环 9 Pro 一键拉取 AuthKey 与蓝牙直装 .rpk';
      bandBtn.innerHTML = '<span>⌚ 手环直装</span>';
      bandBtn.addEventListener('click', function() {
        window.KemiAndroidBridge && window.KemiAndroidBridge.openBandInstaller();
      });
      quickActions.appendChild(bandBtn);
    }
    if (quickActions && !document.getElementById('kemiTopKeepAwakeBtn')) {
      const awakeBtn = document.createElement('button');
      awakeBtn.id = 'kemiTopKeepAwakeBtn';
      awakeBtn.type = 'button';
      awakeBtn.className = 'quick-glass-btn';
      awakeBtn.title = '桌面支架常亮时钟监控模式';
      awakeBtn.addEventListener('click', function() {
        window.KemiAndroidBridge && window.KemiAndroidBridge.toggleKeepScreenOnClock();
      });
      quickActions.appendChild(awakeBtn);
      syncKeepAwakeBtnDOM();
    }
    if (quickActions && !document.getElementById('kemiTopSetupBtn')) {
      const btn = document.createElement('button');
      btn.id = 'kemiTopSetupBtn';
      btn.type = 'button';
      btn.className = 'quick-glass-btn';
      btn.title = '配置中枢服务器 URL / PIN / 手环互联';
      btn.innerHTML = '<span>⚙️ 服务器</span>';
      btn.addEventListener('click', function() {
        window.KemiAndroidBridge && window.KemiAndroidBridge.openSetupDialog();
      });
      quickActions.appendChild(btn);
    }

    // Also add ⌚ 手环一键直装与直连 item to #stageContextMenu
    const ctxMenu = document.getElementById('stageContextMenu');
    if (ctxMenu && !document.getElementById('kemiCtxBandInstallBtn')) {
      const ctxBand = document.createElement('button');
      ctxBand.id = 'kemiCtxBandInstallBtn';
      ctxBand.type = 'button';
      ctxBand.className = 'ctx-item';
      ctxBand.setAttribute('role', 'menuitem');
      ctxBand.innerHTML = '<span>⌚ 手环一键取 Key 与蓝牙直装 (.rpk)</span>';
      ctxBand.addEventListener('click', function() {
        ctxMenu.classList.add('hidden');
        window.KemiAndroidBridge && window.KemiAndroidBridge.openBandInstaller();
      });
      ctxMenu.appendChild(ctxBand);
    }

    // Add 📱 手机音乐真内录 button at top of #audioPopover
    const popover = document.getElementById('audioPopover');
    if (popover && !document.getElementById('kemiNativeLoopbackBtn')) {
      const tabBtn = document.getElementById('toggleTabAudioBtn');
      if (tabBtn) tabBtn.classList.add('hidden');
      const btn = document.createElement('button');
      btn.id = 'kemiNativeLoopbackBtn';
      btn.type = 'button';
      btn.className = 'ctx-item primary';
      btn.textContent = CAPTURE_BTN_LABEL;
      btn.addEventListener('click', function() {
        popover.classList.add('hidden');
        window.KemiAndroidBridge && window.KemiAndroidBridge.toggleSystemAudioCapture();
      });
      const titleEl = popover.querySelector('.popover-title');
      if (titleEl && titleEl.nextSibling) {
        popover.insertBefore(btn, titleEl.nextSibling);
      } else {
        popover.appendChild(btn);
      }
      syncNativeAudioDOM();
    }

    // On non-mobile flavors (e.g. TV), intercept #qaVoiceBtn and #sessionVoiceBtn in capture phase;
    // on mobile APK, voice input buttons are completely removed so users rely cleanly on phone IME voice input.
    if (nativeState.flavor !== 'mobile') {
      ['qaVoiceBtn', 'sessionVoiceBtn'].forEach(function(id) {
        const btn = document.getElementById(id);
        if (btn && !btn.__kemiVoiceBound) {
          btn.__kemiVoiceBound = true;
          btn.addEventListener('click', function(e) {
            e.preventDefault();
            e.stopImmediatePropagation();
            const target = id === 'sessionVoiceBtn' ? 'session' : 'qa';
            const inputEl = target === 'session'
              ? document.getElementById('sessionReplyInput')
              : document.getElementById('qaInput');
            voicePrefixCache = inputEl ? String(inputEl.value || '').trim() : '';
            window.KemiAndroidBridge && window.KemiAndroidBridge.toggleNativeVoice(target);
          }, true);
        }
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', installDomEnhancements);
  } else {
    installDomEnhancements();
  }
  window.addEventListener('load', applyMobileNoVoiceButtonMode);
  setInterval(function() {
    ensureAudioEnginePatched();
    ensureStageStateObserverPatched(false);
    applyMobileNoVoiceButtonMode();
  }, 600);
})();
        """.trimIndent()
    }

    inner class KemiJsBridge {
        @JavascriptInterface
        fun openSetupDialog() {
            mainHandler.post { callbacks.onRequestOpenSetupDialog() }
        }

        @JavascriptInterface
        fun openBandInstaller() {
            mainHandler.post { callbacks.onRequestOpenBandInstaller() }
        }

        @JavascriptInterface
        fun toggleKeepScreenOnClock() {
            mainHandler.post { callbacks.onRequestToggleKeepScreenOnClock() }
        }

        @JavascriptInterface
        fun toggleSystemAudioCapture() {
            mainHandler.post { callbacks.onRequestToggleSystemAudioCapture() }
        }

        @JavascriptInterface
        fun toggleNativeVoice(target: String) {
            mainHandler.post { callbacks.onRequestNativeVoiceDictation(target) }
        }

        @JavascriptInterface
        fun reportPhoneStageState(
            petState: String,
            subagents: Int,
            summary: String,
            isManualOverride: Boolean
        ) {
            callbacks.onPhoneStageStateChanged(
                petState = petState,
                subagents = subagents,
                summary = summary,
                isManualOverride = isManualOverride
            )
        }

        @JavascriptInterface
        fun proxyApiAsync(
            reqId: Int,
            method: String,
            pathAndQuery: String,
            headersJson: String,
            bodyData: String,
            isBase64: Boolean
        ) {
            apiExecutor.execute {
                val hdrMap = mutableMapOf<String, String>()
                try {
                    val obj = JSONObject(headersJson)
                    val keys = obj.keys()
                    while (keys.hasNext()) {
                        val k = keys.next()
                        hdrMap[k] = obj.optString(k)
                    }
                } catch (_: Throwable) {
                }

                val bodyBytes: ByteArray? = when {
                    method.equals("GET", true) || method.equals("HEAD", true) -> null
                    isBase64 && bodyData.isNotEmpty() -> Base64.decode(bodyData, Base64.DEFAULT)
                    bodyData.isNotEmpty() -> bodyData.toByteArray(Charsets.UTF_8)
                    else -> ByteArray(0)
                }

                val res = hubClient.proxyRequest(method, pathAndQuery, hdrMap, bodyBytes)
                val b64 = Base64.encodeToString(res.bodyBytes, Base64.NO_WRAP)
                val ctQuoted = JSONObject.quote(res.contentType)
                val b64Quoted = JSONObject.quote(b64)
                evalJs(
                    "window.__kemiResolveApiProxy&&window.__kemiResolveApiProxy($reqId,${res.statusCode},$ctQuoted,$b64Quoted,${hubClient.lastReachable});"
                )
            }
        }
    }

    companion object {
        const val VIRTUAL_HOST = "kemiholo.local"

        private fun corsHeaders(contentType: String): Map<String, String> = mapOf(
            "Content-Type" to contentType,
            "Access-Control-Allow-Origin" to "*",
            "Cache-Control" to "no-cache"
        )

        private fun guessMimeType(path: String): String {
            val lower = path.lowercase(Locale.ROOT)
            return when {
                lower.endsWith(".html") -> "text/html"
                lower.endsWith(".js") || lower.endsWith(".mjs") -> "application/javascript"
                lower.endsWith(".css") -> "text/css"
                lower.endsWith(".json") -> "application/json"
                lower.endsWith(".svg") -> "image/svg+xml"
                lower.endsWith(".png") -> "image/png"
                lower.endsWith(".jpg") || lower.endsWith(".jpeg") -> "image/jpeg"
                lower.endsWith(".webp") -> "image/webp"
                lower.endsWith(".gif") -> "image/gif"
                lower.endsWith(".wasm") -> "application/wasm"
                lower.endsWith(".pmx") || lower.endsWith(".vrm") ||
                    lower.endsWith(".vrma") || lower.endsWith(".vmd") -> "application/octet-stream"
                else -> "application/octet-stream"
            }
        }
    }
}
