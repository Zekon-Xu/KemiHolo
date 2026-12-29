package com.kemiholo.companion

import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothGatt
import android.bluetooth.BluetoothGattCallback
import android.bluetooth.BluetoothGattCharacteristic
import android.bluetooth.BluetoothGattDescriptor
import android.bluetooth.BluetoothProfile
import android.bluetooth.BluetoothSocket
import android.content.Context
import android.os.Build
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.util.Locale
import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

/**
 * Direct Bluetooth Xiaomi Mi Wear Protobuf Client (`XiaomiBandDirectClient`).
 *
 * Implements:
 * 1. Classic Bluetooth RFCOMM SPP (`00001101-0000-1000-8000-00805f9b34fb` + RFCOMM channel fallback)
 *    with BLE V2 GATT (`0000fe95` -> RX `0000005e`, TX `0000005f`) fallback.
 * 2. Automatic SPP Version Negotiation (`SPP V2` SAR L1/L2 `0xA5 0xA5` for Xiaomi Smart Band 9 Pro,
 *    plus `SPP V1` `0xBA 0xDC 0xFE` backward compatibility).
 * 3. AuthKey Cryptographic Session Handshake (`ACCOUNT.AUTH_VERIFY=26` -> `kdfMiwear` HMAC-SHA256
 *    -> `ACCOUNT.AUTH_CONFIRM=27` AES-128-CCM).
 * 4. 1-Click Chunked `.rpk` Push-Installation (`THIRDPARTY_APP.PREPARE_INSTALL_APP=1` ->
 *    `MASS.PREPARE=0` -> chunked MASS upload `0%..100%` -> `REPORT_INSTALL_RESULT=2` ->
 *    `GET_INSTALLED_LIST=0` -> `LAUNCH_APP=4` + `SYNC_PHONE_APP_STATUS=7`).
 * 5. Direct Protobuf `@system.interconnect` Messaging (`THIRDPARTY_APP` Type 20 `id=6/7/8/9`)
 *    for `package = "com.kemiholo.companion"` without needing AstroBox, MiWearBridge, or Root!
 */
class XiaomiBandDirectClient(
    private val context: Context
) {
    interface InterconnectMessageListener {
        fun onDirectSessionReady(deviceName: String, mac: String)
        fun onDirectWearMessage(packageName: String, payloadBytes: ByteArray)
        fun onDirectDisconnected(reason: String)
    }

    data class InstallProgressUpdate(
        val stepIndex: Int, // 1, 2, 3, 4
        val percent: Int,   // 0..100
        val title: String,
        val detail: String,
        val conflictWithMiFitness: Boolean = false
    )

    private interface WireLink {
        val transportLabel: String
        val isBleGattV2: Boolean
        fun writeRaw(bytes: ByteArray)
        fun close()
    }

    private data class UnackedL1Frame(
        val seq: Int,
        val frameBytes: ByteArray,
        @Volatile var sentAtMs: Long
    )

    private data class PacketWaiter(
        val predicate: (XiaomiWearProtoCodec.DecodedWearPacket) -> Boolean,
        val future: CompletableFuture<XiaomiWearProtoCodec.DecodedWearPacket>
    )

    private val workerExecutor = Executors.newCachedThreadPool()
    private val writeLock = Any()
    private val rxStreamLock = Any()
    private val rxBuffer = ByteArrayOutputStream()
    private val waiters = CopyOnWriteArrayList<PacketWaiter>()
    private val ackedSeqs = ConcurrentHashMap.newKeySet<Int>()
    private val unackedWindow = LinkedBlockingQueue<UnackedL1Frame>()
    private val ackMonitor = Object()

    private val connected = AtomicBoolean(false)
    private val authenticated = AtomicBoolean(false)
    private val useSppV2 = AtomicBoolean(true)
    private val l1Started = AtomicBoolean(false)

    private val txSeqCounter = AtomicInteger(0)
    private val rxExpectSeq = AtomicInteger(0)
    private val sppV1FrameSerial = AtomicInteger(1)
    private val sppV1EncCounter = AtomicInteger(0)

    @Volatile
    private var activeLink: WireLink? = null

    @Volatile
    private var sessionKeys: XiaomiWearProtoCodec.DerivedSessionKeys? = null

    @Volatile
    private var encryptionActive: Boolean = false

    @Volatile
    private var remoteTxWindow: Int = 24

    @Volatile
    private var activeMac: String = ""

    @Volatile
    private var activeDeviceName: String = "小米手环 9 Pro"

    @Volatile
    private var companionFingerprint: ByteArray? = null

    @Volatile
    private var helloLatch: CountDownLatch? = null

    @Volatile
    private var l1StartLatch: CountDownLatch? = null

    @Volatile
    var messageListener: InterconnectMessageListener? = null

    val isAuthenticatedReady: Boolean
        get() = connected.get() && authenticated.get()

    fun getActiveSummary(): String? {
        if (!isAuthenticatedReady) return null
        return "$activeDeviceName ($activeMac · 蓝牙直连 Protobuf)"
    }

    /**
     * Connects (or reuses an already authenticated link to the same MAC), performs AuthKey
     * cryptographic handshake, flashes `KemiHolo-Band9Pro-1.0.0.rpk`, auto-launches the app on the wrist,
     * and optionally keeps the Direct Protobuf `@system.interconnect` link open!
     */
    fun pushInstallRpkBlocking(
        macAddress: String,
        authKeyHex: String,
        rpkBytes: ByteArray = loadBundledRpkBytes(context),
        keepInterconnectAlive: Boolean = false,
        onProgress: (InstallProgressUpdate) -> Unit
    ) {
        val normMac = XiaomiWearProtoCodec.normalizeBluetoothMac(macAddress)
            ?: throw IllegalArgumentException("请输入有效的手环蓝牙 MAC 地址（例如 AA:BB:CC:DD:EE:FF）")
        val normKey = XiaomiWearProtoCodec.normalizeAuthKeyHex(authKeyHex)
            ?: throw IllegalArgumentException("请输入有效的 32 位十六进制 AuthKey")
        val rpkMeta = XiaomiWearProtoCodec.parseRpkPackage(rpkBytes)
        val sizeKb = (rpkBytes.size + 1023) / 1024

        // Step 1/3: Bluetooth RFCOMM / BLE Link
        onProgress(
            InstallProgressUpdate(
                stepIndex = 1,
                percent = 6,
                title = "1/3 蓝牙建链",
                detail = "正在连接 $normMac 蓝牙数据通道…"
            )
        )

        try {
            ensureAuthenticatedSession(normMac, normKey, onProgress)
        } catch (connErr: Throwable) {
            val isBusy = connErr !is SecurityException && isLikelyLinkOccupiedError(connErr)
            if (isBusy) {
                onProgress(
                    InstallProgressUpdate(
                        stepIndex = 1,
                        percent = 0,
                        title = "⚠️ 蓝牙单路通道正被占用",
                        detail = connErr.message ?: "蓝牙连接超时",
                        conflictWithMiFitness = true
                    )
                )
            }
            throw connErr
        }

        // Step 3/3: Prepare & Chunked MASS OTA Upload
        onProgress(
            InstallProgressUpdate(
                stepIndex = 3,
                percent = 18,
                title = "3/3 推送 ${rpkMeta.appName} (${sizeKb}KB)",
                detail = "正在请求手环准备安装 ${rpkMeta.packageName}…"
            )
        )

        // Query installed apps first so we cache fingerprint & avoid DOWNGRADE rejection on reinstall
        val existingApps = runCatching { queryInstalledQuickApps(timeoutMs = 5000L) }.getOrNull().orEmpty()
        val existingApp = existingApps.firstOrNull { it.packageName == rpkMeta.packageName }
        if (existingApp != null && existingApp.fingerprint.isNotEmpty()) {
            companionFingerprint = existingApp.fingerprint
        }

        var installVersionCode = maxOf(rpkMeta.versionCode, (existingApp?.versionCode ?: 0) + 1)
        var prepResp = sendAndAwait(
            packetBytes = XiaomiWearProtoCodec.buildPrepareInstallAppPacket(
                packageName = rpkMeta.packageName,
                versionCode = installVersionCode,
                packageSize = rpkBytes.size
            ),
            timeoutMs = 10_000L
        ) { it.type == XiaomiWearProtoCodec.TYPE_THIRDPARTY_APP && it.id == XiaomiWearProtoCodec.APP_PREPARE_INSTALL }

        if (prepResp.installPrepareStatus == XiaomiWearProtoCodec.PREPARE_DOWNGRADE ||
            prepResp.installPrepareStatus == XiaomiWearProtoCodec.PREPARE_DUPLICATED
        ) {
            if (existingApp != null) {
                runCatching {
                    sendWearPacket(
                        XiaomiWearProtoCodec.buildRemoveAppPacket(existingApp.packageName, existingApp.fingerprint)
                    )
                    Thread.sleep(350)
                }
            }
            installVersionCode = maxOf(installVersionCode + 1, 10000)
            prepResp = sendAndAwait(
                packetBytes = XiaomiWearProtoCodec.buildPrepareInstallAppPacket(
                    packageName = rpkMeta.packageName,
                    versionCode = installVersionCode,
                    packageSize = rpkBytes.size
                ),
                timeoutMs = 10_000L
            ) { it.type == XiaomiWearProtoCodec.TYPE_THIRDPARTY_APP && it.id == XiaomiWearProtoCodec.APP_PREPARE_INSTALL }
        }

        if (prepResp.installPrepareStatus != XiaomiWearProtoCodec.PREPARE_READY) {
            throw IOException(
                "手环未就绪安装快应用：${XiaomiWearProtoCodec.describePrepareStatus(prepResp.installPrepareStatus)}"
            )
        }

        // Register waiter for REPORT_INSTALL_RESULT before sending MASS chunks so fast installs never race
        val installResultWaiter = registerWaiter {
            it.type == XiaomiWearProtoCodec.TYPE_THIRDPARTY_APP &&
                it.id == XiaomiWearProtoCodec.APP_REPORT_INSTALL_RESULT
        }

        try {
            val massPrep = sendAndAwait(
                packetBytes = XiaomiWearProtoCodec.buildMassPrepareRequestPacket(
                    md5Bytes = rpkMeta.md5,
                    dataLength = rpkBytes.size,
                    dataType = XiaomiWearProtoCodec.MASS_DATA_TYPE_RPK
                ),
                timeoutMs = 10_000L
            ) { it.type == XiaomiWearProtoCodec.TYPE_MASS && it.id == XiaomiWearProtoCodec.MASS_PREPARE }

            if (massPrep.massPrepareStatus != XiaomiWearProtoCodec.PREPARE_READY) {
                throw IOException(
                    "手环 MASS 传输通道未就绪：${XiaomiWearProtoCodec.describePrepareStatus(massPrep.massPrepareStatus)}"
                )
            }

            val sliceLen = prepResp.installExpectedSliceLength
                ?: massPrep.massExpectedSliceLength
                ?: 2048
            val resumeOffset = massPrep.massRemainedDataLength.coerceIn(0, rpkBytes.size)
            val isV2 = useSppV2.get()
            val chunks = XiaomiWearProtoCodec.buildMassChunks(
                fileBytes = rpkBytes,
                expectedSliceLength = sliceLen,
                resumeOffset = resumeOffset,
                sppV2 = isV2,
                dataType = XiaomiWearProtoCodec.MASS_DATA_TYPE_RPK
            )

            val batchLimit = remoteTxWindow.coerceIn(4, 16)
            val pendingSeqs = ArrayDeque<Pair<Int, Int>>() // seq -> partIdx1Based

            for ((idx, chunkPayload) in chunks.withIndex()) {
                val partNum = idx + 1
                if (isV2) {
                    val l2 = XiaomiWearProtoCodec.encodeL2Packet(
                        channel = XiaomiWearProtoCodec.L2_CHANNEL_MASS,
                        payload = chunkPayload,
                        encKey16 = null // MASS channel is plaintext L2
                    )
                    val seq = sendL1DataFrame(l2)
                    pendingSeqs.addLast(seq to partNum)
                    if (pendingSeqs.size >= batchLimit) {
                        val (frontSeq, ackedPart) = pendingSeqs.removeFirst()
                        awaitL1Ack(frontSeq, timeoutMs = 12_000L)
                        val pct = ((ackedPart * 100f) / chunks.size).toInt().coerceIn(1, 98)
                        onProgress(
                            InstallProgressUpdate(
                                stepIndex = 3,
                                percent = pct,
                                title = "3/3 推送 ${rpkMeta.appName} (${sizeKb}KB) $pct%",
                                detail = "正在高速写入分片 $ackedPart/${chunks.size}…"
                            )
                        )
                    }
                } else {
                    sendSppV1MassChunk(chunkPayload)
                    val pct = ((partNum * 100f) / chunks.size).toInt().coerceIn(1, 98)
                    onProgress(
                        InstallProgressUpdate(
                            stepIndex = 3,
                            percent = pct,
                            title = "3/3 推送 ${rpkMeta.appName} (${sizeKb}KB) $pct%",
                            detail = "已发送分片 $partNum/${chunks.size}…"
                        )
                    )
                }
            }

            while (pendingSeqs.isNotEmpty()) {
                val (seq, ackedPart) = pendingSeqs.removeFirst()
                awaitL1Ack(seq, timeoutMs = 12_000L)
                val pct = ((ackedPart * 100f) / chunks.size).toInt().coerceIn(1, 99)
                onProgress(
                    InstallProgressUpdate(
                        stepIndex = 3,
                        percent = pct,
                        title = "3/3 推送 ${rpkMeta.appName} (${sizeKb}KB) $pct%",
                        detail = "已确认分片 $ackedPart/${chunks.size}，等待手环校验签名并落盘…"
                    )
                )
            }

            val resultPkt = awaitWaiter(installResultWaiter, timeoutMs = 25_000L)
            when (resultPkt.installResultCode) {
                XiaomiWearProtoCodec.INSTALL_SUCCESS -> Unit
                XiaomiWearProtoCodec.INSTALL_VERIFY_FAILED -> {
                    throw SecurityException("手环校验 RPK 证书签名失败 (VERIFY_FAILED)")
                }
                else -> {
                    throw IOException("手环返回安装失败 (code=${resultPkt.installResultCode})")
                }
            }
        } finally {
            waiters.remove(installResultWaiter)
        }

        // Fetch installed fingerprint, auto-launch on Band 9 Pro wrist screen, and sync CONNECTED status!
        val refreshedApps = runCatching { queryInstalledQuickApps(timeoutMs = 5000L) }.getOrNull().orEmpty()
        val installedItem = refreshedApps.firstOrNull { it.packageName == rpkMeta.packageName }
        val fp = installedItem?.fingerprint?.takeIf { it.isNotEmpty() }
            ?: companionFingerprint
            ?: ByteArray(0)
        companionFingerprint = fp

        runCatching {
            sendWearPacket(XiaomiWearProtoCodec.buildLaunchAppPacket(rpkMeta.packageName, fp, ""))
            sendWearPacket(
                XiaomiWearProtoCodec.buildSyncPhoneAppStatusPacket(
                    packageName = rpkMeta.packageName,
                    fingerprint = fp,
                    status = XiaomiWearProtoCodec.PHONE_STATUS_CONNECTED
                )
            )
        }

        onProgress(
            InstallProgressUpdate(
                stepIndex = 4,
                percent = 100,
                title = "✅ 安装完成，已在手环启动！",
                detail = if (keepInterconnectAlive) {
                    "${rpkMeta.appName} v${rpkMeta.versionName} 已刷入 $activeDeviceName 并保持调试蓝牙直连！"
                } else {
                    "${rpkMeta.appName} v${rpkMeta.versionName} 已刷入 $activeDeviceName！正在自动释放临时刷机蓝牙，请打开《小米运动健康》恢复日常共存连接。"
                }
            )
        )

        if (!keepInterconnectAlive) {
            Thread.sleep(1500)
            disconnect("install_complete_release_for_mifitness")
        }
    }

    /**
     * Establishes (or keeps alive) an authenticated Direct Protobuf `@system.interconnect` session.
     */
    fun connectDirectInterconnectAsync(
        macAddress: String,
        authKeyHex: String,
        onError: ((String) -> Unit)? = null
    ) {
        workerExecutor.execute {
            try {
                val normMac = XiaomiWearProtoCodec.normalizeBluetoothMac(macAddress)
                    ?: throw IllegalArgumentException("无效的手环蓝牙 MAC")
                val normKey = XiaomiWearProtoCodec.normalizeAuthKeyHex(authKeyHex)
                    ?: throw IllegalArgumentException("无效的 32 位 AuthKey")
                ensureAuthenticatedSession(normMac, normKey, null)
                val apps = runCatching { queryInstalledQuickApps(timeoutMs = 5000L) }.getOrNull().orEmpty()
                val kemi = apps.firstOrNull { it.packageName == COMPANION_PKG }
                if (kemi != null) {
                    companionFingerprint = kemi.fingerprint
                    sendWearPacket(
                        XiaomiWearProtoCodec.buildSyncPhoneAppStatusPacket(
                            packageName = COMPANION_PKG,
                            fingerprint = kemi.fingerprint,
                            status = XiaomiWearProtoCodec.PHONE_STATUS_CONNECTED
                        )
                    )
                }
            } catch (t: Throwable) {
                onError?.invoke(t.message ?: "手环蓝牙直连握手失败")
            }
        }
    }

    fun sendDirectInterconnectJson(jsonText: String): Boolean {
        if (!isAuthenticatedReady) return false
        return try {
            val fp = companionFingerprint ?: run {
                val apps = runCatching { queryInstalledQuickApps(timeoutMs = 3500L) }.getOrNull().orEmpty()
                val found = apps.firstOrNull { it.packageName == COMPANION_PKG }?.fingerprint ?: ByteArray(0)
                if (found.isNotEmpty()) companionFingerprint = found
                found
            }
            val pkt = XiaomiWearProtoCodec.buildSendPhoneMessagePacket(
                packageName = COMPANION_PKG,
                fingerprint = fp,
                content = jsonText.toByteArray(Charsets.UTF_8)
            )
            sendWearPacket(pkt)
            true
        } catch (_: Throwable) {
            false
        }
    }

    fun disconnect(reason: String = "manual_disconnect") {
        val hadSession = connected.getAndSet(false)
        authenticated.set(false)
        encryptionActive = false
        sessionKeys = null
        l1Started.set(false)
        unackedWindow.clear()
        ackedSeqs.clear()
        synchronized(ackMonitor) { ackMonitor.notifyAll() }
        for (w in waiters) {
            w.future.completeExceptionally(IOException("蓝牙连接已关闭 ($reason)"))
        }
        waiters.clear()
        val link = activeLink
        activeLink = null
        runCatching { link?.close() }
        synchronized(rxStreamLock) { rxBuffer.reset() }
        if (hadSession) {
            messageListener?.onDirectDisconnected(reason)
        }
    }

    // =========================================================================
    // Session Setup & AuthKey Cryptographic Handshake
    // =========================================================================

    @Synchronized
    private fun ensureAuthenticatedSession(
        normMac: String,
        normKey: String,
        onProgress: ((InstallProgressUpdate) -> Unit)?
    ) {
        if (isAuthenticatedReady && activeMac.equals(normMac, ignoreCase = true)) {
            onProgress?.invoke(
                InstallProgressUpdate(
                    stepIndex = 2,
                    percent = 15,
                    title = "2/3 AuthKey 加密握手",
                    detail = "复用已鉴权的 $activeDeviceName 蓝牙直连加密会话"
                )
            )
            return
        }

        disconnect("reconnect_$normMac")
        if (!XiaomiAuthKeyFetcher.hasBluetoothConnectPermission(context)) {
            throw SecurityException("缺少 Android「附近设备 / 蓝牙连接」权限，请先授权后再试")
        }

        val adapter = BluetoothAdapter.getDefaultAdapter()
            ?: throw IOException("当前设备不支持蓝牙")
        if (!adapter.isEnabled) {
            throw IOException("手机系统蓝牙尚未开启，请先打开蓝牙")
        }

        @SuppressLint("MissingPermission")
        val btDevice = adapter.getRemoteDevice(normMac)
        @SuppressLint("MissingPermission")
        val resolvedName = runCatching { btDevice.name?.trim() }.getOrNull()
            ?.takeIf { it.isNotBlank() }
            ?: XiaomiAuthKeyFetcher.loadSavedBandName(context).ifBlank { "小米手环 9 Pro" }

        activeMac = normMac
        activeDeviceName = resolvedName
        txSeqCounter.set(0)
        rxExpectSeq.set(0)
        sppV1FrameSerial.set(1)
        sppV1EncCounter.set(0)

        val link = openBestWireLink(adapter, btDevice)
        activeLink = link
        connected.set(true)

        // Negotiate SPP Version + SAR L1 Start
        if (link.isBleGattV2) {
            useSppV2.set(true)
            startSarL1Session()
        } else {
            val hLatch = CountDownLatch(1)
            helloLatch = hLatch
            useSppV2.set(true)
            link.writeRaw(XiaomiWearProtoCodec.buildSppHelloFrame())
            hLatch.await(2200L, TimeUnit.MILLISECONDS)
            helloLatch = null
            if (useSppV2.get()) {
                startSarL1Session()
            }
        }

        // Step 2/3: AuthKey Cryptographic Session Handshake
        onProgress?.invoke(
            InstallProgressUpdate(
                stepIndex = 2,
                percent = 14,
                title = "2/3 AuthKey 加密握手",
                detail = "正在执行 HMAC-SHA256 + AES-128 双向密钥协商 (${link.transportLabel})…"
            )
        )

        encryptionActive = false
        sessionKeys = null
        val appRandom = XiaomiWearProtoCodec.randomBytes(16)
        val step1Bytes = XiaomiWearProtoCodec.buildAuthStep1Packet(appRandom)

        val verifyReply = sendAndAwait(
            packetBytes = step1Bytes,
            forcePlaintext = true,
            isAuthChannel = true,
            timeoutMs = 8500L
        ) { it.type == XiaomiWearProtoCodec.TYPE_ACCOUNT && it.id == XiaomiWearProtoCodec.ACCOUNT_AUTH_VERIFY }

        if (verifyReply.accountErrorCode == XiaomiWearProtoCodec.ACCOUNT_ERR_NO_BOUND) {
            throw IOException("手环当前处于未绑定状态 (NO_BOUND)，请先在小米运动健康完成初始配对")
        }
        val watchRandom = verifyReply.deviceVerifyRandom
            ?: throw IOException("手环未返回随机挑战值 (DeviceVerify.nonce)")
        val watchSign = verifyReply.deviceVerifySign
            ?: throw IOException("手环未返回挑战签名 (DeviceVerify.sign)")

        val derivedKeys = XiaomiWearProtoCodec.deriveAndVerifySessionKeys(
            authKeyHex = normKey,
            appRandom16 = appRandom,
            watchRandom16 = watchRandom,
            watchSign32 = watchSign
        )
        sessionKeys = derivedKeys

        val confirmReqBytes = XiaomiWearProtoCodec.buildAuthStep2ConfirmPacket(
            keys = derivedKeys,
            appRandom16 = appRandom,
            watchRandom16 = watchRandom,
            phoneName = Build.MODEL.ifBlank { "KemiHolo" },
            region = "CN"
        )

        val confirmReply = sendAndAwait(
            packetBytes = confirmReqBytes,
            forcePlaintext = true,
            isAuthChannel = true,
            timeoutMs = 8500L
        ) { it.type == XiaomiWearProtoCodec.TYPE_ACCOUNT && it.id == XiaomiWearProtoCodec.ACCOUNT_AUTH_CONFIRM }

        if (confirmReply.deviceConfirmResult == false) {
            throw SecurityException("手环拒绝了 AuthConfirm 握手确认，请检查 AuthKey 是否为最新绑定密钥")
        }

        encryptionActive = true
        authenticated.set(true)
        messageListener?.onDirectSessionReady(activeDeviceName, activeMac)
    }

    private fun startSarL1Session() {
        val latch = CountDownLatch(1)
        l1StartLatch = latch
        l1Started.set(false)
        val cfgPayload = XiaomiWearProtoCodec.buildL1SessionConfigPayload(
            cmdCode = XiaomiWearProtoCodec.L1_CMD_START_REQ,
            maxPacketSize = 64512,
            txWindow = 32,
            sendTimeoutMs = 10_000
        )
        val l1Cmd = XiaomiWearProtoCodec.encodeL1Frame(
            pktType = XiaomiWearProtoCodec.L1_TYPE_CMD,
            seq = 0,
            payload = cfgPayload
        )
        activeLink?.writeRaw(l1Cmd)
        latch.await(4000L, TimeUnit.MILLISECONDS)
        l1StartLatch = null
    }

    private fun queryInstalledQuickApps(timeoutMs: Long): List<XiaomiWearProtoCodec.InstalledQuickApp> {
        val resp = sendAndAwait(
            packetBytes = XiaomiWearProtoCodec.buildGetInstalledAppsPacket(),
            timeoutMs = timeoutMs
        ) { it.type == XiaomiWearProtoCodec.TYPE_THIRDPARTY_APP && it.id == XiaomiWearProtoCodec.APP_GET_INSTALLED_LIST }
        return resp.installedApps.orEmpty()
    }

    // =========================================================================
    // Outbound & Inbound Framing / Sliding Window / Dispatch
    // =========================================================================

    private fun registerWaiter(
        predicate: (XiaomiWearProtoCodec.DecodedWearPacket) -> Boolean
    ): PacketWaiter {
        val waiter = PacketWaiter(predicate, CompletableFuture())
        waiters.add(waiter)
        return waiter
    }

    private fun awaitWaiter(
        waiter: PacketWaiter,
        timeoutMs: Long
    ): XiaomiWearProtoCodec.DecodedWearPacket {
        return try {
            waiter.future.get(timeoutMs, TimeUnit.MILLISECONDS)
        } catch (_: TimeoutException) {
            throw IOException("等待手环响应超时 (${timeoutMs / 1000}s)")
        } finally {
            waiters.remove(waiter)
        }
    }

    private fun sendAndAwait(
        packetBytes: ByteArray,
        forcePlaintext: Boolean = false,
        isAuthChannel: Boolean = false,
        timeoutMs: Long = 8000L,
        predicate: (XiaomiWearProtoCodec.DecodedWearPacket) -> Boolean
    ): XiaomiWearProtoCodec.DecodedWearPacket {
        val waiter = registerWaiter(predicate)
        return try {
            sendWearPacket(packetBytes, forcePlaintext = forcePlaintext, isAuthChannel = isAuthChannel)
            awaitWaiter(waiter, timeoutMs)
        } finally {
            waiters.remove(waiter)
        }
    }

    private fun sendWearPacket(
        packetBytes: ByteArray,
        forcePlaintext: Boolean = false,
        isAuthChannel: Boolean = false
    ) {
        val link = activeLink ?: throw IOException("蓝牙传输通道未连接")
        val encrypt = !forcePlaintext && encryptionActive && sessionKeys != null
        if (useSppV2.get()) {
            val l2 = XiaomiWearProtoCodec.encodeL2Packet(
                channel = XiaomiWearProtoCodec.L2_CHANNEL_PB,
                payload = packetBytes,
                encKey16 = if (encrypt) sessionKeys?.encKey else null
            )
            sendL1DataFrame(l2)
        } else {
            val dataType = when {
                isAuthChannel -> XiaomiWearProtoCodec.SPPV1_DATA_AUTH
                encrypt -> XiaomiWearProtoCodec.SPPV1_DATA_ENCRYPTED
                else -> XiaomiWearProtoCodec.SPPV1_DATA_PLAIN
            }
            val counter = if (encrypt) sppV1EncCounter.incrementAndGet() else 0
            val v1Frame = XiaomiWearProtoCodec.encodeSppV1Frame(
                rawChannel = XiaomiWearProtoCodec.SPPV1_CHANNEL_PROTO_TX,
                frameSerial = sppV1FrameSerial.getAndIncrement(),
                dataType = dataType,
                payload = packetBytes,
                keys = sessionKeys,
                packetCounter = counter
            )
            link.writeRaw(v1Frame)
        }
    }

    private fun sendSppV1MassChunk(chunkPayload: ByteArray) {
        val link = activeLink ?: throw IOException("蓝牙传输通道未连接")
        val encrypt = encryptionActive && sessionKeys != null
        val frame = XiaomiWearProtoCodec.encodeSppV1Frame(
            rawChannel = XiaomiWearProtoCodec.SPPV1_CHANNEL_MASS,
            frameSerial = sppV1FrameSerial.getAndIncrement(),
            dataType = if (encrypt) XiaomiWearProtoCodec.SPPV1_DATA_ENCRYPTED else XiaomiWearProtoCodec.SPPV1_DATA_PLAIN,
            payload = chunkPayload,
            keys = sessionKeys,
            packetCounter = 0
        )
        link.writeRaw(frame)
    }

    private fun sendL1DataFrame(l2Bytes: ByteArray): Int {
        val link = activeLink ?: throw IOException("蓝牙传输通道未连接")
        synchronized(writeLock) {
            val seq = txSeqCounter.getAndUpdate { (it + 1) and 0xFF }
            if (seq == 0) {
                ackedSeqs.clear()
            } else {
                ackedSeqs.remove(seq)
            }
            val frame = XiaomiWearProtoCodec.encodeL1Frame(
                pktType = XiaomiWearProtoCodec.L1_TYPE_DATA,
                seq = seq,
                payload = l2Bytes
            )
            unackedWindow.add(UnackedL1Frame(seq, frame, System.currentTimeMillis()))
            link.writeRaw(frame)
            return seq
        }
    }

    private fun awaitL1Ack(seq: Int, timeoutMs: Long) {
        val deadline = System.currentTimeMillis() + timeoutMs
        var retransmittedOnce = false
        synchronized(ackMonitor) {
            while (!ackedSeqs.contains(seq) && connected.get()) {
                val remain = deadline - System.currentTimeMillis()
                if (remain <= 0L) {
                    throw IOException("蓝牙分片传输等待手环 ACK 超时 (seq=$seq)")
                }
                ackMonitor.wait(minOf(remain, 1500L))
                if (!ackedSeqs.contains(seq) && !retransmittedOnce &&
                    System.currentTimeMillis() + (timeoutMs / 2) >= deadline
                ) {
                    retransmittedOnce = true
                    retransmitPendingFrames()
                }
            }
        }
        if (!connected.get()) {
            throw IOException("蓝牙连接在传输过程中断开")
        }
        ackedSeqs.remove(seq)
    }

    private fun retransmitPendingFrames() {
        val link = activeLink ?: return
        for (item in unackedWindow.toList()) {
            runCatching {
                item.sentAtMs = System.currentTimeMillis()
                link.writeRaw(item.frameBytes)
            }
        }
    }

    private fun onRawBytesReceived(chunk: ByteArray) {
        if (chunk.isEmpty()) return
        synchronized(rxStreamLock) {
            rxBuffer.write(chunk)
            drainRxBufferLocked()
        }
    }

    private fun drainRxBufferLocked() {
        while (true) {
            val snapshot = rxBuffer.toByteArray()
            if (snapshot.isEmpty()) return

            // Check if this is an SPP V1 packet (0xBA 0xDC 0xFE) — either the initial Hello reply or V1 link
            if (snapshot.size >= 3 &&
                snapshot[0] == 0xBA.toByte() &&
                snapshot[1] == 0xDC.toByte() &&
                snapshot[2] == 0xFE.toByte()
            ) {
                when (val res = XiaomiWearProtoCodec.parseSppV1FrameFromStream(snapshot)) {
                    is XiaomiWearProtoCodec.SppV1StreamParseResult.Incomplete -> return
                    is XiaomiWearProtoCodec.SppV1StreamParseResult.Invalid -> {
                        consumeBufferPrefixLocked(res.skipBytes)
                    }
                    is XiaomiWearProtoCodec.SppV1StreamParseResult.Complete -> {
                        consumeBufferPrefixLocked(res.consumedBytes)
                        handleIncomingSppV1Frame(res.frame)
                    }
                }
                continue
            }

            // Otherwise parse SAR L1 (0xA5 0xA5)
            when (val res = XiaomiWearProtoCodec.parseL1FrameFromStream(snapshot)) {
                is XiaomiWearProtoCodec.L1StreamParseResult.Incomplete -> return
                is XiaomiWearProtoCodec.L1StreamParseResult.Invalid -> {
                    consumeBufferPrefixLocked(res.skipBytes)
                }
                is XiaomiWearProtoCodec.L1StreamParseResult.Complete -> {
                    consumeBufferPrefixLocked(res.consumedBytes)
                    handleIncomingL1Frame(res.frame)
                }
            }
        }
    }

    private fun consumeBufferPrefixLocked(count: Int) {
        val all = rxBuffer.toByteArray()
        rxBuffer.reset()
        if (count in 1 until all.size) {
            rxBuffer.write(all, count, all.size - count)
        }
    }

    private fun handleIncomingSppV1Frame(frame: XiaomiWearProtoCodec.SppV1Frame) {
        if (frame.rawChannel == XiaomiWearProtoCodec.SPPV1_CHANNEL_VERSION) {
            val ver = frame.payload.firstOrNull()?.toInt()?.and(0xFF) ?: 2
            useSppV2.set(ver >= 2)
            helloLatch?.countDown()
            return
        }
        if (frame.rawChannel == XiaomiWearProtoCodec.SPPV1_CHANNEL_PROTO_RX ||
            frame.rawChannel == XiaomiWearProtoCodec.SPPV1_CHANNEL_PROTO_TX
        ) {
            val plain = if (frame.dataType == XiaomiWearProtoCodec.SPPV1_DATA_ENCRYPTED && sessionKeys != null) {
                XiaomiWearProtoCodec.decryptSppV1Payload(sessionKeys!!, frame.payload)
            } else {
                frame.payload
            }
            dispatchDecodedProtobuf(plain)
        }
    }

    private fun handleIncomingL1Frame(frame: XiaomiWearProtoCodec.L1Frame) {
        helloLatch?.countDown()
        when (frame.pktType) {
            XiaomiWearProtoCodec.L1_TYPE_CMD -> {
                val params = XiaomiWearProtoCodec.decodeL1SessionConfig(frame.payload) ?: return
                remoteTxWindow = params.txWindow.coerceIn(4, 64)
                if (params.cmdCode == XiaomiWearProtoCodec.L1_CMD_START_REQ) {
                    val rspPayload = XiaomiWearProtoCodec.buildL1SessionConfigPayload(
                        cmdCode = XiaomiWearProtoCodec.L1_CMD_START_RSP,
                        maxPacketSize = 64512,
                        txWindow = 32,
                        sendTimeoutMs = 10_000
                    )
                    activeLink?.writeRaw(
                        XiaomiWearProtoCodec.encodeL1Frame(
                            pktType = XiaomiWearProtoCodec.L1_TYPE_CMD,
                            seq = 0,
                            payload = rspPayload
                        )
                    )
                }
                l1Started.set(true)
                l1StartLatch?.countDown()
            }

            XiaomiWearProtoCodec.L1_TYPE_ACK -> {
                advanceSendWindowOnAck(frame.seq)
            }

            XiaomiWearProtoCodec.L1_TYPE_NAK -> {
                val prevAck = (frame.seq - 1) and 0xFF
                advanceSendWindowOnAck(prevAck)
                retransmitPendingFrames()
            }

            XiaomiWearProtoCodec.L1_TYPE_DATA -> {
                if (!frame.frx) {
                    val expected = rxExpectSeq.get()
                    if (frame.seq != expected) {
                        val ahead = ((frame.seq - expected) and 0xFF) < 128
                        if (ahead) {
                            runCatching {
                                activeLink?.writeRaw(
                                    XiaomiWearProtoCodec.encodeL1Frame(
                                        pktType = XiaomiWearProtoCodec.L1_TYPE_NAK,
                                        seq = expected
                                    )
                                )
                            }
                        }
                        return
                    }
                    rxExpectSeq.set((expected + 1) and 0xFF)
                    runCatching {
                        activeLink?.writeRaw(
                            XiaomiWearProtoCodec.encodeL1Frame(
                                pktType = XiaomiWearProtoCodec.L1_TYPE_ACK,
                                seq = frame.seq
                            )
                        )
                    }
                }

                val (channel, l2Plain) = runCatching {
                    XiaomiWearProtoCodec.decodeL2Packet(frame.payload, sessionKeys?.decKey)
                }.getOrElse { return }

                if (channel == XiaomiWearProtoCodec.L2_CHANNEL_PB) {
                    dispatchDecodedProtobuf(l2Plain)
                }
            }
        }
    }

    private fun advanceSendWindowOnAck(ackSeq: Int) {
        var changed = false
        while (true) {
            val head = unackedWindow.peek() ?: break
            if (((ackSeq - head.seq) and 0xFF) < 128) {
                unackedWindow.poll()
                ackedSeqs.add(head.seq)
                changed = true
            } else {
                break
            }
        }
        if (changed) {
            synchronized(ackMonitor) { ackMonitor.notifyAll() }
        }
    }

    private fun dispatchDecodedProtobuf(pbBytes: ByteArray) {
        val pkt = runCatching { XiaomiWearProtoCodec.decodeWearPacket(pbBytes) }.getOrNull() ?: return

        // Fulfill any active request/response waiters
        for (w in waiters) {
            if (runCatching { w.predicate(pkt) }.getOrDefault(false)) {
                if (w.future.complete(pkt)) {
                    waiters.remove(w)
                }
            }
        }

        // Handle live `@system.interconnect` THIRDPARTY_APP session & messages from the wrist app!
        if (pkt.type == XiaomiWearProtoCodec.TYPE_THIRDPARTY_APP) {
            val basicPkg = pkt.basicInfoPackage?.trim().orEmpty()
            if (basicPkg.isNotEmpty()) {
                val fp = pkt.basicInfoFingerprint ?: ByteArray(0)
                if (basicPkg == COMPANION_PKG && fp.isNotEmpty()) {
                    companionFingerprint = fp
                }
                // Band opened @system.interconnect (REQUEST_PHONE_APP_STATUS = 6) -> confirm CONNECTED (7)!
                workerExecutor.execute {
                    runCatching {
                        sendWearPacket(
                            XiaomiWearProtoCodec.buildSyncPhoneAppStatusPacket(
                                packageName = basicPkg,
                                fingerprint = fp,
                                status = XiaomiWearProtoCodec.PHONE_STATUS_CONNECTED
                            )
                        )
                    }
                    if (basicPkg == COMPANION_PKG) {
                        messageListener?.onDirectSessionReady(activeDeviceName, activeMac)
                    }
                }
            }

            val content = pkt.messageContent
            if (content != null && content.isNotEmpty()) {
                val pkg = pkt.messagePackage?.trim().orEmpty().ifBlank { COMPANION_PKG }
                val fp = pkt.messageFingerprint
                if (pkg == COMPANION_PKG && fp != null && fp.isNotEmpty()) {
                    companionFingerprint = fp
                }
                messageListener?.onDirectWearMessage(pkg, content)
            }
        }
    }

    // =========================================================================
    // Bluetooth Classic RFCOMM SPP + BLE GATT V2 Wire Transports
    // =========================================================================

    @SuppressLint("MissingPermission")
    private fun openBestWireLink(
        adapter: BluetoothAdapter,
        device: BluetoothDevice
    ): WireLink {
        if (adapter.isDiscovering) {
            runCatching { adapter.cancelDiscovery() }
        }

        val errors = mutableListOf<String>()

        // 1. Try Classic Bluetooth RFCOMM SPP (Xiaomi Smart Band 9 Pro primary high-speed channel)
        createRfcommWireLink(device, errors)?.let { return it }

        // 2. Fallback to BLE GATT V2 (0000fe95 -> RX 0000005e, TX 0000005f)
        createBleV2WireLink(device, errors)?.let { return it }

        val summary = errors.take(3).joinToString(" | ")
        throw IOException(
            "无法建立手环蓝牙数据通道（请确认手环在身边且未被「小米运动健康」独占连接。" +
                "若小米运动健康正在后台连接手环，可临时在系统设置中强行停止小米运动健康 3 秒完成刷入，再重新开启）。详情: $summary"
        )
    }

    @SuppressLint("MissingPermission")
    private fun createRfcommWireLink(
        device: BluetoothDevice,
        errors: MutableList<String>
    ): WireLink? {
        val candidates = mutableListOf<Pair<String, () -> BluetoothSocket>>()
        candidates.add("SPP-Insecure" to { device.createInsecureRfcommSocketToServiceRecord(SPP_UUID) })
        candidates.add("SPP-Secure" to { device.createRfcommSocketToServiceRecord(SPP_UUID) })
        for (ch in listOf(5, 1, 2)) {
            candidates.add("RFCOMM-Ch$ch" to {
                val m = device.javaClass.getMethod("createInsecureRfcommSocket", Int::class.javaPrimitiveType)
                m.invoke(device, ch) as BluetoothSocket
            })
        }

        for ((label, factory) in candidates) {
            val socket = try {
                factory()
            } catch (e: Throwable) {
                errors.add("$label: ${e.message}")
                continue
            }
            val ok = connectSocketWithTimeout(socket, timeoutMs = 5500L, errors = errors, label = label)
            if (ok) {
                return startRfcommSocketLink(socket, label)
            }
        }
        return null
    }

    private fun connectSocketWithTimeout(
        socket: BluetoothSocket,
        timeoutMs: Long,
        errors: MutableList<String>,
        label: String
    ): Boolean {
        val latch = CountDownLatch(1)
        var err: Throwable? = null
        val t = Thread({
            try {
                socket.connect()
            } catch (e: Throwable) {
                err = e
            } finally {
                latch.countDown()
            }
        }, "KemiHolo-SPP-Connect")
        t.isDaemon = true
        t.start()

        val finished = latch.await(timeoutMs, TimeUnit.MILLISECONDS)
        if (!finished || err != null || !socket.isConnected) {
            errors.add("$label: ${err?.message ?: "timeout"}")
            runCatching { socket.close() }
            return false
        }
        return true
    }

    private fun startRfcommSocketLink(socket: BluetoothSocket, label: String): WireLink {
        val outLock = Any()
        val closed = AtomicBoolean(false)
        val reader = Thread({
            val buf = ByteArray(2048)
            try {
                val input = socket.inputStream
                while (!closed.get() && !Thread.currentThread().isInterrupted) {
                    val n = input.read(buf)
                    if (n <= 0) break
                    onRawBytesReceived(buf.copyOf(n))
                }
            } catch (_: IOException) {
            } finally {
                if (!closed.get()) {
                    disconnect("rfcomm_eof")
                }
            }
        }, "KemiHolo-SPP-Reader")
        reader.isDaemon = true
        reader.start()

        return object : WireLink {
            override val transportLabel: String = "RFCOMM/$label"
            override val isBleGattV2: Boolean = false

            override fun writeRaw(bytes: ByteArray) {
                synchronized(outLock) {
                    val out = socket.outputStream
                    var off = 0
                    while (off < bytes.size) {
                        val len = minOf(512, bytes.size - off)
                        out.write(bytes, off, len)
                        off += len
                    }
                    out.flush()
                }
            }

            override fun close() {
                if (closed.compareAndSet(false, true)) {
                    runCatching { socket.close() }
                    reader.interrupt()
                }
            }
        }
    }

    @SuppressLint("MissingPermission")
    private fun createBleV2WireLink(
        device: BluetoothDevice,
        errors: MutableList<String>
    ): WireLink? {
        val readyLatch = CountDownLatch(1)
        var rxChar: BluetoothGattCharacteristic? = null
        var txChar: BluetoothGattCharacteristic? = null
        var negotiatedChunkSize = 244
        var writeDoneLatch = CountDownLatch(1)
        val closed = AtomicBoolean(false)

        val callback = object : BluetoothGattCallback() {
            override fun onConnectionStateChange(gatt: BluetoothGatt, status: Int, newState: Int) {
                if (newState == BluetoothProfile.STATE_CONNECTED) {
                    gatt.requestMtu(512)
                } else if (newState == BluetoothProfile.STATE_DISCONNECTED) {
                    readyLatch.countDown()
                    writeDoneLatch.countDown()
                    if (!closed.get()) {
                        disconnect("ble_disconnected")
                    }
                }
            }

            override fun onMtuChanged(gatt: BluetoothGatt, mtu: Int, status: Int) {
                if (status == BluetoothGatt.GATT_SUCCESS && mtu > 23) {
                    negotiatedChunkSize = (mtu - 3).coerceIn(20, 509)
                }
                gatt.discoverServices()
            }

            override fun onServicesDiscovered(gatt: BluetoothGatt, status: Int) {
                if (status != BluetoothGatt.GATT_SUCCESS) {
                    readyLatch.countDown()
                    return
                }
                val svc = gatt.getService(BLE_V2_SERVICE_UUID)
                rxChar = svc?.getCharacteristic(BLE_V2_RX_UUID)
                txChar = svc?.getCharacteristic(BLE_V2_TX_UUID)
                if (rxChar == null || txChar == null) {
                    readyLatch.countDown()
                    return
                }
                gatt.setCharacteristicNotification(rxChar, true)
                val cccd = rxChar?.getDescriptor(CCCD_UUID)
                if (cccd != null) {
                    cccd.value = BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE
                    gatt.writeDescriptor(cccd)
                } else {
                    readyLatch.countDown()
                }
            }

            override fun onDescriptorWrite(
                gatt: BluetoothGatt,
                descriptor: BluetoothGattDescriptor,
                status: Int
            ) {
                readyLatch.countDown()
            }

            @Deprecated("Deprecated in API 33")
            override fun onCharacteristicChanged(
                gatt: BluetoothGatt,
                characteristic: BluetoothGattCharacteristic
            ) {
                if (characteristic.uuid == BLE_V2_RX_UUID) {
                    characteristic.value?.let { onRawBytesReceived(it.copyOf()) }
                }
            }

            override fun onCharacteristicChanged(
                gatt: BluetoothGatt,
                characteristic: BluetoothGattCharacteristic,
                value: ByteArray
            ) {
                if (characteristic.uuid == BLE_V2_RX_UUID) {
                    onRawBytesReceived(value.copyOf())
                }
            }

            override fun onCharacteristicWrite(
                gatt: BluetoothGatt,
                characteristic: BluetoothGattCharacteristic,
                status: Int
            ) {
                writeDoneLatch.countDown()
            }
        }

        val gatt = try {
            device.connectGatt(context, false, callback, BluetoothDevice.TRANSPORT_LE)
        } catch (e: Throwable) {
            errors.add("BLE-GATT: ${e.message}")
            return null
        } ?: return null

        val ok = readyLatch.await(5000L, TimeUnit.MILLISECONDS) && rxChar != null && txChar != null
        if (!ok) {
            errors.add("BLE-V2: service fe95/005e/005f unavailable")
            closed.set(true)
            runCatching {
                gatt.disconnect()
                gatt.close()
            }
            return null
        }

        val bleWriteLock = Any()
        return object : WireLink {
            override val transportLabel: String = "BLE-GATT-V2"
            override val isBleGattV2: Boolean = true

            override fun writeRaw(bytes: ByteArray) {
                val ch = txChar ?: throw IOException("BLE TX 特征未就绪")
                synchronized(bleWriteLock) {
                    var offset = 0
                    while (offset < bytes.size) {
                        val len = minOf(negotiatedChunkSize, bytes.size - offset)
                        val slice = bytes.copyOfRange(offset, offset + len)
                        writeDoneLatch = CountDownLatch(1)
                        ch.writeType = BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE
                        ch.value = slice
                        if (!gatt.writeCharacteristic(ch)) {
                            throw IOException("BLE 写入失败")
                        }
                        writeDoneLatch.await(1500L, TimeUnit.MILLISECONDS)
                        offset += len
                    }
                }
            }

            override fun close() {
                if (closed.compareAndSet(false, true)) {
                    runCatching {
                        gatt.disconnect()
                        gatt.close()
                    }
                }
            }
        }
    }

    private fun isLikelyLinkOccupiedError(err: Throwable): Boolean {
        val msg = (err.message ?: "").lowercase(Locale.ROOT)
        return msg.contains("无法建立手环蓝牙数据通道") ||
            msg.contains("read failed") ||
            msg.contains("socket might closed") ||
            msg.contains("timeout") ||
            msg.contains("超时")
    }

    companion object {
        const val COMPANION_PKG = "com.kemiholo.companion"
        const val BUNDLED_RPK_ASSET_PATH = "wear/KemiHolo-Band9Pro-1.0.0.rpk"
        const val BUNDLED_WATCH_FULL_RPK_ASSET_PATH = "wear/KemiHolo-Watch-Full-1.0.0.rpk"

        val SPP_UUID: UUID = UUID.fromString("00001101-0000-1000-8000-00805f9b34fb")
        val BLE_V2_SERVICE_UUID: UUID = UUID.fromString("0000fe95-0000-1000-8000-00805f9b34fb")
        val BLE_V2_RX_UUID: UUID = UUID.fromString("0000005e-0000-1000-8000-00805f9b34fb")
        val BLE_V2_TX_UUID: UUID = UUID.fromString("0000005f-0000-1000-8000-00805f9b34fb")
        val CCCD_UUID: UUID = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb")

        fun loadBundledRpkBytes(
            context: Context,
            assetPath: String = BUNDLED_RPK_ASSET_PATH
        ): ByteArray {
            return context.assets.open(assetPath).use { it.readBytes() }
        }
    }
}
