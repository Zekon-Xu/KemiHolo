package com.kemiholo.companion

import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Locale
import java.util.zip.CRC32
import java.util.zip.ZipInputStream
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.IvParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * Pure Kotlin Xiaomi Mi Wear Protobuf + SAR L1/L2 + SPP V1/V2 + AuthKey Cryptographic Handshake
 * + MASS Chunked `.rpk` OTA + `THIRDPARTY_APP` (`@system.interconnect`) Wire Codec.
 *
 * Verified directly against open-source Xiaomi Mi Wear protocol specifications:
 * - `wear.proto` (`WearPacket`: `ACCOUNT=1`, `SYSTEM=2`, `THIRDPARTY_APP=20`, `MASS=22`)
 * - `wear_account.proto` (`AUTH_VERIFY=26`, `AUTH_CONFIRM=27`, `kdfMiwear`, HMAC-SHA256, AES-128-CCM)
 * - `wear_thirdparty_app.proto` (`GET_INSTALLED_LIST=0`, `PREPARE_INSTALL_APP=1`,
 *   `REPORT_INSTALL_RESULT=2`, `REMOVE_APP=3`, `LAUNCH_APP=4`, `REQUEST_PHONE_APP_STATUS=6`,
 *   `SYNC_PHONE_APP_STATUS=7`, `SEND_PHONE_MESSAGE=8`, `SEND_WEAR_MESSAGE=9`)
 * - `wear_mass.proto` (`PREPARE=0`, `MassDataType.thirdPartyApp=64`, 22-byte header + CRC32 tail)
 */
object XiaomiWearProtoCodec {

    // WearPacket.Type
    const val TYPE_ACCOUNT = 1
    const val TYPE_SYSTEM = 2
    const val TYPE_THIRDPARTY_APP = 20
    const val TYPE_MASS = 22

    // Account.AccountID
    const val ACCOUNT_AUTH_VERIFY = 26
    const val ACCOUNT_AUTH_CONFIRM = 27

    // Account.ErrorCode
    const val ACCOUNT_ERR_NO_BOUND = 4
    const val ACCOUNT_ERR_VERIFY_ERROR = 7

    // ThirdpartyApp.ThirdpartyAppID
    const val APP_GET_INSTALLED_LIST = 0
    const val APP_PREPARE_INSTALL = 1
    const val APP_REPORT_INSTALL_RESULT = 2
    const val APP_REMOVE_APP = 3
    const val APP_LAUNCH_APP = 4
    const val APP_REQUEST_PHONE_STATUS = 6
    const val APP_SYNC_PHONE_STATUS = 7
    const val APP_SEND_PHONE_MESSAGE = 8
    const val APP_SEND_WEAR_MESSAGE = 9

    // PhoneAppStatus.Status
    const val PHONE_STATUS_CONNECTED = 1
    const val PHONE_STATUS_DISCONNECTED = 2

    // PrepareStatus (wear_common.proto)
    const val PREPARE_READY = 0
    const val PREPARE_BUSY = 1
    const val PREPARE_DUPLICATED = 2
    const val PREPARE_LOW_STORAGE = 3
    const val PREPARE_LOW_BATTERY = 4
    const val PREPARE_DOWNGRADE = 5
    const val PREPARE_OP_NOT_SUPPORT = 6
    const val PREPARE_EXCEED_LIMIT = 7

    // AppInstaller.Result.Code
    const val INSTALL_SUCCESS = 0
    const val INSTALL_FAILED = 1
    const val INSTALL_VERIFY_FAILED = 2

    // Mass.MassID & MassDataType
    const val MASS_PREPARE = 0
    const val MASS_CONTROL = 1
    const val MASS_DATA_TYPE_RPK = 64

    // SAR L1 Packet Types (0xA5 0xA5)
    const val L1_MAGIC = 0xA5A5
    const val L1_TYPE_NAK = 0
    const val L1_TYPE_ACK = 1
    const val L1_TYPE_CMD = 2
    const val L1_TYPE_DATA = 3

    // L1 Session Config CmdCode
    const val L1_CMD_START_REQ = 1
    const val L1_CMD_START_RSP = 2
    const val L1_CMD_STOP_REQ = 3
    const val L1_CMD_STOP_RSP = 4

    // SAR L2 Channels & OpCodes
    const val L2_CHANNEL_PB = 1
    const val L2_CHANNEL_MASS = 2
    const val L2_CHANNEL_FITNESS = 5
    const val L2_OPCODE_WRITE = 1
    const val L2_OPCODE_WRITE_ENC = 2
    const val L2_OPCODE_READ = 3

    // SPP V1 Channels & Data Types (0xBA 0xDC 0xFE ... 0xEF)
    const val SPPV1_CHANNEL_VERSION = 0
    const val SPPV1_CHANNEL_PROTO_RX = 1
    const val SPPV1_CHANNEL_PROTO_TX = 2
    const val SPPV1_CHANNEL_MASS = 5
    const val SPPV1_DATA_PLAIN = 0
    const val SPPV1_DATA_ENCRYPTED = 1
    const val SPPV1_DATA_AUTH = 2
    const val SPPV1_OP_READ = 0
    const val SPPV1_OP_SEND = 2

    private val HEX_32_EXACT = Regex("^[0-9a-fA-F]{32}$")
    private val HEX_32_EMBEDDED = Regex("(?<![0-9a-fA-F])(?:0[xX])?([0-9a-fA-F]{32})(?![0-9a-fA-F])")
    private val MAC_EXACT = Regex("^[0-9A-Fa-f]{2}([:-][0-9A-Fa-f]{2}){5}$")
    private val MAC_EMBEDDED = Regex("(?<![0-9A-Fa-f])([0-9A-Fa-f]{2}(?:[:-][0-9A-Fa-f]{2}){5})(?![0-9A-Fa-f])")

    data class DerivedSessionKeys(
        val decKey: ByteArray,
        val encKey: ByteArray,
        val decNonce: ByteArray,
        val encNonce: ByteArray
    )

    data class RpkPackageMeta(
        val packageName: String,
        val appName: String,
        val versionName: String,
        val versionCode: Int,
        val bytes: ByteArray,
        val md5: ByteArray
    )

    data class InstalledQuickApp(
        val packageName: String,
        val fingerprint: ByteArray,
        val versionCode: Int,
        val canRemove: Boolean,
        val appName: String
    )

    data class DecodedWearPacket(
        val type: Int,
        val id: Int,
        val errorCode: Int? = null,
        // Account fields
        val accountErrorCode: Int? = null,
        val deviceVerifyRandom: ByteArray? = null,
        val deviceVerifySign: ByteArray? = null,
        val deviceConfirmResult: Boolean? = null,
        val deviceCapability: Int = 0,
        // ThirdpartyApp fields
        val installedApps: List<InstalledQuickApp>? = null,
        val installPrepareStatus: Int? = null,
        val installExpectedSliceLength: Int? = null,
        val installResultCode: Int? = null,
        val basicInfoPackage: String? = null,
        val basicInfoFingerprint: ByteArray? = null,
        val messagePackage: String? = null,
        val messageFingerprint: ByteArray? = null,
        val messageContent: ByteArray? = null,
        // Mass fields
        val massDataId: ByteArray? = null,
        val massPrepareStatus: Int? = null,
        val massRemainedDataLength: Int = 0,
        val massExpectedSliceLength: Int? = null
    )

    data class L1Frame(
        val pktType: Int,
        val frx: Boolean,
        val seq: Int,
        val payload: ByteArray
    )

    sealed class L1StreamParseResult {
        object Incomplete : L1StreamParseResult()
        data class Invalid(val skipBytes: Int) : L1StreamParseResult()
        data class Complete(val frame: L1Frame, val consumedBytes: Int) : L1StreamParseResult()
    }

    data class L1SessionParams(
        val cmdCode: Int,
        val maxPacketSize: Int = 64512,
        val txWindow: Int = 32,
        val sendTimeoutMs: Int = 10000
    )

    data class SppV1Frame(
        val rawChannel: Int,
        val flag: Boolean,
        val needsResponse: Boolean,
        val opCode: Int,
        val frameSerial: Int,
        val dataType: Int,
        val payload: ByteArray
    )

    sealed class SppV1StreamParseResult {
        object Incomplete : SppV1StreamParseResult()
        data class Invalid(val skipBytes: Int) : SppV1StreamParseResult()
        data class Complete(val frame: SppV1Frame, val consumedBytes: Int) : SppV1StreamParseResult()
    }

    // =========================================================================
    // 1. AuthKey & MAC Parsing / Validation
    // =========================================================================

    fun normalizeAuthKeyHex(raw: String?): String? {
        if (raw.isNullOrBlank()) return null
        var cleaned = raw.trim().removeSurrounding("\"").removeSurrounding("'")
        if (cleaned.startsWith("0x", ignoreCase = true) && cleaned.length == 34) {
            cleaned = cleaned.substring(2)
        }
        if (HEX_32_EXACT.matches(cleaned)) {
            return cleaned.lowercase(Locale.ROOT)
        }
        val embedded = HEX_32_EMBEDDED.find(raw)
        return embedded?.groupValues?.getOrNull(1)?.lowercase(Locale.ROOT)
    }

    fun normalizeBluetoothMac(raw: String?): String? {
        if (raw.isNullOrBlank()) return null
        val trimmed = raw.trim()
        val candidate = if (MAC_EXACT.matches(trimmed)) {
            trimmed
        } else {
            MAC_EMBEDDED.find(trimmed)?.groupValues?.getOrNull(1) ?: return null
        }
        return candidate.replace('-', ':').uppercase(Locale.ROOT)
    }

    fun parseAuthKeyBytes(authKeyHex: String): ByteArray {
        val norm = normalizeAuthKeyHex(authKeyHex)
            ?: throw IllegalArgumentException("AuthKey 必须是 32 位十六进制字符串 (16 字节)")
        return hexToBytes(norm)
    }

    fun hexToBytes(hex: String): ByteArray {
        require(hex.length % 2 == 0) { "Hex length must be even" }
        val out = ByteArray(hex.length / 2)
        for (i in out.indices) {
            val hi = Character.digit(hex[i * 2], 16)
            val lo = Character.digit(hex[i * 2 + 1], 16)
            require(hi >= 0 && lo >= 0) { "Invalid hex char at ${i * 2}" }
            out[i] = ((hi shl 4) or lo).toByte()
        }
        return out
    }

    fun bytesToHex(bytes: ByteArray): String {
        val sb = StringBuilder(bytes.size * 2)
        for (b in bytes) {
            sb.append(String.format(Locale.ROOT, "%02x", b.toInt() and 0xFF))
        }
        return sb.toString()
    }

    fun randomBytes(length: Int): ByteArray {
        val out = ByteArray(length)
        SecureRandom().nextBytes(out)
        return out
    }

    // =========================================================================
    // 2. Cryptographic Handshake & Session Ciphers (HMAC-SHA256, KDF, AES-CCM, AES-CTR)
    // =========================================================================

    fun hmacSha256(key: ByteArray, vararg messages: ByteArray): ByteArray {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(key, "HmacSHA256"))
        for (m in messages) {
            mac.update(m)
        }
        return mac.doFinal()
    }

    /**
     * Exact Xiaomi Mi Wear Auth KDF (`miwear-auth`).
     * Output 64 bytes:
     * - `[0..15]`  = `decKey` (16 bytes)
     * - `[16..31]` = `encKey` (16 bytes)
     * - `[32..35]` = `decNonce` (4 bytes)
     * - `[36..39]` = `encNonce` (4 bytes)
     */
    fun kdfMiwear(
        secretKey16: ByteArray,
        appRandom16: ByteArray,
        watchRandom16: ByteArray
    ): ByteArray {
        require(secretKey16.size == 16) { "secretKey must be 16 bytes" }
        require(appRandom16.size == 16 && watchRandom16.size == 16) { "nonces must be 16 bytes" }

        val salt = ByteArray(32)
        System.arraycopy(appRandom16, 0, salt, 0, 16)
        System.arraycopy(watchRandom16, 0, salt, 16, 16)
        val prk = hmacSha256(salt, secretKey16)

        val info = "miwear-auth".toByteArray(Charsets.US_ASCII)
        val okm = ByteArray(64)
        var prev = ByteArray(0)
        var offset = 0
        var counter = 1
        while (offset < 64) {
            val block = hmacSha256(prk, prev, info, byteArrayOf(counter.toByte()))
            val copyLen = minOf(block.size, 64 - offset)
            System.arraycopy(block, 0, okm, offset, copyLen)
            offset += copyLen
            prev = block
            counter++
        }
        return okm
    }

    fun deriveAndVerifySessionKeys(
        authKeyHex: String,
        appRandom16: ByteArray,
        watchRandom16: ByteArray,
        watchSign32: ByteArray
    ): DerivedSessionKeys {
        require(appRandom16.size == 16) { "appRandom must be 16 bytes" }
        require(watchRandom16.size == 16) { "watchRandom must be 16 bytes" }
        require(watchSign32.size == 32) { "watchSign must be 32 bytes" }

        val secretKey = parseAuthKeyBytes(authKeyHex)
        val block64 = kdfMiwear(secretKey, appRandom16, watchRandom16)
        val decKey = block64.copyOfRange(0, 16)
        val encKey = block64.copyOfRange(16, 32)
        val decNonce = block64.copyOfRange(32, 36)
        val encNonce = block64.copyOfRange(36, 40)

        val expectedWatchSign = hmacSha256(decKey, watchRandom16, appRandom16)
        if (!MessageDigest.isEqual(expectedWatchSign, watchSign32)) {
            throw SecurityException("AuthKey 校验不匹配（手环 HMAC 签名不一致，请确认当前配对后的最新 AuthKey）")
        }
        return DerivedSessionKeys(
            decKey = decKey,
            encKey = encKey,
            decNonce = decNonce,
            encNonce = encNonce
        )
    }

    /**
     * Pure RFC 3610 AES-128-CCM Encrypt (`tagBits = 32` -> 4-byte MAC tag, `nonce` = 12 bytes -> `L = 3`).
     * Built on standard single-block `AES/ECB/NoPadding` so it runs identically on all Android API levels
     * and desktop JDK 17 unit tests without external BouncyCastle provider dependencies.
     */
    fun aes128CcmEncrypt(
        key16: ByteArray,
        nonce12: ByteArray,
        plaintext: ByteArray,
        aad: ByteArray = ByteArray(0)
    ): ByteArray {
        require(key16.size == 16) { "AES-128 key must be 16 bytes" }
        require(nonce12.size == 12) { "CCM nonce must be 12 bytes" }
        require(aad.isEmpty()) { "MiWear CCM uses empty AAD" }

        val aes = Cipher.getInstance("AES/ECB/NoPadding")
        aes.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key16, "AES"))

        // M = 4 bytes (32-bit tag), L = 15 - 12 = 3 bytes length field
        // B_0 flags = (0 << 6) | (((4 - 2) / 2) << 3) | (3 - 1) = 0x0A
        val b0 = ByteArray(16)
        b0[0] = 0x0A
        System.arraycopy(nonce12, 0, b0, 1, 12)
        b0[13] = ((plaintext.size ushr 16) and 0xFF).toByte()
        b0[14] = ((plaintext.size ushr 8) and 0xFF).toByte()
        b0[15] = (plaintext.size and 0xFF).toByte()

        var cbc = aes.doFinal(b0)
        var offset = 0
        while (offset < plaintext.size) {
            val block = cbc.copyOf()
            val chunk = minOf(16, plaintext.size - offset)
            for (j in 0 until chunk) {
                block[j] = (block[j].toInt() xor plaintext[offset + j].toInt()).toByte()
            }
            cbc = aes.doFinal(block)
            offset += 16
        }
        val tag4 = cbc.copyOfRange(0, 4)

        // Counter blocks A_i: flags = L - 1 = 0x02
        fun counterBlock(counter: Int): ByteArray {
            val ctr = ByteArray(16)
            ctr[0] = 0x02
            System.arraycopy(nonce12, 0, ctr, 1, 12)
            ctr[13] = ((counter ushr 16) and 0xFF).toByte()
            ctr[14] = ((counter ushr 8) and 0xFF).toByte()
            ctr[15] = (counter and 0xFF).toByte()
            return aes.doFinal(ctr)
        }

        val out = ByteArray(plaintext.size + 4)
        var blockIdx = 1
        var pos = 0
        while (pos < plaintext.size) {
            val s = counterBlock(blockIdx++)
            val chunk = minOf(16, plaintext.size - pos)
            for (j in 0 until chunk) {
                out[pos + j] = (plaintext[pos + j].toInt() xor s[j].toInt()).toByte()
            }
            pos += chunk
        }

        val s0 = counterBlock(0)
        for (j in 0 until 4) {
            out[plaintext.size + j] = (tag4[j].toInt() xor s0[j].toInt()).toByte()
        }
        return out
    }

    fun aes128CcmDecrypt(
        key16: ByteArray,
        nonce12: ByteArray,
        ciphertextAndTag: ByteArray,
        verifyTag: Boolean = true
    ): ByteArray {
        require(key16.size == 16) { "AES-128 key must be 16 bytes" }
        require(nonce12.size == 12) { "CCM nonce must be 12 bytes" }
        require(ciphertextAndTag.size >= 4) { "CCM ciphertext too short" }

        val aes = Cipher.getInstance("AES/ECB/NoPadding")
        aes.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key16, "AES"))

        fun counterBlock(counter: Int): ByteArray {
            val ctr = ByteArray(16)
            ctr[0] = 0x02
            System.arraycopy(nonce12, 0, ctr, 1, 12)
            ctr[13] = ((counter ushr 16) and 0xFF).toByte()
            ctr[14] = ((counter ushr 8) and 0xFF).toByte()
            ctr[15] = (counter and 0xFF).toByte()
            return aes.doFinal(ctr)
        }

        val plainLen = ciphertextAndTag.size - 4
        val plaintext = ByteArray(plainLen)
        var blockIdx = 1
        var pos = 0
        while (pos < plainLen) {
            val s = counterBlock(blockIdx++)
            val chunk = minOf(16, plainLen - pos)
            for (j in 0 until chunk) {
                plaintext[pos + j] = (ciphertextAndTag[pos + j].toInt() xor s[j].toInt()).toByte()
            }
            pos += chunk
        }

        if (verifyTag) {
            val s0 = counterBlock(0)
            val receivedTag = ByteArray(4)
            for (j in 0 until 4) {
                receivedTag[j] = (ciphertextAndTag[plainLen + j].toInt() xor s0[j].toInt()).toByte()
            }

            val b0 = ByteArray(16)
            b0[0] = 0x0A
            System.arraycopy(nonce12, 0, b0, 1, 12)
            b0[13] = ((plainLen ushr 16) and 0xFF).toByte()
            b0[14] = ((plainLen ushr 8) and 0xFF).toByte()
            b0[15] = (plainLen and 0xFF).toByte()

            var cbc = aes.doFinal(b0)
            var offset = 0
            while (offset < plainLen) {
                val block = cbc.copyOf()
                val chunk = minOf(16, plainLen - offset)
                for (j in 0 until chunk) {
                    block[j] = (block[j].toInt() xor plaintext[offset + j].toInt()).toByte()
                }
                cbc = aes.doFinal(block)
                offset += 16
            }
            val expectedTag = cbc.copyOfRange(0, 4)
            if (!MessageDigest.isEqual(expectedTag, receivedTag)) {
                throw SecurityException("AES-128-CCM MAC tag mismatch")
            }
        }
        return plaintext
    }

    /**
     * SPP V2 / BLE V2 L2 PB Cipher: `AES/CTR/NoPadding` with `IV = key` (per packet).
     */
    fun aes128CtrV2Crypt(key16: ByteArray, input: ByteArray): ByteArray {
        require(key16.size == 16) { "AES-128 key must be 16 bytes" }
        val cipher = Cipher.getInstance("AES/CTR/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key16, "AES"), IvParameterSpec(key16))
        return cipher.doFinal(input)
    }

    fun encryptSppV1Payload(keys: DerivedSessionKeys, plaintext: ByteArray, packetCounter: Int): ByteArray {
        val nonce = ByteBuffer.allocate(12).order(ByteOrder.LITTLE_ENDIAN)
            .put(keys.encNonce)
            .putInt(0)
            .putInt(packetCounter)
            .array()
        return aes128CcmEncrypt(keys.encKey, nonce, plaintext)
    }

    fun decryptSppV1Payload(keys: DerivedSessionKeys, ciphertext: ByteArray): ByteArray {
        val nonce = ByteBuffer.allocate(12).order(ByteOrder.LITTLE_ENDIAN)
            .put(keys.decNonce)
            .putInt(0)
            .putInt(0)
            .array()
        return aes128CcmDecrypt(keys.decKey, nonce, ciphertext, verifyTag = true)
    }

    // =========================================================================
    // 3. Protobuf Builders (`WearPacket`)
    // =========================================================================

    fun buildAuthStep1Packet(appRandom16: ByteArray, appDeviceId: String? = null): ByteArray {
        val appVerify = ProtoWriter().apply {
            writeBytes(1, appRandom16)
            if (!appDeviceId.isNullOrBlank()) {
                writeString(2, appDeviceId)
            }
        }.toByteArray()

        val account = ProtoWriter().apply {
            writeBytes(30, appVerify) // auth_app_verify = 30
        }.toByteArray()

        return buildWearPacket(TYPE_ACCOUNT, ACCOUNT_AUTH_VERIFY, payloadField = 3, payload = account)
    }

    fun buildAuthStep2ConfirmPacket(
        keys: DerivedSessionKeys,
        appRandom16: ByteArray,
        watchRandom16: ByteArray,
        phoneName: String = "KemiHolo",
        region: String = "CN"
    ): ByteArray {
        val appSign = hmacSha256(keys.encKey, appRandom16, watchRandom16)
        val companionBytes = ProtoWriter().apply {
            writeVarint(1, 0L) // DeviceType.ANDROID = 0
            writeString(3, phoneName.ifBlank { "KemiHolo" })
            writeVarint(4, 0xFFFFFFFFL) // app_capability
            writeString(5, region.take(2).uppercase(Locale.ROOT).ifBlank { "CN" })
        }.toByteArray()

        val ccmNonce = ByteArray(12)
        System.arraycopy(keys.encNonce, 0, ccmNonce, 0, 4)
        val encryptedCompanion = aes128CcmEncrypt(keys.encKey, ccmNonce, companionBytes)

        val appConfirm = ProtoWriter().apply {
            writeBytes(1, appSign)
            writeBytes(2, encryptedCompanion)
        }.toByteArray()

        val account = ProtoWriter().apply {
            writeBytes(32, appConfirm) // auth_app_confirm = 32
        }.toByteArray()

        return buildWearPacket(TYPE_ACCOUNT, ACCOUNT_AUTH_CONFIRM, payloadField = 3, payload = account)
    }

    fun buildGetInstalledAppsPacket(): ByteArray {
        return buildWearPacket(
            type = TYPE_THIRDPARTY_APP,
            id = APP_GET_INSTALLED_LIST,
            payloadField = 22,
            payload = ByteArray(0)
        )
    }

    fun buildPrepareInstallAppPacket(
        packageName: String,
        versionCode: Int,
        packageSize: Int
    ): ByteArray {
        val req = ProtoWriter().apply {
            writeString(1, packageName)
            writeVarint(2, versionCode.toLong() and 0xFFFFFFFFL)
            writeVarint(3, packageSize.toLong() and 0xFFFFFFFFL)
        }.toByteArray()
        val thirdparty = ProtoWriter().apply {
            writeBytes(2, req) // install_request = 2
        }.toByteArray()
        return buildWearPacket(TYPE_THIRDPARTY_APP, APP_PREPARE_INSTALL, payloadField = 22, payload = thirdparty)
    }

    fun buildRemoveAppPacket(packageName: String, fingerprint: ByteArray): ByteArray {
        val basic = encodeBasicInfo(packageName, fingerprint)
        val thirdparty = ProtoWriter().apply {
            writeBytes(5, basic) // basic_info = 5
        }.toByteArray()
        return buildWearPacket(TYPE_THIRDPARTY_APP, APP_REMOVE_APP, payloadField = 22, payload = thirdparty)
    }

    fun buildLaunchAppPacket(packageName: String, fingerprint: ByteArray, pageUri: String = ""): ByteArray {
        val launchInfo = ProtoWriter().apply {
            writeBytes(1, encodeBasicInfo(packageName, fingerprint))
            writeString(2, pageUri)
        }.toByteArray()
        val thirdparty = ProtoWriter().apply {
            writeBytes(6, launchInfo) // launch_info = 6
        }.toByteArray()
        return buildWearPacket(TYPE_THIRDPARTY_APP, APP_LAUNCH_APP, payloadField = 22, payload = thirdparty)
    }

    fun buildSyncPhoneAppStatusPacket(
        packageName: String,
        fingerprint: ByteArray,
        status: Int = PHONE_STATUS_CONNECTED
    ): ByteArray {
        val appStatus = ProtoWriter().apply {
            writeBytes(1, encodeBasicInfo(packageName, fingerprint))
            writeVarint(2, status.toLong())
        }.toByteArray()
        val thirdparty = ProtoWriter().apply {
            writeBytes(8, appStatus) // app_status = 8
        }.toByteArray()
        return buildWearPacket(TYPE_THIRDPARTY_APP, APP_SYNC_PHONE_STATUS, payloadField = 22, payload = thirdparty)
    }

    fun buildSendPhoneMessagePacket(
        packageName: String,
        fingerprint: ByteArray,
        content: ByteArray
    ): ByteArray {
        val msgContent = ProtoWriter().apply {
            writeBytes(1, encodeBasicInfo(packageName, fingerprint))
            writeBytes(2, content)
        }.toByteArray()
        val thirdparty = ProtoWriter().apply {
            writeBytes(9, msgContent) // message_content = 9
        }.toByteArray()
        return buildWearPacket(TYPE_THIRDPARTY_APP, APP_SEND_PHONE_MESSAGE, payloadField = 22, payload = thirdparty)
    }

    fun buildMassPrepareRequestPacket(
        md5Bytes: ByteArray,
        dataLength: Int,
        dataType: Int = MASS_DATA_TYPE_RPK
    ): ByteArray {
        val prepReq = ProtoWriter().apply {
            writeVarint(1, dataType.toLong() and 0xFFFFFFFFL)
            writeBytes(2, md5Bytes)
            writeVarint(3, dataLength.toLong() and 0xFFFFFFFFL)
        }.toByteArray()
        val mass = ProtoWriter().apply {
            writeBytes(1, prepReq) // prepare_request = 1
        }.toByteArray()
        return buildWearPacket(TYPE_MASS, MASS_PREPARE, payloadField = 24, payload = mass)
    }

    private fun encodeBasicInfo(packageName: String, fingerprint: ByteArray): ByteArray {
        return ProtoWriter().apply {
            writeString(1, packageName)
            writeBytes(2, fingerprint)
        }.toByteArray()
    }

    private fun buildWearPacket(
        type: Int,
        id: Int,
        payloadField: Int? = null,
        payload: ByteArray? = null
    ): ByteArray {
        return ProtoWriter().apply {
            writeVarint(1, type.toLong())
            writeVarint(2, id.toLong() and 0xFFFFFFFFL)
            if (payloadField != null && payload != null) {
                writeBytes(payloadField, payload)
            }
        }.toByteArray()
    }

    // =========================================================================
    // 4. Protobuf Decoder (`WearPacket`)
    // =========================================================================

    fun decodeWearPacket(raw: ByteArray): DecodedWearPacket {
        var type = 0
        var id = 0
        var topErrorCode: Int? = null
        var accountBytes: ByteArray? = null
        var thirdpartyBytes: ByteArray? = null
        var massBytes: ByteArray? = null

        val r = ProtoReader(raw)
        while (r.hasMore()) {
            val (field, wire) = r.readTag()
            when (field) {
                1 -> type = r.readVarint(wire).toInt()
                2 -> id = r.readVarint(wire).toInt()
                3 -> accountBytes = r.readBytes(wire)
                22 -> thirdpartyBytes = r.readBytes(wire)
                24 -> massBytes = r.readBytes(wire)
                100 -> topErrorCode = r.readVarint(wire).toInt()
                else -> r.skipField(wire)
            }
        }

        var accountErr: Int? = null
        var devRandom: ByteArray? = null
        var devSign: ByteArray? = null
        var devConfirm: Boolean? = null
        var devCap = 0

        if (accountBytes != null) {
            val ar = ProtoReader(accountBytes)
            while (ar.hasMore()) {
                val (f, w) = ar.readTag()
                when (f) {
                    3 -> accountErr = ar.readVarint(w).toInt()
                    31 -> { // Auth.DeviceVerify
                        val vr = ProtoReader(ar.readBytes(w))
                        while (vr.hasMore()) {
                            val (vf, vw) = vr.readTag()
                            when (vf) {
                                1 -> devRandom = vr.readBytes(vw)
                                2 -> devSign = vr.readBytes(vw)
                                else -> vr.skipField(vw)
                            }
                        }
                    }
                    33 -> { // Auth.DeviceConfirm
                        val cr = ProtoReader(ar.readBytes(w))
                        while (cr.hasMore()) {
                            val (cf, cw) = cr.readTag()
                            when (cf) {
                                1 -> devConfirm = cr.readVarint(cw) != 0L
                                2 -> devCap = cr.readVarint(cw).toInt()
                                else -> cr.skipField(cw)
                            }
                        }
                    }
                    else -> ar.skipField(w)
                }
            }
        }

        var installedApps: MutableList<InstalledQuickApp>? = null
        var installPrepareStatus: Int? = null
        var installExpectedSlice: Int? = null
        var installResultCode: Int? = null
        var basicPkg: String? = null
        var basicFp: ByteArray? = null
        var msgPkg: String? = null
        var msgFp: ByteArray? = null
        var msgContent: ByteArray? = null

        if (thirdpartyBytes != null) {
            val tr = ProtoReader(thirdpartyBytes)
            while (tr.hasMore()) {
                val (f, w) = tr.readTag()
                when (f) {
                    1 -> { // AppItem.List
                        installedApps = mutableListOf()
                        val lr = ProtoReader(tr.readBytes(w))
                        while (lr.hasMore()) {
                            val (lf, lw) = lr.readTag()
                            if (lf == 1) {
                                installedApps.add(decodeAppItem(lr.readBytes(lw)))
                            } else {
                                lr.skipField(lw)
                            }
                        }
                    }
                    3 -> { // AppInstaller.Response
                        val ir = ProtoReader(tr.readBytes(w))
                        while (ir.hasMore()) {
                            val (inf, inw) = ir.readTag()
                            when (inf) {
                                1 -> installPrepareStatus = ir.readVarint(inw).toInt()
                                2 -> installExpectedSlice = ir.readVarint(inw).toInt()
                                else -> ir.skipField(inw)
                            }
                        }
                    }
                    4 -> { // AppInstaller.Result
                        val rr = ProtoReader(tr.readBytes(w))
                        while (rr.hasMore()) {
                            val (rf, rw) = rr.readTag()
                            when (rf) {
                                1 -> installResultCode = rr.readVarint(rw).toInt()
                                else -> rr.skipField(rw)
                            }
                        }
                    }
                    5 -> { // BasicInfo
                        val (pkg, fp) = decodeBasicInfo(tr.readBytes(w))
                        basicPkg = pkg
                        basicFp = fp
                    }
                    9 -> { // MessageContent
                        val mr = ProtoReader(tr.readBytes(w))
                        while (mr.hasMore()) {
                            val (mf, mw) = mr.readTag()
                            when (mf) {
                                1 -> {
                                    val (pkg, fp) = decodeBasicInfo(mr.readBytes(mw))
                                    msgPkg = pkg
                                    msgFp = fp
                                }
                                2 -> msgContent = mr.readBytes(mw)
                                else -> mr.skipField(mw)
                            }
                        }
                    }
                    else -> tr.skipField(w)
                }
            }
        }

        var massDataId: ByteArray? = null
        var massStatus: Int? = null
        var massRemain = 0
        var massSlice: Int? = null

        if (massBytes != null) {
            val mr = ProtoReader(massBytes)
            while (mr.hasMore()) {
                val (f, w) = mr.readTag()
                if (f == 2) { // PrepareResponse
                    val pr = ProtoReader(mr.readBytes(w))
                    while (pr.hasMore()) {
                        val (pf, pw) = pr.readTag()
                        when (pf) {
                            1 -> massDataId = pr.readBytes(pw)
                            2 -> massStatus = pr.readVarint(pw).toInt()
                            4 -> massRemain = pr.readVarint(pw).toInt()
                            5 -> massSlice = pr.readVarint(pw).toInt()
                            else -> pr.skipField(pw)
                        }
                    }
                } else {
                    mr.skipField(w)
                }
            }
        }

        return DecodedWearPacket(
            type = type,
            id = id,
            errorCode = topErrorCode,
            accountErrorCode = accountErr,
            deviceVerifyRandom = devRandom,
            deviceVerifySign = devSign,
            deviceConfirmResult = devConfirm,
            deviceCapability = devCap,
            installedApps = installedApps,
            installPrepareStatus = installPrepareStatus,
            installExpectedSliceLength = installExpectedSlice,
            installResultCode = installResultCode,
            basicInfoPackage = basicPkg,
            basicInfoFingerprint = basicFp,
            messagePackage = msgPkg,
            messageFingerprint = msgFp,
            messageContent = msgContent,
            massDataId = massDataId,
            massPrepareStatus = massStatus,
            massRemainedDataLength = massRemain,
            massExpectedSliceLength = massSlice
        )
    }

    private fun decodeBasicInfo(bytes: ByteArray): Pair<String, ByteArray> {
        var pkg = ""
        var fp = ByteArray(0)
        val r = ProtoReader(bytes)
        while (r.hasMore()) {
            val (f, w) = r.readTag()
            when (f) {
                1 -> pkg = r.readString(w)
                2 -> fp = r.readBytes(w)
                else -> r.skipField(w)
            }
        }
        return pkg to fp
    }

    private fun decodeAppItem(bytes: ByteArray): InstalledQuickApp {
        var pkg = ""
        var fp = ByteArray(0)
        var ver = 0
        var canRemove = true
        var name = ""
        val r = ProtoReader(bytes)
        while (r.hasMore()) {
            val (f, w) = r.readTag()
            when (f) {
                1 -> pkg = r.readString(w)
                2 -> fp = r.readBytes(w)
                3 -> ver = r.readVarint(w).toInt()
                4 -> canRemove = r.readVarint(w) != 0L
                5 -> name = r.readString(w)
                else -> r.skipField(w)
            }
        }
        return InstalledQuickApp(
            packageName = pkg,
            fingerprint = fp,
            versionCode = ver,
            canRemove = canRemove,
            appName = name
        )
    }

    // =========================================================================
    // 5. SAR L1 (0xA5A5) / L2 Framing & SPP V1 (0xBADCFE) Framing
    // =========================================================================

    /**
     * 11-byte SPP Version/Hello frame sent immediately after RFCOMM socket connect.
     */
    fun buildSppHelloFrame(): ByteArray = byteArrayOf(
        0xBA.toByte(), 0xDC.toByte(), 0xFE.toByte(),
        0x00, 0xC0.toByte(), 0x03, 0x00,
        0x00, 0x01, 0x00,
        0xEF.toByte()
    )

    /**
     * CRC-16/ARC (`poly = 0x8005` reflected = `0xA001`, `init = 0x0000`, `xorOut = 0x0000`).
     */
    fun crc16Arc(data: ByteArray): Int {
        var crc = 0x0000
        for (b in data) {
            crc = crc xor (b.toInt() and 0xFF)
            for (i in 0 until 8) {
                crc = if ((crc and 0x0001) != 0) {
                    (crc ushr 1) xor 0xA001
                } else {
                    crc ushr 1
                }
            }
        }
        return crc and 0xFFFF
    }

    fun encodeL1Frame(
        pktType: Int,
        seq: Int,
        payload: ByteArray = ByteArray(0),
        frx: Boolean = false
    ): ByteArray {
        val crc = crc16Arc(payload)
        val typeByte = (pktType and 0x0F) or (if (frx) 0x10 else 0)
        return ByteBuffer.allocate(8 + payload.size).order(ByteOrder.LITTLE_ENDIAN)
            .putShort(L1_MAGIC.toShort())
            .put(typeByte.toByte())
            .put((seq and 0xFF).toByte())
            .putShort(payload.size.toShort())
            .putShort(crc.toShort())
            .put(payload)
            .array()
    }

    fun parseL1FrameFromStream(buf: ByteArray): L1StreamParseResult {
        if (buf.size < 8) return L1StreamParseResult.Incomplete
        val magic = (buf[0].toInt() and 0xFF) or ((buf[1].toInt() and 0xFF) shl 8)
        if (magic != L1_MAGIC) {
            var next = -1
            for (i in 1 until buf.size) {
                if (buf[i] == 0xA5.toByte()) {
                    next = i
                    break
                }
            }
            return L1StreamParseResult.Invalid(if (next > 0) next else buf.size)
        }
        val typeFrx = buf[2].toInt() and 0xFF
        val pktType = typeFrx and 0x0F
        val frx = (typeFrx and 0x10) != 0
        val seq = buf[3].toInt() and 0xFF
        val len = (buf[4].toInt() and 0xFF) or ((buf[5].toInt() and 0xFF) shl 8)
        val givenCrc = (buf[6].toInt() and 0xFF) or ((buf[7].toInt() and 0xFF) shl 8)
        val total = 8 + len
        if (buf.size < total) return L1StreamParseResult.Incomplete

        val payload = buf.copyOfRange(8, total)
        val calcCrc = crc16Arc(payload)
        if (calcCrc != givenCrc || pktType !in 0..3) {
            return L1StreamParseResult.Invalid(2)
        }
        return L1StreamParseResult.Complete(
            frame = L1Frame(pktType = pktType, frx = frx, seq = seq, payload = payload),
            consumedBytes = total
        )
    }

    fun buildL1SessionConfigPayload(
        cmdCode: Int,
        maxPacketSize: Int = 64512,
        txWindow: Int = 32,
        sendTimeoutMs: Int = 10000
    ): ByteArray {
        return ByteBuffer.allocate(22).order(ByteOrder.LITTLE_ENDIAN)
            .put(cmdCode.toByte())
            // KEY_VERSION (1) = 1.0.0 (6 bytes)
            .put(1).putShort(3).put(1).put(0).put(0)
            // KEY_MPS (2) (5 bytes)
            .put(2).putShort(2).putShort(maxPacketSize.toShort())
            // KEY_TX_WIN (3) (5 bytes)
            .put(3).putShort(2).putShort(txWindow.toShort())
            // KEY_SEND_TIMEOUT (4) (5 bytes)
            .put(4).putShort(2).putShort(sendTimeoutMs.toShort())
            .array()
    }

    fun decodeL1SessionConfig(payload: ByteArray): L1SessionParams? {
        if (payload.isEmpty()) return null
        val cmd = payload[0].toInt() and 0xFF
        var mps = 64512
        var txWin = 32
        var timeoutMs = 10000
        var i = 1
        while (i + 3 <= payload.size) {
            val key = payload[i].toInt() and 0xFF
            val len = (payload[i + 1].toInt() and 0xFF) or ((payload[i + 2].toInt() and 0xFF) shl 8)
            i += 3
            if (i + len > payload.size) break
            if (len == 2) {
                val v = (payload[i].toInt() and 0xFF) or ((payload[i + 1].toInt() and 0xFF) shl 8)
                when (key) {
                    2 -> mps = v
                    3 -> txWin = v.coerceIn(1, 255)
                    4 -> if (v > 0) timeoutMs = v.coerceIn(1000, 60000)
                }
            }
            i += len
        }
        return L1SessionParams(cmdCode = cmd, maxPacketSize = mps, txWindow = txWin, sendTimeoutMs = timeoutMs)
    }

    fun encodeL2Packet(
        channel: Int,
        payload: ByteArray,
        encKey16: ByteArray? = null
    ): ByteArray {
        val encrypt = encKey16 != null && channel == L2_CHANNEL_PB
        val opCode = if (encrypt) L2_OPCODE_WRITE_ENC else L2_OPCODE_WRITE
        val body = if (encrypt) aes128CtrV2Crypt(encKey16!!, payload) else payload
        val out = ByteArray(2 + body.size)
        out[0] = (channel and 0xFF).toByte()
        out[1] = (opCode and 0xFF).toByte()
        System.arraycopy(body, 0, out, 2, body.size)
        return out
    }

    fun decodeL2Packet(l2Bytes: ByteArray, decKey16: ByteArray?): Pair<Int, ByteArray> {
        require(l2Bytes.size >= 2) { "L2 packet too short: ${l2Bytes.size}" }
        val channel = l2Bytes[0].toInt() and 0xFF
        val opCode = l2Bytes[1].toInt() and 0xFF
        val body = l2Bytes.copyOfRange(2, l2Bytes.size)
        val plain = if (opCode == L2_OPCODE_WRITE_ENC) {
            requireNotNull(decKey16) { "Received encrypted L2 packet before session keys were derived" }
            aes128CtrV2Crypt(decKey16, body)
        } else {
            body
        }
        return channel to plain
    }

    fun encodeSppV1Frame(
        rawChannel: Int,
        frameSerial: Int,
        dataType: Int,
        payload: ByteArray,
        keys: DerivedSessionKeys? = null,
        packetCounter: Int = 0,
        opCode: Int = SPPV1_OP_SEND,
        needsResponse: Boolean = false
    ): ByteArray {
        val wirePayload = when {
            dataType == SPPV1_DATA_ENCRYPTED && rawChannel == SPPV1_CHANNEL_PROTO_TX -> {
                requireNotNull(keys) { "SPP V1 encryption keys missing" }
                val enc = encryptSppV1Payload(keys, payload, packetCounter)
                ByteBuffer.allocate(2 + enc.size).order(ByteOrder.LITTLE_ENDIAN)
                    .putShort(packetCounter.toShort())
                    .put(enc)
                    .array()
            }
            dataType == SPPV1_DATA_ENCRYPTED -> {
                requireNotNull(keys) { "SPP V1 encryption keys missing" }
                encryptSppV1Payload(keys, payload, 0)
            }
            else -> payload
        }

        val flags = 0x80 or (if (needsResponse) 0x40 else 0)
        return ByteBuffer.allocate(11 + wirePayload.size).order(ByteOrder.LITTLE_ENDIAN)
            .put(0xBA.toByte()).put(0xDC.toByte()).put(0xFE.toByte())
            .put((rawChannel and 0x0F).toByte())
            .put(flags.toByte())
            .putShort((wirePayload.size + 3).toShort())
            .put((opCode and 0xFF).toByte())
            .put((frameSerial and 0xFF).toByte())
            .put((dataType and 0xFF).toByte())
            .put(wirePayload)
            .put(0xEF.toByte())
            .array()
    }

    fun parseSppV1FrameFromStream(buf: ByteArray): SppV1StreamParseResult {
        if (buf.size < 11) return SppV1StreamParseResult.Incomplete
        if (buf[0] != 0xBA.toByte() || buf[1] != 0xDC.toByte() || buf[2] != 0xFE.toByte()) {
            var next = -1
            for (i in 1 until buf.size) {
                if (buf[i] == 0xBA.toByte()) {
                    next = i
                    break
                }
            }
            return SppV1StreamParseResult.Invalid(if (next > 0) next else buf.size)
        }
        val rawChannel = buf[3].toInt() and 0x0F
        val flags = buf[4].toInt() and 0xFF
        val lenWithHdr = (buf[5].toInt() and 0xFF) or ((buf[6].toInt() and 0xFF) shl 8)
        if (lenWithHdr < 3) return SppV1StreamParseResult.Invalid(3)
        val totalSize = 8 + lenWithHdr
        if (buf.size < totalSize) return SppV1StreamParseResult.Incomplete
        if (buf[totalSize - 1] != 0xEF.toByte()) {
            return SppV1StreamParseResult.Invalid(3)
        }
        val opCode = buf[7].toInt() and 0xFF
        val frameSerial = buf[8].toInt() and 0xFF
        val dataType = buf[9].toInt() and 0xFF
        val payload = buf.copyOfRange(10, totalSize - 1)
        return SppV1StreamParseResult.Complete(
            frame = SppV1Frame(
                rawChannel = rawChannel,
                flag = (flags and 0x80) != 0,
                needsResponse = (flags and 0x40) != 0,
                opCode = opCode,
                frameSerial = frameSerial,
                dataType = dataType,
                payload = payload
            ),
            consumedBytes = totalSize
        )
    }

    // =========================================================================
    // 6. RPK Manifest Parsing & MASS Envelope + Chunking
    // =========================================================================

    fun parseRpkPackage(rpkBytes: ByteArray): RpkPackageMeta {
        require(rpkBytes.isNotEmpty()) { "RPK 文件内容为空" }
        var manifestText: String? = null
        ZipInputStream(ByteArrayInputStream(rpkBytes)).use { zis ->
            while (true) {
                val entry = zis.nextEntry ?: break
                if (entry.name == "manifest.json" || entry.name == "manifest-watch.json") {
                    val out = ByteArrayOutputStream()
                    val buf = ByteArray(4096)
                    while (true) {
                        val r = zis.read(buf)
                        if (r <= 0) break
                        out.write(buf, 0, r)
                    }
                    val txt = out.toString("UTF-8")
                    if (entry.name == "manifest.json" || manifestText == null) {
                        manifestText = txt
                    }
                }
                zis.closeEntry()
            }
        }
        val rawJson = manifestText
            ?: throw IllegalArgumentException("无效的 .rpk 包：未找到 manifest.json")
        val json = JSONObject(rawJson)
        val pkg = json.optString("package").trim()
        require(pkg.isNotEmpty()) { "RPK manifest.json 缺少 package 字段" }
        val name = json.optString("name", pkg).trim()
        val versionName = json.optString("versionName", "1.0.0").trim()
        val versionCode = json.optInt("versionCode", 1).coerceAtLeast(1)
        val md5 = MessageDigest.getInstance("MD5").digest(rpkBytes)
        return RpkPackageMeta(
            packageName = pkg,
            appName = name,
            versionName = versionName,
            versionCode = versionCode,
            bytes = rpkBytes,
            md5 = md5
        )
    }

    /**
     * Builds the Xiaomi MASS binary envelope:
     * `[0x00, dataType(1B), md5(16B), remainingLen(4B LE)]` + `remainingBytes` + `CRC32(4B LE)`.
     */
    fun buildMassEnvelope(
        fileBytes: ByteArray,
        md5Bytes: ByteArray = MessageDigest.getInstance("MD5").digest(fileBytes),
        dataType: Int = MASS_DATA_TYPE_RPK,
        resumeOffset: Int = 0
    ): ByteArray {
        require(md5Bytes.size == 16) { "MD5 must be 16 bytes" }
        val start = resumeOffset.coerceIn(0, fileBytes.size)
        val remainingLen = fileBytes.size - start

        val bodyWithoutCrc = ByteBuffer.allocate(22 + remainingLen).order(ByteOrder.LITTLE_ENDIAN)
            .put(0.toByte())
            .put((dataType and 0xFF).toByte())
            .put(md5Bytes)
            .putInt(remainingLen)
            .put(fileBytes, start, remainingLen)
            .array()

        val crc32 = CRC32().apply { update(bodyWithoutCrc) }.value.toInt()
        return ByteBuffer.allocate(bodyWithoutCrc.size + 4).order(ByteOrder.LITTLE_ENDIAN)
            .put(bodyWithoutCrc)
            .putInt(crc32)
            .array()
    }

    /**
     * Splits the MASS envelope into `[totalParts (uint16 LE), currentPart1Based (uint16 LE)] + fragment`
     * payloads ready for L2 MASS (`channel = 2, opcode = 1` on SPP V2) or SPP V1 `CHANNEL_MASS`.
     *
     * On SPP V2, `headerOverhead = 6` (`2` L2 header + `4` part indices).
     * On SPP V1, `headerOverhead = 4` (`4` part indices).
     */
    fun buildMassChunks(
        fileBytes: ByteArray,
        expectedSliceLength: Int = 2048,
        resumeOffset: Int = 0,
        sppV2: Boolean = true,
        dataType: Int = MASS_DATA_TYPE_RPK
    ): List<ByteArray> {
        val envelope = buildMassEnvelope(
            fileBytes = fileBytes,
            dataType = dataType,
            resumeOffset = resumeOffset
        )
        val overhead = if (sppV2) 6 else 4
        val safeSlice = if (expectedSliceLength >= 64) expectedSliceLength else 2048
        val fragmentSize = (safeSlice - overhead).coerceAtLeast(64)
        val totalParts = (envelope.size + fragmentSize - 1) / fragmentSize
        require(totalParts in 1..0xFFFF) { "Invalid MASS totalParts: $totalParts" }

        val chunks = ArrayList<ByteArray>(totalParts)
        var offset = 0
        var partNum = 1
        while (offset < envelope.size) {
            val end = minOf(offset + fragmentSize, envelope.size)
            val len = end - offset
            val chunk = ByteBuffer.allocate(4 + len).order(ByteOrder.LITTLE_ENDIAN)
                .putShort(totalParts.toShort())
                .putShort(partNum.toShort())
                .put(envelope, offset, len)
                .array()
            chunks.add(chunk)
            offset = end
            partNum++
        }
        return chunks
    }

    fun describePrepareStatus(status: Int?): String = when (status) {
        PREPARE_READY -> "READY"
        PREPARE_BUSY -> "手环正忙 (BUSY)，请稍候重试"
        PREPARE_DUPLICATED -> "应用已存在 (DUPLICATED)"
        PREPARE_LOW_STORAGE -> "手环存储空间不足 (LOW_STORAGE)"
        PREPARE_LOW_BATTERY -> "手环电量过低 (LOW_BATTERY)"
        PREPARE_DOWNGRADE -> "手环内已安装更高或相同版本 (DOWNGRADE)"
        PREPARE_OP_NOT_SUPPORT -> "当前固件不支持快应用安装 (OP_NOT_SUPPORT)"
        PREPARE_EXCEED_LIMIT -> "手环快应用数量已达上限，请先删除不常用应用"
        else -> "状态码 $status"
    }

    // =========================================================================
    // Minimal Wire-Level Protobuf Writer / Reader
    // =========================================================================

    private class ProtoWriter {
        private val out = ByteArrayOutputStream()

        fun writeVarint(fieldNumber: Int, value: Long) {
            writeRawVarint(((fieldNumber shl 3) or 0).toLong())
            writeRawVarint(value)
        }

        fun writeBytes(fieldNumber: Int, bytes: ByteArray) {
            writeRawVarint(((fieldNumber shl 3) or 2).toLong())
            writeRawVarint(bytes.size.toLong())
            out.write(bytes)
        }

        fun writeString(fieldNumber: Int, text: String) {
            writeBytes(fieldNumber, text.toByteArray(Charsets.UTF_8))
        }

        fun toByteArray(): ByteArray = out.toByteArray()

        private fun writeRawVarint(v: Long) {
            var cur = v
            while ((cur and -0x80L) != 0L) {
                out.write(((cur.toInt() and 0x7F) or 0x80))
                cur = cur ushr 7
            }
            out.write(cur.toInt() and 0x7F)
        }
    }

    private class ProtoReader(private val buf: ByteArray) {
        private var pos = 0

        fun hasMore(): Boolean = pos < buf.size

        fun readTag(): Pair<Int, Int> {
            val tag = readRawVarint().toInt()
            return (tag ushr 3) to (tag and 0x07)
        }

        fun readVarint(wireType: Int): Long {
            require(wireType == 0) { "Expected varint wireType 0, got $wireType" }
            return readRawVarint()
        }

        fun readBytes(wireType: Int): ByteArray {
            require(wireType == 2) { "Expected length-delimited wireType 2, got $wireType" }
            val len = readRawVarint().toInt()
            require(len >= 0 && pos + len <= buf.size) { "Protobuf length out of bounds: $len" }
            val slice = buf.copyOfRange(pos, pos + len)
            pos += len
            return slice
        }

        fun readString(wireType: Int): String = String(readBytes(wireType), Charsets.UTF_8)

        fun skipField(wireType: Int) {
            when (wireType) {
                0 -> readRawVarint()
                1 -> pos = (pos + 8).coerceAtMost(buf.size)
                2 -> {
                    val len = readRawVarint().toInt().coerceAtLeast(0)
                    pos = (pos + len).coerceAtMost(buf.size)
                }
                5 -> pos = (pos + 4).coerceAtMost(buf.size)
                else -> throw IllegalArgumentException("Unsupported protobuf wireType: $wireType")
            }
        }

        private fun readRawVarint(): Long {
            var result = 0L
            var shift = 0
            while (shift < 64 && pos < buf.size) {
                val b = buf[pos++].toInt() and 0xFF
                result = result or ((b and 0x7F).toLong() shl shift)
                if ((b and 0x80) == 0) return result
                shift += 7
            }
            throw IllegalArgumentException("Malformed protobuf varint")
        }
    }
}
