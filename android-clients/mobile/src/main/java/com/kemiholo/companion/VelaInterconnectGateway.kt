package com.kemiholo.companion

import android.content.Context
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
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Xiaomi Vela `@system.interconnect` Companion Gateway (`com.kemiholo.companion`)
 *
 * Dual-Transport Architecture (Zero-Root, Zero-AstroBox Required):
 * 1. Direct Bluetooth Protobuf `THIRDPARTY_APP` (`Command Type 20`) via [XiaomiBandDirectClient] —
 *    works 100% standalone on any Android phone using saved `MAC` + `AuthKey` without MiWearBridge or AstroBox.
 * 2. Xiaomi Mi Fitness `XMS_WEARABLE_SERVICE` (`com.mi.health` / `com.xiaomi.wearable`) —
 *    coexists seamlessly when Mi Fitness holds the Bluetooth link.
 * 3. Isolated localhost-only JSON verification bridge at `127.0.0.1:19549` for ADB E2E tests.
 */
class VelaInterconnectGateway(
    private val context: Context,
    private val prefs: HoloPrefsStore,
    private val hubClient: HubApiClient
) {
    private val ioExecutor = Executors.newCachedThreadPool()
    private val speechHelper = NativeSpeechHelper(context.applicationContext)
    private val connectedBandNodes = ConcurrentHashMap<String, String>() // nodeId -> nodeName
    private val lastHapticAtByEvent = ConcurrentHashMap<String, Long>()
    private val running = AtomicBoolean(false)

    val directClient = XiaomiBandDirectClient(context.applicationContext)

    private var loopbackServer: ServerSocket? = null
    private var xmsServiceBound: Boolean = false

    @Volatile
    var lastCommandSummary: String = "等待手环指令"
        private set

    init {
        directClient.messageListener = object : XiaomiBandDirectClient.InterconnectMessageListener {
            override fun onDirectSessionReady(deviceName: String, mac: String) {
                ioExecutor.execute {
                    val snap = hubClient.fetchBandCompactSnapshotFast(includeArchived = true)
                    directClient.sendDirectInterconnectJson(snap.toString())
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
                ioExecutor.execute {
                    handleBandCommand(parsed) { replyJson ->
                        directClient.sendDirectInterconnectJson(replyJson.toString())
                    }
                }
            }

            override fun onDirectDisconnected(reason: String) {
                // Auto-fallback to XMS_WEARABLE_SERVICE if Mi Fitness took over the Bluetooth link
            }
        }
    }

    private val serviceListener = object : OnServiceConnectionListener {
        override fun onServiceConnected() {
            xmsServiceBound = true
            discoverAndRegisterBandNodes()
        }

        override fun onServiceDisconnected() {
            xmsServiceBound = false
            connectedBandNodes.clear()
        }
    }

    private val messageReceiver = OnMessageReceivedListener { nodeId, rawBytes ->
        val rawStr = try {
            String(rawBytes ?: ByteArray(0), Charsets.UTF_8)
        } catch (_: Throwable) {
            ""
        }
        val parsed = parseIncomingBandJson(rawStr) ?: return@OnMessageReceivedListener
        ioExecutor.execute {
            handleBandCommand(parsed) { replyJson ->
                sendToSingleBandNode(nodeId, replyJson.toString())
            }
        }
    }

    fun start() {
        if (!running.compareAndSet(false, true)) return
        bindXiaomiWearableSdk()
        maybeAutoConnectDirectProtobuf()
        startLocalhostTestBridge()
    }

    fun stop() {
        if (!running.compareAndSet(true, false)) return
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
                msgApi.removeListener(nodeId) {}
            }
        } catch (_: Throwable) {
        }
        connectedBandNodes.clear()
    }

    fun refreshBandConnection() {
        ioExecutor.execute {
            bindXiaomiWearableSdk()
            discoverAndRegisterBandNodes()
            maybeAutoConnectDirectProtobuf()
        }
    }

    private fun maybeAutoConnectDirectProtobuf() {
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
        return when {
            directSummary != null -> {
                "🟢 已建立手环直连加密通道: $directSummary (最近: $lastCommandSummary)"
            }
            connectedBandNodes.isNotEmpty() -> {
                val names = connectedBandNodes.values.joinToString(", ")
                "🟢 已通过小米运动健康连接: $names (最近: $lastCommandSummary)"
            }
            xmsServiceBound -> "🟡 小米运动健康服务已就绪（也可点击「⌚ 手环直装」一键刷入 .rpk 或开启蓝牙直连）"
            else -> "⚪ 待连接手环 · 点击「⌚ 手环直装」可免 AstroBox 一键取 Key 刷入 .rpk 并开启蓝牙直连"
        }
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

        val alert = JSONObject()
            .put("type", "HAPTIC_ALERT")
            .put("event", event)
            .put("title", title.take(36))
            .put("vibe", if (event == "error") "double" else vibe)
        broadcastJsonToBand(alert)

        // Also send system wearable notify via Xiaomi NotifyApi if connected
        val notifyPrefix = when (event) {
            "celebrate" -> "🎉 任务完成"
            "error" -> "❗ 会话异常"
            "waiting_input" -> "❓ 等待确认"
            else -> "KemiHolo"
        }
        for (nodeId in connectedBandNodes.keys) {
            try {
                Wearable.getNotifyApi(context).sendNotify(nodeId, notifyPrefix, title.take(60)) {}
            } catch (_: Throwable) {
            }
        }
    }

    private fun bindXiaomiWearableSdk() {
        try {
            val apiClient = ApiClient.getInstance(context)
            if (!apiClient.onServiceConnectionListener.contains(serviceListener)) {
                apiClient.onServiceConnectionListener.add(serviceListener)
            }
            val opened = apiClient.openService()
            xmsServiceBound = apiClient.isServiceConnected || opened
            if (apiClient.isServiceConnected) {
                discoverAndRegisterBandNodes()
            }
        } catch (_: Throwable) {
            xmsServiceBound = false
        }
    }

    private fun discoverAndRegisterBandNodes() {
        try {
            val nodeApi = Wearable.getNodeApi(context)
            nodeApi.getConnectedNodes(object : BaseApi.Callback<MutableList<Node>> {
                override fun onSuccess(nodes: MutableList<Node>?) {
                    if (nodes.isNullOrEmpty()) return
                    for (node in nodes) {
                        val nodeId = node.id ?: continue
                        val nodeName = node.name?.ifBlank { "Xiaomi Band 9 Pro" } ?: "Xiaomi Band 9 Pro"
                        authorizeAndSubscribeNode(nodeId, nodeName)
                    }
                }

                override fun onFailure(status: Status?) {}
            })
        } catch (_: Throwable) {
        }
    }

    private fun authorizeAndSubscribeNode(nodeId: String, nodeName: String) {
        val authApi = Wearable.getAuthApi(context)
        val perms = arrayOf(Permission.DEVICE_MANAGER, Permission.NOTIFY)
        authApi.checkPermissions(nodeId, perms, object : BaseApi.Callback<Array<Boolean>> {
            override fun onSuccess(results: Array<Boolean>?) {
                val allGranted = results != null && results.all { it == true }
                if (allGranted) {
                    attachNodeListeners(nodeId, nodeName)
                } else {
                    authApi.requestPermission(nodeId, perms, object : BaseApi.Callback<Array<Permission>> {
                        override fun onSuccess(granted: Array<Permission>?) {
                            attachNodeListeners(nodeId, nodeName)
                        }

                        override fun onFailure(status: Status?) {
                            // Even if NOTIFY is not granted yet, try attaching MessageApi listener
                            attachNodeListeners(nodeId, nodeName)
                        }
                    })
                }
            }

            override fun onFailure(status: Status?) {
                attachNodeListeners(nodeId, nodeName)
            }
        })
    }

    private fun attachNodeListeners(nodeId: String, nodeName: String) {
        val nodeApi = Wearable.getNodeApi(context)
        nodeApi.query(nodeId, DataItem.ITEM_CONNECTION, object : BaseApi.Callback<DataQueryResult> {
            override fun onSuccess(res: DataQueryResult?) {
                connectedBandNodes[nodeId] = nodeName
                try {
                    nodeApi.subscribe(nodeId, DataItem.ITEM_CONNECTION) { _, _, subResult ->
                        if (subResult != null && subResult.connectedStatus == 0) {
                            connectedBandNodes.remove(nodeId)
                        } else {
                            connectedBandNodes[nodeId] = nodeName
                        }
                    }
                } catch (_: Throwable) {
                }
                Wearable.getMessageApi(context).addListener(nodeId, messageReceiver) { status ->
                    if (status != null && status.isSuccess) {
                        ioExecutor.execute {
                            val snap = hubClient.fetchBandCompactSnapshotFast(includeArchived = true)
                            sendToSingleBandNode(nodeId, snap.toString())
                        }
                    }
                }
            }

            override fun onFailure(status: Status?) {}
        })
    }

    private fun sendToSingleBandNode(nodeId: String, jsonText: String) {
        try {
            Wearable.getMessageApi(context).sendMessage(
                nodeId,
                jsonText.toByteArray(Charsets.UTF_8)
            ) {}
        } catch (_: Throwable) {
        }
    }

    /**
     * Core Xiaomi Smart Band 9 Pro `@system.interconnect` protocol processor.
     * Supports PING, GET_SNAPSHOT, GET_THREAD, NEW_SESSION, REPLY_SESSION,
     * MANAGE_SESSION, VOICE_PTT_START, VOICE_PTT_STOP, VOICE_PTT_CANCEL.
     */
    fun handleBandCommand(cmdJson: JSONObject, emitToBand: (JSONObject) -> Unit) {
        val cmd = cmdJson.optString("cmd").trim().uppercase()
        if (cmd.isBlank()) return
        lastCommandSummary = cmd

        when (cmd) {
            "PING" -> {
                val snap = hubClient.fetchBandCompactSnapshotFast(includeArchived = true)
                snap.put("pongTs", cmdJson.optLong("ts", System.currentTimeMillis()))
                emitToBand(snap)
            }

            "GET_SNAPSHOT" -> {
                val includeArch = cmdJson.optBoolean("includeArchived", true)
                val snap = hubClient.fetchBandCompactSnapshotFast(includeArchived = includeArch)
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

            "VOICE_PTT_START" -> {
                emitToBand(
                    JSONObject()
                        .put("type", "VOICE_STATE")
                        .put("listening", true)
                        .put("partial", "")
                        .put("final", "")
                        .put("error", JSONObject.NULL)
                )
                speechHelper.startListening(object : NativeSpeechHelper.Callback {
                    override fun onListeningStarted() {
                        val state = JSONObject()
                            .put("type", "VOICE_STATE")
                            .put("listening", true)
                            .put("partial", "")
                            .put("final", "")
                            .put("error", JSONObject.NULL)
                        emitToBand(state)
                        broadcastJsonToBand(state)
                    }

                    override fun onPartialText(partial: String) {
                        val state = JSONObject()
                            .put("type", "VOICE_STATE")
                            .put("listening", true)
                            .put("partial", partial)
                            .put("final", "")
                            .put("error", JSONObject.NULL)
                        emitToBand(state)
                        broadcastJsonToBand(state)
                    }

                    override fun onFinalText(finalText: String) {
                        val state = JSONObject()
                            .put("type", "VOICE_STATE")
                            .put("listening", false)
                            .put("partial", finalText)
                            .put("final", finalText)
                            .put("error", JSONObject.NULL)
                        emitToBand(state)
                        broadcastJsonToBand(state)
                    }

                    override fun onError(message: String) {
                        val state = JSONObject()
                            .put("type", "VOICE_STATE")
                            .put("listening", false)
                            .put("partial", "")
                            .put("final", "")
                            .put("error", message)
                        emitToBand(state)
                        broadcastJsonToBand(state)
                    }
                })
            }

            "VOICE_PTT_STOP" -> {
                speechHelper.stopListening()
            }

            "VOICE_PTT_CANCEL" -> {
                speechHelper.cancelListening()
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
                    .put("directProtobufReady", directClient.isAuthenticatedReady)
                    .put("directSummary", directClient.getActiveSummary() ?: JSONObject.NULL)
                    .put("connectedNodes", JSONArray(connectedBandNodes.values.toList()))
                    .put("hubConfigured", prefs.isHubConfigured)
                    .put("statusText", getStatusText())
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
        private const val HAPTIC_COOLDOWN_MS = 5200L

        /**
         * Unwraps Vela `@system.interconnect` payloads whether transmitted as direct JSON object,
         * quoted JSON string, or `{"data": "..."}` / `{"data": {...}}` wrapper.
         */
        fun parseIncomingBandJson(rawText: String?): JSONObject? {
            var trimmed = rawText?.trim().orEmpty()
            if (trimmed.isEmpty()) return null
            return try {
                if (trimmed.startsWith("\"")) {
                    val unquoted = JSONTokener(trimmed).nextValue()
                    if (unquoted is String) {
                        trimmed = unquoted.trim()
                    }
                }
                if (!trimmed.startsWith("{")) return null
                val obj = JSONObject(trimmed)
                if (obj.has("cmd")) return obj
                if (obj.has("data")) {
                    when (val inner = obj.get("data")) {
                        is JSONObject -> if (inner.has("cmd")) return inner
                        is String -> {
                            val s = inner.trim()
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
