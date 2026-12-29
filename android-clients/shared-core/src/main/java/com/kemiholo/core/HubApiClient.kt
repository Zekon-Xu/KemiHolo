package com.kemiholo.core

import android.net.http.SslCertificate
import android.os.Build
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.net.URI
import java.net.URLEncoder
import java.security.KeyStore
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.cert.CertificateException
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManager
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509TrustManager

data class HubNodeItem(
    val id: String,
    val name: String,
    val online: Boolean,
    val lsConnected: Boolean,
    val activeCount: Int,
    val archivedCount: Int
)

data class HubQuotaBucket(
    val shortLabel: String,
    val zhLabel: String,
    val resetText: String,
    val remainingPercent: Int,
    val tier: String,
    val resetTime: String = ""
)

data class HubQuotaGroup(
    val groupId: String,
    val title: String,
    val zhSubtitle: String,
    val buckets: List<HubQuotaBucket>
)

data class HubSessionItem(
    val id: String,
    val title: String,
    val summary: String,
    val deviceId: String,
    val deviceName: String,
    val archived: Boolean,
    val runState: String,
    val activityState: String,
    val activityIcon: String,
    val activityLabel: String,
    val subagentCount: Int,
    val updateTime: String
)

data class HubDashboardSnapshot(
    val ok: Boolean,
    val hubConnected: Boolean,
    val online: Boolean,
    val planName: String?,
    val quotaSourceDevice: String?,
    val petState: String,
    val totalSubagents: Int,
    val nodes: List<HubNodeItem>,
    val quotaGroups: List<HubQuotaGroup>,
    val sessions: List<HubSessionItem>,
    val error: String? = null
)

data class HubThreadMessage(
    val role: String,
    val text: String,
    val timestamp: String
)

data class HubThreadDetail(
    val ok: Boolean,
    val convId: String,
    val title: String,
    val deviceId: String,
    val deviceName: String,
    val runState: String,
    val messages: List<HubThreadMessage>,
    val error: String? = null
)

data class HubTestResult(
    val ok: Boolean,
    val authRequired: Boolean,
    val resolvedUrl: String,
    val onlineNodeCount: Int,
    val sessionCount: Int,
    val certSha256: String,
    val error: String? = null
)

data class ProxyHttpResult(
    val statusCode: Int,
    val contentType: String,
    val bodyBytes: ByteArray,
    val error: String? = null
)

class HubApiClient(private val prefs: HoloPrefsStore) {

    private val sessionDeviceCache = ConcurrentHashMap<String, String>()
    private val deviceNameToIdCache = ConcurrentHashMap<String, String>()

    @Volatile
    private var cachedQuotaGroupsForReset: JSONArray? = null

    @Volatile
    private var cachedQuotaGroupsFetchedAtMs: Long = 0L

    @Volatile
    private var lastCompactSnapshotCache: JSONObject? = null

    @Volatile
    private var lastCompactSnapshotAtMs: Long = 0L

    @Volatile
    private var cachedHostKey: String = ""

    @Volatile
    private var cachedClient: OkHttpClient? = null

    @Volatile
    var lastReachable: Boolean = false
        private set

    @Volatile
    var lastObservedCertSha256: String = ""
        private set

    private val platformTrustManager: X509TrustManager by lazy {
        val tmf = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm())
        tmf.init(null as KeyStore?)
        tmf.trustManagers.filterIsInstance<X509TrustManager>().first()
    }

    private fun buildPinnedTofuClient(allowedHost: String): OkHttpClient {
        val normalizedHost = allowedHost.trim().lowercase()
        val trustManager = object : X509TrustManager {
            override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) {
                platformTrustManager.checkClientTrusted(chain, authType)
            }

            override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {
                if (chain.isNullOrEmpty()) {
                    throw CertificateException("Empty server certificate chain")
                }
                if (normalizedHost.isBlank()) {
                    platformTrustManager.checkServerTrusted(chain, authType)
                    return
                }
                val leaf = chain[0]
                val sha256 = computeCertSha256(leaf)
                lastObservedCertSha256 = sha256

                // First try standard CA verification; if self-signed LAN cert, apply Host-Pinned TOFU
                try {
                    platformTrustManager.checkServerTrusted(chain, authType)
                    return
                } catch (_: CertificateException) {
                    val pinned = prefs.getTrustedCertSha256(normalizedHost)
                    if (pinned.isBlank()) {
                        prefs.setTrustedCertSha256(normalizedHost, sha256)
                        return
                    }
                    if (pinned.equals(sha256, ignoreCase = true)) {
                        return
                    }
                    throw CertificateException("中枢自签 TLS 证书指纹已变化，请在服务器连接设置中点击「重置证书信任」后重试")
                }
            }

            override fun getAcceptedIssuers(): Array<X509Certificate> =
                platformTrustManager.acceptedIssuers
        }

        val sslContext = SSLContext.getInstance("TLS")
        sslContext.init(null, arrayOf<TrustManager>(trustManager), SecureRandom())

        return OkHttpClient.Builder()
            .sslSocketFactory(sslContext.socketFactory, trustManager)
            .hostnameVerifier { hostname, session ->
                if (normalizedHost.isNotBlank() && hostname.equals(normalizedHost, ignoreCase = true)) {
                    true
                } else {
                    HttpsURLConnection.getDefaultHostnameVerifier().verify(hostname, session)
                }
            }
            .connectTimeout(5, TimeUnit.SECONDS)
            .readTimeout(15, TimeUnit.SECONDS)
            .writeTimeout(25, TimeUnit.SECONDS)
            .build()
    }

    fun getClient(): OkHttpClient {
        val host = prefs.configuredHubHost()
        val pinFingerprint = prefs.getTrustedCertSha256(host)
        val key = "$host|$pinFingerprint"
        val existing = cachedClient
        if (existing != null && cachedHostKey == key) {
            return existing
        }
        val created = buildPinnedTofuClient(host)
        cachedHostKey = key
        cachedClient = created
        return created
    }

    /**
     * Host-pinned TOFU check for Android [android.webkit.WebViewClient.onReceivedSslError].
     * Strictly accepts self-signed certificates ONLY for the user-configured Hub host!
     */
    fun verifyOrTrustWebViewSsl(requestUrl: String?, sslCert: SslCertificate?): Boolean {
        val configuredHost = prefs.configuredHubHost()
        if (configuredHost.isBlank() || requestUrl.isNullOrBlank() || sslCert == null) {
            return false
        }
        val reqHost = try {
            URI(requestUrl).host?.lowercase().orEmpty()
        } catch (_: Throwable) {
            ""
        }
        if (reqHost != configuredHost) {
            return false
        }

        val x509 = extractX509FromSslCertificate(sslCert) ?: return false
        val sha256 = computeCertSha256(x509)
        lastObservedCertSha256 = sha256
        val pinned = prefs.getTrustedCertSha256(configuredHost)
        if (pinned.isBlank()) {
            prefs.setTrustedCertSha256(configuredHost, sha256)
            return true
        }
        return pinned.equals(sha256, ignoreCase = true)
    }

    fun testHubConnection(
        rawUrlInput: String,
        pinInput: String,
        resetTofuFirst: Boolean = false
    ): HubTestResult {
        val normalized = HoloPrefsStore.normalizeHubUrl(rawUrlInput)
        if (normalized.isBlank()) {
            return HubTestResult(
                ok = false,
                authRequired = false,
                resolvedUrl = "",
                onlineNodeCount = 0,
                sessionCount = 0,
                certSha256 = "",
                error = "请输入中枢服务器地址（例如 https://hub-host:19541）"
            )
        }

        val candidates = mutableListOf(normalized)
        // If user entered bare host:port without scheme and server happens to run plain HTTP on LAN
        if (!rawUrlInput.trim().startsWith("http://", true) &&
            !rawUrlInput.trim().startsWith("https://", true) &&
            normalized.startsWith("https://", true)
        ) {
            candidates.add("http://" + normalized.removePrefix("https://"))
        }

        var lastErr = "无法连接到服务器"
        for (candidate in candidates) {
            val host = try {
                URI(candidate).host?.lowercase().orEmpty()
            } catch (_: Throwable) {
                ""
            }
            if (host.isBlank()) {
                return HubTestResult(false, false, candidate, 0, 0, "", "服务器地址格式无效")
            }
            if (resetTofuFirst) {
                prefs.clearTrustedCertForHost(host)
            }
            lastObservedCertSha256 = ""
            val tempClient = buildPinnedTofuClient(host)
            val reqBuilder = Request.Builder()
                .url("$candidate/api/sessions")
                .get()
            if (pinInput.isNotBlank()) {
                reqBuilder.header("X-Remote-Pin", pinInput.trim())
            }
            try {
                val foundResult: HubTestResult? = tempClient.newCall(reqBuilder.build()).execute().use { resp ->
                    val bodyStr = resp.body?.string().orEmpty()
                    val json = try {
                        JSONObject(bodyStr)
                    } catch (_: Throwable) {
                        JSONObject()
                    }
                    if (resp.code == 401) {
                        HubTestResult(
                            ok = false,
                            authRequired = true,
                            resolvedUrl = candidate,
                            onlineNodeCount = 0,
                            sessionCount = 0,
                            certSha256 = lastObservedCertSha256,
                            error = "中枢已连通，但需要有效的访问 PIN 密钥 (HTTP 401)"
                        )
                    } else if (!resp.isSuccessful || !json.optBoolean("ok", false)) {
                        lastErr = json.optString("error").ifBlank { "HTTP ${resp.code}" }
                        null
                    } else {
                        val nodes = json.optJSONArray("nodes") ?: JSONArray()
                        var onlineNodes = 0
                        for (i in 0 until nodes.length()) {
                            if (nodes.optJSONObject(i)?.optBoolean("online", false) == true) {
                                onlineNodes++
                            }
                        }
                        val sessions = json.optJSONArray("sessions") ?: JSONArray()
                        HubTestResult(
                            ok = true,
                            authRequired = false,
                            resolvedUrl = candidate,
                            onlineNodeCount = onlineNodes,
                            sessionCount = sessions.length(),
                            certSha256 = lastObservedCertSha256
                        )
                    }
                }
                if (foundResult != null) {
                    return foundResult
                }
            } catch (e: Throwable) {
                lastErr = e.message ?: "网络连接失败"
            }
        }

        return HubTestResult(
            ok = false,
            authRequired = false,
            resolvedUrl = normalized,
            onlineNodeCount = 0,
            sessionCount = 0,
            certSha256 = lastObservedCertSha256,
            error = lastErr
        )
    }

    fun proxyRequest(
        method: String,
        pathAndQuery: String,
        headers: Map<String, String> = emptyMap(),
        bodyBytes: ByteArray? = null
    ): ProxyHttpResult {
        if (!prefs.isHubConfigured) {
            return ProxyHttpResult(
                statusCode = 503,
                contentType = "application/json; charset=utf-8",
                bodyBytes = """{"ok":false,"offline":true,"error":"当前处于离线手办律动模式"}""".toByteArray(),
                error = "offline"
            )
        }
        val base = prefs.hubUrl
        val cleanPath = if (pathAndQuery.startsWith("/")) pathAndQuery else "/$pathAndQuery"
        val targetUrl = "$base$cleanPath"

        val upperMethod = method.uppercase()
        val contentTypeStr = headers.entries.firstOrNull { it.key.equals("Content-Type", true) }?.value
            ?: "application/json; charset=utf-8"
        val reqBody: RequestBody? = when (upperMethod) {
            "GET", "HEAD" -> null
            else -> (bodyBytes ?: ByteArray(0)).toRequestBody(contentTypeStr.toMediaTypeOrNull())
        }

        val builder = Request.Builder()
            .url(targetUrl)
            .method(upperMethod, reqBody)

        var hasPinHeader = false
        for ((k, v) in headers) {
            if (k.equals("Host", true) || k.equals("Origin", true) || k.equals("Referer", true)) continue
            if (k.equals("X-Remote-Pin", true) && v.isNotBlank()) {
                hasPinHeader = true
            }
            builder.header(k, v)
        }
        if (!hasPinHeader && prefs.hubPin.isNotBlank()) {
            builder.header("X-Remote-Pin", prefs.hubPin)
        }

        return try {
            getClient().newCall(builder.build()).execute().use { resp ->
                lastReachable = true
                val ct = resp.header("Content-Type") ?: "application/json; charset=utf-8"
                val bytes = resp.body?.bytes() ?: ByteArray(0)
                ProxyHttpResult(resp.code, ct, bytes)
            }
        } catch (e: Throwable) {
            lastReachable = false
            val msg = JSONObject.quote(e.message ?: "连接中枢失败")
            ProxyHttpResult(
                statusCode = 502,
                contentType = "application/json; charset=utf-8",
                bodyBytes = """{"ok":false,"offline":true,"error":$msg}""".toByteArray(),
                error = e.message
            )
        }
    }

    fun fetchDashboardSnapshot(): HubDashboardSnapshot {
        if (!prefs.isHubConfigured) {
            return HubDashboardSnapshot(
                ok = false,
                hubConnected = false,
                online = false,
                planName = null,
                quotaSourceDevice = null,
                petState = "idle",
                totalSubagents = 0,
                nodes = emptyList(),
                quotaGroups = emptyList(),
                sessions = emptyList(),
                error = "未配置中枢服务器（离线手办模式）"
            )
        }

        val res = proxyRequest("GET", "/api/sessions?includeArchived=1")
        if (res.statusCode !in 200..299) {
            val errJson = try {
                JSONObject(String(res.bodyBytes, Charsets.UTF_8)).optString("error")
            } catch (_: Throwable) {
                ""
            }
            return HubDashboardSnapshot(
                ok = false,
                hubConnected = false,
                online = false,
                planName = null,
                quotaSourceDevice = null,
                petState = "idle",
                totalSubagents = 0,
                nodes = emptyList(),
                quotaGroups = emptyList(),
                sessions = emptyList(),
                error = errJson.ifBlank { "HTTP ${res.statusCode}" }
            )
        }

        return try {
            val root = JSONObject(String(res.bodyBytes, Charsets.UTF_8))
            val nodesArr = root.optJSONArray("nodes") ?: JSONArray()
            val nodes = mutableListOf<HubNodeItem>()
            var anyNodeOnline = false
            for (i in 0 until nodesArr.length()) {
                val n = nodesArr.optJSONObject(i) ?: continue
                val id = n.optString("id", "local")
                val name = n.optString("name", id)
                val online = n.optBoolean("online", false)
                val lsConn = n.optBoolean("lsConnected", false)
                if (online) anyNodeOnline = true
                deviceNameToIdCache[name] = id
                deviceNameToIdCache[name.lowercase()] = id
                deviceNameToIdCache[id] = id
                nodes.add(
                    HubNodeItem(
                        id = id,
                        name = name,
                        online = online,
                        lsConnected = lsConn,
                        activeCount = n.optInt("activeSessionCount", 0),
                        archivedCount = n.optInt("archivedCount", 0)
                    )
                )
            }

            val quotaArr = root.optJSONArray("quotaGroups") ?: JSONArray()
            if (quotaArr.length() > 0) {
                cachedQuotaGroupsForReset = quotaArr
                cachedQuotaGroupsFetchedAtMs = System.currentTimeMillis()
            }
            val quotaGroups = mutableListOf<HubQuotaGroup>()
            for (i in 0 until quotaArr.length()) {
                val g = quotaArr.optJSONObject(i) ?: continue
                val bArr = g.optJSONArray("buckets") ?: JSONArray()
                val buckets = mutableListOf<HubQuotaBucket>()
                for (j in 0 until bArr.length()) {
                    val b = bArr.optJSONObject(j) ?: continue
                    val pct = b.optInt("remainingPercent", 0).coerceIn(0, 100)
                    val tier = b.optString("tier").ifBlank {
                        when {
                            pct > 50 -> "high"
                            pct >= 20 -> "medium"
                            else -> "low"
                        }
                    }
                    val rawResetTime = b.optString("resetTime").takeIf { it != "null" }.orEmpty()
                    buckets.add(
                        HubQuotaBucket(
                            shortLabel = b.optString("shortLabel"),
                            zhLabel = b.optString("zhLabel"),
                            resetText = b.optString("resetText"),
                            remainingPercent = pct,
                            tier = tier,
                            resetTime = rawResetTime
                        )
                    )
                }
                quotaGroups.add(
                    HubQuotaGroup(
                        groupId = g.optString("groupId", "group_$i"),
                        title = g.optString("title", "AI Quota"),
                        zhSubtitle = g.optString("zhSubtitle"),
                        buckets = buckets
                    )
                )
            }

            val sessArr = root.optJSONArray("sessions") ?: JSONArray()
            val sessions = mutableListOf<HubSessionItem>()
            var dominantPetState = "idle"
            var totalSubagents = 0

            for (i in 0 until sessArr.length()) {
                val s = sessArr.optJSONObject(i) ?: continue
                val id = s.optString("id")
                if (id.isBlank()) continue
                val devId = s.optString("deviceId", "local")
                val devName = s.optString("deviceName", devId)
                sessionDeviceCache[id] = devId
                deviceNameToIdCache[devName] = devId
                deviceNameToIdCache[devName.lowercase()] = devId

                val archived = s.optBoolean("archived", false)
                val runState = s.optString("runState", "RUN_STATE_IDLE")
                val liveAct = s.optJSONObject("liveActivity")
                val subCount = maxOf(
                    s.optInt("subagentCount", 0),
                    liveAct?.optInt("subagentCount", 0) ?: 0
                )
                var rawActState = liveAct?.optString("state").orEmpty()
                if (rawActState == "celebrate") {
                    val updatedIso = liveAct?.optString("updatedAt").orEmpty()
                    val updatedMs = parseIsoTimestampMs(updatedIso)
                    if (updatedMs > 0L && System.currentTimeMillis() - updatedMs >= 5500L) {
                        rawActState = ""
                    }
                }
                val actState = when {
                    subCount > 0 && rawActState != "waiting_input" -> "subagents"
                    rawActState.isNotBlank() -> rawActState
                    runState == "RUN_STATE_RUNNING" -> "thinking"
                    else -> "idle"
                }
                val actIcon = liveAct?.optString("icon").orEmpty().ifBlank {
                    when (actState) {
                        "subagents" -> "🪐"
                        "thinking", "working" -> "✦"
                        "waiting_input" -> "❓"
                        "error" -> "❗"
                        "celebrate" -> "🎉"
                        else -> "✨"
                    }
                }
                val actLabel = liveAct?.optString("label").orEmpty().ifBlank {
                    when (actState) {
                        "subagents" -> "${subCount}子代理协作"
                        "thinking" -> "思考中"
                        "working" -> "输出执行"
                        "waiting_input" -> "等待确认"
                        "error" -> "报错异常"
                        "celebrate" -> "任务完成"
                        else -> "空闲"
                    }
                }

                if (!archived) {
                    totalSubagents += subCount
                    if (actState == "waiting_input") {
                        dominantPetState = "waiting_input"
                    } else if (dominantPetState != "waiting_input") {
                        if (totalSubagents > 0) {
                            dominantPetState = "subagents"
                        } else if (dominantPetState == "idle" && actState != "idle") {
                            dominantPetState = actState
                        }
                    }
                }

                sessions.add(
                    HubSessionItem(
                        id = id,
                        title = s.optString("title", "未命名会话"),
                        summary = stripRoleCardPrefix(s.optString("summary")),
                        deviceId = devId,
                        deviceName = devName,
                        archived = archived,
                        runState = runState,
                        activityState = actState,
                        activityIcon = actIcon,
                        activityLabel = actLabel,
                        subagentCount = subCount,
                        updateTime = s.optString("updateTime")
                    )
                )
            }

            HubDashboardSnapshot(
                ok = true,
                hubConnected = true,
                online = anyNodeOnline,
                planName = root.optString("planName").takeIf { it.isNotBlank() && it != "null" },
                quotaSourceDevice = root.optString("quotaSourceDevice").takeIf { it.isNotBlank() && it != "null" },
                petState = dominantPetState,
                totalSubagents = totalSubagents,
                nodes = nodes,
                quotaGroups = quotaGroups,
                sessions = sessions
            )
        } catch (e: Throwable) {
            HubDashboardSnapshot(
                ok = false,
                hubConnected = false,
                online = false,
                planName = null,
                quotaSourceDevice = null,
                petState = "idle",
                totalSubagents = 0,
                nodes = emptyList(),
                quotaGroups = emptyList(),
                sessions = emptyList(),
                error = e.message ?: "解析中枢数据失败"
            )
        }
    }

    /**
     * Ultra-slim `< 240B` QUOTA JSON payload for Xiaomi Smart Band 9 Pro Single-Page Quota Edition:
     * `{"type":"QUOTA","ok":1,"devs":3,"st":"subagents","sub":2,"g5":37,"gw":56,"c5":100,"cw":33,"bat":86,"top":"[性能本] 裸眼3D显示器项目"}`
     */
    fun fetchBandQuotaFast(): JSONObject {
        val snap = fetchBandCompactSnapshotFast(includeArchived = false)
        return buildBandQuotaJsonFromSnapshot(snap)
    }

    fun getRecentCompactSnapshotOrFetch(maxAgeMs: Long = 15_000L): JSONObject {
        val cached = lastCompactSnapshotCache
        val now = System.currentTimeMillis()
        if (cached != null && now - lastCompactSnapshotAtMs <= maxAgeMs) {
            try {
                return JSONObject(cached.toString())
            } catch (_: Throwable) {
            }
        }
        return fetchBandCompactSnapshotFast(includeArchived = false)
    }

    fun buildBandQuotaJsonFromSnapshot(snap: JSONObject): JSONObject =
        Companion.buildBandQuotaJson(snap)

    private fun enrichCompactQuotasFromSessionsIfMissing(quotasArr: JSONArray?) {
        if (quotasArr == null || quotasArr.length() == 0 || !prefs.isHubConfigured) return
        var hasAnyResetInfo = false
        for (i in 0 until quotasArr.length()) {
            val q = quotasArr.optJSONObject(i) ?: continue
            val hasTime = q.optString("h5ResetTime").takeIf { it != "null" }?.isNotBlank() == true ||
                q.optString("wResetTime").takeIf { it != "null" }?.isNotBlank() == true
            val hasTxt = q.optString("h5ResetText").isNotBlank() || q.optString("wResetText").isNotBlank()
            if (hasTime || hasTxt) {
                hasAnyResetInfo = true
                break
            }
        }
        if (hasAnyResetInfo) return

        val now = System.currentTimeMillis()
        var groups = cachedQuotaGroupsForReset
        if (groups == null || now - cachedQuotaGroupsFetchedAtMs > 30_000L) {
            val sessRes = proxyRequest("GET", "/api/sessions")
            if (sessRes.statusCode in 200..299) {
                try {
                    val root = JSONObject(String(sessRes.bodyBytes, Charsets.UTF_8))
                    val fetched = root.optJSONArray("quotaGroups")
                    if (fetched != null && fetched.length() > 0) {
                        groups = fetched
                        cachedQuotaGroupsForReset = fetched
                        cachedQuotaGroupsFetchedAtMs = now
                    }
                } catch (_: Throwable) {
                }
            }
        }
        if (groups == null) return

        for (i in 0 until quotasArr.length()) {
            val q = quotasArr.optJSONObject(i) ?: continue
            val qName = q.optString("name").lowercase()
            for (gIdx in 0 until groups.length()) {
                val grp = groups.optJSONObject(gIdx) ?: continue
                val gId = grp.optString("groupId").lowercase()
                val gTitle = grp.optString("title").lowercase()
                val isGemGrp = gId == "gemini" || gTitle.contains("gemini")
                val isClaudeGrp = !isGemGrp && (gId.contains("claude") || gTitle.contains("claude") || gTitle.contains("gpt"))
                val matches = (qName.contains("gemini") && isGemGrp) ||
                    ((qName.contains("claude") || qName.contains("gpt")) && isClaudeGrp)
                if (!matches) continue

                val bArr = grp.optJSONArray("buckets") ?: continue
                for (bIdx in 0 until bArr.length()) {
                    val b = bArr.optJSONObject(bIdx) ?: continue
                    val win = "${b.optString("window")} ${b.optString("bucketId")} ${b.optString("shortLabel")}".lowercase()
                    val rTime = b.optString("resetTime").takeIf { it != "null" }.orEmpty()
                    val rText = b.optString("resetText").takeIf { it != "null" }.orEmpty()
                    if (win.contains("5h") || win.contains("hour")) {
                        if (rTime.isNotBlank()) q.put("h5ResetTime", rTime)
                        if (rText.isNotBlank()) q.put("h5ResetText", rText)
                    } else if (win.contains("week")) {
                        if (rTime.isNotBlank()) q.put("wResetTime", rTime)
                        if (rText.isNotBlank()) q.put("wResetText", rText)
                    }
                }
            }
        }
    }

    /**
     * Builds the exact compact SNAPSHOT JSON payload for Xiaomi Smart Band 9 Pro `@system.interconnect`.
     * Prefers the <4KB `/api/wear/compact-snapshot` fast-path endpoint on Hub, falling back cleanly
     * to local aggregation from `/api/sessions` if talking to an older Hub version.
     */
    fun fetchBandCompactSnapshotFast(includeArchived: Boolean = true): JSONObject {
        if (!prefs.isHubConfigured) {
            return buildBandCompactSnapshotJson(fetchDashboardSnapshot(), includeArchived)
        }
        val archLimit = if (includeArchived) 10 else 0
        val fastRes = proxyRequest("GET", "/api/wear/compact-snapshot?activeLimit=12&archivedLimit=$archLimit")
        if (fastRes.statusCode in 200..299) {
            try {
                val obj = JSONObject(String(fastRes.bodyBytes, Charsets.UTF_8))
                if (obj.optBoolean("ok", false)) {
                    obj.put("type", "SNAPSHOT")
                    obj.put("hubConnected", true)
                    if (!obj.has("online")) {
                        obj.put("online", obj.optInt("onlineDevicesCount", 0) > 0)
                    }
                    // Guarantee multi-session subagentCount sum across all active conversations
                    val actArr = obj.optJSONArray("active")
                    if (actArr != null) {
                        var summedSubs = 0
                        for (i in 0 until actArr.length()) {
                            summedSubs += actArr.optJSONObject(i)?.optInt("sub", 0)?.coerceAtLeast(0) ?: 0
                        }
                        if (summedSubs > obj.optInt("subagents", 0)) {
                            obj.put("subagents", summedSubs)
                        }
                    }
                    val quotasArr = obj.optJSONArray("quotas")
                    enrichCompactQuotasFromSessionsIfMissing(quotasArr)
                    populateFormattedResetLabelsOnQuotas(quotasArr)
                    lastCompactSnapshotCache = JSONObject(obj.toString())
                    lastCompactSnapshotAtMs = System.currentTimeMillis()
                    return obj
                }
            } catch (_: Throwable) {
            }
        }
        return buildBandCompactSnapshotJson(fetchDashboardSnapshot(), includeArchived)
    }

    fun fetchBandThreadFast(convId: String, deviceHint: String?, limit: Int = 4): JSONObject {
        if (!prefs.isHubConfigured) {
            return JSONObject()
                .put("type", "THREAD")
                .put("convId", convId)
                .put("title", "离线模式")
                .put("dev", deviceHint.orEmpty())
                .put("runState", "idle")
                .put("msgs", JSONArray())
        }
        val encId = URLEncoder.encode(convId, "UTF-8")
        val encDev = URLEncoder.encode(deviceHint?.trim().orEmpty().ifBlank { resolveDeviceId(deviceHint, convId) }, "UTF-8")
        val fastRes = proxyRequest("GET", "/api/wear/thread?conversationId=$encId&targetDevice=$encDev&limit=$limit")
        if (fastRes.statusCode in 200..299) {
            try {
                val obj = JSONObject(String(fastRes.bodyBytes, Charsets.UTF_8))
                if (obj.optBoolean("ok", false)) {
                    obj.put("type", "THREAD")
                    return obj
                }
            } catch (_: Throwable) {
            }
        }
        return buildBandThreadJson(fetchSessionThread(convId, deviceHint, fresh = true), limit)
    }

    fun buildBandCompactSnapshotJson(
        snapshot: HubDashboardSnapshot = fetchDashboardSnapshot(),
        includeArchived: Boolean = true
    ): JSONObject {
        val out = JSONObject()
        out.put("type", "SNAPSHOT")
        out.put("online", snapshot.online)
        out.put("hubConnected", snapshot.hubConnected)
        out.put("petState", snapshot.petState)
        out.put("subagents", snapshot.totalSubagents)

        val quotasArr = JSONArray()
        for (grp in snapshot.quotaGroups) {
            var weeklyPct = 100
            var h5Pct = 100
            var wResetTime = ""
            var h5ResetTime = ""
            var wResetText = ""
            var h5ResetText = ""
            for (b in grp.buckets) {
                val lbl = "${b.shortLabel} ${b.zhLabel}".lowercase()
                if (lbl.contains("5h") || lbl.contains("5小时")) {
                    h5Pct = b.remainingPercent
                    h5ResetTime = b.resetTime
                    h5ResetText = b.resetText
                } else if (lbl.contains("week") || lbl.contains("周")) {
                    weeklyPct = b.remainingPercent
                    wResetTime = b.resetTime
                    wResetText = b.resetText
                }
            }
            if (grp.buckets.size == 1) {
                val only = grp.buckets[0]
                weeklyPct = only.remainingPercent
                h5Pct = only.remainingPercent
                wResetTime = only.resetTime
                wResetText = only.resetText
            }
            quotasArr.put(
                JSONObject()
                    .put("name", grp.title)
                    .put("w", weeklyPct)
                    .put("h5", h5Pct)
                    .put("wResetTime", wResetTime.ifBlank { JSONObject.NULL })
                    .put("h5ResetTime", h5ResetTime.ifBlank { JSONObject.NULL })
                    .put("wResetText", wResetText)
                    .put("h5ResetText", h5ResetText)
            )
        }
        populateFormattedResetLabelsOnQuotas(quotasArr)
        out.put("quotas", quotasArr)

        val devicesArr = JSONArray()
        for (n in snapshot.nodes) {
            devicesArr.put(
                JSONObject()
                    .put("id", n.id)
                    .put("name", n.name)
                    .put("online", n.online)
            )
        }
        out.put("devices", devicesArr)

        val activeArr = JSONArray()
        val archivedArr = JSONArray()
        for (s in snapshot.sessions) {
            if (!s.archived) {
                if (activeArr.length() < 24) {
                    activeArr.put(
                        JSONObject()
                            .put("id", s.id)
                            .put("title", s.title.take(42))
                            .put("dev", s.deviceName)
                            .put("devId", s.deviceId)
                            .put("st", s.activityState)
                            .put("sub", s.subagentCount)
                    )
                }
            } else if (includeArchived && archivedArr.length() < 24) {
                archivedArr.put(
                    JSONObject()
                        .put("id", s.id)
                        .put("title", s.title.take(42))
                        .put("dev", s.deviceName)
                        .put("devId", s.deviceId)
                )
            }
        }
        out.put("active", activeArr)
        out.put("archived", archivedArr)
        lastCompactSnapshotCache = JSONObject(out.toString())
        lastCompactSnapshotAtMs = System.currentTimeMillis()
        return out
    }

    fun resolveDeviceId(deviceHint: String?, convId: String? = null): String {
        val hint = deviceHint?.trim().orEmpty()
        if (hint.isNotBlank()) {
            deviceNameToIdCache[hint]?.let { return it }
            deviceNameToIdCache[hint.lowercase()]?.let { return it }
        }
        if (!convId.isNullOrBlank()) {
            sessionDeviceCache[convId]?.let { return it }
        }
        return hint.ifBlank { "local" }
    }

    fun fetchSessionThread(convId: String, deviceHint: String?, fresh: Boolean = true): HubThreadDetail {
        val resolvedDev = resolveDeviceId(deviceHint, convId)
        val encodedId = URLEncoder.encode(convId, "UTF-8")
        val encodedDev = URLEncoder.encode(resolvedDev, "UTF-8")
        val freshParam = if (fresh) "&fresh=1" else ""
        val res = proxyRequest("GET", "/api/sessions/$encodedId?device=$encodedDev$freshParam")

        if (res.statusCode !in 200..299) {
            return HubThreadDetail(
                ok = false,
                convId = convId,
                title = "会话",
                deviceId = resolvedDev,
                deviceName = deviceHint.orEmpty().ifBlank { resolvedDev },
                runState = "RUN_STATE_IDLE",
                messages = emptyList(),
                error = "HTTP ${res.statusCode}"
            )
        }

        return try {
            val root = JSONObject(String(res.bodyBytes, Charsets.UTF_8))
            val sess = root.optJSONObject("session") ?: JSONObject()
            val devId = sess.optString("deviceId", resolvedDev)
            val devName = sess.optString("deviceName", deviceHint.orEmpty().ifBlank { devId })
            sessionDeviceCache[convId] = devId
            deviceNameToIdCache[devName] = devId

            val rawMsgs = sess.optJSONArray("recentMessages") ?: JSONArray()
            val msgs = mutableListOf<HubThreadMessage>()
            for (i in 0 until rawMsgs.length()) {
                val m = rawMsgs.optJSONObject(i) ?: continue
                val cleanText = stripRoleCardPrefix(m.optString("text"))
                if (cleanText.isBlank()) continue
                msgs.add(
                    HubThreadMessage(
                        role = m.optString("role", "assistant"),
                        text = cleanText,
                        timestamp = m.optString("timestamp")
                    )
                )
            }
            HubThreadDetail(
                ok = true,
                convId = convId,
                title = sess.optString("title", "会话"),
                deviceId = devId,
                deviceName = devName,
                runState = sess.optString("runState", "RUN_STATE_IDLE"),
                messages = msgs
            )
        } catch (e: Throwable) {
            HubThreadDetail(
                ok = false,
                convId = convId,
                title = "会话",
                deviceId = resolvedDev,
                deviceName = resolvedDev,
                runState = "RUN_STATE_IDLE",
                messages = emptyList(),
                error = e.message
            )
        }
    }

    fun buildBandThreadJson(detail: HubThreadDetail, maxMessages: Int = 5): JSONObject {
        val tail = if (detail.messages.size > maxMessages) {
            detail.messages.takeLast(maxMessages)
        } else {
            detail.messages
        }
        val msgsArr = JSONArray()
        for (m in tail) {
            msgsArr.put(
                JSONObject()
                    .put("role", m.role)
                    .put("text", m.text.take(260))
            )
        }
        return JSONObject()
            .put("type", "THREAD")
            .put("convId", detail.convId)
            .put("title", detail.title.take(44))
            .put("dev", detail.deviceName)
            .put("devId", detail.deviceId)
            .put("runState", detail.runState)
            .put("msgs", msgsArr)
    }

    fun sendNewQuickAsk(
        text: String,
        family: String = "helium",
        effort: String = "medium",
        useRoleCard: Boolean = true,
        characterName: String = "流萤 3.0",
        targetDeviceHint: String = ""
    ): JSONObject {
        val resolvedModel = resolveQuickAskModelId(family, effort)
        val payload = JSONObject()
            .put("text", text.trim())
            .put("mode", "new_conversation")
            .put("model", resolvedModel)
            .put("useRoleCard", useRoleCard && !text.trim().startsWith("/"))
            .put("characterName", characterName)
            .put("tags", JSONArray().put("kemi-quick-ask").put("android-client"))
        if (targetDeviceHint.isNotBlank()) {
            payload.put("targetDevice", resolveDeviceId(targetDeviceHint))
        }

        val res = proxyRequest(
            method = "POST",
            pathAndQuery = "/api/send",
            headers = mapOf("Content-Type" to "application/json"),
            bodyBytes = payload.toString().toByteArray(Charsets.UTF_8)
        )
        return try {
            JSONObject(String(res.bodyBytes, Charsets.UTF_8))
        } catch (_: Throwable) {
            JSONObject().put("ok", false).put("error", "HTTP ${res.statusCode}")
        }
    }

    fun sendSessionReply(convId: String, deviceHint: String?, text: String): JSONObject {
        val resolvedDev = resolveDeviceId(deviceHint, convId)
        val payload = JSONObject()
            .put("text", text.trim())
            .put("mode", "reply_conversation")
            .put("conversationId", convId)
            .put("targetDevice", resolvedDev)

        val res = proxyRequest(
            method = "POST",
            pathAndQuery = "/api/send",
            headers = mapOf("Content-Type" to "application/json"),
            bodyBytes = payload.toString().toByteArray(Charsets.UTF_8)
        )
        return try {
            JSONObject(String(res.bodyBytes, Charsets.UTF_8))
        } catch (_: Throwable) {
            JSONObject().put("ok", false).put("error", "HTTP ${res.statusCode}")
        }
    }

    fun manageSession(action: String, convId: String, deviceHint: String?): JSONObject {
        val resolvedDev = resolveDeviceId(deviceHint, convId)
        val payload = JSONObject()
            .put("action", action.trim().lowercase())
            .put("conversationId", convId)
            .put("targetDevice", resolvedDev)

        val res = proxyRequest(
            method = "POST",
            pathAndQuery = "/api/sessions/manage",
            headers = mapOf("Content-Type" to "application/json"),
            bodyBytes = payload.toString().toByteArray(Charsets.UTF_8)
        )
        return try {
            JSONObject(String(res.bodyBytes, Charsets.UTF_8))
        } catch (_: Throwable) {
            JSONObject().put("ok", false).put("error", "HTTP ${res.statusCode}")
        }
    }

    companion object {
        private val ROLE_CARD_BLOCK_RE =
            Regex("""\[KEMI_ROLE_CARD_START\][\s\S]*?\[KEMI_ROLE_CARD_END\]\s*""")
        private val ROLE_CARD_UNCLOSED_RE =
            Regex("""\[KEMI_ROLE_CARD_START\][\s\S]*$""")

        private fun bandSessionPriority(rawSt: String?, sub: Int): Int {
            val s = rawSt?.trim()?.lowercase().orEmpty()
            return when {
                s == "error" -> 70
                s == "waiting_input" || s == "waiting" -> 60
                s == "subagents" || s == "multi_agent" || sub > 0 -> 50
                s == "working" || s == "coding" || s == "executing" || s == "running" || s == "output" -> 40
                s == "thinking" -> 30
                s == "celebrate" || s == "done" -> 20
                else -> 10
            }
        }

        fun formatBandQuotaResetLabel(
            pct: Int,
            resetIso: String?,
            resetText: String?,
            isWeekly: Boolean,
            nowMs: Long = System.currentTimeMillis(),
            zoneId: java.time.ZoneId = java.time.ZoneId.systemDefault()
        ): String {
            val cleanIso = resetIso?.trim()?.takeIf { it.isNotEmpty() && !it.equals("null", ignoreCase = true) }
            val resetMs = parseIsoTimestampMs(cleanIso)
            if (resetMs > nowMs) {
                val diffMs = resetMs - nowMs
                val resetZdt = java.time.Instant.ofEpochMilli(resetMs).atZone(zoneId)
                val hm = String.format(java.util.Locale.US, "%02d:%02d", resetZdt.hour, resetZdt.minute)
                if (!isWeekly) {
                    val totalMins = ((diffMs + 30_000L) / 60_000L).toInt().coerceAtLeast(1)
                    val hours = totalMins / 60
                    val mins = totalMins % 60
                    val countdown = when {
                        hours > 0 && mins > 0 -> "${hours}h${mins}m"
                        hours > 0 -> "${hours}h"
                        else -> "${mins}m"
                    }
                    return sanitizeForVelaFont("${hm}刷($countdown)")
                } else {
                    val nowZdt = java.time.Instant.ofEpochMilli(nowMs).atZone(zoneId)
                    val daysDiff = java.time.temporal.ChronoUnit.DAYS.between(
                        nowZdt.toLocalDate(),
                        resetZdt.toLocalDate()
                    )
                    val label = when {
                        daysDiff <= 0L -> "今天${hm}刷"
                        daysDiff == 1L -> "明天${hm}刷"
                        daysDiff in 2L..5L -> {
                            val wkZh = when (resetZdt.dayOfWeek.value) {
                                1 -> "周一"
                                2 -> "周二"
                                3 -> "周三"
                                4 -> "周四"
                                5 -> "周五"
                                6 -> "周六"
                                else -> "周日"
                            }
                            "${wkZh}${hm}刷"
                        }
                        else -> {
                            val md = String.format(
                                java.util.Locale.US,
                                "%02d/%02d",
                                resetZdt.monthValue,
                                resetZdt.dayOfMonth
                            )
                            "$md ${hm}刷"
                        }
                    }
                    return sanitizeForVelaFont(label)
                }
            }

            val cleanTxt = sanitizeForVelaFont(resetText)
            if (cleanTxt.isNotBlank()) {
                val dVal = Regex("""(\d+)\s*天""").find(cleanTxt)?.groupValues?.get(1)?.toIntOrNull() ?: 0
                val hVal = Regex("""(\d+)\s*小时""").find(cleanTxt)?.groupValues?.get(1)?.toIntOrNull() ?: 0
                val mVal = Regex("""(\d+)\s*分""").find(cleanTxt)?.groupValues?.get(1)?.toIntOrNull() ?: 0
                if (dVal > 0 || hVal > 0 || mVal > 0) {
                    return if (isWeekly && dVal > 0) {
                        sanitizeForVelaFont(if (hVal > 0) "${dVal}天${hVal}h后刷" else "${dVal}天后刷新")
                    } else {
                        val cd = when {
                            hVal > 0 && mVal > 0 -> "${hVal}h${mVal}m"
                            hVal > 0 -> "${hVal}h"
                            else -> "${mVal}m"
                        }
                        sanitizeForVelaFont("${cd}后刷新")
                    }
                }
            }

            if (pct >= 100) {
                return "满额(随用起算)"
            }
            if (resetMs in 1..nowMs) {
                return "即将刷新"
            }
            return if (isWeekly) "按周自动刷新" else "自动滚动刷新"
        }

        fun populateFormattedResetLabelsOnQuotas(
            quotasArr: JSONArray?,
            nowMs: Long = System.currentTimeMillis(),
            zoneId: java.time.ZoneId = java.time.ZoneId.systemDefault()
        ) {
            if (quotasArr == null) return
            for (i in 0 until quotasArr.length()) {
                val q = quotasArr.optJSONObject(i) ?: continue
                val h5Pct = q.optInt("h5", 100).coerceIn(0, 100)
                val wPct = q.optInt("w", 100).coerceIn(0, 100)
                val h5Iso = q.optString("h5ResetTime").takeIf { it != "null" }
                val wIso = q.optString("wResetTime").takeIf { it != "null" }
                val h5Txt = q.optString("h5ResetText").takeIf { it != "null" }
                val wTxt = q.optString("wResetText").takeIf { it != "null" }
                q.put("h5r", formatBandQuotaResetLabel(h5Pct, h5Iso, h5Txt, isWeekly = false, nowMs = nowMs, zoneId = zoneId))
                q.put("wr", formatBandQuotaResetLabel(wPct, wIso, wTxt, isWeekly = true, nowMs = nowMs, zoneId = zoneId))
            }
        }

        fun buildBandQuotaJson(
            snap: JSONObject,
            nowMs: Long = System.currentTimeMillis(),
            zoneId: java.time.ZoneId = java.time.ZoneId.systemDefault()
        ): JSONObject {
            val hubOk = snap.optBoolean("hubConnected", false)
            val devicesArr = snap.optJSONArray("devices")
            var onlineDevs = snap.optInt("onlineDevicesCount", -1)
            if (onlineDevs < 0) {
                onlineDevs = 0
                if (devicesArr != null) {
                    for (i in 0 until devicesArr.length()) {
                        if (devicesArr.optJSONObject(i)?.optBoolean("online", true) != false) {
                            onlineDevs++
                        }
                    }
                }
            }
            var sub = snap.optInt("subagents", 0).coerceAtLeast(0)
            val rawSt = snap.optString("petState", "idle").ifBlank { "idle" }.lowercase()
            var st = if (sub > 0 && rawSt != "waiting_input" && rawSt != "error") "subagents" else rawSt

            val activeArr = snap.optJSONArray("active")
            var bestSess: JSONObject? = null
            var bestPrio = 10
            if (activeArr != null) {
                for (i in 0 until activeArr.length()) {
                    val item = activeArr.optJSONObject(i) ?: continue
                    val itemSub = item.optInt("sub", 0).coerceAtLeast(0)
                    val itemSt = item.optString("st", "idle").lowercase()
                    val prio = bandSessionPriority(itemSt, itemSub)
                    if (prio > bestPrio || (bestSess == null && st != "idle")) {
                        bestPrio = prio
                        bestSess = item
                    }
                }
            }

            if (bestSess != null && bestPrio > 10 && st == "idle") {
                val bSub = bestSess.optInt("sub", 0).coerceAtLeast(0)
                val bSt = bestSess.optString("st", "idle").lowercase()
                if (bSub > sub) sub = bSub
                st = if (sub > 0 && bSt != "waiting_input" && bSt != "error") "subagents" else bSt
            }

            val topSummary = if (st != "idle" && bestSess != null) {
                val rawDev = sanitizeForVelaFont(bestSess.optString("dev")).ifBlank { "主机" }.take(6)
                val rawTitle = sanitizeForVelaFont(bestSess.optString("title")).ifBlank { "运行中任务" }
                sanitizeForVelaFont("[$rawDev] $rawTitle").take(18).trim()
            } else {
                ""
            }

            var g5 = 100
            var gw = 100
            var c5 = 100
            var cw = 100
            var g5r = ""
            var gwr = ""
            var c5r = ""
            var cwr = ""
            var gptPct = -1

            val quotasArr = snap.optJSONArray("quotas")
            if (quotasArr != null) {
                for (i in 0 until quotasArr.length()) {
                    val q = quotasArr.optJSONObject(i) ?: continue
                    val nm = q.optString("name").lowercase()
                    when {
                        nm.contains("gemini") -> {
                            g5 = q.optInt("h5", 100).coerceIn(0, 100)
                            gw = q.optInt("w", 100).coerceIn(0, 100)
                            g5r = formatBandQuotaResetLabel(
                                pct = g5,
                                resetIso = q.optString("h5ResetTime").takeIf { it != "null" },
                                resetText = q.optString("h5ResetText").takeIf { it != "null" },
                                isWeekly = false,
                                nowMs = nowMs,
                                zoneId = zoneId
                            )
                            gwr = formatBandQuotaResetLabel(
                                pct = gw,
                                resetIso = q.optString("wResetTime").takeIf { it != "null" },
                                resetText = q.optString("wResetText").takeIf { it != "null" },
                                isWeekly = true,
                                nowMs = nowMs,
                                zoneId = zoneId
                            )
                        }
                        nm.contains("claude") -> {
                            c5 = q.optInt("h5", 100).coerceIn(0, 100)
                            cw = q.optInt("w", 100).coerceIn(0, 100)
                            c5r = formatBandQuotaResetLabel(
                                pct = c5,
                                resetIso = q.optString("h5ResetTime").takeIf { it != "null" },
                                resetText = q.optString("h5ResetText").takeIf { it != "null" },
                                isWeekly = false,
                                nowMs = nowMs,
                                zoneId = zoneId
                            )
                            cwr = formatBandQuotaResetLabel(
                                pct = cw,
                                resetIso = q.optString("wResetTime").takeIf { it != "null" },
                                resetText = q.optString("wResetText").takeIf { it != "null" },
                                isWeekly = true,
                                nowMs = nowMs,
                                zoneId = zoneId
                            )
                        }
                        nm.contains("gpt") || nm.contains("openai") -> {
                            gptPct = q.optInt("h5", q.optInt("w", 100)).coerceIn(0, 100)
                        }
                    }
                }
            }

            if (g5r.isBlank()) g5r = formatBandQuotaResetLabel(g5, null, null, isWeekly = false, nowMs = nowMs, zoneId = zoneId)
            if (gwr.isBlank()) gwr = formatBandQuotaResetLabel(gw, null, null, isWeekly = true, nowMs = nowMs, zoneId = zoneId)
            if (c5r.isBlank()) c5r = formatBandQuotaResetLabel(c5, null, null, isWeekly = false, nowMs = nowMs, zoneId = zoneId)
            if (cwr.isBlank()) cwr = formatBandQuotaResetLabel(cw, null, null, isWeekly = true, nowMs = nowMs, zoneId = zoneId)

            val out = JSONObject()
                .put("type", "QUOTA")
                .put("ok", if (hubOk) 1 else 0)
                .put("devs", onlineDevs)
                .put("st", st)
                .put("sub", sub)
                .put("g5", g5)
                .put("gw", gw)
                .put("c5", c5)
                .put("cw", cw)
                .put("g5r", g5r)
                .put("gwr", gwr)
                .put("c5r", c5r)
                .put("cwr", cwr)
            if (topSummary.isNotBlank()) {
                out.put("top", topSummary)
            }
            if (gptPct >= 0) {
                out.put("gpt", gptPct)
            }
            return out
        }

        fun stripRoleCardPrefix(raw: String?): String {
            if (raw.isNullOrBlank()) return ""
            return raw
                .replace(ROLE_CARD_BLOCK_RE, "")
                .replace(ROLE_CARD_UNCLOSED_RE, "")
                .trim()
        }

        /**
         * Strips emojis and non-ASCII/non-CJK symbols (`·`, `×`, `…`, etc.) that render as `□`
         * on Xiaomi Smart Band 9 Pro's built-in Vela RTOS bitmap font.
         */
        fun sanitizeForVelaFont(raw: String?): String {
            if (raw.isNullOrBlank()) return ""
            val sb = StringBuilder(raw.length)
            for (ch in raw) {
                val code = ch.code
                when {
                    code == 0x2026 -> sb.append("...")
                    code == 0x00B7 -> sb.append(" | ")
                    code == 0x00D7 -> sb.append('x')
                    code == 0x2014 || code == 0x2013 -> sb.append('-')
                    code in 0x20..0x7E ||
                        code in 0x4E00..0x9FFF ||
                        code in 0x3000..0x303F ||
                        code in 0xFF00..0xFFEF -> sb.append(ch)
                }
            }
            return sb.toString().replace(Regex("\\s+"), " ").trim()
        }

        fun parseIsoTimestampMs(iso: String?): Long {
            if (iso.isNullOrBlank()) return 0L
            return try {
                java.time.Instant.parse(iso.trim()).toEpochMilli()
            } catch (_: Throwable) {
                0L
            }
        }

        fun resolveQuickAskModelId(family: String, effort: String): String {
            val fam = family.trim().lowercase()
            val eff = effort.trim().lowercase().ifBlank { "medium" }
            return when (fam) {
                "carbon" -> "gemini-4-carbon-${if (eff == "xhigh") "high" else eff}"
                "hydrogen" -> "gemini-4-hydrogen-$eff"
                "neon" -> "gemini-4-neon-$eff"
                else -> "gemini-helium-$eff"
            }
        }

        fun computeCertSha256(cert: X509Certificate): String {
            val digest = MessageDigest.getInstance("SHA-256").digest(cert.encoded)
            return digest.joinToString(":") { b -> "%02X".format(b) }
        }

        fun extractX509FromSslCertificate(sslCert: SslCertificate): X509Certificate? {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                sslCert.x509Certificate?.let { return it }
            }
            return try {
                val bundle = SslCertificate.saveState(sslCert)
                val bytes = bundle.getByteArray("x509-certificate") ?: return null
                val cf = CertificateFactory.getInstance("X.509")
                cf.generateCertificate(ByteArrayInputStream(bytes)) as? X509Certificate
            } catch (_: Throwable) {
                null
            }
        }
    }
}
