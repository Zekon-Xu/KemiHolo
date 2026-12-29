package com.kemiholo.companion

import android.Manifest
import android.app.Activity
import android.app.KeyguardManager
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.speech.SpeechRecognizer
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import com.kemiholo.core.HoloPrefsStore
import com.kemiholo.core.HubApiClient
import com.kemiholo.core.NativeSpeechHelper
import com.xiaomi.xms.wearable.ApiClient
import com.xiaomi.xms.wearable.BaseApi
import com.xiaomi.xms.wearable.Status
import com.xiaomi.xms.wearable.Wearable
import com.xiaomi.xms.wearable.auth.Permission
import com.xiaomi.xms.wearable.message.OnMessageReceivedListener
import com.xiaomi.xms.wearable.node.DataItem
import com.xiaomi.xms.wearable.node.DataQueryResult
import com.xiaomi.xms.wearable.node.DataSubscribeResult
import com.xiaomi.xms.wearable.node.Node
import com.xiaomi.xms.wearable.service.OnServiceConnectionListener
import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

/**
 * Xiaomi Vela `@system.interconnect` Companion Gateway (`com.kemiholo.companion`)
 *
 * Daily Coexistence-First Architecture:
 * 1. Primary Daily Channel: Official Xiaomi Mi Fitness `XMS_WEARABLE_SERVICE` (`com.mi.health` / `com.xiaomi.wearable`) —
 *    100% seamless coexistence with 《小米运动健康》 (never requires uninstalling or disconnecting Mi Fitness!).
 * 2. Temporary 3-Second OTA Flasher / Optional Debug Channel: [XiaomiBandDirectClient] —
 *    disabled in background by default (`isDirectInterconnectEnabled = false`) and auto-releases RFCOMM/BLE
 *    1.5s after `.rpk` OTA install completes so Bluetooth immediately returns to 《小米运动健康》.
 * 3. Isolated localhost-only JSON verification bridge at `127.0.0.1:19549` for ADB E2E tests.
 */
class VelaInterconnectGateway(
    private val context: Context,
    private val prefs: HoloPrefsStore,
    private val hubClient: HubApiClient
) {
    interface ForegroundUiBridge {
        fun getForegroundActivity(): Activity?
        fun isActivityResumed(): Boolean
        fun requestMicPermissionAndStartBandVoice(autoSubmit: Boolean, onDenied: () -> Unit)
        fun onBandVoiceListeningStarted()
        fun onBandVoicePartial(partialText: String)
        fun onBandVoiceFinal(finalText: String, autoSubmit: Boolean): Boolean
        fun onBandVoiceStoppedOrError(errorMsg: String?)
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private val ioExecutor = Executors.newCachedThreadPool()
    private val speechHelper = NativeSpeechHelper(context.applicationContext)
    private val connectedBandNodes = ConcurrentHashMap<String, String>() // nodeId -> nodeName
    private val listenerConfirmedNodes = ConcurrentHashMap.newKeySet<String>()
    private val nodeBatteryMap = ConcurrentHashMap<String, Int>()
    private val nodeChargingMap = ConcurrentHashMap<String, Boolean>()
    private val lastHapticAtByEvent = ConcurrentHashMap<String, Long>()
    private val running = AtomicBoolean(false)

    @Volatile
    private var latestBandBatteryPct: Int = -1

    @Volatile
    private var latestBandCharging: Boolean = false

    @Volatile
    private var lastBatteryQueryAtMs: Long = 0L

    val directClient = XiaomiBandDirectClient(context.applicationContext)

    private var loopbackServer: ServerSocket? = null
    private var xmsWatchdog: ScheduledExecutorService? = null

    @Volatile
    private var xmsServiceBound: Boolean = false

    @Volatile
    private var xmsApiLevel: Int = -1

    @Volatile
    private var xmsPermissionGranted: Boolean = false

    @Volatile
    private var xmsDeviceManagerGranted: Boolean = false

    @Volatile
    private var xmsNotifyGranted: Boolean = false

    @Volatile
    private var xmsWearAppInstalled: Boolean? = null

    @Volatile
    private var lastInstallCheckStatus: Int = 0

    @Volatile
    private var lastPermissionStatus: Int = 0

    @Volatile
    private var lastAddListenerStatus: Int = -99

    @Volatile
    private var lastSendStatus: Int = -99

    @Volatile
    private var lastLaunchStatus: Int = -99

    @Volatile
    private var lastAutoPermRequestElapsedMs: Long = 0L

    private val listenerRegisteringNodes = ConcurrentHashMap.newKeySet<String>()
    private val rxPacketCount = AtomicInteger(0)
    private val txPacketCount = AtomicInteger(0)

    @Volatile
    private var lastRxAtWallMs: Long = 0L

    @Volatile
    private var lastTxAtWallMs: Long = 0L

    private val postOtaSweepRunnables = CopyOnWriteArrayList<Runnable>()

    @Volatile
    private var foregroundUiBridge: ForegroundUiBridge? = null

    private data class PhoneStageMirror(
        val petState: String,
        val subagents: Int,
        val summary: String,
        val isManualOverride: Boolean,
        val updatedAtElapsedMs: Long
    )

    @Volatile
    private var latestPhoneStageMirror: PhoneStageMirror? = null

    @Volatile
    private var lastMirroredStageSig: String = ""

    private val pushPhoneMirrorRunnable = Runnable {
        if (!running.get() || !hasConnectedBand()) return@Runnable
        ioExecutor.execute {
            try {
                val snap = hubClient.getRecentCompactSnapshotOrFetch(maxAgeMs = 15_000L)
                val quota = prepareQuotaPacketForBroadcast(hubClient.buildBandQuotaJsonFromSnapshot(snap))
                broadcastJsonToBand(quota)
            } catch (_: Throwable) {
            }
        }
    }

    @Volatile
    var lastCommandSummary: String = "等待手环指令"
        private set

    init {
        directClient.messageListener = object : XiaomiBandDirectClient.InterconnectMessageListener {
            override fun onDirectSessionReady(deviceName: String, mac: String) {
                ioExecutor.execute {
                    val quota = prepareQuotaPacketForBroadcast(hubClient.fetchBandQuotaFast(), null)
                    directClient.sendDirectInterconnectJson(quota.toString())
                }
            }

            override fun onDirectWearMessage(packageName: String, payloadBytes: ByteArray) {
                if (packageName.isNotBlank() && packageName != XiaomiBandDirectClient.COMPANION_PKG) {
                    return
                }
                val rawStr = try {
                    String(payloadBytes, Charsets.UTF_8)
                } catch (_: Throwable) {
                    ""
                }
                val parsed = parseIncomingBandJson(rawStr) ?: return
                rxPacketCount.incrementAndGet()
                lastRxAtWallMs = System.currentTimeMillis()
                ioExecutor.execute {
                    handleBandCommand(parsed) { replyJson ->
                        if (directClient.sendDirectInterconnectJson(replyJson.toString())) {
                            txPacketCount.incrementAndGet()
                            lastTxAtWallMs = System.currentTimeMillis()
                        }
                    }
                }
            }

            override fun onDirectDisconnected(reason: String) {
                // Bluetooth released back to Xiaomi Mi Fitness (com.mi.health) — schedule rapid post-OTA XMS sweeps!
                schedulePostOtaXmsRecoverySweeps()
            }
        }
    }

    private fun clearPostOtaSweeps() {
        for (r in postOtaSweepRunnables) {
            mainHandler.removeCallbacks(r)
        }
        postOtaSweepRunnables.clear()
    }

    private fun schedulePostOtaXmsRecoverySweeps() {
        clearPostOtaSweeps()
        val delaysMs = longArrayOf(1200L, 3800L, 7500L, 12500L, 19000L, 28000L)
        for (delay in delaysMs) {
            val task = Runnable {
                if (!running.get()) return@Runnable
                ioExecutor.execute {
                    val apiClient = ApiClient.getInstance(context)
                    bindXiaomiWearableSdk(forceRebind = !apiClient.isServiceConnected)
                    discoverAndRegisterBandNodes(
                        allowPermissionPrompt = true,
                        forceReregister = false
                    )
                }
            }
            postOtaSweepRunnables.add(task)
            mainHandler.postDelayed(task, delay)
        }
    }

    private val serviceListener = object : OnServiceConnectionListener {
        override fun onServiceConnected() {
            xmsServiceBound = true
            ioExecutor.execute {
                refreshXmsServiceApiLevel()
                discoverAndRegisterBandNodes(
                    allowPermissionPrompt = true,
                    forceReregister = false
                )
            }
        }

        override fun onServiceDisconnected() {
            xmsServiceBound = false
            xmsApiLevel = -1
            connectedBandNodes.clear()
            listenerConfirmedNodes.clear()
            listenerRegisteringNodes.clear()
        }
    }

    private val messageReceiver = OnMessageReceivedListener { nodeId, rawBytes ->
        val rawStr = try {
            String(rawBytes ?: ByteArray(0), Charsets.UTF_8)
        } catch (_: Throwable) {
            ""
        }
        val parsed = parseIncomingBandJson(rawStr) ?: return@OnMessageReceivedListener
        rxPacketCount.incrementAndGet()
        lastRxAtWallMs = System.currentTimeMillis()
        if (nodeId != null && nodeId.isNotBlank()) {
            connectedBandNodes.putIfAbsent(nodeId, "Xiaomi Smart Band 9 Pro")
            listenerConfirmedNodes.add(nodeId)
        }
        ioExecutor.execute {
            if (!nodeId.isNullOrBlank()) {
                refreshBandBatteryIfStale(nodeId, waitIfUnknown = latestBandBatteryPct !in 1..100)
            }
            handleBandCommand(parsed, nodeId) { replyJson ->
                if (!nodeId.isNullOrBlank()) {
                    sendToSingleBandNode(nodeId, replyJson.toString())
                } else {
                    broadcastJsonToBand(replyJson)
                }
            }
        }
    }

    fun attachForegroundUiBridge(bridge: ForegroundUiBridge) {
        foregroundUiBridge = bridge
    }

    fun detachForegroundUiBridge(bridge: ForegroundUiBridge) {
        if (foregroundUiBridge === bridge) {
            foregroundUiBridge = null
        }
    }

    fun onForegroundActivityResumed() {
        ioExecutor.execute {
            val apiClient = ApiClient.getInstance(context)
            bindXiaomiWearableSdk(forceRebind = !apiClient.isServiceConnected)
            discoverAndRegisterBandNodes(allowPermissionPrompt = true)
        }
    }

    fun start() {
        if (!running.compareAndSet(false, true)) return
        bindXiaomiWearableSdk(forceRebind = false)
        maybeAutoConnectDirectProtobuf()
        startXmsKeepaliveWatchdog()
        startLocalhostTestBridge()
    }

    fun stop() {
        if (!running.compareAndSet(true, false)) return
        clearPostOtaSweeps()
        mainHandler.removeCallbacks(pushPhoneMirrorRunnable)
        xmsWatchdog?.shutdownNow()
        xmsWatchdog = null
        speechHelper.destroy()
        directClient.disconnect("gateway_stopped")
        try {
            loopbackServer?.close()
        } catch (_: Throwable) {
        }
        loopbackServer = null

        try {
            val apiClient = ApiClient.getInstance(context)
            apiClient.onServiceConnectionListener.remove(serviceListener)
            val msgApi = Wearable.getMessageApi(context)
            val nodeApi = Wearable.getNodeApi(context)
            for (nodeId in connectedBandNodes.keys) {
                nodeApi.unsubscribe(nodeId, DataItem.ITEM_CONNECTION)
                nodeApi.unsubscribe(nodeId, DataItem.ITEM_CHARGING)
                msgApi.removeListener(nodeId) {}
            }
        } catch (_: Throwable) {
        }
        connectedBandNodes.clear()
        listenerConfirmedNodes.clear()
        listenerRegisteringNodes.clear()
    }

    private fun startXmsKeepaliveWatchdog() {
        xmsWatchdog?.shutdownNow()
        val scheduler = Executors.newSingleThreadScheduledExecutor { r ->
            Thread(r, "KemiHolo-XmsWatchdog").apply { isDaemon = true }
        }
        xmsWatchdog = scheduler
        scheduler.scheduleWithFixedDelay({
            if (!running.get()) return@scheduleWithFixedDelay
            try {
                val apiClient = ApiClient.getInstance(context)
                val connected = apiClient.isServiceConnected
                xmsServiceBound = connected
                val needsRediscover = !connected ||
                    connectedBandNodes.isEmpty() ||
                    !xmsDeviceManagerGranted ||
                    !listenerConfirmedNodes.containsAll(connectedBandNodes.keys)
                if (needsRediscover) {
                    bindXiaomiWearableSdk(forceRebind = !connected)
                    discoverAndRegisterBandNodes(
                        allowPermissionPrompt = foregroundUiBridge?.isActivityResumed() == true
                    )
                }
            } catch (_: Throwable) {
            }
        }, 6, 8, TimeUnit.SECONDS)
    }

    fun refreshBandConnection() {
        ioExecutor.execute {
            val apiClient = ApiClient.getInstance(context)
            bindXiaomiWearableSdk(forceRebind = !apiClient.isServiceConnected)
            discoverAndRegisterBandNodes(
                allowPermissionPrompt = true
            )
            maybeAutoConnectDirectProtobuf()
        }
    }

    private fun refreshXmsServiceApiLevel() {
        try {
            if (ApiClient.getInstance(context).isServiceConnected) {
                val lvl = Wearable.getServiceApi(context).serviceApiLevel
                if (lvl >= 0) {
                    xmsApiLevel = lvl
                }
            }
        } catch (_: Throwable) {
        }
    }

    /**
     * Explicit 1-tap foreground action (`🔗 授权并重连小米运动健康`):
     * Releases any temporary direct RFCOMM link, force-reconnects `XMS_WEARABLE_SERVICE`, discovers connected
     * Mi Fitness nodes, requests `Permission.DEVICE_MANAGER` (+ `Permission.NOTIFY`), checks `isWearAppInstalled`,
     * registers `MessageApi.addListener`, and pushes an immediate `< 240B` QUOTA sync!
     */
    fun requestMiFitnessAuthorization(onResult: (Boolean, String) -> Unit) {
        ioExecutor.execute {
            XiaomiAuthKeyFetcher.setDirectInterconnectEnabled(context, false)
            if (directClient.isAuthenticatedReady) {
                directClient.disconnect("release_for_mifitness_auth")
            }

            val apiClient = ApiClient.getInstance(context)
            if (!apiClient.onServiceConnectionListener.contains(serviceListener)) {
                apiClient.onServiceConnectionListener.add(serviceListener)
            }
            val bindOk = if (apiClient.isServiceConnected) true else apiClient.forceReconnectService()
            for (waitStep in 0 until 18) {
                if (apiClient.isServiceConnected) break
                try {
                    Thread.sleep(120)
                } catch (_: Throwable) {
                    break
                }
            }
            xmsServiceBound = apiClient.isServiceConnected
            if (!apiClient.isServiceConnected) {
                val msg = if (!bindOk) {
                    "⚠️ 未检测到《小米运动健康》穿戴互联服务，请确认手机已安装并打开《小米运动健康》。"
                } else {
                    "🟡 《小米运动健康》后台服务尚未唤醒（若刚才点过强行停止，请先点右侧「打开小米运动健康」启动一次再点重连）。"
                }
                mainHandler.post { onResult(false, msg) }
                return@execute
            }

            refreshXmsServiceApiLevel()

            Wearable.getNodeApi(context).getConnectedNodes(object : BaseApi.Callback<MutableList<Node>> {
                override fun onSuccess(nodes: MutableList<Node>?) {
                    if (nodes.isNullOrEmpty()) {
                        connectedBandNodes.clear()
                        listenerConfirmedNodes.clear()
                        mainHandler.post {
                            onResult(
                                false,
                                "🟡 《小米运动健康》服务已连通 (apiLevel=$xmsApiLevel)，但暂未发现已连接的手环 — 请打开《小米运动健康》确认手环显示「已连接」后再点一次。"
                            )
                        }
                        return
                    }
                    val first = nodes[0]
                    val firstId = first.id.orEmpty()
                    val firstName = first.name?.ifBlank { "Xiaomi Smart Band 9 Pro" } ?: "Xiaomi Smart Band 9 Pro"
                    connectedBandNodes[firstId] = firstName

                    requestDeviceManagerPermissionThenBind(
                        nodeId = firstId,
                        nodeName = firstName,
                        forceReregister = true
                    ) { ok, detail ->
                        mainHandler.post { onResult(ok, detail) }
                    }
                }

                override fun onFailure(status: Status?) {
                    val code = status?.code ?: -1
                    mainHandler.post {
                        onResult(false, "⚠️ 查询小米运动健康已连接设备失败 (code=$code: ${describeXmsStatus(code)})")
                    }
                }
            })
        }
    }

    /**
     * 1-Tap Diagnostic & Wake Action (`📡 通过小米运动健康测试同步并唤醒手环应用`):
     * Verifies XMS connection + `Permission.DEVICE_MANAGER` + `isWearAppInstalled` + `addListener`,
     * calls `NodeApi.launchWearApp(nodeId, "/pages/index")` to open KemiHolo right on the wrist,
     * and pushes live `QUOTA` packets at `0ms` and `950ms`!
     */
    fun testSyncAndLaunchWearApp(onResult: (Boolean, String) -> Unit) {
        ioExecutor.execute {
            XiaomiAuthKeyFetcher.setDirectInterconnectEnabled(context, false)
            if (directClient.isAuthenticatedReady) {
                directClient.disconnect("release_for_xms_launch_test")
            }

            val apiClient = ApiClient.getInstance(context)
            if (!apiClient.onServiceConnectionListener.contains(serviceListener)) {
                apiClient.onServiceConnectionListener.add(serviceListener)
            }
            if (!apiClient.isServiceConnected) {
                apiClient.forceReconnectService()
                for (waitStep in 0 until 18) {
                    if (apiClient.isServiceConnected) break
                    try {
                        Thread.sleep(120)
                    } catch (_: Throwable) {
                        break
                    }
                }
            }
            xmsServiceBound = apiClient.isServiceConnected
            if (!apiClient.isServiceConnected) {
                mainHandler.post {
                    onResult(
                        false,
                        "⚠️ 《小米运动健康》XMS 服务未运行 — 请先点击「打开小米运动健康」确认手环处于已连接状态，再回本页点测试。"
                    )
                }
                return@execute
            }

            refreshXmsServiceApiLevel()
            val nodeApi = Wearable.getNodeApi(context)
            nodeApi.getConnectedNodes(object : BaseApi.Callback<MutableList<Node>> {
                override fun onSuccess(nodes: MutableList<Node>?) {
                    if (nodes.isNullOrEmpty()) {
                        connectedBandNodes.clear()
                        listenerConfirmedNodes.clear()
                        mainHandler.post {
                            onResult(
                                false,
                                "🟡 《小米运动健康》当前未连接任何穿戴设备 — 请在《小米运动健康》设备页等待手环重连成功。"
                            )
                        }
                        return
                    }
                    val node = nodes[0]
                    val nodeId = node.id.orEmpty()
                    val nodeName = node.name?.ifBlank { "Xiaomi Smart Band 9 Pro" } ?: "Xiaomi Smart Band 9 Pro"
                    connectedBandNodes[nodeId] = nodeName

                    requestDeviceManagerPermissionThenBind(
                        nodeId = nodeId,
                        nodeName = nodeName,
                        forceReregister = !listenerConfirmedNodes.contains(nodeId)
                    ) { permOk, permMsg ->
                        if (!permOk && !xmsDeviceManagerGranted) {
                            mainHandler.post { onResult(false, permMsg) }
                            return@requestDeviceManagerPermissionThenBind
                        }
                        nodeApi.launchWearApp(nodeId, "/pages/index") { launchSt ->
                            val lCode = launchSt?.code ?: -1
                            lastLaunchStatus = lCode
                            ioExecutor.execute {
                                refreshBandBatteryIfStale(nodeId, waitIfUnknown = true)
                                val quotaNow = prepareQuotaPacketForBroadcast(hubClient.fetchBandQuotaFast(), nodeId)
                                sendToSingleBandNode(nodeId, quotaNow.toString()) { sendCode ->
                                    // Follow-up push 950ms later right after Band `/pages/index` finishes `onReady()`!
                                    mainHandler.postDelayed({
                                        if (!running.get()) return@postDelayed
                                        ioExecutor.execute {
                                            val quotaFollow = prepareQuotaPacketForBroadcast(
                                                hubClient.fetchBandQuotaFast(),
                                                nodeId
                                            )
                                            sendToSingleBandNode(nodeId, quotaFollow.toString())
                                        }
                                    }, 950L)

                                    val ok = lCode == 0 || sendCode == 0
                                    val summary = buildString {
                                        if (ok) {
                                            append("🟢 XMS 唤醒与同步测试已发出 ($nodeName)！\n")
                                        } else {
                                            append("⚠️ XMS 测试返回异常 ($nodeName)：\n")
                                        }
                                        append("• launchWearApp(/pages/index): $lCode (${describeXmsStatus(lCode)})\n")
                                        append("• sendMessage(QUOTA): $sendCode (${describeXmsStatus(sendCode)})\n")
                                        append("• addListener: $lastAddListenerStatus (${describeXmsStatus(lastAddListenerStatus)})")
                                        if (xmsWearAppInstalled == false) {
                                            append("\n⚠️ 提示：小米运动健康报告 isWearAppInstalled=false，请确认手环已刷入同签名 RPK！")
                                        }
                                    }
                                    mainHandler.post { onResult(ok, summary) }
                                }
                            }
                        }
                    }
                }

                override fun onFailure(status: Status?) {
                    val code = status?.code ?: -1
                    mainHandler.post {
                        onResult(false, "⚠️ 获取小米运动健康节点失败 ($code: ${describeXmsStatus(code)})")
                    }
                }
            })
        }
    }

    private fun describeXmsStatus(code: Int): String = when (code) {
        -99 -> "待调用"
        0 -> "成功"
        -1 -> "已取消授权"
        -2 -> "通信超时(请点亮手环应用)"
        -3 -> "通信被中断"
        -4 -> "手环蓝牙未连接"
        -5 -> "快应用未安装(-5)"
        -6 -> "RPK与手机APK签名不一致"
        -7 -> "权限未授予(点授权重连)"
        -8 -> "手环未安装快应用(-8)"
        else -> "状态码 $code"
    }

    private fun formatWallHms(wallMs: Long): String {
        if (wallMs <= 0L) return "暂无"
        return try {
            SimpleDateFormat("HH:mm:ss", Locale.CHINA).format(Date(wallMs))
        } catch (_: Throwable) {
            "暂无"
        }
    }

    fun buildXmsDiagnosticsJson(): JSONObject {
        val apiClient = runCatching { ApiClient.getInstance(context) }.getOrNull()
        val bound = apiClient?.isServiceConnected == true
        xmsServiceBound = bound
        val hostPkg = apiClient?.boundHostPackage.orEmpty()
        val firstEntry = connectedBandNodes.entries.firstOrNull()
        return JSONObject()
            .put("hostPackage", hostPkg.ifBlank { "未绑定" })
            .put("serviceBound", bound)
            .put("apiLevel", xmsApiLevel)
            .put("nodeId", firstEntry?.key.orEmpty())
            .put("nodeName", firstEntry?.value.orEmpty())
            .put("wearAppInstalled", xmsWearAppInstalled ?: JSONObject.NULL)
            .put("installCheckStatus", lastInstallCheckStatus)
            .put("deviceManagerGranted", xmsDeviceManagerGranted)
            .put("notifyGranted", xmsNotifyGranted)
            .put("permissionStatus", lastPermissionStatus)
            .put("addListenerStatus", lastAddListenerStatus)
            .put("addListenerConfirmed", listenerConfirmedNodes.isNotEmpty())
            .put("sendMessageStatus", lastSendStatus)
            .put("launchWearAppStatus", lastLaunchStatus)
            .put("txCount", txPacketCount.get())
            .put("rxCount", rxPacketCount.get())
            .put("lastTxHms", formatWallHms(lastTxAtWallMs))
            .put("lastRxHms", formatWallHms(lastRxAtWallMs))
            .put("lastCommand", lastCommandSummary)
    }

    fun getXmsDiagnosticsText(): String {
        val apiClient = runCatching { ApiClient.getInstance(context) }.getOrNull()
        val bound = apiClient?.isServiceConnected == true
        xmsServiceBound = bound
        val hostPkg = apiClient?.boundHostPackage?.ifBlank { "未绑定" } ?: "未绑定"
        val firstEntry = connectedBandNodes.entries.firstOrNull()
        val nodeLine = if (firstEntry != null) {
            val shortId = if (firstEntry.key.length > 10) {
                "${firstEntry.key.take(6)}…${firstEntry.key.takeLast(4)}"
            } else {
                firstEntry.key
            }
            val instStr = when (xmsWearAppInstalled) {
                true -> "✅已安装"
                false -> "❌未检出(${describeXmsStatus(lastInstallCheckStatus)})"
                null -> "⏳待查"
            }
            "${firstEntry.value} ($shortId) · RPK: $instStr"
        } else {
            "暂无已连手环（请在《小米运动健康》确认手环已连接）"
        }
        val dmStr = if (xmsDeviceManagerGranted) "✅已授权" else "⚠️未授权(${describeXmsStatus(lastPermissionStatus)})"
        val nfStr = if (xmsNotifyGranted) "✅已授权" else "可选"
        val listenStr = if (listenerConfirmedNodes.isNotEmpty()) {
            "✅已激活(0)"
        } else {
            "$lastAddListenerStatus(${describeXmsStatus(lastAddListenerStatus)})"
        }
        val sendStr = "$lastSendStatus(${describeXmsStatus(lastSendStatus)})"
        val launchStr = if (lastLaunchStatus == -99) "未调用" else "$lastLaunchStatus(${describeXmsStatus(lastLaunchStatus)})"
        return "🔬 XMS 实时诊断 · 宿主: $hostPkg (${if (bound) "已绑定" else "未绑定"} · apiLevel=${if (xmsApiLevel >= 0) xmsApiLevel else "?"})\n" +
            "• 节点: $nodeLine\n" +
            "• 权限: 数据互联=$dmStr · 通知=$nfStr\n" +
            "• 状态: 监听=$listenStr · 发送=$sendStr · 唤醒=$launchStr\n" +
            "• 流量: 发=${txPacketCount.get()}包(${formatWallHms(lastTxAtWallMs)}) · 收=${rxPacketCount.get()}包(${formatWallHms(lastRxAtWallMs)} · $lastCommandSummary)"
    }

    private fun maybeAutoConnectDirectProtobuf() {
        // Daily default is strictly FALSE so we NEVER hijack Bluetooth from Xiaomi Mi Fitness!
        if (!XiaomiAuthKeyFetcher.isDirectInterconnectEnabled(context)) return
        if (directClient.isAuthenticatedReady) return
        val mac = XiaomiAuthKeyFetcher.loadSavedMac(context)
        val key = XiaomiAuthKeyFetcher.loadSavedAuthKey(context)
        if (mac.isNotBlank() && key.isNotBlank() && XiaomiAuthKeyFetcher.hasBluetoothConnectPermission(context)) {
            directClient.connectDirectInterconnectAsync(mac, key)
        }
    }

    fun getStatusText(): String {
        val directSummary = directClient.getActiveSummary()
        val apiConnected = runCatching { ApiClient.getInstance(context).isServiceConnected }.getOrDefault(xmsServiceBound)
        xmsServiceBound = apiConnected
        return when {
            connectedBandNodes.isNotEmpty() -> {
                val names = connectedBandNodes.values.joinToString(", ")
                val listenTag = if (listenerConfirmedNodes.isNotEmpty()) "双向监听已激活" else "监听握手中(${describeXmsStatus(lastAddListenerStatus)})"
                "🟢 已通过《小米运动健康》共存连接: $names · $listenTag (最近: $lastCommandSummary)"
            }
            directSummary != null -> {
                "🟡 临时调试蓝牙直连中: $directSummary（日常建议释放并交由《小米运动健康》共存托管）"
            }
            apiConnected -> {
                "🟡 《小米运动健康》服务已绑定 · 请确认手环在《小米运动健康》中处于已连接状态，或点「授权并重连小米运动健康」"
            }
            else -> {
                "⚪ 待连接《小米运动健康》 · 无需卸载运动健康，刷完包后打开《小米运动健康》即可自动共存同步"
            }
        }
    }

    fun hasConnectedBand(): Boolean =
        connectedBandNodes.isNotEmpty() || directClient.isAuthenticatedReady

    fun updatePhoneStageState(
        petState: String,
        subagents: Int,
        summary: String,
        isManualOverride: Boolean
    ) {
        val rawSt = petState.trim().lowercase().ifBlank { "idle" }
        val cleanSub = if (rawSt == "idle" || rawSt == "celebrate") 0 else subagents.coerceAtLeast(0)
        val effSt = if (cleanSub > 0 && rawSt != "waiting_input" && rawSt != "error") "subagents" else rawSt
        val cleanSummary = if (effSt == "idle") {
            ""
        } else {
            HubApiClient.sanitizeForVelaFont(summary).take(18).trim()
        }
        val nowElapsed = android.os.SystemClock.elapsedRealtime()
        latestPhoneStageMirror = PhoneStageMirror(
            petState = effSt,
            subagents = cleanSub,
            summary = cleanSummary,
            isManualOverride = isManualOverride,
            updatedAtElapsedMs = nowElapsed
        )

        val sig = "$effSt|$cleanSub|$cleanSummary|$isManualOverride"
        if (sig != lastMirroredStageSig) {
            lastMirroredStageSig = sig
            if (running.get() && hasConnectedBand()) {
                mainHandler.removeCallbacks(pushPhoneMirrorRunnable)
                mainHandler.postDelayed(pushPhoneMirrorRunnable, 70L)
            }
        }
    }

    private fun resolveActivePhoneStageMirror(): PhoneStageMirror? {
        val mirror = latestPhoneStageMirror ?: return null
        val ageMs = android.os.SystemClock.elapsedRealtime() - mirror.updatedAtElapsedMs
        val isResumed = foregroundUiBridge?.isActivityResumed() == true
        if (mirror.isManualOverride && (isResumed || ageMs <= 60_000L)) {
            return mirror
        }
        if (prefs.isHubConfigured && isResumed && ageMs <= 12_000L) {
            return mirror
        }
        return null
    }

    fun prepareQuotaPacketForBroadcast(pkt: JSONObject, nodeId: String? = null): JSONObject {
        val mirror = resolveActivePhoneStageMirror()
        if (mirror != null) {
            pkt.put("st", mirror.petState)
            pkt.put("sub", mirror.subagents)
            if (mirror.isManualOverride) {
                pkt.put("ok", 1)
            }
            if (mirror.petState == "idle") {
                pkt.remove("top")
            } else if (mirror.summary.isNotBlank()) {
                pkt.put("top", mirror.summary)
            }
        }
        return enrichWithBandBattery(pkt, nodeId)
    }

    fun prepareSnapshotPacketForBroadcast(snap: JSONObject, nodeId: String? = null): JSONObject {
        val mirror = resolveActivePhoneStageMirror()
        if (mirror != null) {
            snap.put("petState", mirror.petState)
            snap.put("subagents", mirror.subagents)
            if (mirror.isManualOverride) {
                snap.put("hubConnected", true)
                snap.put("online", true)
            }
        }
        return enrichWithBandBattery(snap, nodeId)
    }

    fun broadcastJsonToBand(payload: JSONObject) {
        val text = payload.toString()
        if (directClient.isAuthenticatedReady) {
            directClient.sendDirectInterconnectJson(text)
        }
        for (nodeId in connectedBandNodes.keys) {
            sendToSingleBandNode(nodeId, text)
        }
    }

    fun broadcastHapticAlert(event: String, title: String, vibe: String = "long") {
        val now = android.os.SystemClock.elapsedRealtime()
        val prevAt = lastHapticAtByEvent[event] ?: 0L
        if (prevAt > 0L && now - prevAt < HAPTIC_COOLDOWN_MS) {
            return
        }
        lastHapticAtByEvent[event] = now

        val cleanTitle = HubApiClient.sanitizeForVelaFont(title).take(36).ifBlank { "AGY 状态提醒" }
        val alert = JSONObject()
            .put("type", "HAPTIC_ALERT")
            .put("event", event)
            .put("title", cleanTitle)
            .put("vibe", if (event == "error") "double" else vibe)
        broadcastJsonToBand(alert)

        // Plain Chinese prefix without emojis so Band 9 Pro system notification never renders tofu boxes!
        val notifyPrefix = when (event) {
            "celebrate" -> "[完成] AGY 任务完成"
            "error" -> "[异常] AGY 会话异常"
            "waiting_input" -> "[待确认] AGY 等待确认"
            else -> "KemiHolo"
        }
        for (nodeId in connectedBandNodes.keys) {
            try {
                Wearable.getNotifyApi(context).sendNotify(nodeId, notifyPrefix, cleanTitle) {}
            } catch (_: Throwable) {
            }
        }
    }

    private fun bindXiaomiWearableSdk(forceRebind: Boolean) {
        try {
            val apiClient = ApiClient.getInstance(context)
            if (!apiClient.onServiceConnectionListener.contains(serviceListener)) {
                apiClient.onServiceConnectionListener.add(serviceListener)
            }
            val opened = if (forceRebind) apiClient.forceRebindService() else apiClient.openService()
            xmsServiceBound = apiClient.isServiceConnected || opened
            if (apiClient.isServiceConnected) {
                refreshXmsServiceApiLevel()
                discoverAndRegisterBandNodes(
                    allowPermissionPrompt = foregroundUiBridge?.isActivityResumed() == true
                )
            }
        } catch (_: Throwable) {
            xmsServiceBound = false
        }
    }

    /**
     * Proven `Gu-Mie/wrist-navigation` (`WearBridge.java`) + Xiaomi Official XMS 1.4 Handshake Sequence:
     * `getConnectedNodes` -> `checkPermission(DEVICE_MANAGER)` / `requestPermission` ->
     * `isWearAppInstalled(nodeId)` -> `addListener(nodeId)` (reusing active listener!) -> push `QUOTA`!
     */
    private fun discoverAndRegisterBandNodes(
        allowPermissionPrompt: Boolean,
        forceReregister: Boolean = false
    ) {
        try {
            val apiClient = ApiClient.getInstance(context)
            if (!apiClient.isServiceConnected) {
                apiClient.openService()
                return
            }
            refreshXmsServiceApiLevel()
            val nodeApi = Wearable.getNodeApi(context)
            nodeApi.getConnectedNodes(object : BaseApi.Callback<MutableList<Node>> {
                override fun onSuccess(nodes: MutableList<Node>?) {
                    if (nodes.isNullOrEmpty()) {
                        connectedBandNodes.clear()
                        listenerConfirmedNodes.clear()
                        listenerRegisteringNodes.clear()
                        return
                    }
                    val activeIds = HashSet<String>()
                    for (node in nodes) {
                        val nodeId = node.id ?: continue
                        if (nodeId.isBlank()) continue
                        activeIds.add(nodeId)
                        val nodeName = node.name?.ifBlank { "Xiaomi Smart Band 9 Pro" } ?: "Xiaomi Smart Band 9 Pro"
                        connectedBandNodes[nodeId] = nodeName
                        ensureNodeAuthorizedAndReady(
                            nodeId = nodeId,
                            nodeName = nodeName,
                            allowPermissionPrompt = allowPermissionPrompt,
                            forceReregister = forceReregister
                        )
                    }
                    val staleIds = connectedBandNodes.keys.filter { it !in activeIds }
                    for (stale in staleIds) {
                        connectedBandNodes.remove(stale)
                        listenerConfirmedNodes.remove(stale)
                        listenerRegisteringNodes.remove(stale)
                    }
                }

                override fun onFailure(status: Status?) {}
            })
        } catch (_: Throwable) {
        }
    }

    private fun ensureNodeAuthorizedAndReady(
        nodeId: String,
        nodeName: String,
        allowPermissionPrompt: Boolean,
        forceReregister: Boolean
    ) {
        val authApi = Wearable.getAuthApi(context)
        // Check optional NOTIFY permission non-blockingly for diagnostics
        authApi.checkPermission(nodeId, Permission.NOTIFY, object : BaseApi.Callback<Boolean> {
            override fun onSuccess(granted: Boolean?) {
                xmsNotifyGranted = granted == true
            }

            override fun onFailure(status: Status?) {}
        })

        // Primary gate: check DEVICE_MANAGER (data_manager) individually, just like Gu-Mie/wrist-navigation!
        authApi.checkPermission(nodeId, Permission.DEVICE_MANAGER, object : BaseApi.Callback<Boolean> {
            override fun onSuccess(granted: Boolean?) {
                if (granted == true) {
                    xmsDeviceManagerGranted = true
                    xmsPermissionGranted = true
                    lastPermissionStatus = 0
                    verifyWearAppAndRegisterListener(nodeId, nodeName, forceReregister)
                } else {
                    xmsDeviceManagerGranted = false
                    val nowElapsed = android.os.SystemClock.elapsedRealtime()
                    val backgroundAutoDue = (nowElapsed - lastAutoPermRequestElapsedMs) >= 15_000L
                    if (allowPermissionPrompt || backgroundAutoDue) {
                        lastAutoPermRequestElapsedMs = nowElapsed
                        requestDeviceManagerPermissionThenBind(
                            nodeId = nodeId,
                            nodeName = nodeName,
                            forceReregister = true
                        ) { _, _ -> }
                    }
                }
            }

            override fun onFailure(status: Status?) {
                lastPermissionStatus = status?.code ?: -1
                val nowElapsed = android.os.SystemClock.elapsedRealtime()
                val backgroundAutoDue = (nowElapsed - lastAutoPermRequestElapsedMs) >= 15_000L
                if (allowPermissionPrompt || backgroundAutoDue) {
                    lastAutoPermRequestElapsedMs = nowElapsed
                    requestDeviceManagerPermissionThenBind(
                        nodeId = nodeId,
                        nodeName = nodeName,
                        forceReregister = true
                    ) { _, _ -> }
                }
            }
        })
    }

    private fun requestDeviceManagerPermissionThenBind(
        nodeId: String,
        nodeName: String,
        forceReregister: Boolean,
        onDone: (Boolean, String) -> Unit
    ) {
        val authApi = Wearable.getAuthApi(context)
        val bothPerms = arrayOf(Permission.DEVICE_MANAGER, Permission.NOTIFY)
        authApi.requestPermission(nodeId, bothPerms, object : BaseApi.Callback<Array<Permission>> {
            override fun onSuccess(granted: Array<Permission>?) {
                val names = granted?.mapNotNull { it.name }?.toSet().orEmpty()
                val hasDm = names.isEmpty() || "data_manager" in names
                if ("notify" in names) xmsNotifyGranted = true
                if (hasDm) {
                    xmsDeviceManagerGranted = true
                    xmsPermissionGranted = true
                    lastPermissionStatus = 0
                    verifyWearAppAndRegisterListener(nodeId, nodeName, forceReregister) { ok, msg ->
                        onDone(ok, msg)
                    }
                } else {
                    requestDeviceManagerOnlyFallback(nodeId, nodeName, forceReregister, onDone)
                }
            }

            override fun onFailure(status: Status?) {
                lastPermissionStatus = status?.code ?: -1
                requestDeviceManagerOnlyFallback(nodeId, nodeName, forceReregister, onDone)
            }
        })
    }

    private fun requestDeviceManagerOnlyFallback(
        nodeId: String,
        nodeName: String,
        forceReregister: Boolean,
        onDone: (Boolean, String) -> Unit
    ) {
        val authApi = Wearable.getAuthApi(context)
        authApi.requestPermission(
            nodeId,
            arrayOf(Permission.DEVICE_MANAGER),
            object : BaseApi.Callback<Array<Permission>> {
                override fun onSuccess(granted: Array<Permission>?) {
                    xmsDeviceManagerGranted = true
                    xmsPermissionGranted = true
                    lastPermissionStatus = 0
                    verifyWearAppAndRegisterListener(nodeId, nodeName, forceReregister) { ok, msg ->
                        onDone(ok, msg)
                    }
                }

                override fun onFailure(status: Status?) {
                    val code = status?.code ?: -1
                    lastPermissionStatus = code
                    // Still attempt listener registration in case permission was already cached by Mi Fitness
                    verifyWearAppAndRegisterListener(nodeId, nodeName, forceReregister) { listenOk, _ ->
                        if (listenOk) {
                            xmsDeviceManagerGranted = true
                            xmsPermissionGranted = true
                            onDone(true, "🟢 已建立《小米运动健康》双向互联监听 ($nodeName)！")
                        } else {
                            onDone(
                                false,
                                "⚠️ 小米运动健康权限未就绪 ($code: ${describeXmsStatus(code)}) — 请先打开《小米运动健康》并允许穿戴设备管理授权。"
                            )
                        }
                    }
                }
            }
        )
    }

    private fun verifyWearAppAndRegisterListener(
        nodeId: String,
        nodeName: String,
        forceReregister: Boolean,
        onComplete: ((Boolean, String) -> Unit)? = null
    ) {
        subscribeConnectionDataItemSafe(nodeId, nodeName)
        try {
            Wearable.getNodeApi(context).isWearAppInstalled(nodeId, object : BaseApi.Callback<Boolean> {
                override fun onSuccess(installed: Boolean?) {
                    xmsWearAppInstalled = installed == true
                    lastInstallCheckStatus = if (installed == true) 0 else -8
                    registerMessageListenerOnce(nodeId, nodeName, forceReregister, onComplete)
                }

                override fun onFailure(status: Status?) {
                    lastInstallCheckStatus = status?.code ?: -1
                    if (lastInstallCheckStatus == -6 || lastInstallCheckStatus == -8 || lastInstallCheckStatus == -5) {
                        xmsWearAppInstalled = false
                    }
                    registerMessageListenerOnce(nodeId, nodeName, forceReregister, onComplete)
                }
            })
        } catch (_: Throwable) {
            registerMessageListenerOnce(nodeId, nodeName, forceReregister, onComplete)
        }
    }

    private fun registerMessageListenerOnce(
        nodeId: String,
        nodeName: String,
        forceReregister: Boolean,
        onComplete: ((Boolean, String) -> Unit)? = null
    ) {
        // Reuse already-confirmed listener for the same connected node (proven Gu-Mie/wrist-navigation rule!)
        if (!forceReregister && listenerConfirmedNodes.contains(nodeId)) {
            onComplete?.invoke(
                true,
                "🟢 已与《小米运动健康》保持双向共存互联 ($nodeName)！手环亮屏或点刷新即可秒同步。"
            )
            return
        }
        if (!listenerRegisteringNodes.add(nodeId)) {
            return
        }

        val doAdd = {
            try {
                Wearable.getMessageApi(context).addListener(nodeId, messageReceiver) { status ->
                    listenerRegisteringNodes.remove(nodeId)
                    val code = status?.code ?: -1
                    lastAddListenerStatus = code
                    if (status != null && status.isSuccess) {
                        listenerConfirmedNodes.add(nodeId)
                        ioExecutor.execute {
                            refreshBandBatteryIfStale(nodeId, waitIfUnknown = latestBandBatteryPct !in 1..100)
                            val quota = prepareQuotaPacketForBroadcast(hubClient.fetchBandQuotaFast(), nodeId)
                            sendToSingleBandNode(nodeId, quota.toString())
                        }
                        onComplete?.invoke(
                            true,
                            "🟢 已与《小米运动健康》建立共存互联通道 ($nodeName)！权限与双向监听已激活。"
                        )
                    } else {
                        listenerConfirmedNodes.remove(nodeId)
                        if (code == -7) {
                            xmsDeviceManagerGranted = false
                        }
                        val extra = if (xmsWearAppInstalled == false) {
                            "（手环尚未检出同签名 KemiHolo 快应用，请先刷入 RPK）"
                        } else {
                            ""
                        }
                        onComplete?.invoke(
                            false,
                            "⚠️ 注册小米运动健康消息监听返回 ($code: ${describeXmsStatus(code)})$extra"
                        )
                    }
                }
            } catch (_: Throwable) {
                listenerRegisteringNodes.remove(nodeId)
                onComplete?.invoke(false, "⚠️ 注册小米运动健康消息监听异常")
            }
        }

        if (forceReregister && listenerConfirmedNodes.remove(nodeId)) {
            try {
                Wearable.getMessageApi(context).removeListener(nodeId) {
                    doAdd()
                }
            } catch (_: Throwable) {
                doAdd()
            }
        } else {
            doAdd()
        }
    }

    private fun subscribeConnectionDataItemSafe(nodeId: String, nodeName: String) {
        try {
            val nodeApi = Wearable.getNodeApi(context)
            nodeApi.query(nodeId, DataItem.ITEM_CONNECTION, object : BaseApi.Callback<DataQueryResult> {
                override fun onSuccess(res: DataQueryResult?) {
                    if (res == null || res.isConnected) {
                        connectedBandNodes[nodeId] = nodeName
                    }
                }

                override fun onFailure(status: Status?) {}
            })
            refreshBandBatteryIfStale(nodeId, waitIfUnknown = false)
            nodeApi.subscribe(nodeId, DataItem.ITEM_CONNECTION) { _, _, subResult ->
                if (subResult != null &&
                    subResult.connectedStatus != DataSubscribeResult.RESULT_CONNECTION_CONNECTED
                ) {
                    connectedBandNodes.remove(nodeId)
                    listenerConfirmedNodes.remove(nodeId)
                    listenerRegisteringNodes.remove(nodeId)
                } else {
                    connectedBandNodes[nodeId] = nodeName
                    if (!listenerConfirmedNodes.contains(nodeId)) {
                        ensureNodeAuthorizedAndReady(
                            nodeId = nodeId,
                            nodeName = nodeName,
                            allowPermissionPrompt = foregroundUiBridge?.isActivityResumed() == true,
                            forceReregister = true
                        )
                    }
                    refreshBandBatteryIfStale(nodeId, waitIfUnknown = false)
                }
            }
            nodeApi.subscribe(nodeId, DataItem.ITEM_CHARGING) { _, _, subResult ->
                if (subResult != null) {
                    val isChg = subResult.chargingStatus == DataSubscribeResult.RESULT_CHARGING_START
                    nodeChargingMap[nodeId] = isChg
                    latestBandCharging = isChg
                    refreshBandBatteryIfStale(nodeId, waitIfUnknown = false, force = true)
                }
            }
        } catch (_: Throwable) {
        }
    }

    private fun refreshBandBatteryIfStale(
        nodeId: String,
        waitIfUnknown: Boolean,
        force: Boolean = false
    ) {
        if (nodeId.isBlank()) return
        val now = android.os.SystemClock.elapsedRealtime()
        val cached = nodeBatteryMap[nodeId] ?: latestBandBatteryPct
        if (!force && cached in 1..100 && now - lastBatteryQueryAtMs < 30_000L) {
            return
        }
        lastBatteryQueryAtMs = now
        val latch = if (waitIfUnknown && cached !in 1..100) CountDownLatch(1) else null
        try {
            val nodeApi = Wearable.getNodeApi(context)
            nodeApi.query(nodeId, DataItem.ITEM_BATTERY, object : BaseApi.Callback<DataQueryResult> {
                override fun onSuccess(res: DataQueryResult?) {
                    val pct = res?.battery ?: -1
                    if (pct in 1..100) {
                        nodeBatteryMap[nodeId] = pct
                        latestBandBatteryPct = pct
                    }
                    latch?.countDown()
                }

                override fun onFailure(status: Status?) {
                    latch?.countDown()
                }
            })
            nodeApi.query(nodeId, DataItem.ITEM_CHARGING, object : BaseApi.Callback<DataQueryResult> {
                override fun onSuccess(res: DataQueryResult?) {
                    if (res != null) {
                        nodeChargingMap[nodeId] = res.isCharging
                        latestBandCharging = res.isCharging
                    }
                }

                override fun onFailure(status: Status?) {}
            })
            latch?.await(180, TimeUnit.MILLISECONDS)
        } catch (_: Throwable) {
            latch?.countDown()
        }
    }

    private fun enrichWithBandBattery(pkt: JSONObject, nodeId: String?): JSONObject {
        val bat = (if (!nodeId.isNullOrBlank()) nodeBatteryMap[nodeId] else null) ?: latestBandBatteryPct
        val chg = (if (!nodeId.isNullOrBlank()) nodeChargingMap[nodeId] else null) ?: latestBandCharging
        if (bat in 1..100 && !pkt.has("bat")) {
            pkt.put("bat", bat)
        }
        if (chg && !pkt.has("chg")) {
            pkt.put("chg", 1)
        }
        return pkt
    }

    private fun sendToSingleBandNode(
        nodeId: String,
        jsonText: String,
        onSent: ((Int) -> Unit)? = null
    ) {
        try {
            Wearable.getMessageApi(context).sendMessage(
                nodeId,
                jsonText.toByteArray(Charsets.UTF_8)
            ) { status ->
                val code = status?.code ?: -1
                lastSendStatus = code
                if (status != null && status.isSuccess) {
                    txPacketCount.incrementAndGet()
                    lastTxAtWallMs = System.currentTimeMillis()
                } else if (code == -7) {
                    xmsDeviceManagerGranted = false
                    listenerConfirmedNodes.remove(nodeId)
                    val nodeName = connectedBandNodes[nodeId] ?: "Xiaomi Smart Band 9 Pro"
                    ensureNodeAuthorizedAndReady(
                        nodeId = nodeId,
                        nodeName = nodeName,
                        allowPermissionPrompt = foregroundUiBridge?.isActivityResumed() == true,
                        forceReregister = true
                    )
                } else if (code == -4) {
                    listenerConfirmedNodes.remove(nodeId)
                }
                onSent?.invoke(code)
            }
        } catch (_: Throwable) {
            lastSendStatus = -4
            onSent?.invoke(-4)
        }
    }

    /**
     * Core Xiaomi Smart Band 9 Pro & Smartwatch Vela `@system.interconnect` protocol processor.
     * Supports ultra-slim `GET_QUOTA` (`< 240B` `QUOTA` with active `top` summary & `NodeApi` battery `%`),
     * plus full 5-page Smartwatch commands (`GET_SNAPSHOT`, `GET_THREAD`, `VOICE_PTT_*`, etc.).
     */
    fun handleBandCommand(
        cmdJson: JSONObject,
        sourceNodeId: String? = null,
        emitToBand: (JSONObject) -> Unit
    ) {
        val cmd = cmdJson.optString("cmd").trim().uppercase()
        if (cmd.isBlank()) return
        lastCommandSummary = cmd

        val effNodeId = sourceNodeId?.takeIf { it.isNotBlank() } ?: connectedBandNodes.keys.firstOrNull()
        if (!effNodeId.isNullOrBlank() && (cmd == "GET_QUOTA" || cmd == "GET_SNAPSHOT" || cmd == "PING")) {
            refreshBandBatteryIfStale(effNodeId, waitIfUnknown = latestBandBatteryPct !in 1..100)
        }

        when (cmd) {
            "GET_QUOTA" -> {
                val quota = prepareQuotaPacketForBroadcast(hubClient.fetchBandQuotaFast(), effNodeId)
                emitToBand(quota)
            }

            "PING" -> {
                if (cmdJson.optBoolean("lite", false)) {
                    val quota = prepareQuotaPacketForBroadcast(hubClient.fetchBandQuotaFast(), effNodeId)
                    quota.put("pongTs", cmdJson.optLong("ts", System.currentTimeMillis()))
                    emitToBand(quota)
                } else {
                    val snap = prepareSnapshotPacketForBroadcast(
                        hubClient.fetchBandCompactSnapshotFast(includeArchived = true),
                        effNodeId
                    )
                    snap.put("pongTs", cmdJson.optLong("ts", System.currentTimeMillis()))
                    emitToBand(snap)
                }
            }

            "GET_SNAPSHOT" -> {
                val includeArch = cmdJson.optBoolean("includeArchived", true)
                val snap = prepareSnapshotPacketForBroadcast(
                    hubClient.fetchBandCompactSnapshotFast(includeArchived = includeArch),
                    effNodeId
                )
                emitToBand(snap)
            }

            "GET_THREAD" -> {
                val convId = cmdJson.optString("convId").ifBlank { cmdJson.optString("conversationId") }
                val dev = cmdJson.optString("device").ifBlank { cmdJson.optString("targetDevice") }
                if (convId.isNotBlank()) {
                    val thread = hubClient.fetchBandThreadFast(convId, dev, limit = 4)
                    emitToBand(thread)
                }
            }

            "NEW_SESSION" -> {
                val text = cmdJson.optString("text").trim()
                if (text.isBlank()) return
                val family = cmdJson.optString("family", "helium")
                val effort = cmdJson.optString("effort", "medium")
                val useRole = cmdJson.optBoolean("useRoleCard", true)
                val targetDev = cmdJson.optString("device").ifBlank { cmdJson.optString("targetDevice") }

                val sendRes = hubClient.sendNewQuickAsk(
                    text = text,
                    family = family,
                    effort = effort,
                    useRoleCard = useRole,
                    targetDeviceHint = targetDev
                )
                val createdId = sendRes.optString("conversationId")
                val snap = hubClient.fetchBandCompactSnapshotFast(includeArchived = true)
                if (createdId.isNotBlank()) {
                    snap.put("createdConvId", createdId)
                }
                if (!sendRes.optBoolean("ok", false)) {
                    snap.put("lastError", sendRes.optString("error", "创建会话失败"))
                }
                emitToBand(snap)
                if (createdId.isNotBlank()) {
                    emitToBand(hubClient.fetchBandThreadFast(createdId, targetDev, limit = 4))
                }
            }

            "REPLY_SESSION" -> {
                val convId = cmdJson.optString("convId").ifBlank { cmdJson.optString("conversationId") }
                val dev = cmdJson.optString("device").ifBlank { cmdJson.optString("targetDevice") }
                val text = cmdJson.optString("text").trim()
                if (convId.isBlank() || text.isBlank()) return

                val replyRes = hubClient.sendSessionReply(convId, dev, text)
                val thread = hubClient.fetchBandThreadFast(convId, dev, limit = 4)
                if (!replyRes.optBoolean("ok", false)) {
                    thread.put("lastError", replyRes.optString("error", "发送失败"))
                }
                emitToBand(thread)
                emitToBand(hubClient.fetchBandCompactSnapshotFast(includeArchived = true))
            }

            "MANAGE_SESSION" -> {
                val action = cmdJson.optString("action").trim().lowercase()
                val convId = cmdJson.optString("convId").ifBlank { cmdJson.optString("conversationId") }
                val dev = cmdJson.optString("device").ifBlank { cmdJson.optString("targetDevice") }
                if (convId.isBlank() || action.isBlank()) return

                hubClient.manageSession(action, convId, dev)
                emitToBand(hubClient.fetchBandCompactSnapshotFast(includeArchived = true))
            }

            "PHONE_VOICE_TOGGLE" -> {
                if (speechHelper.isListening) {
                    speechHelper.stopListening()
                } else {
                    handleBandVoiceStart(cmdJson, forcePhoneOnly = true, emitToBand = emitToBand)
                }
            }

            "VOICE_PTT_START" -> {
                handleBandVoiceStart(cmdJson, forcePhoneOnly = false, emitToBand = emitToBand)
            }

            "VOICE_PTT_STOP" -> {
                speechHelper.stopListening()
            }

            "VOICE_PTT_CANCEL" -> {
                speechHelper.cancelListening()
                foregroundUiBridge?.onBandVoiceStoppedOrError(null)
                val phoneOnly = cmdJson.optInt("phoneOnly", 0) == 1 || cmdJson.optBoolean("phoneOnly", false)
                if (phoneOnly) {
                    emitToBand(JSONObject().put("type", "V").put("st", "empty"))
                } else {
                    emitToBand(
                        JSONObject()
                            .put("type", "VOICE_STATE")
                            .put("listening", false)
                            .put("partial", "")
                            .put("final", "")
                            .put("error", JSONObject.NULL)
                    )
                }
            }
        }
    }

    private fun isPhoneScreenLockedOrOff(): Boolean {
        val km = context.getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
        val pm = context.getSystemService(Context.POWER_SERVICE) as? PowerManager
        val locked = km?.isKeyguardLocked == true
        val screenOff = pm != null && !pm.isInteractive
        return locked || screenOff
    }

    private fun bringPhoneAppToForeground(autoSubmit: Boolean, requestMicPerm: Boolean) {
        val openIntent = Intent(context, MobileMainActivity::class.java).apply {
            addFlags(
                Intent.FLAG_ACTIVITY_NEW_TASK or
                    Intent.FLAG_ACTIVITY_SINGLE_TOP or
                    Intent.FLAG_ACTIVITY_REORDER_TO_FRONT
            )
            putExtra(EXTRA_BAND_VOICE_TRIGGER, true)
            putExtra(EXTRA_BAND_VOICE_AUTO_SUBMIT, autoSubmit)
            putExtra(EXTRA_BAND_VOICE_NEED_MIC_PERM, requestMicPerm)
        }
        try {
            context.startActivity(openIntent)
        } catch (_: Throwable) {
            postBandVoiceFallbackNotification(openIntent)
        }
    }

    private fun postBandVoiceFallbackNotification(openIntent: Intent) {
        try {
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
            val pi = PendingIntent.getActivity(
                context,
                295,
                openIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            val notif = NotificationCompat.Builder(context, "kemiholo_session_alerts")
                .setSmallIcon(android.R.drawable.ic_btn_speak_now)
                .setContentTitle("手环语音输入请求")
                .setContentText("轻触打开 KemiHolo 立即语音提问")
                .setContentIntent(pi)
                .setAutoCancel(true)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .build()
            nm.notify(19549, notif)
        } catch (_: Throwable) {
        }
    }

    private fun handleBandVoiceStart(
        cmdJson: JSONObject,
        forcePhoneOnly: Boolean,
        emitToBand: (JSONObject) -> Unit
    ) {
        val phoneOnly = forcePhoneOnly ||
            cmdJson.optInt("phoneOnly", 0) == 1 ||
            cmdJson.optBoolean("phoneOnly", false)
        val autoSubmit = phoneOnly ||
            cmdJson.optInt("autoSend", 0) == 1 ||
            cmdJson.optBoolean("autoSend", false)

        // 1. If phone is locked or screen is off, Android 12+ blocks background microphone — inform wrist cleanly!
        if (isPhoneScreenLockedOrOff()) {
            val unlockReply = JSONObject().put("type", "V").put("st", "unlock")
            emitToBand(unlockReply)
            if (!phoneOnly) {
                emitToBand(
                    JSONObject()
                        .put("type", "VOICE_STATE")
                        .put("listening", false)
                        .put("partial", "")
                        .put("final", "")
                        .put("error", "请解锁手机屏幕说话")
                )
            }
            return
        }

        // 2. Check RECORD_AUDIO permission; if missing, bring phone UI to front to prompt permission
        val hasMicPerm = ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.RECORD_AUDIO
        ) == PackageManager.PERMISSION_GRANTED
        if (!hasMicPerm) {
            val ui = foregroundUiBridge
            if (ui != null && ui.isActivityResumed()) {
                mainHandler.post {
                    ui.requestMicPermissionAndStartBandVoice(autoSubmit) {
                        val denied = JSONObject().put("type", "V").put("st", "perm")
                        emitToBand(denied)
                        broadcastJsonToBand(denied)
                    }
                }
            } else {
                bringPhoneAppToForeground(autoSubmit = autoSubmit, requestMicPerm = true)
                emitToBand(JSONObject().put("type", "V").put("st", "perm"))
            }
            return
        }

        // 3. Bring MobileMainActivity to foreground so Android 12+ TOP UID mic works & Quick-Ask opens on phone!
        val wasAlreadyResumed = foregroundUiBridge?.isActivityResumed() == true
        if (!wasAlreadyResumed) {
            bringPhoneAppToForeground(autoSubmit = false, requestMicPerm = false)
        }

        val listeningTiny = JSONObject().put("type", "V").put("st", "listening")
        emitToBand(listeningTiny)
        if (!phoneOnly) {
            emitToBand(
                JSONObject()
                    .put("type", "VOICE_STATE")
                    .put("listening", true)
                    .put("partial", "")
                    .put("final", "")
                    .put("error", JSONObject.NULL)
            )
        }

        val startDelayMs = if (wasAlreadyResumed) 0L else 220L
        mainHandler.postDelayed({
            startMainThreadBandSpeechSession(
                phoneOnly = phoneOnly,
                autoSubmit = autoSubmit,
                emitToBand = emitToBand
            )
        }, startDelayMs)
    }

    /**
     * Starts a main-thread [SpeechRecognizer] session bound to the foreground [MobileMainActivity] when available,
     * streaming partial text live into the phone's Quick-Ask input box and auto-submitting on the phone!
     */
    fun startMainThreadBandSpeechSession(
        phoneOnly: Boolean = true,
        autoSubmit: Boolean = true,
        emitToBand: ((JSONObject) -> Unit)? = null
    ) {
        mainHandler.post {
            val ui = foregroundUiBridge
            val hostCtx: Context = ui?.getForegroundActivity() ?: context.applicationContext
            ui?.onBandVoiceListeningStarted()

            fun replyBand(pkt: JSONObject) {
                if (emitToBand != null) {
                    emitToBand(pkt)
                }
                broadcastJsonToBand(pkt)
            }

            speechHelper.startListening(
                callback = object : NativeSpeechHelper.Callback {
                    override fun onListeningStarted() {
                        foregroundUiBridge?.onBandVoiceListeningStarted()
                        replyBand(JSONObject().put("type", "V").put("st", "listening"))
                        if (!phoneOnly) {
                            replyBand(
                                JSONObject()
                                    .put("type", "VOICE_STATE")
                                    .put("listening", true)
                                    .put("partial", "")
                                    .put("final", "")
                                    .put("error", JSONObject.NULL)
                            )
                        }
                    }

                    override fun onPartialText(partial: String) {
                        foregroundUiBridge?.onBandVoicePartial(partial)
                        if (!phoneOnly) {
                            replyBand(
                                JSONObject()
                                    .put("type", "VOICE_STATE")
                                    .put("listening", true)
                                    .put("partial", HubApiClient.sanitizeForVelaFont(partial))
                                    .put("final", "")
                                    .put("error", JSONObject.NULL)
                            )
                        }
                    }

                    override fun onFinalText(finalText: String) {
                        val trimmed = finalText.trim()
                        val submittedViaUi = foregroundUiBridge?.onBandVoiceFinal(trimmed, autoSubmit) == true
                        if (autoSubmit && trimmed.isNotEmpty() && !submittedViaUi && prefs.isHubConfigured) {
                            ioExecutor.execute {
                                hubClient.sendNewQuickAsk(text = trimmed)
                            }
                        }
                        // Tiny < 40B confirmation back to Band 9 Pro — NEVER send long conversation text!
                        replyBand(JSONObject().put("type", "V").put("st", "sent"))
                        if (!phoneOnly) {
                            replyBand(
                                JSONObject()
                                    .put("type", "VOICE_STATE")
                                    .put("listening", false)
                                    .put("partial", HubApiClient.sanitizeForVelaFont(trimmed))
                                    .put("final", HubApiClient.sanitizeForVelaFont(trimmed))
                                    .put("error", JSONObject.NULL)
                            )
                        }
                    }

                    override fun onError(message: String) {
                        onErrorCode(SpeechRecognizer.ERROR_CLIENT, message)
                    }

                    override fun onErrorCode(errorCode: Int, message: String) {
                        foregroundUiBridge?.onBandVoiceStoppedOrError(message)
                        val blockedByLockOrBg = errorCode == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS ||
                            errorCode == SpeechRecognizer.ERROR_AUDIO ||
                            isPhoneScreenLockedOrOff()
                        if (blockedByLockOrBg) {
                            val openIntent = Intent(context, MobileMainActivity::class.java).apply {
                                addFlags(
                                    Intent.FLAG_ACTIVITY_NEW_TASK or
                                        Intent.FLAG_ACTIVITY_SINGLE_TOP or
                                        Intent.FLAG_ACTIVITY_REORDER_TO_FRONT
                                )
                                putExtra(EXTRA_BAND_VOICE_TRIGGER, true)
                                putExtra(EXTRA_BAND_VOICE_AUTO_SUBMIT, autoSubmit)
                            }
                            postBandVoiceFallbackNotification(openIntent)
                            replyBand(JSONObject().put("type", "V").put("st", "unlock"))
                        } else {
                            replyBand(JSONObject().put("type", "V").put("st", "empty"))
                        }
                        if (!phoneOnly) {
                            replyBand(
                                JSONObject()
                                    .put("type", "VOICE_STATE")
                                    .put("listening", false)
                                    .put("partial", "")
                                    .put("final", "")
                                    .put("error", HubApiClient.sanitizeForVelaFont(message))
                            )
                        }
                    }
                },
                language = "zh-CN",
                hostContext = hostCtx
            )
        }
    }

    /**
     * Localhost-only HTTP JSON endpoint (`http://127.0.0.1:19549/vela`) for ADB E2E protocol verification.
     */
    private fun startLocalhostTestBridge() {
        ioExecutor.execute {
            try {
                val srv = ServerSocket(TEST_BRIDGE_PORT, 8, InetAddress.getByName("127.0.0.1"))
                loopbackServer = srv
                while (running.get() && !srv.isClosed) {
                    val client = try {
                        srv.accept()
                    } catch (_: Throwable) {
                        break
                    }
                    ioExecutor.execute { handleLocalTestSocket(client) }
                }
            } catch (_: Throwable) {
            }
        }
    }

    private fun handleLocalTestSocket(socket: Socket) {
        socket.use { sock ->
            sock.soTimeout = 8000
            val reader = BufferedReader(InputStreamReader(sock.getInputStream(), Charsets.UTF_8))
            val requestLine = reader.readLine() ?: return
            val parts = requestLine.split(" ")
            val method = parts.getOrNull(0).orEmpty()
            val path = parts.getOrNull(1).orEmpty()

            var contentLength = 0
            while (true) {
                val hdr = reader.readLine() ?: break
                if (hdr.isEmpty()) break
                if (hdr.startsWith("Content-Length:", ignoreCase = true)) {
                    contentLength = hdr.substringAfter(':').trim().toIntOrNull() ?: 0
                }
            }

            val bodyChars = CharArray(contentLength.coerceIn(0, 65536))
            var offset = 0
            while (offset < bodyChars.size) {
                val r = reader.read(bodyChars, offset, bodyChars.size - offset)
                if (r <= 0) break
                offset += r
            }
            val bodyStr = String(bodyChars, 0, offset)

            val respObj = if (method == "GET" && path.startsWith("/status")) {
                JSONObject()
                    .put("ok", true)
                    .put("package", context.packageName)
                    .put("xmsBound", xmsServiceBound)
                    .put("xmsPermissionGranted", xmsPermissionGranted)
                    .put("listenerConfirmedNodes", JSONArray(listenerConfirmedNodes.toList()))
                    .put("directInterconnectDefaultEnabled", XiaomiAuthKeyFetcher.isDirectInterconnectEnabled(context))
                    .put("directProtobufReady", directClient.isAuthenticatedReady)
                    .put("directSummary", directClient.getActiveSummary() ?: JSONObject.NULL)
                    .put("connectedNodes", JSONArray(connectedBandNodes.values.toList()))
                    .put("hubConfigured", prefs.isHubConfigured)
                    .put("statusText", getStatusText())
                    .put("xmsDiagnostics", buildXmsDiagnosticsJson())
            } else {
                val cmdObj = parseIncomingBandJson(bodyStr)
                if (cmdObj == null) {
                    JSONObject().put("ok", false).put("error", "Invalid Band JSON payload")
                } else {
                    val emitted = CopyOnWriteArrayList<JSONObject>()
                    handleBandCommand(cmdObj) { emitted.add(it) }
                    JSONObject()
                        .put("ok", true)
                        .put("frames", JSONArray(emitted))
                }
            }

            val bytes = respObj.toString().toByteArray(Charsets.UTF_8)
            val httpResp = "HTTP/1.1 200 OK\r\n" +
                "Content-Type: application/json; charset=utf-8\r\n" +
                "Content-Length: ${bytes.size}\r\n" +
                "Connection: close\r\n\r\n"
            val out = sock.getOutputStream()
            out.write(httpResp.toByteArray(Charsets.UTF_8))
            out.write(bytes)
            out.flush()
        }
    }

    companion object {
        const val TEST_BRIDGE_PORT = 19549
        const val EXTRA_BAND_VOICE_TRIGGER = "com.kemiholo.companion.EXTRA_BAND_VOICE_TRIGGER"
        const val EXTRA_BAND_VOICE_AUTO_SUBMIT = "com.kemiholo.companion.EXTRA_BAND_VOICE_AUTO_SUBMIT"
        const val EXTRA_BAND_VOICE_NEED_MIC_PERM = "com.kemiholo.companion.EXTRA_BAND_VOICE_NEED_MIC_PERM"
        private const val HAPTIC_COOLDOWN_MS = 5200L

        /**
         * Unwraps Vela `@system.interconnect` payloads whether transmitted as direct JSON object,
         * quoted JSON string, or `{"data": "..."}` / `{"data": {...}}` wrapper.
         */
        fun parseIncomingBandJson(rawText: String?): JSONObject? {
            var trimmed = rawText?.trim().orEmpty()
            if (trimmed.isEmpty()) return null
            if (trimmed.equals("[object Object]", ignoreCase = true)) {
                return JSONObject().put("cmd", "GET_QUOTA")
            }
            return try {
                if (trimmed.startsWith("\"")) {
                    val unquoted = JSONTokener(trimmed).nextValue()
                    if (unquoted is String) {
                        trimmed = unquoted.trim()
                    }
                }
                if (trimmed.equals("[object Object]", ignoreCase = true)) {
                    return JSONObject().put("cmd", "GET_QUOTA")
                }
                if (!trimmed.startsWith("{")) return null
                val obj = JSONObject(trimmed)
                if (obj.has("cmd")) return obj
                if (obj.has("data")) {
                    when (val inner = obj.get("data")) {
                        is JSONObject -> if (inner.has("cmd")) return inner
                        is String -> {
                            val s = inner.trim()
                            if (s.equals("[object Object]", ignoreCase = true)) {
                                return JSONObject().put("cmd", "GET_QUOTA")
                            }
                            if (s.startsWith("{")) {
                                val innerObj = JSONObject(s)
                                if (innerObj.has("cmd")) return innerObj
                            }
                        }
                    }
                }
                obj
            } catch (_: Throwable) {
                null
            }
        }
    }
}
