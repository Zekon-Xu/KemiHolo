package com.kemiholo.companion

import android.Manifest
import android.app.Activity
import android.app.Dialog
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.provider.DocumentsContract
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.Window
import android.view.WindowManager
import android.webkit.WebView
import android.widget.Button
import android.widget.CheckBox
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.WindowCompat
import com.kemiholo.core.HoloAudioCaptureBus
import com.kemiholo.core.HoloPrefsStore
import com.kemiholo.core.HoloWebStageHost
import com.kemiholo.core.HubApiClient
import com.kemiholo.core.NativeSpeechHelper
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.Executors

class MobileMainActivity : AppCompatActivity(),
    HoloWebStageHost.HostCallbacks,
    HoloAudioCaptureBus.Listener {

    private lateinit var prefs: HoloPrefsStore
    private lateinit var hubClient: HubApiClient
    private lateinit var stageHost: HoloWebStageHost
    private lateinit var speechHelper: NativeSpeechHelper

    private val bgExecutor = Executors.newCachedThreadPool()
    private val uiHandler = Handler(Looper.getMainLooper())
    private var pendingVoiceTarget: String = "qa"
    private var companionService: HoloCompanionService? = null
    private var serviceBound = false
    private var activeSetupDialog: Dialog? = null
    private var bandInstallerDialog: BandInstallerDialog? = null
    private var deskClockPill: TextView? = null
    private var pendingBtConnectContinuation: (() -> Unit)? = null
    private var pendingLogFileCallback: ((Uri) -> Unit)? = null
    private var pendingLogFolderCallback: ((Uri) -> Unit)? = null

    private val clockFormat = SimpleDateFormat("HH:mm · MM/dd EEE", Locale.CHINA)
    private val deskClockTicker = object : Runnable {
        override fun run() {
            val pill = deskClockPill
            if (pill != null && pill.visibility == View.VISIBLE) {
                pill.text = "👁️ ${clockFormat.format(Date())}"
                uiHandler.postDelayed(this, 1000L)
            }
        }
    }

    private val serviceConnection = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName?, service: IBinder?) {
            companionService = (service as? HoloCompanionService.LocalBinder)?.getService()
            serviceBound = true
        }

        override fun onServiceDisconnected(name: ComponentName?) {
            companionService = null
            serviceBound = false
        }
    }

    private val mediaProjectionLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        if (result.resultCode == Activity.RESULT_OK && result.data != null) {
            val svcIntent = Intent(this, HoloAudioCaptureService::class.java).apply {
                action = HoloAudioCaptureService.ACTION_START
                putExtra(HoloAudioCaptureService.EXTRA_RESULT_CODE, result.resultCode)
                putExtra(HoloAudioCaptureService.EXTRA_RESULT_DATA, result.data)
            }
            ContextCompat.startForegroundService(this, svcIntent)
            Toast.makeText(this, "📱 已启动手机系统音乐真内录 (48kHz 8192-FFT)", Toast.LENGTH_SHORT).show()
        } else {
            Toast.makeText(this, "已取消系统音频内录授权", Toast.LENGTH_SHORT).show()
        }
    }

    private val micPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        if (granted) {
            startVoiceForTarget(pendingVoiceTarget)
        } else {
            Toast.makeText(this, "需要麦克风权限才能使用原生语音听写与手环借麦语音", Toast.LENGTH_LONG).show()
        }
    }

    private val notifPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { _ -> }

    private val btPermissionsLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { results ->
        val granted = results[Manifest.permission.BLUETOOTH_CONNECT] == true ||
            XiaomiAuthKeyFetcher.hasBluetoothConnectPermission(this)
        val next = pendingBtConnectContinuation
        pendingBtConnectContinuation = null
        if (granted) {
            next?.invoke()
        } else {
            Toast.makeText(this, "需要授予「附近设备 / 蓝牙连接」权限才能直连小米手环", Toast.LENGTH_LONG).show()
        }
    }

    private val pickLogFileLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { res ->
        val cb = pendingLogFileCallback
        pendingLogFileCallback = null
        val uri = res.data?.data
        if (res.resultCode == Activity.RESULT_OK && uri != null) {
            cb?.invoke(uri)
        }
    }

    private val pickLogFolderLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { res ->
        val cb = pendingLogFolderCallback
        pendingLogFolderCallback = null
        val treeUri = res.data?.data
        if (res.resultCode == Activity.RESULT_OK && treeUri != null) {
            val takeFlags = (res.data?.flags ?: 0) and Intent.FLAG_GRANT_READ_URI_PERMISSION
            if (takeFlags != 0) {
                runCatching { contentResolver.takePersistableUriPermission(treeUri, takeFlags) }
            }
            cb?.invoke(treeUri)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        WindowCompat.setDecorFitsSystemWindows(window, true)

        prefs = HoloPrefsStore(applicationContext)
        hubClient = HubApiClient(prefs)
        speechHelper = NativeSpeechHelper(applicationContext)

        val root = FrameLayout(this).apply {
            setBackgroundColor(Color.parseColor("#03060C"))
        }
        val webView = WebView(this)
        root.addView(
            webView,
            FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        )

        // Sleek Top-Center Desk-Stand Keep-Screen-On Digital Clock Pill (`👁️ 常亮时钟模式`)
        val clockPill = TextView(this).apply {
            setTextColor(Color.parseColor("#E0F2FE"))
            textSize = 13.5f
            typeface = Typeface.DEFAULT_BOLD
            setPadding(dp(14), dp(5), dp(14), dp(5))
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#CC081526"))
                cornerRadius = dp(999).toFloat()
                setStroke(dp(1), Color.parseColor("#7738BDF8"))
            }
            visibility = View.GONE
            setOnClickListener {
                toggleKeepScreenOnClockMode()
            }
        }
        deskClockPill = clockPill
        root.addView(
            clockPill,
            FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.BOTTOM or Gravity.END
            ).apply {
                bottomMargin = dp(42)
                marginEnd = dp(14)
            }
        )

        setContentView(root)

        stageHost = HoloWebStageHost(
            context = this,
            webView = webView,
            prefs = prefs,
            hubClient = hubClient,
            clientFlavor = "mobile",
            callbacks = this
        )
        stageHost.loadStage()
        applyKeepScreenOnClockState(prefs.mobileKeepScreenOnClock, showToast = false)

        HoloAudioCaptureBus.addListener(this)
        startAndBindCompanionService()
        requestNotificationPermissionIfNeeded()

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                stageHost.evalJs("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));")
            }
        })

        // Prompt sleek non-intrusive first-launch server setup / offline figurine mode selector once
        if (!prefs.hasShownFirstLaunchSetup && !prefs.isHubConfigured) {
            prefs.hasShownFirstLaunchSetup = true
            root.postDelayed({
                if (!isFinishing && !isDestroyed) {
                    showServerSetupDialog()
                }
            }, 900)
        }
    }

    override fun onDestroy() {
        uiHandler.removeCallbacksAndMessages(null)
        bandInstallerDialog?.dismiss()
        bandInstallerDialog = null
        activeSetupDialog?.dismiss()
        activeSetupDialog = null
        HoloAudioCaptureBus.removeListener(this)
        speechHelper.destroy()
        bgExecutor.shutdownNow()
        if (serviceBound) {
            try {
                unbindService(serviceConnection)
            } catch (_: Throwable) {
            }
            serviceBound = false
        }
        stageHost.destroy()
        super.onDestroy()
    }

    override fun onRequestOpenSetupDialog() {
        showServerSetupDialog()
    }

    override fun onRequestOpenBandInstaller() {
        openBandInstallerSheet()
    }

    override fun onRequestToggleKeepScreenOnClock() {
        toggleKeepScreenOnClockMode()
    }

    private fun toggleKeepScreenOnClockMode() {
        val next = !prefs.mobileKeepScreenOnClock
        prefs.mobileKeepScreenOnClock = next
        applyKeepScreenOnClockState(next, showToast = true)
        stageHost.syncConnectionConfigToJs()
    }

    private fun applyKeepScreenOnClockState(enabled: Boolean, showToast: Boolean) {
        uiHandler.removeCallbacks(deskClockTicker)
        if (enabled) {
            window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            deskClockPill?.apply {
                text = "👁️ ${clockFormat.format(Date())}"
                visibility = View.VISIBLE
            }
            uiHandler.postDelayed(deskClockTicker, 1000L)
            if (showToast) {
                Toast.makeText(this, "👁️ 已开启桌面支架常亮时钟模式（轻触右下角时钟胶囊可关闭）", Toast.LENGTH_SHORT).show()
            }
        } else {
            window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            deskClockPill?.visibility = View.GONE
            if (showToast) {
                Toast.makeText(this, "🌙 已关闭常亮时钟模式（恢复系统自动息屏）", Toast.LENGTH_SHORT).show()
            }
        }
    }

    private fun openBandInstallerSheet() {
        if (bandInstallerDialog == null) {
            bandInstallerDialog = BandInstallerDialog(
                activity = this,
                bgExecutor = bgExecutor,
                gatewayProvider = { companionService?.velaGateway },
                requestBtConnectPermission = { onGranted ->
                    if (XiaomiAuthKeyFetcher.hasBluetoothConnectPermission(this)) {
                        onGranted()
                    } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                        pendingBtConnectContinuation = onGranted
                        btPermissionsLauncher.launch(
                            arrayOf(
                                Manifest.permission.BLUETOOTH_CONNECT,
                                Manifest.permission.BLUETOOTH_SCAN
                            )
                        )
                    } else {
                        onGranted()
                    }
                },
                requestPickLogFile = { cb ->
                    pendingLogFileCallback = cb
                    val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                        addCategory(Intent.CATEGORY_OPENABLE)
                        type = "*/*"
                    }
                    pickLogFileLauncher.launch(intent)
                },
                requestPickLogFolder = { cb ->
                    pendingLogFolderCallback = cb
                    val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).apply {
                        addFlags(
                            Intent.FLAG_GRANT_READ_URI_PERMISSION or
                                Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION
                        )
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                            putExtra(
                                DocumentsContract.EXTRA_INITIAL_URI,
                                Uri.parse(
                                    "content://com.android.externalstorage.documents/document/" +
                                        "primary%3ADownload%2Fwearablelog"
                                )
                            )
                        }
                    }
                    pickLogFolderLauncher.launch(intent)
                }
            )
        }
        bandInstallerDialog?.show()
    }

    override fun onRequestToggleSystemAudioCapture() {
        if (HoloAudioCaptureBus.isCapturing) {
            val stopIntent = Intent(this, HoloAudioCaptureService::class.java).apply {
                action = HoloAudioCaptureService.ACTION_STOP
            }
            startService(stopIntent)
            Toast.makeText(this, "⏹️ 已停止手机音乐真内录（频谱归零）", Toast.LENGTH_SHORT).show()
            return
        }
        val mpm = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as? MediaProjectionManager
        if (mpm == null) {
            Toast.makeText(this, "当前系统不支持 MediaProjection 系统内录", Toast.LENGTH_SHORT).show()
            return
        }
        mediaProjectionLauncher.launch(mpm.createScreenCaptureIntent())
    }

    override fun onRequestNativeVoiceDictation(target: String) {
        pendingVoiceTarget = target
        if (speechHelper.isListening) {
            speechHelper.stopListening()
            stageHost.deliverNativeVoiceResult(target, "", isFinal = true, listening = false)
            return
        }
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) !=
            PackageManager.PERMISSION_GRANTED
        ) {
            micPermissionLauncher.launch(Manifest.permission.RECORD_AUDIO)
            return
        }
        startVoiceForTarget(target)
    }

    override fun onSpectrumFrame(bins128: FloatArray, rmsEnergy: Float, sourceLabel: String) {
        stageHost.pushNativeSpectrumFrame(bins128, rmsEnergy, sourceLabel)
    }

    override fun onCaptureStateChanged(active: Boolean, sourceLabel: String) {
        stageHost.notifyNativeAudioCaptureState(active, sourceLabel)
    }

    private fun startVoiceForTarget(target: String) {
        speechHelper.startListening(object : NativeSpeechHelper.Callback {
            override fun onListeningStarted() {
                stageHost.deliverNativeVoiceResult(target, "", isFinal = false, listening = true)
                Toast.makeText(this@MobileMainActivity, "🎙️ 请说话（支持中文连续听写）…", Toast.LENGTH_SHORT).show()
            }

            override fun onPartialText(partial: String) {
                stageHost.deliverNativeVoiceResult(target, partial, isFinal = false, listening = true)
            }

            override fun onFinalText(finalText: String) {
                stageHost.deliverNativeVoiceResult(target, finalText, isFinal = true, listening = false)
            }

            override fun onError(message: String) {
                stageHost.deliverNativeVoiceResult(target, "", isFinal = true, listening = false)
                Toast.makeText(this@MobileMainActivity, message, Toast.LENGTH_SHORT).show()
            }
        })
    }

    private fun startAndBindCompanionService() {
        val intent = Intent(this, HoloCompanionService::class.java)
        try {
            ContextCompat.startForegroundService(this, intent)
        } catch (_: Throwable) {
            try {
                startService(intent)
            } catch (_: Throwable) {
            }
        }
        bindService(intent, serviceConnection, Context.BIND_AUTO_CREATE)
    }

    private fun requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) !=
                PackageManager.PERMISSION_GRANTED
            ) {
                notifPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
            }
        }
    }

    /**
     * Native Glassmorphic Setup Dialog (`⚙️ 服务器连接与离线手办模式`)
     * Configures Hub HTTPS/HTTP URL (with Self-Signed LAN TLS TOFU trust), PIN secret,
     * Standalone Offline Figurine Mode, Mobile System Audio Loopback, and Xiaomi Band 9 Pro status.
     */
    private fun showServerSetupDialog() {
        activeSetupDialog?.dismiss()

        val dialog = Dialog(this)
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE)
        dialog.window?.setBackgroundDrawable(GradientDrawable().apply {
            setColor(Color.parseColor("#EE081121"))
            cornerRadius = dp(20).toFloat()
            setStroke(dp(1), Color.parseColor("#5538BDF8"))
        })

        val scroll = ScrollView(this)
        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20), dp(18), dp(20), dp(18))
        }
        scroll.addView(box)

        val titleView = TextView(this).apply {
            text = "⚙️ 服务器连接与离线手办模式"
            setTextColor(Color.parseColor("#F0F9FF"))
            textSize = 17f
            typeface = Typeface.DEFAULT_BOLD
        }
        box.addView(titleView)

        val descView = TextView(this).apply {
            text = "提示：手机自身不运行 AGY。连接你的后端全息中枢服务器（支持局域网/隧道自签 HTTPS 证书自动 TOFU 信任）即可跨设备查看额度、操控会话并同步小米手环 9 Pro；未连接时可作为纯离线 3D 手办与手机音乐真内录频谱运行。"
            setTextColor(Color.parseColor("#94A3B8"))
            textSize = 12.5f
            setPadding(0, dp(6), 0, dp(12))
        }
        box.addView(descView)

        val urlLabel = makeFieldLabel("🌐 后端中枢地址 (Hub URL)")
        box.addView(urlLabel)

        val urlEdit = makeStyledEditText(
            hint = "https://your-hub-host:19541",
            initial = prefs.hubUrl,
            isPassword = false
        )
        box.addView(urlEdit)

        val pinLabel = makeFieldLabel("🔐 访问 PIN 密钥 (X-Remote-Pin)")
        pinLabel.setPadding(0, dp(10), 0, dp(4))
        box.addView(pinLabel)

        val pinRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        val pinEdit = makeStyledEditText(
            hint = "输入中枢访问 PIN 密钥",
            initial = prefs.hubPin,
            isPassword = true
        )
        pinRow.addView(pinEdit, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))

        val toggleEyeBtn = makeActionBtn("👁️", "#1E293B", "#E2E8F0").apply {
            setOnClickListener {
                val isHidden = (pinEdit.inputType and InputType.TYPE_TEXT_VARIATION_PASSWORD) != 0
                pinEdit.inputType = if (isHidden) {
                    InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD
                } else {
                    InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
                }
                pinEdit.setSelection(pinEdit.text.length)
            }
        }
        pinRow.addView(
            toggleEyeBtn,
            LinearLayout.LayoutParams(dp(48), dp(42)).apply { marginStart = dp(8) }
        )
        box.addView(pinRow)

        val notifCheck = CheckBox(this).apply {
            text = "🔔 开启主会话完成 / 报错异常通知与手环震动提醒"
            setTextColor(Color.parseColor("#CBD5E1"))
            textSize = 12.5f
            isChecked = prefs.notificationsEnabled
            setOnCheckedChangeListener { _, checked -> prefs.notificationsEnabled = checked }
        }
        box.addView(notifCheck, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ).apply { topMargin = dp(8) })

        val keepAwakeCheck = CheckBox(this).apply {
            text = "👁️ 开启桌面支架常亮时钟模式（屏幕常亮显示实时时间 + 3D 角色 + 额度监控）"
            setTextColor(Color.parseColor("#CBD5E1"))
            textSize = 12.5f
            isChecked = prefs.mobileKeepScreenOnClock
            setOnCheckedChangeListener { _, checked ->
                prefs.mobileKeepScreenOnClock = checked
                applyKeepScreenOnClockState(checked, showToast = false)
                stageHost.syncConnectionConfigToJs()
            }
        }
        box.addView(keepAwakeCheck, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ).apply { topMargin = dp(2) })

        val statusBox = TextView(this).apply {
            val host = prefs.configuredHubHost()
            val certFp = prefs.getTrustedCertSha256(host)
            text = if (prefs.isHubConfigured) {
                "当前模式：已配置服务器 (${prefs.hubUrl})" +
                    if (certFp.isNotBlank()) "\n🔒 已固定信任自签证书 SHA256: ${certFp.take(29)}…" else ""
            } else {
                "当前模式：🎵 离线手办律动模式（3D 流萤互动 + 手机音乐真内录 100% 可用）"
            }
            setTextColor(Color.parseColor("#7DD3FC"))
            textSize = 12f
            setPadding(dp(10), dp(8), dp(10), dp(8))
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#1438BDF8"))
                cornerRadius = dp(10).toFloat()
            }
        }
        box.addView(statusBox, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ).apply { topMargin = dp(10) })

        // Primary Connect & TOFU Trust Button
        val connectBtn = makeActionBtn("🔍 测试连接并启用全设备中枢操控", "#0284C7", "#F8FAFC")
        connectBtn.setOnClickListener {
            val candidateUrl = urlEdit.text.toString().trim()
            val candidatePin = pinEdit.text.toString().trim()
            connectBtn.isEnabled = false
            statusBox.text = "⏳ 正在握手并校验自签 TLS 证书与 PIN…"
            bgExecutor.execute {
                val res = hubClient.testHubConnection(candidateUrl, candidatePin, resetTofuFirst = false)
                runOnUiThread {
                    connectBtn.isEnabled = true
                    if (res.ok) {
                        prefs.hubUrl = res.resolvedUrl
                        prefs.hubPin = candidatePin
                        prefs.standaloneOfflineMode = false
                        stageHost.evalJs(
                            "localStorage.setItem('agy_mobile_remote_pin', ${org.json.JSONObject.quote(candidatePin)});"
                        )
                        stageHost.syncConnectionConfigToJs()
                        stageHost.evalJs("window.location.reload();")
                        companionService?.velaGateway?.refreshBandConnection()
                        Toast.makeText(
                            this,
                            "✅ 已连接中枢（${res.onlineNodeCount}台设备在线 · ${res.sessionCount}个会话）",
                            Toast.LENGTH_LONG
                        ).show()
                        dialog.dismiss()
                    } else {
                        statusBox.setTextColor(Color.parseColor("#FCA5A5"))
                        statusBox.text = "⚠️ 连接未成功：${res.error}"
                    }
                }
            }
        }
        box.addView(connectBtn, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            dp(44)
        ).apply { topMargin = dp(12) })

        // Secondary Row: Offline Figurine Mode & Reset TLS TOFU
        val modeRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
        }
        val offlineBtn = makeActionBtn("🎵 离线手办律动模式", "#0F766E", "#ECFEFF").apply {
            setOnClickListener {
                prefs.standaloneOfflineMode = true
                stageHost.syncConnectionConfigToJs()
                Toast.makeText(this@MobileMainActivity, "🎵 已切换至离线手办律动模式", Toast.LENGTH_SHORT).show()
                dialog.dismiss()
            }
        }
        val resetTlsBtn = makeActionBtn("🔄 重置证书信任", "#334155", "#E2E8F0").apply {
            setOnClickListener {
                prefs.clearAllTrustedCerts()
                statusBox.setTextColor(Color.parseColor("#FDE047"))
                statusBox.text = "✅ 已清除缓存的服务器自签证书指纹，点击上方「测试连接」即可重新信任新证书。"
            }
        }
        modeRow.addView(offlineBtn, LinearLayout.LayoutParams(0, dp(42), 1.2f))
        modeRow.addView(resetTlsBtn, LinearLayout.LayoutParams(0, dp(42), 0.9f).apply { marginStart = dp(8) })
        box.addView(modeRow, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ).apply { topMargin = dp(8) })

        // Mobile Internal Audio Loopback Quick Button
        val audioBtnLabel = if (HoloAudioCaptureBus.isCapturing) {
            "⏹️ 停止手机音乐真内录（当前正在采集 48kHz 频谱）"
        } else {
            "📱 开启手机音乐真内录 (QQ音乐/网易云/Spotify -> 128段频谱)"
        }
        val audioBtn = makeActionBtn(audioBtnLabel, "#1E293B", "#38BDF8").apply {
            setOnClickListener {
                dialog.dismiss()
                onRequestToggleSystemAudioCapture()
            }
        }
        box.addView(audioBtn, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            dp(42)
        ).apply { topMargin = dp(10) })

        // Xiaomi Smart Band 9 Pro 1-Click Direct Installer & Interconnect Card
        val bandTitle = makeFieldLabel("⌚ 小米手环 9 Pro 一键直装与互联网关 (com.kemiholo.companion)")
        bandTitle.setPadding(0, dp(12), 0, dp(4))
        box.addView(bandTitle)

        val bandStatusView = TextView(this).apply {
            text = companionService?.velaGateway?.getStatusText()
                ?: "🟡 正在初始化小米穿戴互联服务…"
            setTextColor(Color.parseColor("#A7F3D0"))
            textSize = 12f
            setPadding(dp(10), dp(8), dp(10), dp(8))
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#142DD4BF"))
                cornerRadius = dp(10).toFloat()
            }
        }
        box.addView(bandStatusView)

        val openDirectInstallerBtn = makeActionBtn(
            "⌚ 一键拉取手环 AuthKey & 蓝牙直装 KemiHolo (.rpk 内置免 AstroBox)",
            "#0D9488",
            "#F8FAFC"
        ).apply {
            setOnClickListener {
                dialog.dismiss()
                openBandInstallerSheet()
            }
        }
        box.addView(openDirectInstallerBtn, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            dp(43)
        ).apply { topMargin = dp(8) })

        val bottomRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
        }
        val resyncBandBtn = makeActionBtn("⌚ 重新握手同步手环", "#1E293B", "#A7F3D0").apply {
            setOnClickListener {
                companionService?.velaGateway?.refreshBandConnection()
                bandStatusView.postDelayed({
                    bandStatusView.text = companionService?.velaGateway?.getStatusText() ?: "已触发重新扫描"
                }, 400)
            }
        }
        val closeBtn = makeActionBtn("关闭", "#1E293B", "#94A3B8").apply {
            setOnClickListener { dialog.dismiss() }
        }
        bottomRow.addView(resyncBandBtn, LinearLayout.LayoutParams(0, dp(40), 1.3f))
        bottomRow.addView(closeBtn, LinearLayout.LayoutParams(0, dp(40), 0.7f).apply { marginStart = dp(8) })
        box.addView(bottomRow, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ).apply { topMargin = dp(10) })

        dialog.setContentView(scroll)
        val dm = resources.displayMetrics
        dialog.window?.setLayout(
            (dm.widthPixels * 0.92f).toInt().coerceAtMost(dp(500)),
            ViewGroup.LayoutParams.WRAP_CONTENT
        )
        activeSetupDialog = dialog
        dialog.show()
    }

    private fun makeFieldLabel(label: String): TextView = TextView(this).apply {
        text = label
        setTextColor(Color.parseColor("#E2E8F0"))
        textSize = 12.5f
        typeface = Typeface.DEFAULT_BOLD
        setPadding(0, dp(2), 0, dp(4))
    }

    private fun makeStyledEditText(hint: String, initial: String, isPassword: Boolean): EditText =
        EditText(this).apply {
            setHint(hint)
            setHintTextColor(Color.parseColor("#64748B"))
            setText(initial)
            setTextColor(Color.parseColor("#F8FAFC"))
            textSize = 13.5f
            setSingleLine(true)
            inputType = if (isPassword) {
                InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
            } else {
                InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            }
            setPadding(dp(12), dp(10), dp(12), dp(10))
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#0F172A"))
                cornerRadius = dp(10).toFloat()
                setStroke(dp(1), Color.parseColor("#334155"))
            }
        }

    private fun makeActionBtn(label: String, bgHex: String, fgHex: String): Button =
        Button(this).apply {
            text = label
            isAllCaps = false
            textSize = 12.5f
            setTextColor(Color.parseColor(fgHex))
            setPadding(dp(10), 0, dp(10), 0)
            background = GradientDrawable().apply {
                setColor(Color.parseColor(bgHex))
                cornerRadius = dp(10).toFloat()
                setStroke(dp(1), Color.parseColor("#4438BDF8"))
            }
        }

    private fun dp(v: Int): Int = (v * resources.displayMetrics.density).toInt()
}
