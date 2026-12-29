package com.kemiholo.companion

import com.kemiholo.core.HubApiClient
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.Base64
import java.util.zip.CRC32
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

class XiaomiBandDirectProtocolTest {

    @Test
    fun testAuthKeyAndMacNormalization() {
        val raw = "a1b2c3d4e5f60718293a4b5c6d7e8f90"
        assertEquals(raw, XiaomiWearProtoCodec.normalizeAuthKeyHex(raw))
        assertEquals(raw, XiaomiWearProtoCodec.normalizeAuthKeyHex("  0xA1B2C3D4E5F60718293A4B5C6D7E8F90  "))
        assertEquals(
            raw,
            XiaomiWearProtoCodec.normalizeAuthKeyHex("""{"detail":{"encrypt_key":"$raw","mac":"AA:BB:CC:11:22:33"}}""")
        )
        assertNull(XiaomiWearProtoCodec.normalizeAuthKeyHex("12345"))
        assertNull(XiaomiWearProtoCodec.normalizeAuthKeyHex("zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz"))

        assertEquals(
            "AA:BB:CC:11:22:33",
            XiaomiWearProtoCodec.normalizeBluetoothMac("aa-bb-cc-11-22-33")
        )
        val snippet = XiaomiAuthKeyFetcher.parseArbitraryCredentialSnippet(
            "mac=aa:bb:cc:dd:ee:ff authKey=0x00112233445566778899aabbccddeeff"
        )
        assertEquals("00112233445566778899aabbccddeeff", snippet.authKey)
        assertEquals("AA:BB:CC:DD:EE:FF", snippet.mac)
    }

    @Test
    fun testVelaFontSanitizerAndSlimQuotaPayload() {
        val dirty = "🎉 任务完成 · 🪐 多代理 ×3 … 👁️ 常亮:开"
        val clean = HubApiClient.sanitizeForVelaFont(dirty)
        assertEquals("任务完成 | 多代理 x3 ... 常亮:开", clean)
        for (ch in clean) {
            val c = ch.code
            val valid = (c in 0x20..0x7E) || (c in 0x4E00..0x9FFF) || (c in 0x3000..0x303F) || (c in 0xFF00..0xFFEF)
            assertTrue("Unexpected char U+${c.toString(16)} in sanitized output", valid)
        }

        // Verify HubApiClient.buildBandQuotaJson populates sanitized 18-char `top` + exact `g5r/gwr/c5r/cwr` reset times
        val shanghaiZone = java.time.ZoneId.of("Asia/Shanghai")
        // Reference time: 2026-12-30 00:41:00 CST (2026-12-29T16:41:00Z)
        val refNowMs = java.time.Instant.parse("2026-12-29T16:41:00Z").toEpochMilli()
        val activeSnap = JSONObject()
            .put("hubConnected", true)
            .put("onlineDevicesCount", 3)
            .put("petState", "thinking")
            .put("subagents", 2)
            .put(
                "quotas",
                JSONArray()
                    .put(
                        JSONObject()
                            .put("name", "Gemini")
                            .put("h5", 37)
                            .put("w", 56)
                            .put("h5ResetTime", "2026-12-29T19:15:00Z") // 03:15 CST (+2h34m)
                            .put("wResetTime", "2027-01-05T15:48:11Z")  // 01/05 23:48 CST (6 days ahead)
                    )
                    .put(
                        JSONObject()
                            .put("name", "Claude")
                            .put("h5", 100)
                            .put("w", 33)
                            .put("h5ResetTime", JSONObject.NULL)
                            .put("h5ResetText", "满额待命")
                            .put("wResetTime", "2026-12-30T14:10:00Z")  // 22:10 CST same day (今天22:10刷)
                    )
            )
            .put(
                "active",
                JSONArray()
                    .put(JSONObject().put("dev", "迷你机").put("title", "闲置会话").put("st", "idle").put("sub", 0))
                    .put(JSONObject().put("dev", "性能本").put("title", "🪐 裸眼3D显示器项目 · 手环重构").put("st", "subagents").put("sub", 2))
            )
        val builtActiveQuota = HubApiClient.buildBandQuotaJson(activeSnap, nowMs = refNowMs, zoneId = shanghaiZone)
            .put("bat", 86)
            .put("chg", 1)
        assertEquals("subagents", builtActiveQuota.optString("st"))
        assertEquals(2, builtActiveQuota.optInt("sub"))
        assertEquals("[性能本] 裸眼3D显示器项目 |", builtActiveQuota.optString("top"))
        assertTrue(builtActiveQuota.optString("top").length <= 18)
        assertEquals("03:15刷(2h34m)", builtActiveQuota.optString("g5r"))
        assertEquals("01/05 23:48刷", builtActiveQuota.optString("gwr"))
        assertEquals("满额(随用起算)", builtActiveQuota.optString("c5r"))
        assertEquals("今天22:10刷", builtActiveQuota.optString("cwr"))
        for (field in listOf("g5r", "gwr", "c5r", "cwr")) {
            val v = builtActiveQuota.optString(field)
            assertTrue("Expected $field <= 13 chars, got '$v' (${v.length})", v.length <= 13)
            assertEquals(v, HubApiClient.sanitizeForVelaFont(v))
        }
        val builtActiveBytes = builtActiveQuota.toString().toByteArray(Charsets.UTF_8)
        assertTrue("Expected active QUOTA < 360B, got ${builtActiveBytes.size}B", builtActiveBytes.size < 360)

        // Verify <60m 5h countdown, tomorrow weekly reset, and 2..5 day weekday reset formatting
        assertEquals(
            "01:09刷(28m)",
            HubApiClient.formatBandQuotaResetLabel(
                pct = 42,
                resetIso = "2026-12-29T17:09:00Z",
                resetText = null,
                isWeekly = false,
                nowMs = refNowMs,
                zoneId = shanghaiZone
            )
        )
        assertEquals(
            "明天08:00刷",
            HubApiClient.formatBandQuotaResetLabel(
                pct = 50,
                resetIso = "2026-12-31T00:00:00Z",
                resetText = null,
                isWeekly = true,
                nowMs = refNowMs,
                zoneId = shanghaiZone
            )
        )
        assertEquals(
            "周六08:00刷",
            HubApiClient.formatBandQuotaResetLabel(
                pct = 50,
                resetIso = "2027-01-02T00:00:00Z",
                resetText = null,
                isWeekly = true,
                nowMs = refNowMs,
                zoneId = shanghaiZone
            )
        )

        val idleSnap = JSONObject()
            .put("hubConnected", true)
            .put("onlineDevicesCount", 2)
            .put("petState", "idle")
            .put("subagents", 0)
            .put(
                "active",
                JSONArray().put(JSONObject().put("dev", "AI196").put("title", "历史会话").put("st", "idle").put("sub", 0))
            )
        val builtIdleQuota = HubApiClient.buildBandQuotaJson(idleSnap, nowMs = refNowMs, zoneId = shanghaiZone)
        assertEquals("idle", builtIdleQuota.optString("st"))
        assertFalse("Idle QUOTA should omit top field", builtIdleQuota.has("top"))

        val voiceTiny = JSONObject().put("type", "V").put("st", "listening").toString().toByteArray(Charsets.UTF_8)
        assertTrue("Expected V packet < 80B, got ${voiceTiny.size}B", voiceTiny.size < 80)

        // Verify VelaInterconnectGateway incoming parser handles raw Object, wrapped Object, String, AND defensive "[object Object]"
        val parsedRawObj = VelaInterconnectGateway.parseIncomingBandJson("""{"cmd":"GET_QUOTA"}""")
        assertEquals("GET_QUOTA", parsedRawObj?.optString("cmd"))
        val parsedWrappedObj = VelaInterconnectGateway.parseIncomingBandJson("""{"data":{"cmd":"GET_QUOTA"}}""")
        assertEquals("GET_QUOTA", parsedWrappedObj?.optString("cmd"))
        val parsedQuotaCmd = VelaInterconnectGateway.parseIncomingBandJson("""{"data":"{\"cmd\":\"GET_QUOTA\"}"}""")
        assertNotNull(parsedQuotaCmd)
        assertEquals("GET_QUOTA", parsedQuotaCmd?.optString("cmd"))
        assertEquals("GET_QUOTA", VelaInterconnectGateway.parseIncomingBandJson("[object Object]")?.optString("cmd"))
        assertEquals("GET_QUOTA", VelaInterconnectGateway.parseIncomingBandJson("\"[object Object]\"")?.optString("cmd"))
        assertEquals("GET_QUOTA", VelaInterconnectGateway.parseIncomingBandJson("""{"data":"[object Object]"}""")?.optString("cmd"))
    }

    @Test
    fun testCrc16ArcMatchesGadgetbridgeReferenceBitForBit() {
        val samples = listOf(
            ByteArray(0),
            "miwear-auth".toByteArray(Charsets.UTF_8),
            XiaomiWearProtoCodec.buildL1SessionConfigPayload(XiaomiWearProtoCodec.L1_CMD_START_REQ),
            ByteArray(513) { (it * 37 + 13).toByte() }
        )
        for (sample in samples) {
            val expectedRef = gadgetbridgeReferenceCrc16(sample)
            val actual = XiaomiWearProtoCodec.crc16Arc(sample)
            assertEquals("CRC16 mismatch for len=${sample.size}", expectedRef, actual)
        }
    }

    @Test
    fun testAuthHandshakeDerivationAndAes128CcmRoundTrip() {
        val authKeyHex = "0f1e2d3c4b5a69788796a5b4c3d2e1f0"
        val secretKey = XiaomiWearProtoCodec.parseAuthKeyBytes(authKeyHex)
        val appRandom = ByteArray(16) { (it + 1).toByte() }
        val watchRandom = ByteArray(16) { (0xA0 + it).toByte() }

        val okm = XiaomiWearProtoCodec.kdfMiwear(secretKey, appRandom, watchRandom)
        assertEquals(64, okm.size)
        val watchDecKey = okm.copyOfRange(0, 16)
        val watchEncKey = okm.copyOfRange(16, 32)
        val watchEncNonce = okm.copyOfRange(36, 40)

        val watchSign = XiaomiWearProtoCodec.hmacSha256(watchDecKey, watchRandom, appRandom)

        val step1Bytes = XiaomiWearProtoCodec.buildAuthStep1Packet(appRandom)
        val step1Decoded = XiaomiWearProtoCodec.decodeWearPacket(step1Bytes)
        assertEquals(XiaomiWearProtoCodec.TYPE_ACCOUNT, step1Decoded.type)
        assertEquals(XiaomiWearProtoCodec.ACCOUNT_AUTH_VERIFY, step1Decoded.id)

        val keys = XiaomiWearProtoCodec.deriveAndVerifySessionKeys(
            authKeyHex = authKeyHex,
            appRandom16 = appRandom,
            watchRandom16 = watchRandom,
            watchSign32 = watchSign
        )
        assertArrayEquals(watchDecKey, keys.decKey)
        assertArrayEquals(watchEncKey, keys.encKey)
        assertArrayEquals(watchEncNonce, keys.encNonce)

        var rejectedWrongKey = false
        try {
            XiaomiWearProtoCodec.deriveAndVerifySessionKeys(
                authKeyHex = "ffffffffffffffffffffffffffffffff",
                appRandom16 = appRandom,
                watchRandom16 = watchRandom,
                watchSign32 = watchSign
            )
        } catch (_: SecurityException) {
            rejectedWrongKey = true
        }
        assertTrue("Expected SecurityException on wrong AuthKey", rejectedWrongKey)

        val step2Bytes = XiaomiWearProtoCodec.buildAuthStep2ConfirmPacket(
            keys = keys,
            appRandom16 = appRandom,
            watchRandom16 = watchRandom,
            phoneName = "KemiHolo-Phone",
            region = "CN"
        )
        val step2Decoded = XiaomiWearProtoCodec.decodeWearPacket(step2Bytes)
        assertEquals(XiaomiWearProtoCodec.TYPE_ACCOUNT, step2Decoded.type)
        assertEquals(XiaomiWearProtoCodec.ACCOUNT_AUTH_CONFIRM, step2Decoded.id)

        val nonce12 = ByteArray(12).also { System.arraycopy(keys.encNonce, 0, it, 0, 4) }
        val sampleCompanion = "KemiHolo-CompanionDevice-Payload-Test".toByteArray(Charsets.UTF_8)
        val ccmCiphertext = XiaomiWearProtoCodec.aes128CcmEncrypt(keys.encKey, nonce12, sampleCompanion)
        assertEquals(sampleCompanion.size + 4, ccmCiphertext.size)
        val ccmDecrypted = XiaomiWearProtoCodec.aes128CcmDecrypt(keys.encKey, nonce12, ccmCiphertext, verifyTag = true)
        assertArrayEquals(sampleCompanion, ccmDecrypted)
    }

    @Test
    fun testBothBundledRpksMassChunkingAndL1L2Framing() {
        val liteRpkFile = locateReleaseFile("KemiHolo-Band9Pro-1.0.0.rpk")
        assertTrue("Band 9 Pro Lite RPK must exist at ${liteRpkFile.absolutePath}", liteRpkFile.isFile)
        val rpkBytes = liteRpkFile.readBytes()
        assertTrue("Expected Band 9 Pro Lite RPK < 35KB, got ${rpkBytes.size}", rpkBytes.size in 8_000..35_000)

        val meta = XiaomiWearProtoCodec.parseRpkPackage(rpkBytes)
        assertEquals("com.kemiholo.companion", meta.packageName)
        assertEquals("KemiHolo 额度", meta.appName)
        assertEquals("1.0.0", meta.versionName)
        assertEquals(16, meta.md5.size)

        // Verify Smartwatch Full RPK also exists and parses cleanly
        val fullRpkFile = locateReleaseFile("KemiHolo-Watch-Full-1.0.0.rpk")
        assertTrue("Watch Full RPK must exist at ${fullRpkFile.absolutePath}", fullRpkFile.isFile)
        val fullBytes = fullRpkFile.readBytes()
        assertTrue("Expected Watch Full RPK 40-95KB, got ${fullBytes.size}", fullBytes.size in 40_000..95_000)
        val fullMeta = XiaomiWearProtoCodec.parseRpkPackage(fullBytes)
        assertEquals("com.kemiholo.companion", fullMeta.packageName)
        assertEquals("KemiHolo 完全体", fullMeta.appName)
        assertEquals("1.0.0", fullMeta.versionName)
        assertFalse(fullMeta.appName.contains("□"))

        val chunks = XiaomiWearProtoCodec.buildMassChunks(
            fileBytes = rpkBytes,
            expectedSliceLength = 2048,
            resumeOffset = 0,
            sppV2 = true
        )
        assertTrue("Expected 5..20 chunks for <35KB Lite RPK, got ${chunks.size}", chunks.size in 5..20)

        val wireStream = ByteArrayOutputStream()
        for ((idx, chunk) in chunks.withIndex()) {
            val l2 = XiaomiWearProtoCodec.encodeL2Packet(
                channel = XiaomiWearProtoCodec.L2_CHANNEL_MASS,
                payload = chunk,
                encKey16 = null
            )
            val l1 = XiaomiWearProtoCodec.encodeL1Frame(
                pktType = XiaomiWearProtoCodec.L1_TYPE_DATA,
                seq = idx and 0xFF,
                payload = l2
            )
            wireStream.write(l1)
        }

        var remainingStream = wireStream.toByteArray()
        val reassembledEnvelope = ByteArrayOutputStream()
        var expectedPart = 1
        while (remainingStream.isNotEmpty()) {
            val parsed = XiaomiWearProtoCodec.parseL1FrameFromStream(remainingStream)
            assertTrue(parsed is XiaomiWearProtoCodec.L1StreamParseResult.Complete)
            val complete = parsed as XiaomiWearProtoCodec.L1StreamParseResult.Complete
            remainingStream = remainingStream.copyOfRange(complete.consumedBytes, remainingStream.size)

            val (ch, l2Body) = XiaomiWearProtoCodec.decodeL2Packet(complete.frame.payload, null)
            assertEquals(XiaomiWearProtoCodec.L2_CHANNEL_MASS, ch)

            val bb = ByteBuffer.wrap(l2Body).order(ByteOrder.LITTLE_ENDIAN)
            val totalParts = bb.short.toInt() and 0xFFFF
            val curPart = bb.short.toInt() and 0xFFFF
            assertEquals(chunks.size, totalParts)
            assertEquals(expectedPart++, curPart)

            val frag = ByteArray(bb.remaining())
            bb.get(frag)
            reassembledEnvelope.write(frag)
        }
        assertEquals(chunks.size + 1, expectedPart)

        val envBytes = reassembledEnvelope.toByteArray()
        assertEquals(22 + rpkBytes.size + 4, envBytes.size)
        assertEquals(0, envBytes[0].toInt())
        assertEquals(XiaomiWearProtoCodec.MASS_DATA_TYPE_RPK, envBytes[1].toInt() and 0xFF)
        assertArrayEquals(meta.md5, envBytes.copyOfRange(2, 18))

        val envBuf = ByteBuffer.wrap(envBytes).order(ByteOrder.LITTLE_ENDIAN)
        assertEquals(rpkBytes.size, envBuf.getInt(18))
        val extractedRpk = envBytes.copyOfRange(22, 22 + rpkBytes.size)
        assertArrayEquals(rpkBytes, extractedRpk)

        val expectedCrc = CRC32().apply { update(envBytes, 0, 22 + rpkBytes.size) }.value.toInt()
        val wireCrc = envBuf.getInt(22 + rpkBytes.size)
        assertEquals(expectedCrc, wireCrc)
    }

    @Test
    fun testThirdpartyAppInterconnectEncryptedL2RoundTrip() {
        val sessionKey = ByteArray(16) { (0x33 + it).toByte() }
        val fp = ByteArray(20) { (0x70 + it).toByte() }
        val jsonPayload = """{"type":"QUOTA","ok":1,"devs":3,"st":"idle","sub":0,"g5":92,"gw":84,"c5":100,"cw":95}"""

        val pbBytes = XiaomiWearProtoCodec.buildSendPhoneMessagePacket(
            packageName = "com.kemiholo.companion",
            fingerprint = fp,
            content = jsonPayload.toByteArray(Charsets.UTF_8)
        )
        val encryptedL2 = XiaomiWearProtoCodec.encodeL2Packet(
            channel = XiaomiWearProtoCodec.L2_CHANNEL_PB,
            payload = pbBytes,
            encKey16 = sessionKey
        )
        assertEquals(XiaomiWearProtoCodec.L2_OPCODE_WRITE_ENC, encryptedL2[1].toInt() and 0xFF)

        val (ch, decryptedPb) = XiaomiWearProtoCodec.decodeL2Packet(encryptedL2, sessionKey)
        assertEquals(XiaomiWearProtoCodec.L2_CHANNEL_PB, ch)

        val decoded = XiaomiWearProtoCodec.decodeWearPacket(decryptedPb)
        assertEquals(XiaomiWearProtoCodec.TYPE_THIRDPARTY_APP, decoded.type)
        assertEquals(XiaomiWearProtoCodec.APP_SEND_PHONE_MESSAGE, decoded.id)
        assertEquals("com.kemiholo.companion", decoded.messagePackage)
        assertArrayEquals(fp, decoded.messageFingerprint)
        assertEquals(jsonPayload, String(decoded.messageContent!!, Charsets.UTF_8))
    }

    @Test
    fun testXiaomiCloudRc4EncryptionAndWearableLogZipExtraction() {
        val ssecurity = Base64.getEncoder().encodeToString(ByteArray(16) { (it * 7 + 3).toByte() })
        val fixedNonce = Base64.getEncoder().encodeToString(ByteArray(12) { (it + 9).toByte() })
        val form = XiaomiAuthKeyFetcher.buildXiaomiEncryptedRequestParams(
            ssecurity = ssecurity,
            path = "/app/v1/source/get_source_list",
            method = "POST",
            paramsPlain = mapOf("data" to """{"page_size":50,"status":1}"""),
            nonceOverride = fixedNonce
        )
        assertEquals(fixedNonce, form.formFields["_nonce"])
        assertNotNull(form.formFields["signature"])
        assertNotNull(form.formFields["data"])
        assertNotNull(form.formFields["rc4_hash__"])

        val mockPlainJson = JSONObject()
            .put("code", 0)
            .put(
                "result",
                JSONObject().put(
                    "list",
                    JSONArray()
                        .put(
                            JSONObject()
                                .put("model", "miwear.watch.n66cn")
                                .put("name", "小米手环9")
                                .put(
                                    "detail",
                                    JSONObject()
                                        .put("mac", "11:22:33:44:55:66")
                                        .put("encrypt_key", "11111111222222223333333344444444")
                                )
                        )
                        .put(
                            JSONObject()
                                .put("model", "M2401B1")
                                .put("name", "小米手环9 Pro")
                                .put(
                                    "detail",
                                    JSONObject()
                                        .put("mac", "AA:BB:CC:DD:EE:99")
                                        .put("encrypt_key", "abcdef0123456789abcdef0123456789")
                                        .put("fw_ver", "1.2.133")
                                )
                        )
                )
            )
            .toString()

        val signedNonceBytes = Base64.getDecoder().decode(form.signedNonce)
        val encRespBytes = XiaomiAuthKeyFetcher.Rc4Drop1024(signedNonceBytes)
            .crypt(mockPlainJson.toByteArray(Charsets.UTF_8))
        val wrappedServerResp = "\"" + Base64.getEncoder().encodeToString(encRespBytes) + "\""

        val decryptedText = XiaomiAuthKeyFetcher.decryptXiaomiCloudResponse(form.signedNonce, wrappedServerResp)
        val devices = XiaomiAuthKeyFetcher.parseCloudDeviceListResponse(decryptedText)
        assertEquals(2, devices.size)
        val preferred = XiaomiAuthKeyFetcher.pickPreferredWearable(devices)
        assertTrue(preferred.isBand9Pro)
        assertEquals("AA:BB:CC:DD:EE:99", preferred.mac)
        assertEquals("abcdef0123456789abcdef0123456789", preferred.authKey)

        val zipOut = ByteArrayOutputStream()
        ZipOutputStream(zipOut).use { zos ->
            zos.putNextEntry(ZipEntry("XiaomiFit.device.log"))
            val logContent = """
                2026-12-29 21:00:01 INFO Connected classic SPP target D4:F0:E1:A2:B3:C4
                2026-12-29 21:00:02 INFO Bound device snapshot: {"name":"Xiaomi Smart Band 9 Pro","model":"miwear.watch.n67cn","detail":{"mac":"A2:B3:C4","encrypt_key":"99887766554433221100ffeeddccbbaa","sn":"SN9PRO"}}
            """.trimIndent()
            zos.write(logContent.toByteArray(Charsets.UTF_8))
            zos.closeEntry()
        }
        val fromZip = XiaomiAuthKeyFetcher.extractWearablesFromLogZip(zipOut.toByteArray())
        assertEquals(1, fromZip.size)
        assertEquals("D4:F0:E1:A2:B3:C4", fromZip[0].mac)
        assertEquals("99887766554433221100ffeeddccbbaa", fromZip[0].authKey)
    }

    @Test
    fun testXmsWearableSdkAlignmentWithOfficialAar() {
        val nd = com.xiaomi.xms.wearable.notify.NotificationData("[完成] AGY 任务完成", "[AI196] 测试标题")
        assertEquals("[完成] AGY 任务完成", nd.title)
        assertEquals("[AI196] 测试标题", nd.message)

        val notifyCbMethods = com.xiaomi.xms.wearable.notify.INotifyCallback::class.java.declaredMethods
            .map { it.name }
        assertEquals(listOf("onResult"), notifyCbMethods)

        assertEquals("data_manager", com.xiaomi.xms.wearable.auth.Permission.DEVICE_MANAGER.name)
        assertEquals("notify", com.xiaomi.xms.wearable.auth.Permission.NOTIFY.name)
        assertEquals(1, com.xiaomi.xms.wearable.node.DataSubscribeResult.RESULT_CONNECTION_CONNECTED)
        assertEquals(2, com.xiaomi.xms.wearable.node.DataSubscribeResult.RESULT_CONNECTION_DISCONNECTED)
        assertEquals(0, com.xiaomi.xms.wearable.Status.RESULT_SUCCESS.code)
        assertEquals(-6, com.xiaomi.xms.wearable.Status.RESULT_SIGNATURE_VERIFY_FAILED.code)
        assertEquals(-7, com.xiaomi.xms.wearable.Status.RESULT_PERMISSION_DENIED.code)
        assertEquals(-8, com.xiaomi.xms.wearable.Status.RESULT_APP_NOT_INSTALLED.code)
    }

    private fun locateReleaseFile(fileName: String): File {
        val candidates = listOf(
            File("../../release/$fileName"),
            File("../release/$fileName"),
            File("release/$fileName")
        )
        return candidates.firstOrNull { it.isFile } ?: candidates.first()
    }

    private fun gadgetbridgeReferenceCrc16(payload: ByteArray): Int {
        var crc = 0
        for (b in payload) {
            for (j in 0 until 8) {
                crc = crc shl 1
                if ((((crc shr 16) and 1) xor ((b.toInt() shr j) and 1)) == 1) {
                    crc = crc xor 0x8005
                }
            }
        }
        return Integer.reverse(crc) ushr 16
    }
}
