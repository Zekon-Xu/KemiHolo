package com.kemiholo.companion

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.Dialog
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.content.ClipboardManager
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.DocumentsContract
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.view.Gravity
import android.view.ViewGroup
import android.view.Window
import android.webkit.CookieManager
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import androidx.core.content.ContextCompat
import okhttp3.FormBody
import okhttp3.Headers
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.nio.charset.StandardCharsets
import java.security.KeyStore
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import java.util.Locale
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.zip.ZipInputStream
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Built-in Xiaomi Smart Band 9 Pro `AuthKey` + Bluetooth MAC Provisioning Engine.
 *
 * Provides 3 zero-Root ways inside `KemiHolo-Mobile`:
 * - **Way A**: Official Xiaomi Account WebView Login (`account.xiaomi.com` -> `hlth.io.mi.com`)
 *   using local-only RC4-1024 signed-nonce wearable cloud query to auto-fetch `MAC` + `32-hex AuthKey`.
 * - **Way B**: Bonded Bluetooth Wearable Scanner + Mi Fitness Local Log (`log.zip` / `.log`) SAF Reader.
 * - **Way C**: Smart Clipboard Paste (`0x` stripped / JSON extracted) + Android Keystore AES-GCM storage.
 */
object XiaomiAuthKeyFetcher {

    enum class CloudRegion(val tag: String, val hostPrefix: String, val displayLabel: String) {
        CN("cn", "", "中国大陆 (CN)"),
        SG("sg", "sg.", "全球 / 新加坡 (SG)"),
        DE("de", "de.", "欧洲 (DE)"),
        US("us", "us.", "美洲 (US)"),
        RU("ru", "ru.", "俄罗斯 (RU)"),
        IN("in", "in.", "印度 (IN)");

        fun serviceLoginHtmlUrl(): String =
            "https://${hostPrefix}account.xiaomi.com/pass/serviceLogin?sid=$HEALTH_SID"

        fun serviceLoginJsonUrl(): String =
            "https://${hostPrefix}account.xiaomi.com/pass/serviceLogin?sid=$HEALTH_SID&_json=true"

        fun deviceListUrl(): String =
            "https://${hostPrefix}hlth.io.mi.com/app/v1/source/get_source_list"
    }

    data class XiaomiCloudWearable(
        val name: String,
        val model: String,
        val mac: String,
        val authKey: String,
        val firmwareVersion: String = "",
        val serialNumber: String = ""
    ) {
        val isBand9Pro: Boolean
            get() {
                val combined = "$name $model".lowercase(Locale.ROOT)
                return combined.contains("9 pro") ||
                    combined.contains("9pro") ||
                    combined.contains("m2401b1") ||
                    combined.contains("m2402b1") ||
                    combined.contains("n67") ||
                    combined.contains("xmb9p")
            }

        val hasCompleteMacAndKey: Boolean
            get() = XiaomiWearProtoCodec.normalizeBluetoothMac(mac) != null &&
                XiaomiWearProtoCodec.normalizeAuthKeyHex(authKey) != null
    }

    data class BondedWearableCandidate(
        val name: String,
        val mac: String,
        val isXiaomiWearable: Boolean,
        val isBand9Pro: Boolean
    )

    data class ClipboardCredentialExtract(
        val authKey: String?,
        val mac: String?
    )

    private const val PREFS_NAME = "kemiholo_band_direct_prefs_v1"
    private const val KEY_BAND_MAC = "band_mac"
    private const val KEY_BAND_NAME = "band_name"
    private const val KEY_BAND_MODEL = "band_model"
    private const val KEY_AUTH_ENC = "band_auth_key_enc"
    private const val KEY_DIRECT_INTERCONNECT = "band_direct_interconnect_manual_v2"
    private const val KEY_SELECTED_RPK_EDITION = "band_selected_rpk_edition_v1"
    private const val KEY_SAVED_LOG_TREE_URI = "band_wearable_log_tree_uri"
    const val RPK_EDITION_BAND_LITE = "band_lite"
    const val RPK_EDITION_WATCH_FULL = "watch_full"
    private const val KEYSTORE_ALIAS = "kemiholo_band_auth_aes_v1"

    private const val HEALTH_SID = "miothealth"
    private const val SDK_VERSION = "accountsdk-18.8.15"
    private const val DEFAULT_UA =
        "Mozilla/5.0 (Linux; Android 14; KemiHolo) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36"

    private val MAC_SUFFIX_REGEX = Regex("^[0-9a-fA-F]{2}([:-][0-9a-fA-F]{2}){1,5}$")
    private val EMBEDDED_MAC_REGEX =
        Regex("(?<![0-9a-fA-F])(?:[0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}(?![0-9a-fA-F])")
    private val DEVICE_LOG_NAME_REGEX =
        Regex("XiaomiFit\\.(?:device|main)\\.log(?:\\.bak\\.\\d+)?$", RegexOption.IGNORE_CASE)

    private val cloudHttpClient: OkHttpClient by lazy {
        OkHttpClient.Builder()
            .connectTimeout(12, TimeUnit.SECONDS)
            .readTimeout(15, TimeUnit.SECONDS)
            .followRedirects(false)
            .followSslRedirects(false)
            .build()
    }

    // =========================================================================
    // Encrypted SharedPreferences Storage (Android Keystore AES-GCM)
    // =========================================================================

    fun saveCredentials(
        context: Context,
        mac: String?,
        authKey: String?,
        bandName: String? = null,
        bandModel: String? = null
    ) {
        val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val editor = prefs.edit()
        XiaomiWearProtoCodec.normalizeBluetoothMac(mac)?.let { editor.putString(KEY_BAND_MAC, it) }
        XiaomiWearProtoCodec.normalizeAuthKeyHex(authKey)?.let { normKey ->
            editor.putString(KEY_AUTH_ENC, encryptWithKeystore(normKey))
        }
        if (!bandName.isNullOrBlank()) editor.putString(KEY_BAND_NAME, bandName.trim())
        if (!bandModel.isNullOrBlank()) editor.putString(KEY_BAND_MODEL, bandModel.trim())
        editor.apply()
    }

    fun loadSavedMac(context: Context): String {
        val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        return prefs.getString(KEY_BAND_MAC, "")?.trim().orEmpty()
    }

    fun loadSavedBandName(context: Context): String {
        val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        return prefs.getString(KEY_BAND_NAME, "小米手环 9 Pro")?.trim().orEmpty()
    }

    fun loadSavedBandModel(context: Context): String {
        val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        return prefs.getString(KEY_BAND_MODEL, "")?.trim().orEmpty()
    }

    fun loadSavedAuthKey(context: Context): String {
        val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val rawEnc = prefs.getString(KEY_AUTH_ENC, "").orEmpty()
        if (rawEnc.isBlank()) return ""
        val decrypted = decryptWithKeystore(rawEnc)
        return XiaomiWearProtoCodec.normalizeAuthKeyHex(decrypted).orEmpty()
    }

    fun isDirectInterconnectEnabled(context: Context): Boolean {
        val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        return prefs.getBoolean(KEY_DIRECT_INTERCONNECT, false)
    }

    fun setDirectInterconnectEnabled(context: Context, enabled: Boolean) {
        val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        prefs.edit().putBoolean(KEY_DIRECT_INTERCONNECT, enabled).apply()
    }

    fun loadSelectedRpkEdition(context: Context): String {
        val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        return prefs.getString(KEY_SELECTED_RPK_EDITION, RPK_EDITION_BAND_LITE)
            ?: RPK_EDITION_BAND_LITE
    }

    fun saveSelectedRpkEdition(context: Context, edition: String) {
        val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        prefs.edit().putString(KEY_SELECTED_RPK_EDITION, edition).apply()
    }

    fun saveLogTreeUri(context: Context, uri: Uri) {
        val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        prefs.edit().putString(KEY_SAVED_LOG_TREE_URI, uri.toString()).apply()
    }

    fun loadSavedLogTreeUri(context: Context): Uri? {
        val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val s = prefs.getString(KEY_SAVED_LOG_TREE_URI, null) ?: return null
        return runCatching { Uri.parse(s) }.getOrNull()
    }

    private fun getOrCreateKeystoreSecretKey(): SecretKey? {
        return try {
            val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
            val existing = ks.getEntry(KEYSTORE_ALIAS, null) as? KeyStore.SecretKeyEntry
            if (existing != null) return existing.secretKey

            val kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
            val spec = KeyGenParameterSpec.Builder(
                KEYSTORE_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build()
            kg.init(spec)
            kg.generateKey()
        } catch (_: Throwable) {
            null
        }
    }

    private fun b64Encode(bytes: ByteArray): String =
        Base64.getEncoder().encodeToString(bytes)

    private fun b64Decode(text: String): ByteArray =
        Base64.getMimeDecoder().decode(text.trim())

    private fun encryptWithKeystore(plainText: String): String {
        val key = getOrCreateKeystoreSecretKey()
            ?: return "PLAIN:" + b64Encode(plainText.toByteArray(Charsets.UTF_8))
        return try {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, key)
            val iv = cipher.iv
            val ct = cipher.doFinal(plainText.toByteArray(Charsets.UTF_8))
            "GCM:" + b64Encode(iv) + ":" + b64Encode(ct)
        } catch (_: Throwable) {
            "PLAIN:" + b64Encode(plainText.toByteArray(Charsets.UTF_8))
        }
    }

    private fun decryptWithKeystore(stored: String): String {
        return try {
            when {
                stored.startsWith("GCM:") -> {
                    val parts = stored.split(':')
                    if (parts.size != 3) return ""
                    val key = getOrCreateKeystoreSecretKey() ?: return ""
                    val iv = b64Decode(parts[1])
                    val ct = b64Decode(parts[2])
                    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
                    cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, iv))
                    String(cipher.doFinal(ct), Charsets.UTF_8)
                }
                stored.startsWith("PLAIN:") -> {
                    String(b64Decode(stored.removePrefix("PLAIN:")), Charsets.UTF_8)
                }
                else -> stored
            }
        } catch (_: Throwable) {
            ""
        }
    }

    // =========================================================================
    // WAY A: Official Xiaomi Account WebView Login -> hlth.io.mi.com Cloud Fetch
    // =========================================================================

    @SuppressLint("SetJavaScriptEnabled")
    fun showXiaomiCloudLoginWebViewDialog(
        activity: Activity,
        initialRegion: CloudRegion = CloudRegion.CN,
        knownBondedMacs: Set<String> = emptySet(),
        onSuccess: (List<XiaomiCloudWearable>, XiaomiCloudWearable) -> Unit,
        onError: (String) -> Unit
    ): Dialog {
        val dialog = Dialog(activity)
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE)
        dialog.window?.setBackgroundDrawable(GradientDrawable().apply {
            setColor(Color.parseColor("#F5081121"))
            cornerRadius = dp(activity, 18).toFloat()
            setStroke(dp(activity, 1), Color.parseColor("#6638BDF8"))
        })

        var activeRegion = initialRegion
        val deviceId = randomLettersDeviceId()
        val exchanging = AtomicBoolean(false)
        val completed = AtomicBoolean(false)
        val mainHandler = Handler(Looper.getMainLooper())
        val executor = Executors.newSingleThreadExecutor()

        val root = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(activity, 14), dp(activity, 12), dp(activity, 14), dp(activity, 12))
        }

        val topRow = LinearLayout(activity).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        val titleView = TextView(activity).apply {
            text = "🔐 小米官方账号登录 · 自动拉取手环 Key"
            setTextColor(Color.parseColor("#F0F9FF"))
            textSize = 14.5f
            typeface = Typeface.DEFAULT_BOLD
        }
        topRow.addView(titleView, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))

        val regionBtn = Button(activity).apply {
            text = activeRegion.displayLabel
            isAllCaps = false
            textSize = 11.5f
            setTextColor(Color.parseColor("#7DD3FC"))
            setPadding(dp(activity, 10), 0, dp(activity, 10), 0)
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#1E293B"))
                cornerRadius = dp(activity, 8).toFloat()
            }
        }
        topRow.addView(regionBtn, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(activity, 32)))

        val closeBtn = Button(activity).apply {
            text = "✕"
            textSize = 13f
            setTextColor(Color.parseColor("#94A3B8"))
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#1E293B"))
                cornerRadius = dp(activity, 8).toFloat()
            }
            setOnClickListener { dialog.dismiss() }
        }
        topRow.addView(closeBtn, LinearLayout.LayoutParams(dp(activity, 36), dp(activity, 32)).apply {
            marginStart = dp(activity, 6)
        })
        root.addView(topRow)

        val statusHint = TextView(activity).apply {
            text = "🔒 仅在本机直接连接小米官方 account.xiaomi.com 与 hlth.io.mi.com，账号凭据绝不经过任何第三方服务器。"
            setTextColor(Color.parseColor("#94A3B8"))
            textSize = 11.5f
            setPadding(0, dp(activity, 6), 0, dp(activity, 6))
        }
        root.addView(statusHint)

        val progress = ProgressBar(activity, null, android.R.attr.progressBarStyleHorizontal).apply {
            isIndeterminate = true
            visibility = android.view.View.GONE
        }
        root.addView(progress, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(activity, 4)))

        val webView = WebView(activity)
        val dm = activity.resources.displayMetrics
        val webHeight = (dm.heightPixels * 0.68f).toInt().coerceAtLeast(dp(activity, 380))
        root.addView(webView, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, webHeight).apply {
            topMargin = dp(activity, 6)
        })

        val cookieMgr = CookieManager.getInstance()
        cookieMgr.setAcceptCookie(true)
        cookieMgr.setAcceptThirdPartyCookies(webView, true)

        fun seedLoginCookiesAndLoad() {
            val baseHost = "https://${activeRegion.hostPrefix}account.xiaomi.com"
            cookieMgr.setCookie(baseHost, "sdkVersion=$SDK_VERSION; Path=/")
            cookieMgr.setCookie(baseHost, "deviceId=$deviceId; Path=/")
            cookieMgr.flush()
            statusHint.setTextColor(Color.parseColor("#94A3B8"))
            statusHint.text = "请在下方小米官方页面登录（支持密码 / 短信验证码 / 二步验证）："
            webView.loadUrl(activeRegion.serviceLoginHtmlUrl())
        }

        fun tryInspectCookiesAndFetchDevices() {
            if (completed.get() || exchanging.get()) return
            val mergedCookies = LinkedHashMap<String, String>()
            val urlsToRead = listOf(
                "https://account.xiaomi.com",
                "https://${activeRegion.hostPrefix}account.xiaomi.com",
                "https://mi.com",
                "https://${activeRegion.hostPrefix}sts-hlth.io.mi.com",
                "https://${activeRegion.hostPrefix}hlth.io.mi.com"
            )
            for (u in urlsToRead) {
                parseCookieHeaderInto(cookieMgr.getCookie(u), mergedCookies)
            }
            val passToken = mergedCookies["passToken"].orEmpty()
            val userId = mergedCookies["userId"].orEmpty()
            if (passToken.isBlank() || userId.isBlank()) return
            if (!exchanging.compareAndSet(false, true)) return

            mainHandler.post {
                progress.visibility = android.view.View.VISIBLE
                statusHint.setTextColor(Color.parseColor("#7DD3FC"))
                statusHint.text = "⏳ 已捕获小米账号登录态，正在向小米穿戴云端查询已绑定手环 AuthKey…"
            }

            executor.execute {
                try {
                    val effectiveDevId = mergedCookies["deviceId"]?.ifBlank { deviceId } ?: deviceId
                    val cUserId = mergedCookies["cUserId"].orEmpty()
                    val devices = fetchBoundWearablesWithPassToken(
                        region = activeRegion,
                        userId = userId,
                        passToken = passToken,
                        cUserId = cUserId,
                        deviceId = effectiveDevId,
                        knownMacs = knownBondedMacs,
                        userAgent = DEFAULT_UA
                    )
                    if (devices.isEmpty()) {
                        mainHandler.post {
                            exchanging.set(false)
                            progress.visibility = android.view.View.GONE
                            statusHint.setTextColor(Color.parseColor("#FDE047"))
                            statusHint.text = "⚠️ 当前账号在「${activeRegion.displayLabel}」未查到已绑定穿戴设备，可点击右上角切换地区重试。"
                        }
                        return@execute
                    }
                    val preferred = pickPreferredWearable(devices)
                    completed.set(true)
                    mainHandler.post {
                        dialog.dismiss()
                        onSuccess(devices, preferred)
                    }
                } catch (challenge: TwoFactorChallengeException) {
                    mainHandler.post {
                        exchanging.set(false)
                        progress.visibility = android.view.View.GONE
                        statusHint.setTextColor(Color.parseColor("#FDE047"))
                        statusHint.text = "🛡️ 请在页面中完成小米账号安全验证，验证通过后将自动拉取 Key…"
                        if (webView.url != challenge.notificationUrl) {
                            webView.loadUrl(challenge.notificationUrl)
                        }
                    }
                } catch (pending: InteractiveLoginStillRequiredException) {
                    mainHandler.post {
                        exchanging.set(false)
                        progress.visibility = android.view.View.GONE
                    }
                } catch (err: Throwable) {
                    mainHandler.post {
                        exchanging.set(false)
                        progress.visibility = android.view.View.GONE
                        statusHint.setTextColor(Color.parseColor("#FCA5A5"))
                        statusHint.text = "⚠️ 云端拉取失败：${err.message ?: err.javaClass.simpleName}"
                        onError(err.message ?: "小米穿戴云端查询失败")
                    }
                }
            }
        }

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            userAgentString = DEFAULT_UA
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            allowFileAccess = false
            allowContentAccess = false
            cacheMode = WebSettings.LOAD_NO_CACHE
        }

        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val url = request?.url ?: return false
                val host = url.host?.lowercase(Locale.ROOT).orEmpty()
                // Intercept sts-hlth.io.mi.com callback or inspect cookies immediately
                if (host.endsWith("hlth.io.mi.com")) {
                    tryInspectCookiesAndFetchDevices()
                }
                return false
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                tryInspectCookiesAndFetchDevices()
            }
        }

        val pollTask = object : Runnable {
            override fun run() {
                if (completed.get() || !dialog.isShowing) return
                tryInspectCookiesAndFetchDevices()
                mainHandler.postDelayed(this, 1000L)
            }
        }

        regionBtn.setOnClickListener {
            val all = CloudRegion.values()
            activeRegion = all[(activeRegion.ordinal + 1) % all.size]
            regionBtn.text = activeRegion.displayLabel
            exchanging.set(false)
            cookieMgr.removeAllCookies(null)
            seedLoginCookiesAndLoad()
        }

        dialog.setOnDismissListener {
            completed.set(true)
            mainHandler.removeCallbacksAndMessages(null)
            executor.shutdownNow()
            runCatching {
                webView.stopLoading()
                webView.destroy()
            }
        }

        dialog.setContentView(root)
        dialog.window?.setLayout(
            (dm.widthPixels * 0.95f).toInt().coerceAtMost(dp(activity, 540)),
            ViewGroup.LayoutParams.WRAP_CONTENT
        )
        dialog.show()
        seedLoginCookiesAndLoad()
        mainHandler.postDelayed(pollTask, 1100L)
        return dialog
    }

    private class TwoFactorChallengeException(val notificationUrl: String) : Exception("需要小米二步安全验证")
    private class InteractiveLoginStillRequiredException : Exception("等待用户在网页完成登录")

    /**
     * Exchanges `userId + passToken` against Xiaomi's official `serviceLogin?sid=miothealth&_json=true`
     * -> STS `serviceToken` -> encrypted `hlth.io.mi.com/app/v1/source/get_source_list`.
     */
    fun fetchBoundWearablesWithPassToken(
        region: CloudRegion,
        userId: String,
        passToken: String,
        cUserId: String = "",
        deviceId: String = randomLettersDeviceId(),
        knownMacs: Set<String> = emptySet(),
        userAgent: String = DEFAULT_UA
    ): List<XiaomiCloudWearable> {
        val cookieMap = LinkedHashMap<String, String>().apply {
            put("sdkVersion", SDK_VERSION)
            put("deviceId", deviceId)
            put("userId", userId)
            put("passToken", passToken)
            if (cUserId.isNotBlank()) put("cUserId", cUserId)
        }

        val step1Req = Request.Builder()
            .url(region.serviceLoginJsonUrl())
            .header("User-Agent", userAgent)
            .header("Cookie", formatCookieHeader(cookieMap))
            .get()
            .build()

        val (step1Json, step1Headers) = cloudHttpClient.newCall(step1Req).execute().use { resp ->
            mergeSetCookies(resp.headers, cookieMap)
            val rawBody = resp.body?.string().orEmpty()
            stripXiaomiJsonPrefix(rawBody) to resp.headers
        }

        val notifUrl = step1Json.optString("notificationUrl").trim()
        if (notifUrl.isNotEmpty()) {
            throw TwoFactorChallengeException(notifUrl)
        }
        if (step1Json.optString("_sign").trim().isNotEmpty()) {
            throw InteractiveLoginStillRequiredException()
        }

        var ssecurity = step1Json.optString("ssecurity").trim()
        if (ssecurity.isEmpty()) {
            val extPragma = step1Headers["Extension-Pragma"] ?: step1Headers["extension-pragma"]
            if (!extPragma.isNullOrBlank()) {
                ssecurity = runCatching { JSONObject(extPragma).optString("ssecurity").trim() }.getOrDefault("")
            }
        }
        val code = step1Json.optInt("code", -1)
        if (code != 0 || ssecurity.isEmpty()) {
            throw IllegalStateException("小米账号会话换取失败 (code=$code)")
        }

        val location = step1Json.optString("location").trim()
        if (location.isEmpty()) {
            throw IllegalStateException("小米账号未返回 STS 授权地址")
        }

        // Follow STS callback chain (up to 3 redirects) while capturing Set-Cookie: serviceToken
        var nextUrl = location
        for (hop in 0 until 4) {
            val stsReq = Request.Builder()
                .url(nextUrl)
                .header("User-Agent", userAgent)
                .header("Cookie", formatCookieHeader(cookieMap))
                .get()
                .build()
            val redirectTarget = cloudHttpClient.newCall(stsReq).execute().use { stsResp ->
                mergeSetCookies(stsResp.headers, cookieMap)
                if (stsResp.code in 300..399) stsResp.header("Location") else null
            }
            if (redirectTarget.isNullOrBlank()) break
            nextUrl = redirectTarget
        }

        val serviceToken = cookieMap["serviceToken"].orEmpty()
        if (serviceToken.isBlank()) {
            throw IllegalStateException("未能从小米运动健康 STS 获取 serviceToken")
        }

        val effectiveUserId = step1Json.optString("userId").ifBlank { userId }
        val effectiveCUserId = cookieMap["cUserId"] ?: step1Json.optString("cUserId").ifBlank { cUserId }

        // Execute RC4-drop-1024 signed call to hlth.io.mi.com/app/v1/source/get_source_list
        val url = region.deviceListUrl()
        val path = "/app/v1/source/get_source_list"
        val paramsPlain = mapOf("data" to """{"page_size":50,"status":1}""")
        val encryptedForm = buildXiaomiEncryptedRequestParams(
            ssecurity = ssecurity,
            path = path,
            method = "POST",
            paramsPlain = paramsPlain
        )
        val signedNonce = encryptedForm.signedNonce

        val formBuilder = FormBody.Builder()
        for ((k, v) in encryptedForm.formFields) {
            formBuilder.add(k, v)
        }

        val apiCookies = LinkedHashMap<String, String>().apply {
            put("sdkVersion", SDK_VERSION)
            put("locale", "en_us")
            put("deviceId", deviceId)
            put("userId", effectiveUserId)
            if (effectiveCUserId.isNotBlank()) put("cUserId", effectiveCUserId)
            put("passToken", passToken)
            put("serviceToken", serviceToken)
        }

        val listReq = Request.Builder()
            .url(url)
            .header("User-Agent", userAgent)
            .header("region_tag", region.tag)
            .header("HandleParams", "true")
            .header("Cookie", formatCookieHeader(apiCookies))
            .post(formBuilder.build())
            .build()

        val rawEncryptedResp = cloudHttpClient.newCall(listReq).execute().use { resp ->
            if (!resp.isSuccessful) {
                throw IllegalStateException("小米穿戴云接口返回 HTTP ${resp.code}")
            }
            resp.body?.string()?.trim().orEmpty()
        }

        val decryptedJsonText = decryptXiaomiCloudResponse(signedNonce, rawEncryptedResp)
        return parseCloudDeviceListResponse(decryptedJsonText, knownMacs)
    }

    data class EncryptedCloudForm(
        val nonce: String,
        val signedNonce: String,
        val formFields: Map<String, String>
    )

    /**
     * Exact Xiaomi Mi Cloud RC4-drop-1024 request signer & encryptor.
     */
    fun buildXiaomiEncryptedRequestParams(
        ssecurity: String,
        path: String,
        method: String = "POST",
        paramsPlain: Map<String, String>,
        nonceOverride: String? = null
    ): EncryptedCloudForm {
        val nonce = nonceOverride ?: generateCloudNonce(System.currentTimeMillis())
        val signedNonce = computeSignedNonce(ssecurity, nonce)

        val signedParams = LinkedHashMap<String, String>(paramsPlain)
        signedParams["rc4_hash__"] = computeCloudSha1Signature(
            method = method,
            path = path,
            signedNonce = signedNonce,
            params = paramsPlain
        )

        val keyBytes = b64Decode(signedNonce)
        val rc4 = Rc4Drop1024(keyBytes)
        val encryptedParams = LinkedHashMap<String, String>()
        for (k in signedParams.keys.sorted()) {
            val plainBytes = signedParams.getValue(k).toByteArray(StandardCharsets.UTF_8)
            val cipherBytes = rc4.crypt(plainBytes)
            encryptedParams[k] = b64Encode(cipherBytes)
        }

        encryptedParams["signature"] = computeCloudSha1Signature(
            method = method,
            path = path,
            signedNonce = signedNonce,
            params = encryptedParams
        )
        encryptedParams["_nonce"] = nonce
        return EncryptedCloudForm(nonce = nonce, signedNonce = signedNonce, formFields = encryptedParams)
    }

    fun decryptXiaomiCloudResponse(signedNonce: String, rawResponse: String): String {
        val trimmed = rawResponse.trim()
        if (trimmed.isEmpty()) return "{}"
        if (trimmed.startsWith("{")) return trimmed
        val unquoted = if (trimmed.startsWith("\"") && trimmed.endsWith("\"") && trimmed.length >= 2) {
            trimmed.substring(1, trimmed.length - 1)
        } else {
            trimmed
        }
        val encBytes = b64Decode(unquoted)
        val keyBytes = b64Decode(signedNonce)
        val plainBytes = Rc4Drop1024(keyBytes).crypt(encBytes)
        return String(plainBytes, StandardCharsets.UTF_8)
    }

    fun parseCloudDeviceListResponse(
        jsonText: String,
        knownMacs: Set<String> = emptySet()
    ): List<XiaomiCloudWearable> {
        val root = JSONObject(jsonText)
        val code = root.optInt("code", -1)
        if (code != 0 && code != 200) {
            val msg = root.optString("message").ifBlank { root.optString("msg", "code=$code") }
            throw IllegalStateException("小米穿戴设备列表查询失败: $msg")
        }
        val listArr = root.optJSONObject("result")?.optJSONArray("list") ?: JSONArray()
        val out = mutableListOf<XiaomiCloudWearable>()
        for (i in 0 until listArr.length()) {
            val item = listArr.optJSONObject(i) ?: continue
            val parsed = parseWearableJsonNode(item) ?: continue
            val resolvedMac = resolveWearableMac(parsed.mac, knownMacs) ?: parsed.mac
            out.add(parsed.copy(mac = resolvedMac))
        }
        return out.sortedWith(
            compareByDescending<XiaomiCloudWearable> { it.isBand9Pro }
                .thenByDescending { it.hasCompleteMacAndKey }
        )
    }

    fun pickPreferredWearable(devices: List<XiaomiCloudWearable>): XiaomiCloudWearable {
        return devices.firstOrNull { it.isBand9Pro && it.hasCompleteMacAndKey }
            ?: devices.firstOrNull { it.isBand9Pro }
            ?: devices.firstOrNull { it.hasCompleteMacAndKey }
            ?: devices.first()
    }

    // =========================================================================
    // WAY B: Bonded Bluetooth Scanner + Mi Fitness Local Log SAF / ZIP Reader
    // =========================================================================

    fun hasBluetoothConnectPermission(context: Context): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            ContextCompat.checkSelfPermission(context, Manifest.permission.BLUETOOTH_CONNECT) ==
                PackageManager.PERMISSION_GRANTED
        } else {
            true
        }
    }

    @SuppressLint("MissingPermission")
    fun scanBondedWearables(context: Context): List<BondedWearableCandidate> {
        if (!hasBluetoothConnectPermission(context)) return emptyList()
        val adapter = BluetoothAdapter.getDefaultAdapter() ?: return emptyList()
        val bonded: Set<BluetoothDevice> = runCatching { adapter.bondedDevices }.getOrNull() ?: emptySet()
        val candidates = mutableListOf<BondedWearableCandidate>()
        for (dev in bonded) {
            val mac = XiaomiWearProtoCodec.normalizeBluetoothMac(dev.address) ?: continue
            val name = runCatching { dev.name?.trim() }.getOrNull().orEmpty().ifBlank { "蓝牙设备 ($mac)" }
            val low = name.lowercase(Locale.ROOT)
            val isXiaomi = low.contains("xiaomi") ||
                low.contains("smart band") ||
                low.contains("mi band") ||
                low.contains("redmi") ||
                name.contains("小米") ||
                name.contains("手环")
            val is9Pro = low.contains("9 pro") || low.contains("9pro") || name.contains("9 Pro")
            candidates.add(
                BondedWearableCandidate(
                    name = name,
                    mac = mac,
                    isXiaomiWearable = isXiaomi,
                    isBand9Pro = is9Pro
                )
            )
        }
        return candidates.sortedWith(
            compareByDescending<BondedWearableCandidate> { it.isBand9Pro }
                .thenByDescending { it.isXiaomiWearable }
                .thenBy { it.name }
        )
    }

    fun readWearableLogFromDocumentUri(
        context: Context,
        uri: Uri,
        knownMacs: Set<String> = emptySet()
    ): List<XiaomiCloudWearable> {
        val maxBytes = 64 * 1024 * 1024
        val rawBytes = context.contentResolver.openInputStream(uri)?.use { input ->
            readBoundedBytes(input, maxBytes)
        } ?: throw IllegalArgumentException("无法读取所选日志文件")

        // ZIP magic: PK\x03\x04
        return if (rawBytes.size >= 4 &&
            rawBytes[0] == 0x50.toByte() &&
            rawBytes[1] == 0x4B.toByte()
        ) {
            extractWearablesFromLogZip(rawBytes, knownMacs)
        } else {
            extractWearablesFromLogText(String(rawBytes, StandardCharsets.UTF_8), knownMacs)
        }
    }

    fun readLatestWearableLogFromTreeUri(
        context: Context,
        treeUri: Uri,
        knownMacs: Set<String> = emptySet()
    ): List<XiaomiCloudWearable> {
        val docId = DocumentsContract.getTreeDocumentId(treeUri)
        val childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, docId)
        val projection = arrayOf(
            DocumentsContract.Document.COLUMN_DOCUMENT_ID,
            DocumentsContract.Document.COLUMN_DISPLAY_NAME,
            DocumentsContract.Document.COLUMN_LAST_MODIFIED,
            DocumentsContract.Document.COLUMN_SIZE
        )
        var bestDocId: String? = null
        var bestModified = Long.MIN_VALUE
        val plainLogs = mutableListOf<String>()

        context.contentResolver.query(childrenUri, projection, null, null, null)?.use { cursor ->
            val idIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_DOCUMENT_ID)
            val nameIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_DISPLAY_NAME)
            val modIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_LAST_MODIFIED)
            val sizeIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_SIZE)
            while (cursor.moveToNext()) {
                if (idIdx < 0 || nameIdx < 0) continue
                val childId = cursor.getString(idIdx) ?: continue
                val name = cursor.getString(nameIdx) ?: continue
                val size = if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) cursor.getLong(sizeIdx) else 0L
                if (size > 64L * 1024L * 1024L) continue
                val modified = if (modIdx >= 0 && !cursor.isNull(modIdx)) cursor.getLong(modIdx) else 0L
                val low = name.lowercase(Locale.ROOT)
                if (low.endsWith(".zip")) {
                    if (bestDocId == null || modified > bestModified) {
                        bestDocId = childId
                        bestModified = modified
                    }
                } else if (low.contains(".log")) {
                    plainLogs.add(childId)
                }
            }
        }

        if (bestDocId != null) {
            val zipUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, bestDocId)
            return readWearableLogFromDocumentUri(context, zipUri, knownMacs)
        }
        val mergedResults = mutableListOf<XiaomiCloudWearable>()
        for (logDocId in plainLogs.take(8)) {
            val logUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, logDocId)
            runCatching {
                mergedResults.addAll(readWearableLogFromDocumentUri(context, logUri, knownMacs))
            }
        }
        return deduplicateWearables(mergedResults)
    }

    fun extractWearablesFromLogZip(
        zipBytes: ByteArray,
        knownMacs: Set<String> = emptySet()
    ): List<XiaomiCloudWearable> {
        val logMacs = LinkedHashSet<String>(knownMacs)
        val rawCandidates = mutableListOf<XiaomiCloudWearable>()

        ZipInputStream(ByteArrayInputStream(zipBytes)).use { zis ->
            while (true) {
                val entry = zis.nextEntry ?: break
                if (!entry.isDirectory) {
                    val baseName = entry.name.substringAfterLast('/').substringAfterLast('\\')
                    if (baseName.contains(".log", ignoreCase = true)) {
                        val contentBytes = readBoundedBytes(zis, 24 * 1024 * 1024)
                        val text = String(contentBytes, StandardCharsets.UTF_8)
                        for (m in EMBEDDED_MAC_REGEX.findAll(text)) {
                            XiaomiWearProtoCodec.normalizeBluetoothMac(m.value)?.let { logMacs.add(it) }
                        }
                        if (DEVICE_LOG_NAME_REGEX.containsMatchIn(baseName) || baseName.endsWith(".log")) {
                            rawCandidates.addAll(scanWearableObjectsInText(text))
                        }
                    }
                }
                zis.closeEntry()
            }
        }

        val resolved = rawCandidates.map { dev ->
            val fullMac = resolveWearableMac(dev.mac, logMacs) ?: dev.mac
            dev.copy(mac = fullMac)
        }
        return deduplicateWearables(resolved)
    }

    fun extractWearablesFromLogText(
        logText: String,
        knownMacs: Set<String> = emptySet()
    ): List<XiaomiCloudWearable> {
        val logMacs = LinkedHashSet<String>(knownMacs)
        for (m in EMBEDDED_MAC_REGEX.findAll(logText)) {
            XiaomiWearProtoCodec.normalizeBluetoothMac(m.value)?.let { logMacs.add(it) }
        }
        val candidates = scanWearableObjectsInText(logText).map { dev ->
            val fullMac = resolveWearableMac(dev.mac, logMacs) ?: dev.mac
            dev.copy(mac = fullMac)
        }
        return deduplicateWearables(candidates)
    }

    // =========================================================================
    // WAY C: Smart Clipboard Paste
    // =========================================================================

    fun extractClipboardCredentials(context: Context): ClipboardCredentialExtract {
        val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
        val clipText = cm?.primaryClip
            ?.takeIf { it.itemCount > 0 }
            ?.getItemAt(0)
            ?.coerceToText(context)
            ?.toString()
            .orEmpty()
        return parseArbitraryCredentialSnippet(clipText)
    }

    fun parseArbitraryCredentialSnippet(text: String): ClipboardCredentialExtract {
        if (text.isBlank()) return ClipboardCredentialExtract(null, null)
        val key = XiaomiWearProtoCodec.normalizeAuthKeyHex(text)
        val mac = XiaomiWearProtoCodec.normalizeBluetoothMac(text)
        return ClipboardCredentialExtract(authKey = key, mac = mac)
    }

    // =========================================================================
    // Internal Helpers: JSON Log Scanner, RC4-Drop-1024, Nonce & Signatures
    // =========================================================================

    private fun parseWearableJsonNode(obj: JSONObject): XiaomiCloudWearable? {
        val root = obj.optJSONObject("deviceInfo") ?: obj
        val device = root.optJSONObject("device") ?: root
        val detail = device.optJSONObject("detail") ?: root.optJSONObject("detail")
        val product = device.optJSONObject("product")

        val rawKey = firstNonBlank(
            detail?.optString("encrypt_key"),
            detail?.optString("encryptKey"),
            detail?.optString("auth_key"),
            detail?.optString("authKey"),
            detail?.optString("huamiAuthKey"),
            device.optString("encryptKey"),
            device.optString("authKey"),
            root.optString("encryptKey"),
            root.optString("authKey")
        )
        val authKey = XiaomiWearProtoCodec.normalizeAuthKeyHex(rawKey) ?: return null

        val rawMac = firstNonBlank(
            detail?.optString("mac"),
            detail?.optString("macAddress"),
            detail?.optString("mac_address"),
            device.optString("mac"),
            device.optString("macAddress"),
            root.optString("mac"),
            root.optString("macAddress")
        )
        if (rawMac.isBlank()) return null
        val normMac = XiaomiWearProtoCodec.normalizeBluetoothMac(rawMac)
            ?: rawMac.trim().replace('-', ':').uppercase(Locale.ROOT)
                .takeIf { MAC_SUFFIX_REGEX.matches(it) }
            ?: return null

        val name = firstNonBlank(
            device.optString("name"),
            root.optString("name"),
            product?.optString("productName"),
            "小米穿戴设备"
        )
        val model = firstNonBlank(
            device.optString("model"),
            root.optString("model"),
            product?.optString("model")
        )
        val fw = firstNonBlank(
            detail?.optString("fw_ver"),
            detail?.optString("fwVer"),
            detail?.optString("firmwareVersion"),
            device.optString("firmwareVersion")
        )
        val sn = firstNonBlank(
            detail?.optString("sn"),
            detail?.optString("serialNumber"),
            device.optString("sn"),
            root.optString("sn")
        )
        return XiaomiCloudWearable(
            name = name,
            model = model,
            mac = normMac,
            authKey = authKey,
            firmwareVersion = fw,
            serialNumber = sn
        )
    }

    private fun scanWearableObjectsInText(source: String): List<XiaomiCloudWearable> {
        val found = mutableListOf<XiaomiCloudWearable>()
        var start = -1
        var depth = 0
        var inStr = false
        var esc = false

        for (i in source.indices) {
            val ch = source[i]
            if (start < 0) {
                if (ch == '{') {
                    start = i
                    depth = 1
                    inStr = false
                    esc = false
                }
                continue
            }
            if (inStr) {
                if (esc) {
                    esc = false
                } else if (ch == '\\') {
                    esc = true
                } else if (ch == '"') {
                    inStr = false
                }
                continue
            }
            when (ch) {
                '"' -> inStr = true
                '{' -> depth++
                '}' -> {
                    depth--
                    if (depth == 0) {
                        val len = i + 1 - start
                        if (len in 24..524288) {
                            val frag = source.substring(start, i + 1)
                            if (frag.contains("encrypt_key") || frag.contains("auth_key") || frag.contains("encryptKey")) {
                                runCatching {
                                    visitJsonForWearables(JSONObject(frag), found)
                                }
                            }
                        }
                        start = -1
                    }
                }
            }
            if (start >= 0 && i - start > 524288) {
                start = -1
                depth = 0
                inStr = false
                esc = false
            }
        }
        return found
    }

    private fun visitJsonForWearables(node: Any?, out: MutableList<XiaomiCloudWearable>) {
        when (node) {
            is JSONObject -> {
                parseWearableJsonNode(node)?.let { out.add(it) }
                val keys = node.keys()
                while (keys.hasNext()) {
                    val k = keys.next()
                    visitJsonForWearables(node.opt(k), out)
                }
            }
            is JSONArray -> {
                for (i in 0 until node.length()) {
                    visitJsonForWearables(node.opt(i), out)
                }
            }
        }
    }

    fun resolveWearableMac(rawMac: String, knownAddresses: Iterable<String>): String? {
        XiaomiWearProtoCodec.normalizeBluetoothMac(rawMac)?.let { return it }
        val trimmed = rawMac.trim()
        if (!MAC_SUFFIX_REGEX.matches(trimmed)) return null
        val suffixHex = trimmed.replace(":", "").replace("-", "").uppercase(Locale.ROOT)
        val matches = LinkedHashSet<String>()
        for (addr in knownAddresses) {
            val norm = XiaomiWearProtoCodec.normalizeBluetoothMac(addr) ?: continue
            if (norm.replace(":", "").endsWith(suffixHex)) {
                matches.add(norm)
            }
        }
        return if (matches.size == 1) matches.first() else null
    }

    private fun deduplicateWearables(items: List<XiaomiCloudWearable>): List<XiaomiCloudWearable> {
        val byKey = LinkedHashMap<String, XiaomiCloudWearable>()
        for (dev in items) {
            val id = "${dev.authKey}|${dev.serialNumber.ifBlank { dev.model }}"
            val existing = byKey[id]
            if (existing == null || (!existing.hasCompleteMacAndKey && dev.hasCompleteMacAndKey)) {
                byKey[id] = dev
            }
        }
        return byKey.values.sortedWith(
            compareByDescending<XiaomiCloudWearable> { it.isBand9Pro }
                .thenByDescending { it.hasCompleteMacAndKey }
        )
    }

    private fun generateCloudNonce(millis: Long): String {
        val rnd = ByteArray(8)
        SecureRandom().nextBytes(rnd)
        val minutes = (millis / 60000L).toInt()
        val buf = ByteArray(12)
        System.arraycopy(rnd, 0, buf, 0, 8)
        buf[8] = ((minutes ushr 24) and 0xFF).toByte()
        buf[9] = ((minutes ushr 16) and 0xFF).toByte()
        buf[10] = ((minutes ushr 8) and 0xFF).toByte()
        buf[11] = (minutes and 0xFF).toByte()
        return b64Encode(buf)
    }

    fun computeSignedNonce(ssecurityBase64: String, nonceBase64: String): String {
        val ssec = b64Decode(ssecurityBase64)
        val n = b64Decode(nonceBase64)
        val md = MessageDigest.getInstance("SHA-256")
        md.update(ssec)
        md.update(n)
        return b64Encode(md.digest())
    }

    fun computeCloudSha1Signature(
        method: String,
        path: String,
        signedNonce: String,
        params: Map<String, String>
    ): String {
        val pieces = ArrayList<String>(params.size + 3)
        pieces.add(method.uppercase(Locale.ROOT))
        pieces.add(path)
        for (k in params.keys.sorted()) {
            pieces.add("$k=${params[k]}")
        }
        pieces.add(signedNonce)
        val joined = pieces.joinToString("&")
        val sha1 = MessageDigest.getInstance("SHA-1").digest(joined.toByteArray(StandardCharsets.UTF_8))
        return b64Encode(sha1)
    }

    class Rc4Drop1024(key: ByteArray) {
        private val s = IntArray(256) { it }
        private var i = 0
        private var j = 0

        init {
            var jj = 0
            for (n in 0 until 256) {
                jj = (jj + s[n] + (key[n % key.size].toInt() and 0xFF)) and 0xFF
                val tmp = s[n]
                s[n] = s[jj]
                s[jj] = tmp
            }
            repeat(1024) { nextByte() }
        }

        private fun nextByte(): Int {
            i = (i + 1) and 0xFF
            j = (j + s[i]) and 0xFF
            val tmp = s[i]
            s[i] = s[j]
            s[j] = tmp
            return s[(s[i] + s[j]) and 0xFF]
        }

        fun crypt(data: ByteArray): ByteArray {
            val out = ByteArray(data.size)
            for (idx in data.indices) {
                out[idx] = ((data[idx].toInt() and 0xFF) xor nextByte()).toByte()
            }
            return out
        }
    }

    private fun stripXiaomiJsonPrefix(raw: String): JSONObject {
        val trimmed = raw.trim()
        val body = if (trimmed.startsWith("&&&START&&&")) {
            trimmed.removePrefix("&&&START&&&").trim()
        } else {
            trimmed
        }
        return JSONObject(body)
    }

    private fun randomLettersDeviceId(): String {
        val chars = "abcdefghijklmnopqrstuvwxyz"
        val rnd = SecureRandom()
        return buildString(6) {
            repeat(6) { append(chars[rnd.nextInt(chars.length)]) }
        }
    }

    private fun parseCookieHeaderInto(cookieHeader: String?, target: MutableMap<String, String>) {
        if (cookieHeader.isNullOrBlank()) return
        for (part in cookieHeader.split(';')) {
            val p = part.trim()
            val eq = p.indexOf('=')
            if (eq <= 0) continue
            val k = p.substring(0, eq).trim()
            val v = p.substring(eq + 1).trim()
            if (k.isNotEmpty() && v.isNotEmpty()) {
                target[k] = v
            }
        }
    }

    private fun mergeSetCookies(headers: Headers, target: MutableMap<String, String>) {
        for (sc in headers.values("Set-Cookie")) {
            val firstPair = sc.substringBefore(';').trim()
            val eq = firstPair.indexOf('=')
            if (eq <= 0) continue
            val rawName = firstPair.substring(0, eq).trim()
            val value = firstPair.substring(eq + 1).trim()
            if (value.isEmpty() || value.equals("EXPIRED", ignoreCase = true)) continue
            target[rawName] = value
            if (rawName.endsWith("_serviceToken")) target["serviceToken"] = value
            if (rawName.endsWith("_passToken")) target["passToken"] = value
        }
    }

    private fun formatCookieHeader(cookies: Map<String, String>): String =
        cookies.entries.joinToString("; ") { "${it.key}=${it.value}" }

    private fun firstNonBlank(vararg values: String?): String {
        for (v in values) {
            val t = v?.trim().orEmpty()
            if (t.isNotEmpty() && !t.equals("null", ignoreCase = true)) return t
        }
        return ""
    }

    private fun readBoundedBytes(input: java.io.InputStream, maxBytes: Int): ByteArray {
        val out = ByteArrayOutputStream()
        val buf = ByteArray(32 * 1024)
        var total = 0
        while (true) {
            val r = input.read(buf)
            if (r < 0) break
            total += r
            if (total > maxBytes) throw IllegalArgumentException("日志文件超过大小上限 (${maxBytes / (1024 * 1024)}MB)")
            out.write(buf, 0, r)
        }
        return out.toByteArray()
    }

    private fun dp(context: Context, v: Int): Int =
        (v * context.resources.displayMetrics.density).toInt()
}
