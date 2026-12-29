package com.kemiholo.companion

import android.app.AlertDialog
import android.app.Dialog
import android.content.ClipData
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Handler
import android.os.Looper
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
 * Full In-App Xiaomi Smart Band 9 Pro / Smartwatch Provisioning, Dual-RPK Selector,
 * 1-Click Bluetooth `.rpk` OTA Installer & 《小米运动健康》 Coexistence Manager.
 */
class BandInstallerDialog(
    private val activity: AppCompatActivity,
    private val bgExecutor: ExecutorService,
    private val gatewayProvider: () -> VelaInterconnectGateway?,
    private val requestBtConnectPermission: (onGranted: () -> Unit) -> Unit,
    private val requestPickLogFile: (onResult: (Uri) -> Unit) -> Unit,
    private val requestPickLogFolder: (onResult: (Uri) -> Unit) -> Unit
) {
    private data class BundledRpkOption(
        val editionId: String,
        val titleLabel: String,
        val assetPath: String,
        val exportFileName: String,
        val subtitle: String
    )

    private val rpkOptions = listOf(
        BundledRpkOption(
            editionId = XiaomiAuthKeyFetcher.RPK_EDITION_BAND_LITE,
            titleLabel = "手环极简额度版 (Band 9 Pro 推荐)",
            assetPath = XiaomiBandDirectClient.BUNDLED_RPK_ASSET_PATH,
            exportFileName = "KemiHolo-Band9Pro-1.0.0.rpk",
            subtitle = "单页一屏完整呈现 · 醒目会话运行状态 + Gemini/Claude 5h与周额度 · 纯净长续航无语音 · 零豆腐块乱码"
        ),
        BundledRpkOption(
            editionId = XiaomiAuthKeyFetcher.RPK_EDITION_WATCH_FULL,
            titleLabel = "智能手表完全体版 (未来换表可用)",
            assetPath = XiaomiBandDirectClient.BUNDLED_WATCH_FULL_RPK_ASSET_PATH,
            exportFileName = "KemiHolo-Watch-Full-1.0.0.rpk",
            subtitle = "完整五页腕上控制台 · 多设备会话列表/对话预览/快捷开单 · 已全量净除特殊符号无乱码"
        )
    )

    private var activeDialog: Dialog? = null
    private var activeWebLoginDialog: Dialog? = null
    private val uiHandler = Handler(Looper.getMainLooper())
    private var diagTicker: Runnable? = null

    fun dismiss() {
        diagTicker?.let { uiHandler.removeCallbacks(it) }
        diagTicker = null
        activeWebLoginDialog?.dismiss()
        activeWebLoginDialog = null
        activeDialog?.dismiss()
        activeDialog = null
    }

    fun show() {
        dismiss()

        var selectedOption = rpkOptions.firstOrNull {
            it.editionId == XiaomiAuthKeyFetcher.loadSelectedRpkEdition(activity)
        } ?: rpkOptions[0]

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
            text = "⌚ 小米手环 9 Pro 蓝牙直装与运动健康共存"
            setTextColor(Color.parseColor("#ECFEFF"))
            textSize = 16f
            typeface = Typeface.DEFAULT_BOLD
        }
        titleRow.addView(titleView, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        val closeTopBtn = makeBtn("✕", "#1E293B", "#94A3B8").apply {
            setOnClickListener { dialog.dismiss() }
        }
        titleRow.addView(closeTopBtn, LinearLayout.LayoutParams(dp(36), dp(32)))
        box.addView(titleRow)

        // Prominent Mi Fitness Coexistence Assurance Banner
        val coexistBanner = TextView(activity).apply {
            text = "💚 《小米运动健康》绝对无需卸载！仅刷包这几秒临时借用蓝牙，刷完后请打开《小米运动健康》保持正常连接，日常同步完全走《小米运动健康》官方共存通道。"
            setTextColor(Color.parseColor("#A7F3D0"))
            textSize = 12f
            typeface = Typeface.DEFAULT_BOLD
            setPadding(dp(10), dp(8), dp(10), dp(8))
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#1F10B981"))
                cornerRadius = dp(10).toFloat()
                setStroke(dp(1), Color.parseColor("#6634D399"))
            }
        }
        box.addView(coexistBanner, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ).apply { topMargin = dp(8) })

        // Firmware Edition Selector (Band 9 Pro Lite [Default] vs Smartwatch Full)
        box.addView(makeSectionLabel("选择要刷入或导出的穿戴固件版本", topMarginDp = 10))

        val editionBtnRow = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
        }
        val liteEditionBtn = makeBtn("", "#0F2942", "#7DD3FC")
        val fullEditionBtn = makeBtn("", "#111827", "#94A3B8")
        val introBanner = TextView(activity).apply {
            setTextColor(Color.parseColor("#99F6E4"))
            textSize = 11.5f
            setPadding(dp(10), dp(8), dp(10), dp(8))
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#1814B8A6"))
                cornerRadius = dp(10).toFloat()
                setStroke(dp(1), Color.parseColor("#442DD4BF"))
            }
        }
        val flashBtn = makeBtn("", "#0D9488", "#F8FAFC").apply {
            typeface = Typeface.DEFAULT_BOLD
            textSize = 13.5f
        }

        fun refreshSelectedEditionUi() {
            val isLite = selectedOption.editionId == XiaomiAuthKeyFetcher.RPK_EDITION_BAND_LITE
            styleSelectableBtn(
                btn = liteEditionBtn,
                selected = isLite,
                label = (if (isLite) "● " else "○ ") + rpkOptions[0].titleLabel,
                activeBg = "#0C3554",
                activeBorder = "#38BDF8",
                activeFg = "#E0F2FE"
            )
            styleSelectableBtn(
                btn = fullEditionBtn,
                selected = !isLite,
                label = (if (!isLite) "● " else "○ ") + rpkOptions[1].titleLabel,
                activeBg = "#27154A",
                activeBorder = "#A855F7",
                activeFg = "#F3E8FF"
            )

            val kbAndMeta = runCatching {
                val bytes = XiaomiBandDirectClient.loadBundledRpkBytes(activity, selectedOption.assetPath)
                val meta = XiaomiWearProtoCodec.parseRpkPackage(bytes)
                val kb = (bytes.size + 1023) / 1024
                Triple(kb, meta.appName, meta.versionName)
            }.getOrElse {
                Triple(if (isLite) 18 else 57, "KemiHolo", "1.0.0")
            }
            val (kb, appName, verName) = kbAndMeta
            introBanner.text = "📦 当前已选：$appName v$verName (${kb} KB · ${selectedOption.exportFileName})\n" +
                "✨ ${selectedOption.subtitle}"
            flashBtn.text = "🚀 第二步：一键蓝牙直装「$appName」(${kb}KB · 约2秒)"
        }

        liteEditionBtn.setOnClickListener {
            selectedOption = rpkOptions[0]
            XiaomiAuthKeyFetcher.saveSelectedRpkEdition(activity, selectedOption.editionId)
            refreshSelectedEditionUi()
        }
        fullEditionBtn.setOnClickListener {
            selectedOption = rpkOptions[1]
            XiaomiAuthKeyFetcher.saveSelectedRpkEdition(activity, selectedOption.editionId)
            refreshSelectedEditionUi()
        }

        editionBtnRow.addView(liteEditionBtn, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            dp(38)
        ))
        editionBtnRow.addView(fullEditionBtn, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            dp(38)
        ).apply { topMargin = dp(5) })
        box.addView(editionBtnRow)

        box.addView(introBanner, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ).apply { topMargin = dp(7) })

        refreshSelectedEditionUi()

        // Live Coexistence Connection Status + 1-Tap Mi Fitness Actions
        val statusBanner = TextView(activity).apply {
            val gateway = gatewayProvider()
            text = gateway?.getStatusText()
                ?: "💡 首次刷包请先用下方任一方式填入 MAC 与 AuthKey；日常通信由《小米运动健康》自动共存转发。"
            setTextColor(Color.parseColor("#BAE6FD"))
            textSize = 12f
            setPadding(dp(10), dp(8), dp(10), dp(8))
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#1638BDF8"))
                cornerRadius = dp(10).toFloat()
            }
        }

        // Section 1: 3 Ways to Auto-Fetch MAC & AuthKey
        box.addView(makeSectionLabel("第一步：获取手环蓝牙 MAC 与 32 位 AuthKey（三种方式任选，仅刷包时使用）", topMarginDp = 12))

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
                "MAC: ${w.mac} · AuthKey: ${w.authKey.take(6)}…${w.authKey.takeLast(4)} (已硬件加密保存)"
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
            dp(42)
        ).apply { topMargin = dp(4) })

        val wayRow = LinearLayout(activity).apply {
            orientation = LinearLayout.HORIZONTAL
        }

        val scanBtBtn = makeBtn("📡 扫描已配对蓝牙", "#1E293B", "#7DD3FC").apply {
            setOnClickListener {
                requestBtConnectPermission {
                    val bonded = XiaomiAuthKeyFetcher.scanBondedWearables(activity)
                    if (bonded.isEmpty()) {
                        Toast.makeText(activity, "已配对蓝牙列表中未发现手环，请先在《小米运动健康》配对手环", Toast.LENGTH_LONG).show()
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

        box.addView(makeSectionLabel("手环蓝牙 MAC 地址", topMarginDp = 9))
        box.addView(macEdit)

        box.addView(makeSectionLabel("32 位十六进制 AuthKey (AES-GCM 硬件密钥库加密存储)", topMarginDp = 7))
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

        // Strictly FALSE by default so Xiaomi Mi Fitness coexistence is NEVER hijacked!
        val keepDirectCheck = CheckBox(activity).apply {
            text = "🔧 仅无运动健康调试用：刷完不释放蓝牙（日常请勿勾选，留空即可交还《小米运动健康》完美共存）"
            setTextColor(Color.parseColor("#94A3B8"))
            textSize = 11.5f
            isChecked = XiaomiAuthKeyFetcher.isDirectInterconnectEnabled(activity)
            setOnCheckedChangeListener { _, checked ->
                XiaomiAuthKeyFetcher.setDirectInterconnectEnabled(activity, checked)
            }
        }
        box.addView(keepDirectCheck, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ).apply { topMargin = dp(6) })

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

        // Post-Install 1-Tap Recovery Card (Revealed & highlighted after 100% OTA install!)
        val postInstallBox = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            visibility = View.GONE
            setPadding(dp(10), dp(9), dp(10), dp(9))
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#2410B981"))
                cornerRadius = dp(10).toFloat()
                setStroke(dp(1), Color.parseColor("#8834D399"))
            }
        }
        val postInstallTip = TextView(activity).apply {
            text = "🎉 固件已刷入并自动释放临时刷机蓝牙！\n现在请点下方按钮打开《小米运动健康》恢复手环日常连接，随后点「授权并重连」即可双向同步："
            setTextColor(Color.parseColor("#D1FAE5"))
            textSize = 11.5f
        }
        postInstallBox.addView(postInstallTip)
        val openMiFitnessAfterFlashBtn = makeBtn("🏃 打开小米运动健康恢复连接", "#059669", "#FFFFFF").apply {
            typeface = Typeface.DEFAULT_BOLD
            setOnClickListener { launchMiFitnessApp() }
        }
        postInstallBox.addView(openMiFitnessAfterFlashBtn, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            dp(40)
        ).apply { topMargin = dp(6) })
        val postInstallWakeTestBtn = makeBtn("📡 恢复连接后：点此一键唤醒手环应用并测试同步", "#0284C7", "#FFFFFF").apply {
            typeface = Typeface.DEFAULT_BOLD
            setOnClickListener {
                val gw = gatewayProvider()
                if (gw == null) {
                    Toast.makeText(activity, "伴侣服务正在启动，请稍候", Toast.LENGTH_SHORT).show()
                    return@setOnClickListener
                }
                keepDirectCheck.isChecked = false
                isEnabled = false
                statusBanner.setTextColor(Color.parseColor("#7DD3FC"))
                statusBanner.text = "⏳ 正在通过《小米运动健康》唤醒手环 KemiHolo 并推送实时额度…"
                gw.testSyncAndLaunchWearApp { ok, msg ->
                    isEnabled = true
                    statusBanner.setTextColor(
                        if (ok) Color.parseColor("#86EFAC") else Color.parseColor("#FDE68A")
                    )
                    statusBanner.text = msg
                }
            }
        }
        postInstallBox.addView(postInstallWakeTestBtn, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            dp(40)
        ).apply { topMargin = dp(6) })
        box.addView(postInstallBox, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ).apply { topMargin = dp(6) })

        // Inline Temporary Flash Contention Helper Card (only during the 2-3s OTA flash if Mi Fitness holds RFCOMM)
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
            text = "💡 临时刷包借用蓝牙提示（《小米运动健康》无需卸载！）：\n" +
                "刷包这 2~3 秒需要临时借用手环 RFCOMM 通道。请点下方按钮进入《小米运动健康》应用详情 -> 点一次「强行停止/结束运行」，返回本窗口点一键直装；刷到 100% 后会自动归还蓝牙，再点「打开小米运动健康恢复连接」即可永久共存！"
            setTextColor(Color.parseColor("#FDE68A"))
            textSize = 11.5f
        }
        conflictBox.addView(conflictTip)
        val openMiFitnessInfoBtn = makeBtn("⚙️ 打开《小米运动健康》应用详情（临时暂停 3 秒刷包）", "#78350F", "#FEF3C7").apply {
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
            val chosenOption = selectedOption

            requestBtConnectPermission {
                val gateway = gatewayProvider()
                val client = gateway?.directClient ?: XiaomiBandDirectClient(activity.applicationContext)

                flashBtn.isEnabled = false
                conflictBox.visibility = View.GONE
                postInstallBox.visibility = View.GONE
                progressBar.visibility = View.VISIBLE
                progressBar.progress = 4
                statusBanner.setTextColor(Color.parseColor("#7DD3FC"))
                statusBanner.text = "⏳ 1/3 正在建立临时刷机蓝牙连接 ($normMac)…"

                bgExecutor.execute {
                    try {
                        val rpkBytes = XiaomiBandDirectClient.loadBundledRpkBytes(
                            activity,
                            chosenOption.assetPath
                        )
                        client.pushInstallRpkBlocking(
                            macAddress = normMac,
                            authKeyHex = normKey,
                            rpkBytes = rpkBytes,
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
                            if (!keepAlive) {
                                postInstallBox.visibility = View.VISIBLE
                                gateway?.refreshBandConnection()
                            }
                            Toast.makeText(
                                activity,
                                "✅ 刷入完成！蓝牙已自动归还，请打开《小米运动健康》恢复日常共存连接。",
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

        // Section 3: Daily Mi Fitness Coexistence Actions & Export RPK
        box.addView(makeSectionLabel("第三步：日常与《小米运动健康》无缝共存联机", topMarginDp = 10))

        val coexistRow = LinearLayout(activity).apply {
            orientation = LinearLayout.HORIZONTAL
        }
        val authMiFitnessBtn = makeBtn("🔗 授权并重连小米运动健康", "#065F46", "#ECFDF5").apply {
            setOnClickListener {
                val gw = gatewayProvider()
                if (gw == null) {
                    Toast.makeText(activity, "伴侣服务正在启动，请稍候", Toast.LENGTH_SHORT).show()
                    return@setOnClickListener
                }
                keepDirectCheck.isChecked = false
                isEnabled = false
                statusBanner.setTextColor(Color.parseColor("#7DD3FC"))
                statusBanner.text = "⏳ 正在连接《小米运动健康》穿戴服务并请求授权…"
                gw.requestMiFitnessAuthorization { ok, msg ->
                    isEnabled = true
                    statusBanner.setTextColor(
                        if (ok) Color.parseColor("#86EFAC") else Color.parseColor("#FDE68A")
                    )
                    statusBanner.text = msg
                }
            }
        }
        val openMiFitnessAppBtn = makeBtn("🏃 打开小米运动健康", "#1E293B", "#A7F3D0").apply {
            setOnClickListener { launchMiFitnessApp() }
        }
        coexistRow.addView(authMiFitnessBtn, LinearLayout.LayoutParams(0, dp(40), 1.25f))
        coexistRow.addView(openMiFitnessAppBtn, LinearLayout.LayoutParams(0, dp(40), 0.95f).apply { marginStart = dp(8) })
        box.addView(coexistRow, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ).apply { topMargin = dp(4) })

        val testWakeBandBtn = makeBtn("📡 通过小米运动健康测试同步并唤醒手环应用", "#0369A1", "#F0F9FF").apply {
            typeface = Typeface.DEFAULT_BOLD
            setOnClickListener {
                val gw = gatewayProvider()
                if (gw == null) {
                    Toast.makeText(activity, "伴侣服务正在启动，请稍候", Toast.LENGTH_SHORT).show()
                    return@setOnClickListener
                }
                keepDirectCheck.isChecked = false
                isEnabled = false
                statusBanner.setTextColor(Color.parseColor("#7DD3FC"))
                statusBanner.text = "⏳ 正在通过《小米运动健康》执行 launchWearApp(/pages/index) 并推送实时状态与额度…"
                gw.testSyncAndLaunchWearApp { ok, msg ->
                    isEnabled = true
                    statusBanner.setTextColor(
                        if (ok) Color.parseColor("#86EFAC") else Color.parseColor("#FDE68A")
                    )
                    statusBanner.text = msg
                }
            }
        }
        box.addView(testWakeBandBtn, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            dp(42)
        ).apply { topMargin = dp(6) })

        val xmsDiagBox = TextView(activity).apply {
            text = gatewayProvider()?.getXmsDiagnosticsText()
                ?: "🔬 XMS 实时诊断：伴侣网关初始化中…"
            setTextColor(Color.parseColor("#CBD5E1"))
            textSize = 11f
            typeface = Typeface.MONOSPACE
            setPadding(dp(10), dp(8), dp(10), dp(8))
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#CC0B1324"))
                cornerRadius = dp(10).toFloat()
                setStroke(dp(1), Color.parseColor("#4438BDF8"))
            }
        }
        box.addView(xmsDiagBox, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ).apply { topMargin = dp(7) })

        val exportRpkBtn = makeBtn("📤 导出当前所选内置 .rpk / 用其他工具打开", "#1E293B", "#CBD5E1").apply {
            setOnClickListener { exportOrOpenBundledRpk(selectedOption) }
        }
        box.addView(exportRpkBtn, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            dp(38)
        ).apply { topMargin = dp(8) })

        val ticker = object : Runnable {
            override fun run() {
                if (!dialog.isShowing || activity.isFinishing || activity.isDestroyed) return
                gatewayProvider()?.let { gw ->
                    val nextDiag = gw.getXmsDiagnosticsText()
                    if (nextDiag != xmsDiagBox.text.toString()) {
                        xmsDiagBox.text = nextDiag
                    }
                }
                uiHandler.postDelayed(this, 1500L)
            }
        }
        diagTicker = ticker
        dialog.setOnDismissListener {
            uiHandler.removeCallbacks(ticker)
            if (diagTicker === ticker) diagTicker = null
        }

        gatewayProvider()?.refreshBandConnection()
        uiHandler.postDelayed(ticker, 500L)

        dialog.setContentView(scroll)
        val dm = activity.resources.displayMetrics
        dialog.window?.setLayout(
            (dm.widthPixels * 0.94f).toInt().coerceAtMost(dp(520)),
            ViewGroup.LayoutParams.WRAP_CONTENT
        )
        activeDialog = dialog
        dialog.show()
    }

    private fun styleSelectableBtn(
        btn: Button,
        selected: Boolean,
        label: String,
        activeBg: String,
        activeBorder: String,
        activeFg: String
    ) {
        btn.text = label
        btn.typeface = if (selected) Typeface.DEFAULT_BOLD else Typeface.DEFAULT
        btn.setTextColor(Color.parseColor(if (selected) activeFg else "#94A3B8"))
        btn.background = GradientDrawable().apply {
            setColor(Color.parseColor(if (selected) activeBg else "#0F172A"))
            cornerRadius = dp(10).toFloat()
            setStroke(dp(if (selected) 2 else 1), Color.parseColor(if (selected) activeBorder else "#334155"))
        }
    }

    private fun launchMiFitnessApp() {
        val candidates = listOf("com.mi.health", "com.xiaomi.wearable", "hk.xiaomi.wearable")
        for (pkg in candidates) {
            val launchIntent = runCatching {
                activity.packageManager.getLaunchIntentForPackage(pkg)
            }.getOrNull()
            if (launchIntent != null) {
                launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                runCatching {
                    activity.startActivity(launchIntent)
                    return
                }
            }
        }
        Toast.makeText(activity, "未在手机上找到《小米运动健康》应用", Toast.LENGTH_LONG).show()
    }

    private fun openMiFitnessAppSettings() {
        val candidates = listOf("com.mi.health", "com.xiaomi.wearable", "hk.xiaomi.wearable")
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

    private fun exportOrOpenBundledRpk(option: BundledRpkOption) {
        try {
            val rpkBytes = XiaomiBandDirectClient.loadBundledRpkBytes(activity, option.assetPath)
            val exportDir = File(activity.cacheDir, "wear_exports").apply { mkdirs() }
            val outFile = File(exportDir, option.exportFileName)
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
                .setTitle("导出内置 ${option.exportFileName}")
                .setItems(actions) { _, which ->
                    if (which == 0) {
                        val viewIntent = Intent(Intent.ACTION_VIEW).apply {
                            setDataAndType(uri, "application/octet-stream")
                            clipData = ClipData.newRawUri(outFile.name, uri)
                            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                        }
                        runCatching {
                            activity.startActivity(Intent.createChooser(viewIntent, "打开 ${option.exportFileName}"))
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
                        activity.startActivity(Intent.createChooser(sendIntent, "导出 ${option.exportFileName}"))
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
