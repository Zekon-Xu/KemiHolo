package com.kemiholo.companion

import android.app.AlertDialog
import android.app.Dialog
import android.content.ClipData
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.provider.Settings
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.Window
import android.widget.Button
import android.widget.CheckBox
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.FileProvider
import java.io.File
import java.util.concurrent.ExecutorService

/**
 * Full In-App Xiaomi Smart Band 9 Pro Provisioning & 1-Click Direct Bluetooth `.rpk` Installer Sheet
 * (`⌚ 手环一键取 Key · 蓝牙直装与直连网关`).
 */
class BandInstallerDialog(
    private val activity: AppCompatActivity,
    private val bgExecutor: ExecutorService,
    private val gatewayProvider: () -> VelaInterconnectGateway?,
    private val requestBtConnectPermission: (onGranted: () -> Unit) -> Unit,
    private val requestPickLogFile: (onResult: (Uri) -> Unit) -> Unit,
    private val requestPickLogFolder: (onResult: (Uri) -> Unit) -> Unit
) {
    private var activeDialog: Dialog? = null
    private var activeWebLoginDialog: Dialog? = null

    fun dismiss() {
        activeWebLoginDialog?.dismiss()
        activeWebLoginDialog = null
        activeDialog?.dismiss()
        activeDialog = null
    }

    fun show() {
        dismiss()

        val dialog = Dialog(activity)
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE)
        dialog.window?.setBackgroundDrawable(GradientDrawable().apply {
            setColor(Color.parseColor("#F207101F"))
            cornerRadius = dp(20).toFloat()
            setStroke(dp(1), Color.parseColor("#662DD4BF"))
        })

        val scroll = ScrollView(activity)
        val box = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(18), dp(16), dp(18), dp(16))
        }
        scroll.addView(box)

        // Header
        val titleRow = LinearLayout(activity).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        val titleView = TextView(activity).apply {
            text = "⌚ 小米手环 9 Pro 一键取 Key 与蓝牙直装"
            setTextColor(Color.parseColor("#ECFEFF"))
            textSize = 16.5f
            typeface = Typeface.DEFAULT_BOLD
        }
        titleRow.addView(titleView, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        val closeTopBtn = makeBtn("✕", "#1E293B", "#94A3B8").apply {
            setOnClickListener { dialog.dismiss() }
        }
        titleRow.addView(closeTopBtn, LinearLayout.LayoutParams(dp(36), dp(32)))
        box.addView(titleRow)

        val rpkBadgeText = runCatching {
            val bytes = XiaomiBandDirectClient.loadBundledRpkBytes(activity)
            val meta = XiaomiWearProtoCodec.parseRpkPackage(bytes)
            val kb = (bytes.size + 1023) / 1024
            "📦 内置固件：${meta.appName} v${meta.versionName} (${kb} KB · 赛博表盘常亮看板 · 同源 RSA 签名)\n" +
                "✨ 无需电脑、无需 Root、无需 AstroBox，本应用内直接取 Key 并通过蓝牙刷入手环！"
        }.getOrElse {
            "📦 内置固件：KemiHolo-Band9Pro-1.0.0.rpk (同源 RSA 签名)"
        }

        val introBanner = TextView(activity).apply {
            text = rpkBadgeText
            setTextColor(Color.parseColor("#99F6E4"))
            textSize = 12f
            setPadding(dp(10), dp(8), dp(10), dp(8))
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#1814B8A6"))
                cornerRadius = dp(10).toFloat()
                setStroke(dp(1), Color.parseColor("#442DD4BF"))
            }
        }
        box.addView(introBanner, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ).apply { topMargin = dp(8) })

        // Section 1: 3 Ways to Auto-Fetch MAC & AuthKey
        box.addView(makeSectionLabel("第一步：获取手环蓝牙 MAC 与 32 位 AuthKey（三种方式任选）", topMarginDp = 12))

        val macEdit = makeEditText(
            hint = "手环蓝牙 MAC (例如 AA:BB:CC:DD:EE:FF)",
            initial = XiaomiAuthKeyFetcher.loadSavedMac(activity),
            isPassword = false
        )
        val keyEdit = makeEditText(
            hint = "32 位十六进制 AuthKey (支持自动剥离 0x)",
            initial = XiaomiAuthKeyFetcher.loadSavedAuthKey(activity),
            isPassword = true
        )

        val statusBanner = TextView(activity).apply {
            val gateway = gatewayProvider()
            text = gateway?.getStatusText()
                ?: "💡 首次使用推荐点击下方「🔐 登录小米账号一键拉取手环 Key」，登录成功即自动填好 MAC 与 AuthKey。"
            setTextColor(Color.parseColor("#BAE6FD"))
            textSize = 12f
            setPadding(dp(10), dp(8), dp(10), dp(8))
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#1638BDF8"))
                cornerRadius = dp(10).toFloat()
            }
        }

        fun applyDiscoveredWearable(w: XiaomiAuthKeyFetcher.XiaomiCloudWearable, sourceTag: String) {
            if (w.mac.isNotBlank()) macEdit.setText(w.mac)
            if (w.authKey.isNotBlank()) keyEdit.setText(w.authKey)
            XiaomiAuthKeyFetcher.saveCredentials(
                context = activity,
                mac = w.mac,
                authKey = w.authKey,
                bandName = w.name,
                bandModel = w.model
            )
            val modelSuffix = if (w.model.isNotBlank()) " [${w.model}]" else ""
            statusBanner.setTextColor(Color.parseColor("#86EFAC"))
            statusBanner.text = "✅ 已从${sourceTag}填入「${w.name}$modelSuffix」\n" +
                "MAC: ${w.mac} · AuthKey: ${w.authKey.take(6)}…${w.authKey.takeLast(4)} (已加密保存)"
        }

        fun presentWearableSelectionOrApply(
            list: List<XiaomiAuthKeyFetcher.XiaomiCloudWearable>,
            preferred: XiaomiAuthKeyFetcher.XiaomiCloudWearable,
            sourceTag: String
        ) {
            if (list.size <= 1) {
                applyDiscoveredWearable(preferred, sourceTag)
                return
            }
            val labels = list.map { item ->
                val star = if (item.isBand9Pro) "★ " else ""
                val mdl = if (item.model.isNotBlank()) " (${item.model})" else ""
                "$star${item.name}$mdl\nMAC: ${item.mac} · Key: ${item.authKey.take(8)}…"
            }.toTypedArray()

            AlertDialog.Builder(activity)
                .setTitle("选择要绑定的小米穿戴设备")
                .setItems(labels) { _, which ->
                    applyDiscoveredWearable(list[which], sourceTag)
                }
                .setNegativeButton("默认选首项 (${preferred.name})") { _, _ ->
                    applyDiscoveredWearable(preferred, sourceTag)
                }
                .show()
        }

        // Way A: Xiaomi Official Account WebView Login -> Cloud Key Auto-Fetch
        val cloudLoginBtn = makeBtn("🔐 方式A：登录小米账号一键拉取手环 Key（官方网页直连推荐）", "#0284C7", "#F8FAFC").apply {
            setOnClickListener {
                val knownMacs = XiaomiAuthKeyFetcher.scanBondedWearables(activity).map { it.mac }.toSet()
                activeWebLoginDialog?.dismiss()
                activeWebLoginDialog = XiaomiAuthKeyFetcher.showXiaomiCloudLoginWebViewDialog(
                    activity = activity,
                    knownBondedMacs = knownMacs,
                    onSuccess = { allDevices, preferred ->
                        presentWearableSelectionOrApply(allDevices, preferred, "小米穿戴云端")
                    },
                    onError = { errMsg ->
                        statusBanner.setTextColor(Color.parseColor("#FCA5A5"))
                        statusBanner.text = "⚠️ 云端获取提示：$errMsg"
                    }
                )
            }
        }
        box.addView(cloudLoginBtn, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            dp(43)
        ).apply { topMargin = dp(4) })

        // Way B + Way C Action Row
        val wayRow = LinearLayout(activity).apply {
            orientation = LinearLayout.HORIZONTAL
        }

        val scanBtBtn = makeBtn("📡 扫描已配对蓝牙", "#1E293B", "#7DD3FC").apply {
            setOnClickListener {
                requestBtConnectPermission {
                    val bonded = XiaomiAuthKeyFetcher.scanBondedWearables(activity)
                    if (bonded.isEmpty()) {
                        Toast.makeText(activity, "系统已配对蓝牙列表中未发现穿戴设备，请先在系统蓝牙或运动健康配对手环", Toast.LENGTH_LONG).show()
                        return@requestBtConnectPermission
                    }
                    if (bonded.size == 1 && bonded[0].isBand9Pro) {
                        macEdit.setText(bonded[0].mac)
                        XiaomiAuthKeyFetcher.saveCredentials(activity, bonded[0].mac, null, bonded[0].name)
                        statusBanner.setTextColor(Color.parseColor("#7DD3FC"))
                        statusBanner.text = "📡 已自动填入已配对手环：${bonded[0].name} (${bonded[0].mac})"
                        return@requestBtConnectPermission
                    }
                    val items = bonded.map { b ->
                        val tag = if (b.isBand9Pro) "★ 推荐 · " else if (b.isXiaomiWearable) "⌚ " else "🔹 "
                        "$tag${b.name} (${b.mac})"
                    }.toTypedArray()
                    AlertDialog.Builder(activity)
                        .setTitle("选择已配对的蓝牙手环")
                        .setItems(items) { _, idx ->
                            val chosen = bonded[idx]
                            macEdit.setText(chosen.mac)
                            XiaomiAuthKeyFetcher.saveCredentials(activity, chosen.mac, null, chosen.name)
                            statusBanner.setTextColor(Color.parseColor("#7DD3FC"))
                            statusBanner.text = "📡 已选中蓝牙设备：${chosen.name} (${chosen.mac})"
                        }
                        .show()
                }
            }
        }

        val readLogBtn = makeBtn("📂 读取运动健康日志", "#1E293B", "#A7F3D0").apply {
            setOnClickListener {
                val options = arrayOf(
                    "📄 选择导出的运动健康日志 (.zip / XiaomiFit.device.log)",
                    "📁 扫描 Download/wearablelog 日志目录 (SAF 授权)"
                )
                AlertDialog.Builder(activity)
                    .setTitle("从本地小米运动健康日志提取 AuthKey")
                    .setItems(options) { _, which ->
                        val knownMacs = XiaomiAuthKeyFetcher.scanBondedWearables(activity).map { it.mac }.toSet()
                        if (which == 0) {
                            requestPickLogFile { uri ->
                                statusBanner.text = "⏳ 正在解析本地穿戴日志提取 MAC 与 AuthKey…"
                                bgExecutor.execute {
                                    runCatching {
                                        XiaomiAuthKeyFetcher.readWearableLogFromDocumentUri(activity, uri, knownMacs)
                                    }.onSuccess { found ->
                                        activity.runOnUiThread {
                                            if (found.isEmpty()) {
                                                statusBanner.setTextColor(Color.parseColor("#FDE047"))
                                                statusBanner.text = "⚠️ 该日志中未检索到 encrypt_key / auth_key（请先在小米运动健康「我的 -> 问题反馈」导出穿戴日志）"
                                            } else {
                                                presentWearableSelectionOrApply(
                                                    found,
                                                    XiaomiAuthKeyFetcher.pickPreferredWearable(found),
                                                    "本地运动健康日志"
                                                )
                                            }
                                        }
                                    }.onFailure { err ->
                                        activity.runOnUiThread {
                                            statusBanner.setTextColor(Color.parseColor("#FCA5A5"))
                                            statusBanner.text = "⚠️ 读取日志失败：${err.message}"
                                        }
                                    }
                                }
                            }
                        } else {
                            requestPickLogFolder { treeUri ->
                                XiaomiAuthKeyFetcher.saveLogTreeUri(activity, treeUri)
                                statusBanner.text = "⏳ 正在扫描 wearablelog 目录最新日志归档…"
                                bgExecutor.execute {
                                    runCatching {
                                        XiaomiAuthKeyFetcher.readLatestWearableLogFromTreeUri(activity, treeUri, knownMacs)
                                    }.onSuccess { found ->
                                        activity.runOnUiThread {
                                            if (found.isEmpty()) {
                                                statusBanner.setTextColor(Color.parseColor("#FDE047"))
                                                statusBanner.text = "⚠️ 所选目录中未找到包含手环密钥的 log.zip"
                                            } else {
                                                presentWearableSelectionOrApply(
                                                    found,
                                                    XiaomiAuthKeyFetcher.pickPreferredWearable(found),
                                                    "wearablelog 日志目录"
                                                )
                                            }
                                        }
                                    }.onFailure { err ->
                                        activity.runOnUiThread {
                                            statusBanner.setTextColor(Color.parseColor("#FCA5A5"))
                                            statusBanner.text = "⚠️ 扫描目录失败：${err.message}"
                                        }
                                    }
                                }
                            }
                        }
                    }
                    .show()
            }
        }

        val pasteKeyBtn = makeBtn("📋 粘贴 Key", "#1E293B", "#FDE047").apply {
            setOnClickListener {
                val ext = XiaomiAuthKeyFetcher.extractClipboardCredentials(activity)
                if (ext.authKey == null && ext.mac == null) {
                    Toast.makeText(activity, "剪贴板中未检测到 32 位十六进制 AuthKey 或 MAC 地址", Toast.LENGTH_SHORT).show()
                    return@setOnClickListener
                }
                ext.mac?.let { macEdit.setText(it) }
                ext.authKey?.let { keyEdit.setText(it) }
                XiaomiAuthKeyFetcher.saveCredentials(activity, ext.mac, ext.authKey)
                statusBanner.setTextColor(Color.parseColor("#86EFAC"))
                statusBanner.text = "📋 已从剪贴板智能提取并加密保存" +
                    (if (ext.authKey != null) " AuthKey (${ext.authKey.take(6)}…)" else "") +
                    (if (ext.mac != null) " · MAC (${ext.mac})" else "")
            }
        }

        wayRow.addView(scanBtBtn, LinearLayout.LayoutParams(0, dp(38), 1.05f))
        wayRow.addView(readLogBtn, LinearLayout.LayoutParams(0, dp(38), 1.15f).apply { marginStart = dp(6) })
        wayRow.addView(pasteKeyBtn, LinearLayout.LayoutParams(0, dp(38), 0.8f).apply { marginStart = dp(6) })
        box.addView(wayRow, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ).apply { topMargin = dp(6) })

        // MAC & AuthKey Input Fields
        box.addView(makeSectionLabel("手环蓝牙 MAC 地址", topMarginDp = 10))
        box.addView(macEdit)

        box.addView(makeSectionLabel("32 位十六进制 AuthKey (AES-GCM 硬件密钥库加密存储)", topMarginDp = 8))
        val keyRow = LinearLayout(activity).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        keyRow.addView(keyEdit, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        val eyeBtn = makeBtn("👁️", "#1E293B", "#E2E8F0").apply {
            setOnClickListener {
                val hidden = (keyEdit.inputType and InputType.TYPE_TEXT_VARIATION_PASSWORD) != 0
                keyEdit.inputType = if (hidden) {
                    InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD
                } else {
                    InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
                }
                keyEdit.setSelection(keyEdit.text.length)
            }
        }
        keyRow.addView(eyeBtn, LinearLayout.LayoutParams(dp(46), dp(42)).apply { marginStart = dp(6) })
        box.addView(keyRow)

        val keepDirectCheck = CheckBox(activity).apply {
            text = "🔗 刷入后保持蓝牙 Protobuf 直连网关（免小米运动健康 / 免 AstroBox 直接双向通信）"
            setTextColor(Color.parseColor("#CBD5E1"))
            textSize = 12f
            isChecked = XiaomiAuthKeyFetcher.isDirectInterconnectEnabled(activity) ||
                gatewayProvider()?.StatusHasXms()?.not() == true
            setOnCheckedChangeListener { _, checked ->
                XiaomiAuthKeyFetcher.setDirectInterconnectEnabled(activity, checked)
            }
        }
        box.addView(keepDirectCheck, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ).apply { topMargin = dp(8) })

        // Section 2: Progress Bar, Conflict Helper & 1-Click Direct Push-Install
        box.addView(statusBanner, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ).apply { topMargin = dp(8) })

        val progressBar = ProgressBar(activity, null, android.R.attr.progressBarStyleHorizontal).apply {
            max = 100
            progress = 0
            visibility = View.GONE
        }
        box.addView(progressBar, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            dp(10)
        ).apply { topMargin = dp(6) })

        // Inline Mi Fitness single-link contention helper card (shown automatically when needed)
        val conflictBox = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            visibility = View.GONE
            setPadding(dp(10), dp(8), dp(10), dp(8))
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#24F59E0B"))
                cornerRadius = dp(10).toFloat()
                setStroke(dp(1), Color.parseColor("#88F59E0B"))
            }
        }
        val conflictTip = TextView(activity).apply {
            text = "💡 单路蓝牙冲突解决指引：小米手环同一时刻仅允许一个宿主占用 RFCOMM 刷机通道。\n" +
                "• 方法1（最快）：点击下方按钮打开「小米运动健康」应用详情 -> 点一次「强行停止/结束运行」，返回本窗口点一键刷入（仅需 3 秒），刷完重新打开小米运动健康即可！\n" +
                "• 方法2：在手环屏幕进入「设置 -> 系统操作 -> 连接新手机」释放旧连接后再点刷入。"
            setTextColor(Color.parseColor("#FDE68A"))
            textSize = 11.5f
        }
        conflictBox.addView(conflictTip)
        val openMiFitnessInfoBtn = makeBtn("⚙️ 打开「小米运动健康」应用设置（临时暂停 3 秒刷机）", "#78350F", "#FEF3C7").apply {
            setOnClickListener { openMiFitnessAppSettings() }
        }
        conflictBox.addView(openMiFitnessInfoBtn, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            dp(36)
        ).apply { topMargin = dp(6) })
        box.addView(conflictBox, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ).apply { topMargin = dp(6) })

        val flashBtn = makeBtn("🚀 第二步：一键蓝牙直装 KemiHolo 到手环 (54KB · 约3秒)", "#0D9488", "#F8FAFC")
        flashBtn.typeface = Typeface.DEFAULT_BOLD
        flashBtn.textSize = 13.5f
        flashBtn.setOnClickListener {
            val rawMac = macEdit.text.toString().trim()
            val rawKey = keyEdit.text.toString().trim()
            val normMac = XiaomiWearProtoCodec.normalizeBluetoothMac(rawMac)
            val normKey = XiaomiWearProtoCodec.normalizeAuthKeyHex(rawKey)

            if (normMac == null) {
                statusBanner.setTextColor(Color.parseColor("#FCA5A5"))
                statusBanner.text = "⚠️ 请先填写有效的手环蓝牙 MAC（可点上方「登录小米账号」或「扫描已配对蓝牙」自动填入）"
                return@setOnClickListener
            }
            if (normKey == null) {
                statusBanner.setTextColor(Color.parseColor("#FCA5A5"))
                statusBanner.text = "⚠️ 请先填写 32 位十六进制 AuthKey（可点上方「登录小米账号」或「读取日志/粘贴」自动获取）"
                return@setOnClickListener
            }

            XiaomiAuthKeyFetcher.saveCredentials(activity, normMac, normKey)
            val keepAlive = keepDirectCheck.isChecked
            XiaomiAuthKeyFetcher.setDirectInterconnectEnabled(activity, keepAlive)

            requestBtConnectPermission {
                val gateway = gatewayProvider()
                val client = gateway?.directClient ?: XiaomiBandDirectClient(activity.applicationContext)

                flashBtn.isEnabled = false
                conflictBox.visibility = View.GONE
                progressBar.visibility = View.VISIBLE
                progressBar.progress = 4
                statusBanner.setTextColor(Color.parseColor("#7DD3FC"))
                statusBanner.text = "⏳ 1/3 正在建立手环蓝牙连接 ($normMac)…"

                bgExecutor.execute {
                    try {
                        client.pushInstallRpkBlocking(
                            macAddress = normMac,
                            authKeyHex = normKey,
                            keepInterconnectAlive = keepAlive
                        ) { upd ->
                            activity.runOnUiThread {
                                progressBar.progress = upd.percent
                                statusBanner.setTextColor(
                                    if (upd.stepIndex == 4) Color.parseColor("#86EFAC")
                                    else Color.parseColor("#7DD3FC")
                                )
                                statusBanner.text = "${upd.title}\n${upd.detail}"
                                if (upd.conflictWithMiFitness) {
                                    conflictBox.visibility = View.VISIBLE
                                }
                            }
                        }
                        activity.runOnUiThread {
                            flashBtn.isEnabled = true
                            Toast.makeText(
                                activity,
                                "✅ KemiHolo 腕上中枢已成功刷入手环并自动启动！",
                                Toast.LENGTH_LONG
                            ).show()
                        }
                    } catch (err: Throwable) {
                        activity.runOnUiThread {
                            flashBtn.isEnabled = true
                            statusBanner.setTextColor(Color.parseColor("#FCA5A5"))
                            statusBanner.text = "❌ 刷入未完成：${err.message ?: err.javaClass.simpleName}"
                            if (err !is SecurityException) {
                                conflictBox.visibility = View.VISIBLE
                            }
                        }
                    }
                }
            }
        }
        box.addView(flashBtn, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            dp(46)
        ).apply { topMargin = dp(10) })

        // Section 3: Direct Protobuf Link Toggle & Export Bundled .rpk Safety Net
        val utilRow = LinearLayout(activity).apply {
            orientation = LinearLayout.HORIZONTAL
        }

        val directToggleBtn = makeBtn(
            if (gatewayProvider()?.directClient?.isAuthenticatedReady == true) "🔌 释放直连通道"
            else "⚡ 单独启动直连互联",
            "#1E293B",
            "#38BDF8"
        )
        directToggleBtn.setOnClickListener {
            val gw = gatewayProvider() ?: return@setOnClickListener
            if (gw.directClient.isAuthenticatedReady) {
                XiaomiAuthKeyFetcher.setDirectInterconnectEnabled(activity, false)
                keepDirectCheck.isChecked = false
                gw.directClient.disconnect("user_released_link")
                directToggleBtn.text = "⚡ 单独启动直连互联"
                statusBanner.setTextColor(Color.parseColor("#FDE047"))
                statusBanner.text = "🔌 已释放蓝牙直连通道（现在可由小米运动健康接管后台连接）"
            } else {
                val normMac = XiaomiWearProtoCodec.normalizeBluetoothMac(macEdit.text.toString())
                val normKey = XiaomiWearProtoCodec.normalizeAuthKeyHex(keyEdit.text.toString())
                if (normMac == null || normKey == null) {
                    Toast.makeText(activity, "请先填好 MAC 与 32 位 AuthKey", Toast.LENGTH_SHORT).show()
                    return@setOnClickListener
                }
                XiaomiAuthKeyFetcher.saveCredentials(activity, normMac, normKey)
                XiaomiAuthKeyFetcher.setDirectInterconnectEnabled(activity, true)
                keepDirectCheck.isChecked = true
                requestBtConnectPermission {
                    statusBanner.setTextColor(Color.parseColor("#7DD3FC"))
                    statusBanner.text = "⏳ 正在与手环建立蓝牙 Protobuf 直连网关…"
                    gw.directClient.connectDirectInterconnectAsync(normMac, normKey) { errMsg ->
                        activity.runOnUiThread {
                            statusBanner.setTextColor(Color.parseColor("#FCA5A5"))
                            statusBanner.text = "⚠️ 直连握手失败：$errMsg"
                            conflictBox.visibility = View.VISIBLE
                        }
                    }
                    directToggleBtn.postDelayed({
                        if (gw.directClient.isAuthenticatedReady) {
                            directToggleBtn.text = "🔌 释放直连通道"
                            statusBanner.setTextColor(Color.parseColor("#86EFAC"))
                            statusBanner.text = gw.getStatusText()
                        }
                    }, 2500L)
                }
            }
        }

        val exportRpkBtn = makeBtn("📤 导出内置 .rpk / 其他工具打开", "#1E293B", "#CBD5E1").apply {
            setOnClickListener { exportOrOpenBundledRpk() }
        }

        utilRow.addView(directToggleBtn, LinearLayout.LayoutParams(0, dp(40), 0.95f))
        utilRow.addView(exportRpkBtn, LinearLayout.LayoutParams(0, dp(40), 1.15f).apply { marginStart = dp(8) })
        box.addView(utilRow, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ).apply { topMargin = dp(8) })

        dialog.setContentView(scroll)
        val dm = activity.resources.displayMetrics
        dialog.window?.setLayout(
            (dm.widthPixels * 0.94f).toInt().coerceAtMost(dp(520)),
            ViewGroup.LayoutParams.WRAP_CONTENT
        )
        activeDialog = dialog
        dialog.show()
    }

    private fun VelaInterconnectGateway.StatusHasXms(): Boolean {
        return getStatusText().contains("小米运动健康")
    }

    private fun openMiFitnessAppSettings() {
        val candidates = listOf("com.mi.health", "com.xiaomi.wearable")
        for (pkg in candidates) {
            val info = runCatching { activity.packageManager.getPackageInfo(pkg, 0) }.getOrNull()
            if (info != null) {
                val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                    data = Uri.parse("package:$pkg")
                }
                runCatching {
                    activity.startActivity(intent)
                    return
                }
            }
        }
        runCatching {
            activity.startActivity(Intent(Settings.ACTION_BLUETOOTH_SETTINGS))
        }
    }

    private fun exportOrOpenBundledRpk() {
        try {
            val rpkBytes = XiaomiBandDirectClient.loadBundledRpkBytes(activity)
            val exportDir = File(activity.cacheDir, "wear_exports").apply { mkdirs() }
            val outFile = File(exportDir, "KemiHolo-Band9Pro-1.0.0.rpk")
            outFile.writeBytes(rpkBytes)

            val uri = FileProvider.getUriForFile(
                activity,
                "${activity.packageName}.fileprovider",
                outFile
            )

            val actions = arrayOf(
                "📲 用外部穿戴安装器直接打开 (ACTION_VIEW)",
                "📤 分享 / 另存到手机下载目录 (ACTION_SEND)"
            )
            AlertDialog.Builder(activity)
                .setTitle("导出内置 KemiHolo-Band9Pro-1.0.0.rpk")
                .setItems(actions) { _, which ->
                    if (which == 0) {
                        val viewIntent = Intent(Intent.ACTION_VIEW).apply {
                            setDataAndType(uri, "application/octet-stream")
                            clipData = ClipData.newRawUri(outFile.name, uri)
                            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                        }
                        runCatching {
                            activity.startActivity(Intent.createChooser(viewIntent, "打开 KemiHolo-Band9Pro-1.0.0.rpk"))
                        }.onFailure {
                            Toast.makeText(activity, "未找到关联打开应用，请使用分享/另存为", Toast.LENGTH_SHORT).show()
                        }
                    } else {
                        val sendIntent = Intent(Intent.ACTION_SEND).apply {
                            type = "application/octet-stream"
                            putExtra(Intent.EXTRA_STREAM, uri)
                            clipData = ClipData.newRawUri(outFile.name, uri)
                            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                        }
                        activity.startActivity(Intent.createChooser(sendIntent, "导出 KemiHolo-Band9Pro-1.0.0.rpk"))
                    }
                }
                .show()
        } catch (err: Throwable) {
            Toast.makeText(activity, "导出 RPK 失败: ${err.message}", Toast.LENGTH_LONG).show()
        }
    }

    private fun makeSectionLabel(textStr: String, topMarginDp: Int): TextView =
        TextView(activity).apply {
            text = textStr
            setTextColor(Color.parseColor("#E2E8F0"))
            textSize = 12f
            typeface = Typeface.DEFAULT_BOLD
            setPadding(0, dp(topMarginDp), 0, dp(4))
        }

    private fun makeEditText(hint: String, initial: String, isPassword: Boolean): EditText =
        EditText(activity).apply {
            setHint(hint)
            setHintTextColor(Color.parseColor("#64748B"))
            setText(initial)
            setTextColor(Color.parseColor("#F8FAFC"))
            textSize = 13f
            setSingleLine(true)
            inputType = if (isPassword) {
                InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
            } else {
                InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
            }
            setPadding(dp(11), dp(9), dp(11), dp(9))
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#0F172A"))
                cornerRadius = dp(10).toFloat()
                setStroke(dp(1), Color.parseColor("#334155"))
            }
        }

    private fun makeBtn(label: String, bgHex: String, fgHex: String): Button =
        Button(activity).apply {
            text = label
            isAllCaps = false
            textSize = 12f
            setTextColor(Color.parseColor(fgHex))
            setPadding(dp(8), 0, dp(8), 0)
            background = GradientDrawable().apply {
                setColor(Color.parseColor(bgHex))
                cornerRadius = dp(10).toFloat()
                setStroke(dp(1), Color.parseColor("#4438BDF8"))
            }
        }

    private fun dp(v: Int): Int = (v * activity.resources.displayMetrics.density).toInt()
}
