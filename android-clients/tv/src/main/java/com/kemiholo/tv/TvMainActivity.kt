package com.kemiholo.tv

import android.Manifest
import android.app.Activity
import android.app.Dialog
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.text.Editable
import android.text.InputType
import android.text.TextUtils
import android.text.TextWatcher
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.view.Window
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.webkit.WebView
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.HorizontalScrollView
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import com.kemiholo.core.HoloAudioCaptureBus
import com.kemiholo.core.HoloPrefsStore
import com.kemiholo.core.HoloWebStageHost
import com.kemiholo.core.HubApiClient
import com.kemiholo.core.HubDashboardSnapshot
import com.kemiholo.core.HubSessionItem
import com.kemiholo.core.HubThreadDetail
import com.kemiholo.core.NativeSpeechHelper
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit

/**
 * KemiHolo TV Living-Room Command Center for REDMI TV X 65 2026 (Xiaomi HyperOS TV · 4K 16:9).
 *
 * - Universal 32-bit (`armeabi-v7a`) & 64-bit (`arm64-v8a`) pure Kotlin/DEX bytecode
 * - Auto-focused bottom native `<EditText>` (`R.id.tvVoicePromptEdit`) for Zero-Root Xiaomi Bluetooth
 *   Voice Remote Near-Field Voice-to-Text + 1-press OK dispatch & optional 1.5s hands-free auto-send
 * - 48kHz 8192-point Radix-2 FFT 128-band TV system audio loopback (`AudioPlaybackCapture`, API 29+)
 * - Full D-Pad Split HUD (`↑ ↓ ← → + OK + BACK`) for Multi-Device Quotas & Active/Archived Sessions
 */
class TvMainActivity : AppCompatActivity(),
    HoloWebStageHost.HostCallbacks,
    HoloAudioCaptureBus.Listener {

    private sealed class VoiceDispatchTarget {
        data class NewQuickAsk(val family: String, val effort: String, val label: String) : VoiceDispatchTarget()
        data class ExistingSession(val convId: String, val deviceId: String, val deviceName: String, val title: String) : VoiceDispatchTarget()
    }

    private lateinit var prefs: HoloPrefsStore
    private lateinit var hubClient: HubApiClient
    private lateinit var stageHost: HoloWebStageHost
    private lateinit var speechHelper: NativeSpeechHelper

    private val ioExecutor = Executors.newCachedThreadPool()
    private val mainHandler = Handler(Looper.getMainLooper())
    private var pollScheduler: ScheduledExecutorService? = null

    // Main stage native overlay views
    private lateinit var topStatusDot: View
    private lateinit var topStatusText: TextView
    private lateinit var topAudioBadge: TextView
    private lateinit var btnTopAudio: Button
    private lateinit var btnTargetChip: Button
    private lateinit var btnAutoSendToggle: Button
    private lateinit var tvVoicePromptEdit: EditText
    private lateinit var btnFarFieldMic: Button
    private lateinit var btnSendPrompt: Button
    private lateinit var liveReplyBubble: LinearLayout
    private lateinit var liveReplyTitle: TextView
    private lateinit var liveReplyBody: TextView

    // Full-screen D-Pad Split HUD overlay views
    private lateinit var splitHudOverlay: FrameLayout
    private lateinit var hudPlanBadge: TextView
    private lateinit var hudPlanText: TextView
    private lateinit var hudQuotasContainer: LinearLayout
    private lateinit var btnTabActive: Button
    private lateinit var btnTabArchived: Button
    private lateinit var btnCycleDevice: Button
    private lateinit var hudSessionListContainer: LinearLayout
    private lateinit var hudThreadHeaderTitle: TextView
    private lateinit var hudThreadHeaderMeta: TextView
    private lateinit var hudThreadMessagesContainer: LinearLayout
    private lateinit var hudThreadScroll: ScrollView
    private lateinit var btnHudLockTarget: Button
    private lateinit var btnHudArchiveToggle: Button
    private lateinit var btnHudDeleteSession: Button

    // State
    private var latestSnapshot: HubDashboardSnapshot? = null
    private var currentTarget: VoiceDispatchTarget =
        VoiceDispatchTarget.NewQuickAsk("helium", "medium", "⚡ 新快问 (氦 Med)")
    private var hudArchiveMode: Boolean = false
    private var hudDeviceFilterId: String = "all"
    private var hudSelectedSession: HubSessionItem? = null
    private var pendingDeleteSessionId: String? = null
    private var demoChordActiveOnFallback: Boolean = false
    private var suppressAutoSendWatcher: Boolean = false
    private var activeDialog: Dialog? = null
    private var tvStageState: String = "idle"
    private var tvWaitingStickyUntilMs: Long = 0L
    private var tvCelebrateEnteredAtMs: Long = 0L
    private val lastTvCueAtByState = HashMap<String, Long>()

    private val expireTvCelebrateRunnable = Runnable {
        if (tvStageState == "celebrate") {
            tvStageState = "idle"
            tvCelebrateEnteredAtMs = 0L
            stageHost.setStagePetState("idle", 0)
        }
    }

    private val autoSendRunnable = Runnable {
        if (prefs.tvAutoSendVoice && splitHudOverlay.visibility != View.VISIBLE && activeDialog == null) {
            val txt = tvVoicePromptEdit.text?.toString()?.trim().orEmpty()
            if (txt.isNotEmpty()) {
                dispatchPromptFromBar(txt)
            }
        }
    }

    private val resetDeleteConfirmRunnable = Runnable {
        pendingDeleteSessionId = null
        updateHudSelectedSessionControls()
    }

    private val mediaProjectionLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q &&
            result.resultCode == Activity.RESULT_OK &&
            result.data != null
        ) {
            val svc = Intent(this, TvAudioCaptureService::class.java).apply {
                action = TvAudioCaptureService.ACTION_START
                putExtra(TvAudioCaptureService.EXTRA_RESULT_CODE, result.resultCode)
                putExtra(TvAudioCaptureService.EXTRA_RESULT_DATA, result.data)
            }
            ContextCompat.startForegroundService(this, svc)
            Toast.makeText(this, "🎵 已开启电视音乐/B站真内录 128段激光频谱", Toast.LENGTH_SHORT).show()
        } else {
            Toast.makeText(this, "未开启系统内录授权，已保留舞台待命", Toast.LENGTH_SHORT).show()
        }
    }

    private val micPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        if (granted) {
            startFarFieldSpeechDictation()
        } else {
            Toast.makeText(this, "未授予远场麦克风权限，你仍可直接按住蓝牙遥控器【语音键】说话上屏！", Toast.LENGTH_LONG).show()
            focusVoicePromptEdit()
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        prefs = HoloPrefsStore(applicationContext)
        hubClient = HubApiClient(prefs)
        speechHelper = NativeSpeechHelper(applicationContext)

        val root = FrameLayout(this).apply {
            setBackgroundColor(Color.parseColor("#03060C"))
        }

        // 1. Background 4K 16:9 WebGL2 3D Holo Stage
        val webView = WebView(this)
        root.addView(
            webView,
            FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        )

        stageHost = HoloWebStageHost(
            context = this,
            webView = webView,
            prefs = prefs,
            hubClient = hubClient,
            clientFlavor = "tv",
            callbacks = this
        )

        // 2. Top Living-Room Status & D-Pad Action Bar
        root.addView(buildTopLivingRoomBar())

        // 3. Bottom Resident Bluetooth Voice Remote Dictation Dock + Live Reply Bubble
        root.addView(buildBottomVoiceRemoteDock())

        // 4. D-Pad Split HUD Overlay (Hidden until opened via 📋 会话&额度看板 or MENU key)
        splitHudOverlay = buildSplitHudOverlay()
        splitHudOverlay.visibility = View.GONE
        root.addView(splitHudOverlay)

        setContentView(root)

        stageHost.loadStage()
        root.postDelayed({ stageHost.setTvSafeBottomInset(0.165f) }, 1200)
        root.postDelayed({ focusVoicePromptEdit() }, 350)

        HoloAudioCaptureBus.addListener(this)
        refreshTopStatusBanner()
        startBackgroundHubPolling()

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (splitHudOverlay.visibility == View.VISIBLE) {
                    closeSplitHud()
                } else if (!liveReplyBubble.isGone()) {
                    liveReplyBubble.visibility = View.GONE
                    focusVoicePromptEdit()
                } else {
                    finish()
                }
            }
        })

        if (!prefs.hasShownFirstLaunchSetup && !prefs.isHubConfigured) {
            prefs.hasShownFirstLaunchSetup = true
            root.postDelayed({
                if (!isFinishing && !isDestroyed) {
                    showTvServerSetupDialog()
                }
            }, 1100)
        }
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent?): Boolean {
        if (keyCode == KeyEvent.KEYCODE_MENU) {
            if (splitHudOverlay.visibility == View.VISIBLE) closeSplitHud() else openSplitHud()
            return true
        }
        return super.onKeyDown(keyCode, event)
    }

    override fun onDestroy() {
        activeDialog?.dismiss()
        activeDialog = null
        mainHandler.removeCallbacks(autoSendRunnable)
        mainHandler.removeCallbacks(resetDeleteConfirmRunnable)
        mainHandler.removeCallbacks(expireTvCelebrateRunnable)
        pollScheduler?.shutdownNow()
        pollScheduler = null
        HoloAudioCaptureBus.removeListener(this)
        speechHelper.destroy()
        ioExecutor.shutdownNow()
        stageHost.destroy()
        super.onDestroy()
    }

    override fun onRequestOpenSetupDialog() {
        showTvServerSetupDialog()
    }

    override fun onRequestToggleSystemAudioCapture() {
        toggleTvAudioSpectrum()
    }

    override fun onRequestNativeVoiceDictation(target: String) {
        triggerFarFieldMic()
    }

    override fun onSpectrumFrame(bins128: FloatArray, rmsEnergy: Float, sourceLabel: String) {
        stageHost.pushNativeSpectrumFrame(bins128, rmsEnergy, sourceLabel)
    }

    override fun onCaptureStateChanged(active: Boolean, sourceLabel: String) {
        stageHost.notifyNativeAudioCaptureState(active, sourceLabel)
        runOnUiThread {
            topAudioBadge.visibility = if (active) View.VISIBLE else View.GONE
            topAudioBadge.text = if (active) "🎵 电视真内录 128段频谱" else ""
            btnTopAudio.text = if (active) "⏹️ 停止内录" else "🎵 电视内录"
        }
    }

    // =========================================================================
    // Top Living-Room Status & Quick Action Bar
    // =========================================================================

    private fun buildTopLivingRoomBar(): LinearLayout {
        val bar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(22), dp(14), dp(22), dp(8))
        }

        // Left Status Glass Pill
        val statusPill = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(14), dp(8), dp(16), dp(8))
            background = makeGlassDrawable("#CC071020", "#4438BDF8", 999)
        }
        topStatusDot = View(this).apply {
            background = makeGlassDrawable("#F59E0B", "#00000000", 999)
        }
        statusPill.addView(topStatusDot, LinearLayout.LayoutParams(dp(10), dp(10)))

        topStatusText = TextView(this).apply {
            text = "正在初始化全息舞台…"
            setTextColor(Color.parseColor("#E0F2FE"))
            textSize = 13.5f
            typeface = Typeface.DEFAULT_BOLD
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
            setPadding(dp(9), 0, 0, 0)
        }
        statusPill.addView(topStatusText)

        topAudioBadge = TextView(this).apply {
            visibility = View.GONE
            setTextColor(Color.parseColor("#5EEAD4"))
            textSize = 12.5f
            setPadding(dp(10), 0, 0, 0)
        }
        statusPill.addView(topAudioBadge)

        bar.addView(statusPill, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))

        // Right D-Pad Focusable Controls
        val actions = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }

        val btnHud = makeTvButton("📋 会话&额度看板", "#16253D", "#F0F9FF") {
            openSplitHud()
        }
        val btnChar = makeTvButton("👗 换角色/灯光", "#132035", "#E2E8F0") {
            showCharacterAndStageDialog()
        }
        val btnRandom = makeTvButton("🎲 随机演出", "#132035", "#E2E8F0") {
            stageHost.triggerRandomMotionShowcase()
            Toast.makeText(this, "🎲 已触发 3D 角色动作演出", Toast.LENGTH_SHORT).show()
        }
        btnTopAudio = makeTvButton("🎵 电视内录", "#112E38", "#5EEAD4") {
            toggleTvAudioSpectrum()
        }
        val btnServer = makeTvButton("⚙️ 服务器设置", "#132035", "#BAE6FD") {
            showTvServerSetupDialog()
        }

        listOf(btnHud, btnChar, btnRandom, btnTopAudio, btnServer).forEachIndexed { idx, btn ->
            actions.addView(
                btn,
                LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(40)).apply {
                    if (idx > 0) marginStart = dp(8)
                }
            )
        }
        bar.addView(actions)

        return bar.apply {
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.TOP
            )
        }
    }

    // =========================================================================
    // Bottom Resident Bluetooth Voice Remote Dictation Bar (`tvVoicePromptEdit`)
    // =========================================================================

    private fun buildBottomVoiceRemoteDock(): LinearLayout {
        val wrapper = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.BOTTOM
            setPadding(dp(22), dp(6), dp(22), dp(16))
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.BOTTOM
            )
        }

        // Floating Live Reply Bubble right above the voice dock
        liveReplyBubble = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            visibility = View.GONE
            setPadding(dp(16), dp(11), dp(16), dp(11))
            background = makeGlassDrawable("#E8081326", "#662DD4BF", 16)
        }
        liveReplyTitle = TextView(this).apply {
            setTextColor(Color.parseColor("#5EEAD4"))
            textSize = 13f
            typeface = Typeface.DEFAULT_BOLD
        }
        liveReplyBody = TextView(this).apply {
            setTextColor(Color.parseColor("#F8FAFC"))
            textSize = 14.5f
            maxLines = 4
            ellipsize = TextUtils.TruncateAt.END
            setPadding(0, dp(4), 0, 0)
        }
        liveReplyBubble.addView(liveReplyTitle)
        liveReplyBubble.addView(liveReplyBody)
        wrapper.addView(
            liveReplyBubble,
            LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { bottomMargin = dp(10) }
        )

        // Main Bottom Dock Card
        val dock = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(14), dp(10), dp(14), dp(12))
            background = makeGlassDrawable("#DF070F1E", "#5538BDF8", 18)
        }

        // Row 1: Target Selector Chip + `/` Slash Quick Capsules + 1.5s Auto-Send Toggle
        val topCapsuleScroll = HorizontalScrollView(this).apply {
            isHorizontalScrollBarEnabled = false
            isFocusable = false
        }
        val topRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }

        btnTargetChip = makeTvCapsuleButton(renderTargetLabel(), "#0F2942", "#7DD3FC") {
            cycleVoiceTarget()
        }
        topRow.addView(btnTargetChip, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(34)))

        val slashSpecs = listOf(
            "/compact" to true,
            "/上线" to true,
            "/plan" to false,
            "/goal" to false,
            "/boost" to false,
            "继续" to true,
            "批准执行" to true
        )
        for ((token, immediateIfEmpty) in slashSpecs) {
            val cap = makeTvCapsuleButton(token, "#142033", "#E2E8F0") {
                handleQuickCapsulePress(token, immediateIfEmpty)
            }
            topRow.addView(
                cap,
                LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(34)).apply {
                    marginStart = dp(7)
                }
            )
        }

        btnAutoSendToggle = makeTvCapsuleButton(renderAutoSendLabel(), "#14262E", "#A7F3D0") {
            prefs.tvAutoSendVoice = !prefs.tvAutoSendVoice
            btnAutoSendToggle.text = renderAutoSendLabel()
            val msg = if (prefs.tvAutoSendVoice) {
                "⚡ 已开启：遥控器语音上屏停顿 1.5 秒后自动发送"
            } else {
                "已切换为手动确认：语音上屏后按遥控器【OK】键发送"
            }
            Toast.makeText(this, msg, Toast.LENGTH_SHORT).show()
            focusVoicePromptEdit()
        }
        topRow.addView(
            btnAutoSendToggle,
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(34)).apply {
                marginStart = dp(10)
            }
        )

        topCapsuleScroll.addView(topRow)
        dock.addView(topCapsuleScroll)

        // Row 2: Auto-Focused Native <EditText> (`tvVoicePromptEdit`) + Far-Field Mic + Send
        val inputRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }

        tvVoicePromptEdit = EditText(this).apply {
            id = R.id.tvVoicePromptEdit
            hint = "🎙️ 焦点常驻：按住红米遥控器【语音键】直接说话上屏，按【OK/确定】立即派发到目标会话…"
            setHintTextColor(Color.parseColor("#7C93B0"))
            setTextColor(Color.parseColor("#FFFFFF"))
            textSize = 15.5f
            setSingleLine(true)
            imeOptions = EditorInfo.IME_ACTION_SEND or EditorInfo.IME_FLAG_NO_EXTRACT_UI
            inputType = InputType.TYPE_CLASS_TEXT
            isFocusable = true
            isFocusableInTouchMode = true
            setPadding(dp(16), dp(10), dp(16), dp(10))
            background = makeEditFocusDrawable(focused = false)

            setOnFocusChangeListener { v, hasFocus ->
                v.background = makeEditFocusDrawable(hasFocus)
                v.animate()
                    .scaleX(if (hasFocus) 1.012f else 1.0f)
                    .scaleY(if (hasFocus) 1.03f else 1.0f)
                    .setDuration(130)
                    .start()
            }

            setOnEditorActionListener { _, actionId, _ ->
                if (actionId == EditorInfo.IME_ACTION_SEND || actionId == EditorInfo.IME_ACTION_DONE) {
                    val txt = text?.toString()?.trim().orEmpty()
                    if (txt.isNotEmpty()) {
                        dispatchPromptFromBar(txt)
                    }
                    true
                } else {
                    false
                }
            }

            setOnKeyListener { _, keyCode, event ->
                if (event.action == KeyEvent.ACTION_DOWN &&
                    (keyCode == KeyEvent.KEYCODE_DPAD_CENTER ||
                        keyCode == KeyEvent.KEYCODE_ENTER ||
                        keyCode == KeyEvent.KEYCODE_NUMPAD_ENTER)
                ) {
                    val txt = text?.toString()?.trim().orEmpty()
                    if (txt.isNotEmpty()) {
                        dispatchPromptFromBar(txt)
                        return@setOnKeyListener true
                    } else {
                        // Allow opening soft keyboard if user explicitly presses OK on empty box
                        val imm = getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager
                        imm?.showSoftInput(this, InputMethodManager.SHOW_IMPLICIT)
                        return@setOnKeyListener true
                    }
                }
                false
            }

            addTextChangedListener(object : TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
                override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
                override fun afterTextChanged(s: Editable?) {
                    mainHandler.removeCallbacks(autoSendRunnable)
                    if (!suppressAutoSendWatcher && prefs.tvAutoSendVoice && !s.isNullOrBlank()) {
                        mainHandler.postDelayed(autoSendRunnable, 1500L)
                    }
                }
            })
        }

        inputRow.addView(
            tvVoicePromptEdit,
            LinearLayout.LayoutParams(0, dp(48), 1f)
        )

        btnFarFieldMic = makeTvButton("🎙️ 远场语音", "#142A3E", "#7DD3FC") {
            triggerFarFieldMic()
        }
        inputRow.addView(
            btnFarFieldMic,
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(46)).apply {
                marginStart = dp(10)
            }
        )

        btnSendPrompt = makeTvButton("🚀 发送", "#0284C7", "#FFFFFF") {
            val txt = tvVoicePromptEdit.text?.toString()?.trim().orEmpty()
            if (txt.isEmpty()) {
                Toast.makeText(this, "请先按住遥控器【语音键】说话或选择快捷胶囊", Toast.LENGTH_SHORT).show()
                focusVoicePromptEdit()
            } else {
                dispatchPromptFromBar(txt)
            }
        }
        inputRow.addView(
            btnSendPrompt,
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(46)).apply {
                marginStart = dp(8)
            }
        )

        dock.addView(
            inputRow,
            LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(8) }
        )

        wrapper.addView(dock)
        return wrapper
    }

    private fun focusVoicePromptEdit() {
        if (splitHudOverlay.visibility == View.VISIBLE || activeDialog != null) return
        tvVoicePromptEdit.post {
            tvVoicePromptEdit.requestFocus()
        }
    }

    private fun renderTargetLabel(): String = when (val t = currentTarget) {
        is VoiceDispatchTarget.NewQuickAsk -> "🎯 当前目标: ${t.label}"
        is VoiceDispatchTarget.ExistingSession -> "🎯 当前目标: [${t.deviceName}] ${t.title.take(18)}"
    }

    private fun renderAutoSendLabel(): String =
        if (prefs.tvAutoSendVoice) "⚡ 语音1.5s自动发: 开" else "⚡ 语音1.5s自动发: 关"

    private fun cycleVoiceTarget() {
        val options = mutableListOf<VoiceDispatchTarget>(
            VoiceDispatchTarget.NewQuickAsk("helium", "medium", "⚡ 新快问 (氦 Med)"),
            VoiceDispatchTarget.NewQuickAsk("neon", "high", "⚡ 新快问 (氖 编码)"),
            VoiceDispatchTarget.NewQuickAsk("carbon", "high", "⚡ 新快问 (碳 旗舰)")
        )
        val activeSessions = latestSnapshot?.sessions?.filter { !it.archived }.orEmpty().take(8)
        for (s in activeSessions) {
            options.add(VoiceDispatchTarget.ExistingSession(s.id, s.deviceId, s.deviceName, s.title))
        }
        val curIdx = options.indexOfFirst { cand ->
            when {
                cand is VoiceDispatchTarget.NewQuickAsk && currentTarget is VoiceDispatchTarget.NewQuickAsk ->
                    cand.family == (currentTarget as VoiceDispatchTarget.NewQuickAsk).family
                cand is VoiceDispatchTarget.ExistingSession && currentTarget is VoiceDispatchTarget.ExistingSession ->
                    cand.convId == (currentTarget as VoiceDispatchTarget.ExistingSession).convId
                else -> false
            }
        }
        currentTarget = options[(curIdx + 1) % options.size]
        btnTargetChip.text = renderTargetLabel()
    }

    private fun handleQuickCapsulePress(token: String, immediateIfEmpty: Boolean) {
        val existing = tvVoicePromptEdit.text?.toString()?.trim().orEmpty()
        if (existing.isEmpty() && immediateIfEmpty) {
            dispatchPromptFromBar(token)
        } else if (existing.isEmpty()) {
            setPromptTextSafely("$token ")
            focusVoicePromptEdit()
            Toast.makeText(this, "已填入 $token ，现在按住遥控器【语音键】说出具体需求即可！", Toast.LENGTH_SHORT).show()
        } else {
            val combined = if (existing.startsWith("/")) existing else "$token $existing"
            dispatchPromptFromBar(combined)
        }
    }

    private fun setPromptTextSafely(value: String) {
        suppressAutoSendWatcher = true
        tvVoicePromptEdit.setText(value)
        tvVoicePromptEdit.setSelection(tvVoicePromptEdit.text.length)
        suppressAutoSendWatcher = false
    }

    private fun dispatchPromptFromBar(rawPrompt: String) {
        val prompt = rawPrompt.trim()
        if (prompt.isEmpty()) return
        mainHandler.removeCallbacks(autoSendRunnable)

        if (!prefs.isHubConfigured) {
            Toast.makeText(this, "请先在右上角「⚙️ 服务器设置」连接后端中枢后再派发指令", Toast.LENGTH_LONG).show()
            showTvServerSetupDialog()
            return
        }

        setPromptTextSafely("")
        val targetSnap = currentTarget
        liveReplyBubble.visibility = View.VISIBLE
        stageHost.setStagePetState("thinking", 0)

        when (targetSnap) {
            is VoiceDispatchTarget.NewQuickAsk -> {
                liveReplyTitle.text = "⚡ 正在创建新会话 (${targetSnap.label}) · 「${prompt.take(36)}」"
                liveReplyBody.text = "✦ 正在派发至在线 AGY 电脑终端并等待回复…"
                ioExecutor.execute {
                    val res = hubClient.sendNewQuickAsk(
                        text = prompt,
                        family = targetSnap.family,
                        effort = targetSnap.effort,
                        useRoleCard = !prompt.startsWith("/")
                    )
                    val ok = res.optBoolean("ok", false)
                    val convId = res.optString("conversationId")
                    val forwardedTo = res.optString("forwardedTo", "AGY 终端")
                    runOnUiThread {
                        if (!ok) {
                            stageHost.setStagePetState("error", 0)
                            liveReplyTitle.text = "⚠️ 发送失败"
                            liveReplyBody.text = res.optString("error", "请确认后端中枢与电脑端 AGY 在线")
                            focusVoicePromptEdit()
                        } else {
                            if (convId.isNotBlank()) {
                                currentTarget = VoiceDispatchTarget.ExistingSession(
                                    convId = convId,
                                    deviceId = "",
                                    deviceName = forwardedTo,
                                    title = prompt.take(24)
                                )
                                btnTargetChip.text = renderTargetLabel()
                                pollLiveReplyForConversation(convId, forwardedTo, prompt)
                            } else {
                                liveReplyBody.text = res.optString("message", "✅ 已成功派发至 $forwardedTo")
                            }
                            focusVoicePromptEdit()
                        }
                    }
                }
            }

            is VoiceDispatchTarget.ExistingSession -> {
                liveReplyTitle.text = "💬 追问 [${targetSnap.deviceName}] ${targetSnap.title.take(22)}"
                liveReplyBody.text = "🧑 你：$prompt\n✦ Antigravity 正在思考执行…"
                ioExecutor.execute {
                    val res = hubClient.sendSessionReply(targetSnap.convId, targetSnap.deviceId.ifBlank { targetSnap.deviceName }, prompt)
                    val ok = res.optBoolean("ok", false)
                    runOnUiThread {
                        if (!ok) {
                            stageHost.setStagePetState("error", 0)
                            liveReplyTitle.text = "⚠️ 会话追问失败"
                            liveReplyBody.text = res.optString("error", "目标设备离线或不可达")
                        } else {
                            pollLiveReplyForConversation(
                                targetSnap.convId,
                                targetSnap.deviceId.ifBlank { targetSnap.deviceName },
                                prompt
                            )
                        }
                        focusVoicePromptEdit()
                    }
                }
            }
        }
    }

    private fun pollLiveReplyForConversation(convId: String, deviceHint: String, sentPrompt: String) {
        ioExecutor.execute {
            val started = System.currentTimeMillis()
            while (System.currentTimeMillis() - started < 45_000L && !isFinishing) {
                try {
                    Thread.sleep(1500L)
                } catch (_: InterruptedException) {
                    return@execute
                }
                val detail = hubClient.fetchSessionThread(convId, deviceHint, fresh = true)
                if (!detail.ok) continue
                val lastAssistant = detail.messages.lastOrNull { it.role == "assistant" }
                val idle = detail.runState == "RUN_STATE_IDLE" || detail.runState == "idle"
                runOnUiThread {
                    if (lastAssistant != null) {
                        liveReplyTitle.text = if (idle) {
                            "🎉 [${detail.deviceName}] ${detail.title.take(24)} · 已回复"
                        } else {
                            "✦ [${detail.deviceName}] ${detail.title.take(24)} · 生成中…"
                        }
                        liveReplyBody.text = lastAssistant.text.take(240)
                    }
                }
                if (idle && lastAssistant != null && lastAssistant.text != sentPrompt) {
                    runOnUiThread {
                        applyTvStageStateWithGuards("celebrate", 0)
                    }
                    refreshSnapshotAsync(updateHud = false)
                    return@execute
                }
            }
        }
    }

    // =========================================================================
    // D-Pad Remote-Friendly Split HUD (`📋 会话&额度看板`)
    // =========================================================================

    private fun buildSplitHudOverlay(): FrameLayout {
        val overlay = FrameLayout(this).apply {
            setBackgroundColor(Color.parseColor("#E6030813"))
            isClickable = true
            setPadding(dp(26), dp(20), dp(26), dp(20))
        }

        val rootCol = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
        }

        // Top Header Row
        val header = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        val titleBlock = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
        }
        val titleRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        val hTitle = TextView(this).apply {
            text = "⚡ AGY 全设备实时额度 & 会话操控大屏看板"
            setTextColor(Color.parseColor("#F8FAFC"))
            textSize = 20f
            typeface = Typeface.DEFAULT_BOLD
        }
        hudPlanBadge = TextView(this).apply {
            text = "✦ ULTRA"
            visibility = View.GONE
            setTextColor(Color.parseColor("#FEF08A"))
            textSize = 12f
            typeface = Typeface.DEFAULT_BOLD
            setPadding(dp(10), dp(3), dp(10), dp(3))
            background = makeGlassDrawable("#55D97706", "#CCFDE047", 999)
        }
        titleRow.addView(hTitle)
        titleRow.addView(
            hudPlanBadge,
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                marginStart = dp(10)
            }
        )
        hudPlanText = TextView(this).apply {
            text = "方向键 ↑↓←→ 导航 · OK 选择 · 返回键 BACK 回到 3D 舞台"
            setTextColor(Color.parseColor("#7DD3FC"))
            textSize = 12.5f
        }
        titleBlock.addView(titleRow)
        titleBlock.addView(hudPlanText)
        header.addView(titleBlock, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))

        val btnRefresh = makeTvButton("🔄 立即刷新", "#16253D", "#BAE6FD") {
            refreshSnapshotAsync(updateHud = true)
        }
        val btnClose = makeTvButton("✕ 返回舞台 (BACK)", "#1E293B", "#F8FAFC") {
            closeSplitHud()
        }
        header.addView(btnRefresh, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(42)))
        header.addView(
            btnClose,
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(42)).apply {
                marginStart = dp(10)
            }
        )
        rootCol.addView(header)

        // Quotas Strip (`Weekly` & `5h`)
        hudQuotasContainer = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(0, dp(10), 0, dp(10))
        }
        rootCol.addView(
            hudQuotasContainer,
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
        )

        // Split Body: Left Sessions List (44%) + Right Live Conversation Thread (56%)
        val splitRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
        }

        // Left Pane
        val leftPane = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(14), dp(12), dp(14), dp(12))
            background = makeGlassDrawable("#CC091324", "#3338BDF8", 16)
        }

        val filterBar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        btnTabActive = makeTvCapsuleButton("💬 活跃 (0)", "#0284C7", "#FFFFFF") {
            hudArchiveMode = false
            renderHudLists()
        }
        btnTabArchived = makeTvCapsuleButton("📦 已归档 (0)", "#152238", "#CBD5E1") {
            hudArchiveMode = true
            renderHudLists()
        }
        btnCycleDevice = makeTvCapsuleButton("🌐 全部设备", "#152238", "#7DD3FC") {
            cycleHudDeviceFilter()
        }
        filterBar.addView(btnTabActive, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(36)))
        filterBar.addView(
            btnTabArchived,
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(36)).apply { marginStart = dp(6) }
        )
        filterBar.addView(
            btnCycleDevice,
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(36)).apply { marginStart = dp(6) }
        )
        leftPane.addView(filterBar)

        val sessionScroll = ScrollView(this).apply {
            isFocusable = false
        }
        hudSessionListContainer = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(0, dp(8), 0, dp(4))
        }
        sessionScroll.addView(hudSessionListContainer)
        leftPane.addView(
            sessionScroll,
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f).apply { topMargin = dp(6) }
        )

        splitRow.addView(leftPane, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 0.44f))

        // Right Pane
        val rightPane = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(12), dp(16), dp(12))
            background = makeGlassDrawable("#CC091324", "#332DD4BF", 16)
        }

        hudThreadHeaderTitle = TextView(this).apply {
            text = "请在左侧选择一个会话查看消息详情"
            setTextColor(Color.parseColor("#F8FAFC"))
            textSize = 17f
            typeface = Typeface.DEFAULT_BOLD
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
        }
        hudThreadHeaderMeta = TextView(this).apply {
            text = "支持一键设为底部遥控器语音栏目标、继续执行、/compact、归档与二次确认删除"
            setTextColor(Color.parseColor("#94A3B8"))
            textSize = 12.5f
            setPadding(0, dp(2), 0, dp(8))
        }
        rightPane.addView(hudThreadHeaderTitle)
        rightPane.addView(hudThreadHeaderMeta)

        hudThreadScroll = ScrollView(this).apply {
            isFocusable = true
        }
        hudThreadMessagesContainer = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
        }
        hudThreadScroll.addView(hudThreadMessagesContainer)
        rightPane.addView(
            hudThreadScroll,
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f)
        )

        // Bottom Thread Action Buttons
        val actionBar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        btnHudLockTarget = makeTvCapsuleButton("🎯 设为语音目标", "#0284C7", "#FFFFFF") {
            val s = hudSelectedSession ?: return@makeTvCapsuleButton
            currentTarget = VoiceDispatchTarget.ExistingSession(s.id, s.deviceId, s.deviceName, s.title)
            btnTargetChip.text = renderTargetLabel()
            closeSplitHud()
            Toast.makeText(this, "🎯 已锁定 [${s.deviceName}] ${s.title.take(18)}，按住遥控器语音键即可追问！", Toast.LENGTH_LONG).show()
        }
        val btnContinue = makeTvCapsuleButton("▶ 继续", "#0F766E", "#ECFEFF") {
            sendQuickReplyFromHud("继续")
        }
        val btnCompact = makeTvCapsuleButton("🧹 /compact", "#1E293B", "#BAE6FD") {
            sendQuickReplyFromHud("/compact")
        }
        btnHudArchiveToggle = makeTvCapsuleButton("📦 归档", "#1E293B", "#E2E8F0") {
            val s = hudSelectedSession ?: return@makeTvCapsuleButton
            val act = if (s.archived) "unarchive" else "archive"
            performHudManageAction(act, s)
        }
        btnHudDeleteSession = makeTvCapsuleButton("🗑️ 删除", "#3F1520", "#FCA5A5") {
            val s = hudSelectedSession ?: return@makeTvCapsuleButton
            if (pendingDeleteSessionId != s.id) {
                pendingDeleteSessionId = s.id
                updateHudSelectedSessionControls()
                mainHandler.removeCallbacks(resetDeleteConfirmRunnable)
                mainHandler.postDelayed(resetDeleteConfirmRunnable, 3500L)
            } else {
                mainHandler.removeCallbacks(resetDeleteConfirmRunnable)
                pendingDeleteSessionId = null
                performHudManageAction("delete", s)
            }
        }

        listOf(btnHudLockTarget, btnContinue, btnCompact, btnHudArchiveToggle, btnHudDeleteSession)
            .forEachIndexed { idx, btn ->
                actionBar.addView(
                    btn,
                    LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(38)).apply {
                        if (idx > 0) marginStart = dp(7)
                    }
                )
            }

        rightPane.addView(
            actionBar,
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                topMargin = dp(10)
            }
        )

        splitRow.addView(
            rightPane,
            LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 0.56f).apply {
                marginStart = dp(14)
            }
        )

        rootCol.addView(
            splitRow,
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f)
        )
        overlay.addView(
            rootCol,
            FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        )
        return overlay
    }

    private fun openSplitHud() {
        splitHudOverlay.visibility = View.VISIBLE
        renderHudFromSnapshot(latestSnapshot)
        refreshSnapshotAsync(updateHud = true)
        btnTabActive.post { btnTabActive.requestFocus() }
    }

    private fun closeSplitHud() {
        splitHudOverlay.visibility = View.GONE
        pendingDeleteSessionId = null
        focusVoicePromptEdit()
    }

    private fun cycleHudDeviceFilter() {
        val nodes = latestSnapshot?.nodes.orEmpty()
        val ids = listOf("all") + nodes.map { it.id }
        val idx = ids.indexOf(hudDeviceFilterId)
        hudDeviceFilterId = ids[(idx + 1) % ids.size]
        val label = if (hudDeviceFilterId == "all") {
            "🌐 全部设备"
        } else {
            "🖥️ " + (nodes.firstOrNull { it.id == hudDeviceFilterId }?.name ?: hudDeviceFilterId)
        }
        btnCycleDevice.text = label
        renderHudLists()
    }

    private fun renderHudFromSnapshot(snap: HubDashboardSnapshot?) {
        if (snap == null || !snap.hubConnected) {
            hudPlanBadge.visibility = View.GONE
            hudPlanText.text = if (!prefs.isHubConfigured) {
                "当前处于离线全息舞台模式 · 点击右上角「⚙️ 服务器设置」连接后端中枢即可同步多设备额度与会话"
            } else {
                "正在连接中枢 (${prefs.hubUrl}) … ${snap?.error.orEmpty()}"
            }
            hudQuotasContainer.removeAllViews()
            hudSessionListContainer.removeAllViews()
            val empty = TextView(this).apply {
                text = "暂未连接后端中枢服务器"
                setTextColor(Color.parseColor("#94A3B8"))
                textSize = 15f
                setPadding(dp(8), dp(16), dp(8), dp(16))
            }
            hudSessionListContainer.addView(empty)
            return
        }

        val onlineCount = snap.nodes.count { it.online }
        val rawPlan = snap.planName?.trim()?.takeIf { it.isNotEmpty() }
        val isUltra = rawPlan?.contains("ultra", ignoreCase = true) == true
        if (rawPlan != null) {
            hudPlanBadge.visibility = View.VISIBLE
            hudPlanBadge.text = if (isUltra) "✦ ULTRA" else rawPlan
            hudPlanBadge.setTextColor(Color.parseColor(if (isUltra) "#FEF08A" else "#5EEAD4"))
            hudPlanBadge.background = makeGlassDrawable(
                if (isUltra) "#55D97706" else "#330D9488",
                if (isUltra) "#CCFDE047" else "#882DD4BF",
                999
            )
        } else {
            hudPlanBadge.visibility = View.GONE
        }
        val planPart = rawPlan?.let {
            if (isUltra) "✦ ULTRA ($it) · " else "套餐: $it · "
        }.orEmpty()
        val donorPart = snap.quotaSourceDevice?.let { "额度来源: $it · " }.orEmpty()
        hudPlanText.text = "${planPart}${donorPart}${onlineCount}台 AGY 设备在线"

        // Render Quotas Cards
        hudQuotasContainer.removeAllViews()
        for ((gIdx, grp) in snap.quotaGroups.take(3).withIndex()) {
            val card = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(dp(12), dp(8), dp(12), dp(8))
                background = makeGlassDrawable("#AA0F1C33", "#3338BDF8", 12)
            }
            val title = TextView(this).apply {
                text = "${grp.title} ${grp.zhSubtitle}".trim()
                setTextColor(Color.parseColor("#E0F2FE"))
                textSize = 13f
                typeface = Typeface.DEFAULT_BOLD
            }
            card.addView(title)

            for (b in grp.buckets.take(2)) {
                val row = LinearLayout(this).apply {
                    orientation = LinearLayout.HORIZONTAL
                    gravity = Gravity.CENTER_VERTICAL
                    setPadding(0, dp(4), 0, 0)
                }
                val lbl = TextView(this).apply {
                    text = "${b.shortLabel} ${b.zhLabel}".trim()
                    setTextColor(Color.parseColor("#CBD5E1"))
                    textSize = 11.5f
                }
                val bar = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
                    max = 100
                    progress = b.remainingPercent
                    progressDrawable.setTint(
                        when (b.tier) {
                            "low" -> Color.parseColor("#F87171")
                            "medium" -> Color.parseColor("#FBBF24")
                            else -> Color.parseColor("#2DD4BF")
                        }
                    )
                }
                val pct = TextView(this).apply {
                    text = "${b.remainingPercent}%"
                    setTextColor(Color.parseColor("#5EEAD4"))
                    textSize = 12f
                    typeface = Typeface.DEFAULT_BOLD
                    setPadding(dp(6), 0, 0, 0)
                }
                row.addView(lbl, LinearLayout.LayoutParams(dp(105), ViewGroup.LayoutParams.WRAP_CONTENT))
                row.addView(bar, LinearLayout.LayoutParams(0, dp(8), 1f))
                row.addView(pct)
                card.addView(row)
            }

            hudQuotasContainer.addView(
                card,
                LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                    if (gIdx > 0) marginStart = dp(10)
                }
            )
        }

        renderHudLists()
    }

    private fun renderHudLists() {
        val snap = latestSnapshot ?: return
        val deviceScoped = if (hudDeviceFilterId == "all") {
            snap.sessions
        } else {
            snap.sessions.filter { it.deviceId == hudDeviceFilterId }
        }
        val actCount = deviceScoped.count { !it.archived }
        val archCount = deviceScoped.count { it.archived }

        btnTabActive.text = "💬 活跃 ($actCount)"
        btnTabArchived.text = "📦 已归档 ($archCount)"
        btnTabActive.background = makeFocusAwareButtonDrawable(
            baseHex = if (!hudArchiveMode) "#0284C7" else "#152238",
            focused = btnTabActive.isFocused
        )
        btnTabArchived.background = makeFocusAwareButtonDrawable(
            baseHex = if (hudArchiveMode) "#B45309" else "#152238",
            focused = btnTabArchived.isFocused
        )

        val filtered = deviceScoped.filter { it.archived == hudArchiveMode }
        hudSessionListContainer.removeAllViews()

        if (filtered.isEmpty()) {
            hudSessionListContainer.addView(TextView(this).apply {
                text = if (hudArchiveMode) "当前筛选设备暂无已归档会话" else "当前筛选设备暂无活跃会话"
                setTextColor(Color.parseColor("#94A3B8"))
                textSize = 14f
                setPadding(dp(8), dp(18), dp(8), dp(18))
            })
            return
        }

        if (hudSelectedSession == null || filtered.none { it.id == hudSelectedSession?.id }) {
            selectHudSession(filtered.first())
        }

        for (s in filtered) {
            val isSelected = hudSelectedSession?.id == s.id
            val card = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                isFocusable = true
                isClickable = true
                setPadding(dp(12), dp(10), dp(12), dp(10))
                val baseBg = if (isSelected) "#2638BDF8" else "#141E33"
                background = makeFocusAwareButtonDrawable(baseBg, focused = false, radiusDp = 12)
                setOnFocusChangeListener { v, hasFocus ->
                    v.background = makeFocusAwareButtonDrawable(
                        if (hudSelectedSession?.id == s.id) "#2E38BDF8" else "#141E33",
                        focused = hasFocus,
                        radiusDp = 12
                    )
                    v.animate()
                        .scaleX(if (hasFocus) 1.025f else 1f)
                        .scaleY(if (hasFocus) 1.025f else 1f)
                        .setDuration(120)
                        .start()
                }
                setOnClickListener {
                    selectHudSession(s)
                }
            }

            // Prominent Device Ownership Badge + State Row
            val badgeRow = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
            }
            val isServer = s.deviceName.contains("ai196", true) || s.deviceName.contains("服务器")
            val devBadge = TextView(this).apply {
                text = "${if (isServer) "🖥️" else "💻"} ${s.deviceName}"
                setTextColor(Color.parseColor(if (isServer) "#67E8F9" else "#6EE7B7"))
                textSize = 11.5f
                typeface = Typeface.DEFAULT_BOLD
                setPadding(dp(7), dp(2), dp(7), dp(2))
                background = makeGlassDrawable(
                    if (isServer) "#2206B6D4" else "#2210B981",
                    if (isServer) "#5506B6D4" else "#5510B981",
                    6
                )
            }
            badgeRow.addView(devBadge)

            if (s.archived) {
                val archTag = TextView(this).apply {
                    text = "📦 已归档"
                    setTextColor(Color.parseColor("#FDE047"))
                    textSize = 11f
                    setPadding(dp(7), dp(2), dp(7), dp(2))
                    background = makeGlassDrawable("#33D97706", "#66F59E0B", 6)
                }
                badgeRow.addView(
                    archTag,
                    LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                        marginStart = dp(6)
                    }
                )
            }

            val stateView = TextView(this).apply {
                text = "${s.activityIcon} ${s.activityLabel}"
                setTextColor(
                    when (s.activityState) {
                        "error" -> Color.parseColor("#FCA5A5")
                        "waiting_input" -> Color.parseColor("#FDE047")
                        "thinking", "working", "subagents" -> Color.parseColor("#7DD3FC")
                        else -> Color.parseColor("#94A3B8")
                    }
                )
                textSize = 12f
                gravity = Gravity.END
            }
            badgeRow.addView(stateView, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
            card.addView(badgeRow)

            val titleTv = TextView(this).apply {
                text = s.title
                setTextColor(Color.parseColor("#F8FAFC"))
                textSize = 15f
                typeface = Typeface.DEFAULT_BOLD
                maxLines = 1
                ellipsize = TextUtils.TruncateAt.END
                setPadding(0, dp(5), 0, 0)
            }
            card.addView(titleTv)

            if (s.summary.isNotBlank()) {
                val sumTv = TextView(this).apply {
                    text = s.summary
                    setTextColor(Color.parseColor("#94A3B8"))
                    textSize = 12f
                    maxLines = 1
                    ellipsize = TextUtils.TruncateAt.END
                }
                card.addView(sumTv)
            }

            hudSessionListContainer.addView(
                card,
                LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                    bottomMargin = dp(8)
                }
            )
        }
        updateHudSelectedSessionControls()
    }

    private fun selectHudSession(session: HubSessionItem) {
        hudSelectedSession = session
        pendingDeleteSessionId = null
        hudThreadHeaderTitle.text = "[${session.deviceName}] ${session.title}"
        hudThreadHeaderMeta.text = "${session.activityIcon} ${session.activityLabel} · 正在同步最近对话记录…"
        updateHudSelectedSessionControls()

        ioExecutor.execute {
            val detail = hubClient.fetchSessionThread(session.id, session.deviceId, fresh = true)
            runOnUiThread {
                if (hudSelectedSession?.id == session.id) {
                    renderHudThreadMessages(session, detail)
                }
            }
        }
    }

    private fun renderHudThreadMessages(session: HubSessionItem, detail: HubThreadDetail) {
        hudThreadHeaderMeta.text =
            "归属设备: ${session.deviceName} · 状态: ${session.activityIcon} ${session.activityLabel} · 共 ${detail.messages.size} 条最近消息"
        hudThreadMessagesContainer.removeAllViews()

        if (detail.messages.isEmpty()) {
            hudThreadMessagesContainer.addView(TextView(this).apply {
                text = "暂无消息气泡，可点击下方「🎯 设为语音目标」后使用遥控器语音追问。"
                setTextColor(Color.parseColor("#94A3B8"))
                textSize = 14f
                setPadding(dp(6), dp(14), dp(6), dp(14))
            })
            return
        }

        for (m in detail.messages.takeLast(16)) {
            val isUser = m.role == "user"
            val bubble = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(dp(12), dp(8), dp(12), dp(8))
                background = makeGlassDrawable(
                    if (isUser) "#260284C7" else "#1E1E2E42",
                    if (isUser) "#5538BDF8" else "#3394A3B8",
                    12
                )
            }
            val roleTv = TextView(this).apply {
                text = if (isUser) "🧑 你" else "🤖 Antigravity"
                setTextColor(Color.parseColor(if (isUser) "#7DD3FC" else "#5EEAD4"))
                textSize = 11.5f
                typeface = Typeface.DEFAULT_BOLD
            }
            val bodyTv = TextView(this).apply {
                text = m.text
                setTextColor(Color.parseColor("#F1F5F9"))
                textSize = 14f
                setPadding(0, dp(3), 0, 0)
            }
            bubble.addView(roleTv)
            bubble.addView(bodyTv)
            hudThreadMessagesContainer.addView(
                bubble,
                LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                    bottomMargin = dp(8)
                }
            )
        }
        hudThreadScroll.post { hudThreadScroll.fullScroll(View.FOCUS_DOWN) }
    }

    private fun updateHudSelectedSessionControls() {
        val s = hudSelectedSession
        val enabled = s != null
        btnHudLockTarget.isEnabled = enabled
        btnHudArchiveToggle.isEnabled = enabled
        btnHudDeleteSession.isEnabled = enabled
        if (s != null) {
            btnHudArchiveToggle.text = if (s.archived) "↩️ 恢复活跃" else "📦 归档"
            val confirming = pendingDeleteSessionId == s.id
            btnHudDeleteSession.text = if (confirming) "⚠️ 确认删除? 再按OK" else "🗑️ 删除"
            btnHudDeleteSession.background = makeFocusAwareButtonDrawable(
                baseHex = if (confirming) "#DC2626" else "#3F1520",
                focused = btnHudDeleteSession.isFocused
            )
        }
    }

    private fun sendQuickReplyFromHud(text: String) {
        val s = hudSelectedSession ?: return
        Toast.makeText(this, "正在向 [${s.deviceName}] 发送「$text」…", Toast.LENGTH_SHORT).show()
        ioExecutor.execute {
            val res = hubClient.sendSessionReply(s.id, s.deviceId, text)
            val detail = hubClient.fetchSessionThread(s.id, s.deviceId, fresh = true)
            runOnUiThread {
                if (res.optBoolean("ok", false)) {
                    Toast.makeText(this, "✅ 已发送至 ${s.deviceName}", Toast.LENGTH_SHORT).show()
                    renderHudThreadMessages(s, detail)
                } else {
                    Toast.makeText(this, "⚠️ 发送失败: ${res.optString("error")}", Toast.LENGTH_LONG).show()
                }
            }
        }
    }

    private fun performHudManageAction(action: String, session: HubSessionItem) {
        ioExecutor.execute {
            val res = hubClient.manageSession(action, session.id, session.deviceId)
            val snap = hubClient.fetchDashboardSnapshot()
            latestSnapshot = snap
            runOnUiThread {
                if (res.optBoolean("ok", false)) {
                    val verb = when (action) {
                        "delete" -> "🗑️ 已删除会话"
                        "archive" -> "📦 已归档会话"
                        else -> "↩️ 已恢复会话"
                    }
                    Toast.makeText(this, "$verb「${session.title.take(18)}」", Toast.LENGTH_SHORT).show()
                    if (action == "delete" && hudSelectedSession?.id == session.id) {
                        hudSelectedSession = null
                    }
                    renderHudFromSnapshot(snap)
                } else {
                    Toast.makeText(this, "操作失败: ${res.optString("error")}", Toast.LENGTH_LONG).show()
                }
            }
        }
    }

    // =========================================================================
    // TV Audio Loopback, Far-Field Speech & D-Pad Character / Server Modals
    // =========================================================================

    private fun toggleTvAudioSpectrum() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            if (HoloAudioCaptureBus.isCapturing) {
                startService(Intent(this, TvAudioCaptureService::class.java).apply {
                    action = TvAudioCaptureService.ACTION_STOP
                })
                Toast.makeText(this, "⏹️ 已停止电视系统内录频谱", Toast.LENGTH_SHORT).show()
            } else {
                val mpm = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as? MediaProjectionManager
                if (mpm != null) {
                    mediaProjectionLauncher.launch(mpm.createScreenCaptureIntent())
                }
            }
        } else {
            // Clean fallback for Android 8.0 / 9.0 (API 26-28) TVs before AudioPlaybackCapture existed
            demoChordActiveOnFallback = !demoChordActiveOnFallback
            if (demoChordActiveOnFallback) {
                stageHost.evalJs("window.__webHoloStage&&window.__webHoloStage.getAudioEngine().startDemoChord(true);")
                btnTopAudio.text = "⏹️ 停止试听"
                Toast.makeText(this, "🎹 当前系统低于 Android 10，已开启内置 128段全频和弦激光频谱", Toast.LENGTH_LONG).show()
            } else {
                stageHost.evalJs("window.__webHoloStage&&window.__webHoloStage.getAudioEngine().stopDemoChord();")
                btnTopAudio.text = "🎵 电视频谱"
            }
        }
    }

    private fun triggerFarFieldMic() {
        if (speechHelper.isListening) {
            speechHelper.stopListening()
            btnFarFieldMic.text = "🎙️ 远场语音"
            return
        }
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) !=
            PackageManager.PERMISSION_GRANTED
        ) {
            micPermissionLauncher.launch(Manifest.permission.RECORD_AUDIO)
            return
        }
        startFarFieldSpeechDictation()
    }

    private fun startFarFieldSpeechDictation() {
        speechHelper.startListening(object : NativeSpeechHelper.Callback {
            override fun onListeningStarted() {
                btnFarFieldMic.text = "🔴 正在聆听…"
                Toast.makeText(this@TvMainActivity, "🎙️ 远场麦克风已开启，请直接说话…", Toast.LENGTH_SHORT).show()
            }

            override fun onPartialText(partial: String) {
                setPromptTextSafely(partial)
            }

            override fun onFinalText(finalText: String) {
                btnFarFieldMic.text = "🎙️ 远场语音"
                setPromptTextSafely(finalText)
                focusVoicePromptEdit()
                if (prefs.tvAutoSendVoice) {
                    mainHandler.postDelayed(autoSendRunnable, 800L)
                }
            }

            override fun onError(message: String) {
                btnFarFieldMic.text = "🎙️ 远场语音"
                Toast.makeText(this@TvMainActivity, "$message（可直接按住蓝牙遥控器【语音键】输入）", Toast.LENGTH_LONG).show()
                focusVoicePromptEdit()
            }
        })
    }

    private fun showCharacterAndStageDialog() {
        activeDialog?.dismiss()
        val dialog = Dialog(this)
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE)
        dialog.window?.setBackgroundDrawable(makeGlassDrawable("#F0081122", "#6638BDF8", 20))

        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(24), dp(20), dp(24), dp(20))
        }
        box.addView(TextView(this).apply {
            text = "👗 4K 全息角色切换与舞台灯光预设 (遥控器 ↑↓←→ 选择)"
            setTextColor(Color.parseColor("#F8FAFC"))
            textSize = 18f
            typeface = Typeface.DEFAULT_BOLD
            setPadding(0, 0, 0, dp(12))
        })

        val modelsBox = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
        }
        val defaultBtn = makeTvButton("✨ 流萤 3.0 (内置高精 PMX 模型)", "#0F2942", "#7DD3FC") {
            stageHost.selectCharacterOnStage("firefly-3-0")
            dialog.dismiss()
        }
        modelsBox.addView(defaultBtn, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(42)))
        box.addView(modelsBox)

        // Fetch any additional Hub-hosted .pmx / .vrm characters asynchronously
        if (prefs.isHubConfigured) {
            ioExecutor.execute {
                val res = hubClient.proxyRequest("GET", "/api/web-models")
                if (res.statusCode in 200..299) {
                    val models = try {
                        JSONObject(String(res.bodyBytes, Charsets.UTF_8)).optJSONArray("models") ?: JSONArray()
                    } catch (_: Throwable) {
                        JSONArray()
                    }
                    runOnUiThread {
                        if (!dialog.isShowing) return@runOnUiThread
                        for (i in 0 until models.length()) {
                            val m = models.optJSONObject(i) ?: continue
                            val slug = m.optString("slug")
                            if (slug.isBlank() || slug == "firefly-3-0") continue
                            val name = m.optString("fullName").ifBlank { m.optString("name", slug) }
                            val b = makeTvButton("🌟 $name", "#152238", "#E2E8F0") {
                                stageHost.selectCharacterOnStage(slug)
                                dialog.dismiss()
                            }
                            modelsBox.addView(
                                b,
                                LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(42)).apply {
                                    topMargin = dp(6)
                                }
                            )
                        }
                    }
                }
            }
        }

        val stageTogglesTitle = TextView(this).apply {
            text = "🎛️ 舞台显示开关 (角色模型 / 角色脚下底座 / 展柜边框)"
            setTextColor(Color.parseColor("#CBD5E1"))
            textSize = 14f
            setPadding(0, dp(14), 0, dp(8))
        }
        box.addView(stageTogglesTitle)

        val stageTogglesRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
        }

        lateinit var btnTogglePedestal: Button
        lateinit var btnToggleChar: Button
        lateinit var btnToggleDiorama: Button

        fun renderPedestalLabel(on: Boolean): String = if (on) "💿 角色底座: 开" else "💿 角色底座: 关"
        fun renderCharLabel(on: Boolean): String = if (on) "👤 角色模型: 开" else "👤 角色模型: 关"
        fun renderDioramaLabel(on: Boolean): String = if (on) "💠 展柜边框: 开" else "💠 展柜边框: 关"

        btnTogglePedestal = makeTvCapsuleButton(
            renderPedestalLabel(prefs.pedestalVisible),
            "#112E38",
            "#5EEAD4"
        ) {
            val next = !prefs.pedestalVisible
            prefs.pedestalVisible = next
            btnTogglePedestal.text = renderPedestalLabel(next)
            stageHost.updateStagePreferencesJson("""{"pedestalVisible":$next}""")
            Toast.makeText(
                this,
                if (next) "💿 已显示角色脚下底座" else "💿 已隐藏角色脚下底座",
                Toast.LENGTH_SHORT
            ).show()
        }

        btnToggleChar = makeTvCapsuleButton(
            renderCharLabel(prefs.characterVisible),
            "#16253D",
            "#E2E8F0"
        ) {
            val next = !prefs.characterVisible
            prefs.characterVisible = next
            btnToggleChar.text = renderCharLabel(next)
            stageHost.updateStagePreferencesJson("""{"characterVisible":$next}""")
            Toast.makeText(
                this,
                if (next) "👤 已显示 3D 角色模型" else "👤 已隐藏 3D 角色模型",
                Toast.LENGTH_SHORT
            ).show()
        }

        btnToggleDiorama = makeTvCapsuleButton(
            renderDioramaLabel(prefs.dioramaEnabled),
            "#16253D",
            "#E2E8F0"
        ) {
            val next = !prefs.dioramaEnabled
            prefs.dioramaEnabled = next
            btnToggleDiorama.text = renderDioramaLabel(next)
            stageHost.updateStagePreferencesJson("""{"dioramaEnabled":$next}""")
            Toast.makeText(
                this,
                if (next) "💠 已开启 3D 展柜透视框" else "💠 已关闭 3D 展柜透视框",
                Toast.LENGTH_SHORT
            ).show()
        }

        listOf(btnTogglePedestal, btnToggleChar, btnToggleDiorama).forEachIndexed { idx, b ->
            stageTogglesRow.addView(
                b,
                LinearLayout.LayoutParams(0, dp(40), 1f).apply {
                    if (idx > 0) marginStart = dp(8)
                }
            )
        }
        box.addView(stageTogglesRow)

        stageHost.webView.evaluateJavascript(
            "(function(){var st=window.__agyWebApp&&window.__agyWebApp.getState&&window.__agyWebApp.getState().stage;return st?JSON.stringify({pedestalVisible:st.pedestalVisible!==false,characterVisible:st.characterVisible!==false,dioramaEnabled:st.dioramaEnabled!==false}):'';})()"
        ) { rawJson ->
            try {
                val unquoted = org.json.JSONTokener(rawJson ?: "").nextValue() as? String ?: return@evaluateJavascript
                if (unquoted.isBlank()) return@evaluateJavascript
                val obj = JSONObject(unquoted)
                val pVis = obj.optBoolean("pedestalVisible", prefs.pedestalVisible)
                val cVis = obj.optBoolean("characterVisible", prefs.characterVisible)
                val dVis = obj.optBoolean("dioramaEnabled", prefs.dioramaEnabled)
                prefs.pedestalVisible = pVis
                prefs.characterVisible = cVis
                prefs.dioramaEnabled = dVis
                if (dialog.isShowing) {
                    btnTogglePedestal.text = renderPedestalLabel(pVis)
                    btnToggleChar.text = renderCharLabel(cVis)
                    btnToggleDiorama.text = renderDioramaLabel(dVis)
                }
            } catch (_: Throwable) {
            }
        }

        val lightTitle = TextView(this).apply {
            text = "💡 摄影棚灯光预设 & 激光频谱"
            setTextColor(Color.parseColor("#CBD5E1"))
            textSize = 14f
            setPadding(0, dp(14), 0, dp(8))
        }
        box.addView(lightTitle)

        val lightRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
        }
        val presets = listOf(
            "星铁柔光" to "hsr-figurine",
            "蜜桃暖肤" to "warm-skin",
            "冷暖影棚" to "cool-warm-studio",
            "深空轮廓" to "deep-space-rim"
        )
        presets.forEachIndexed { idx, (label, id) ->
            val b = makeTvCapsuleButton(label, "#16253D", "#BAE6FD") {
                stageHost.updateStagePreferencesJson("""{"lightingPreset":"$id"}""")
                Toast.makeText(this, "💡 已切换灯光：$label", Toast.LENGTH_SHORT).show()
            }
            lightRow.addView(
                b,
                LinearLayout.LayoutParams(0, dp(40), 1f).apply {
                    if (idx > 0) marginStart = dp(8)
                }
            )
        }
        box.addView(lightRow)

        val closeBtn = makeTvButton("返回 4K 舞台", "#1E293B", "#F8FAFC") {
            dialog.dismiss()
        }
        box.addView(
            closeBtn,
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(42)).apply { topMargin = dp(14) }
        )

        dialog.setContentView(box)
        dialog.setOnDismissListener {
            activeDialog = null
            focusVoicePromptEdit()
        }
        dialog.window?.setLayout(dp(580), ViewGroup.LayoutParams.WRAP_CONTENT)
        activeDialog = dialog
        dialog.show()
        defaultBtn.post { defaultBtn.requestFocus() }
    }

    private fun showTvServerSetupDialog() {
        activeDialog?.dismiss()
        val dialog = Dialog(this)
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE)
        dialog.window?.setBackgroundDrawable(makeGlassDrawable("#F2081122", "#6638BDF8", 20))

        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(24), dp(20), dp(24), dp(20))
        }

        box.addView(TextView(this).apply {
            text = "⚙️ 中枢服务器连接与离线全息舞台模式"
            setTextColor(Color.parseColor("#F8FAFC"))
            textSize = 18.5f
            typeface = Typeface.DEFAULT_BOLD
        })
        box.addView(TextView(this).apply {
            text = "电视端自身不运行 AGY。填入你的中枢服务器地址（支持局域网/隧道自签 HTTPS 证书自动 TOFU 信任）即可用红米蓝牙遥控器语音操控所有电脑会话；未连接时可作为纯离线 4K 3D 手办与电视音乐内录频谱使用。"
            setTextColor(Color.parseColor("#94A3B8"))
            textSize = 13f
            setPadding(0, dp(6), 0, dp(12))
        })

        val urlEdit = EditText(this).apply {
            hint = "中枢地址，例如 https://your-hub-host:19541"
            setHintTextColor(Color.parseColor("#64748B"))
            setText(prefs.hubUrl)
            setTextColor(Color.parseColor("#FFFFFF"))
            textSize = 15f
            setSingleLine(true)
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            setPadding(dp(14), dp(10), dp(14), dp(10))
            background = makeEditFocusDrawable(false)
            setOnFocusChangeListener { v, hasFocus -> v.background = makeEditFocusDrawable(hasFocus) }
        }
        box.addView(urlEdit, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(46)))

        val pinEdit = EditText(this).apply {
            hint = "访问 PIN 密钥 (X-Remote-Pin)"
            setHintTextColor(Color.parseColor("#64748B"))
            setText(prefs.hubPin)
            setTextColor(Color.parseColor("#FFFFFF"))
            textSize = 15f
            setSingleLine(true)
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
            setPadding(dp(14), dp(10), dp(14), dp(10))
            background = makeEditFocusDrawable(false)
            setOnFocusChangeListener { v, hasFocus -> v.background = makeEditFocusDrawable(hasFocus) }
        }
        box.addView(
            pinEdit,
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(46)).apply { topMargin = dp(10) }
        )

        val statusTv = TextView(this).apply {
            val host = prefs.configuredHubHost()
            val fp = prefs.getTrustedCertSha256(host)
            text = if (prefs.isHubConfigured) {
                "当前已配置: ${prefs.hubUrl}" + if (fp.isNotBlank()) " (已信任证书 ${fp.take(20)}…)" else ""
            } else {
                "当前模式: 🎵 离线全息舞台模式"
            }
            setTextColor(Color.parseColor("#7DD3FC"))
            textSize = 13f
            setPadding(0, dp(10), 0, dp(10))
        }
        box.addView(statusTv)

        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
        }
        val btnSave = makeTvButton("🔍 测试连接并启用", "#0284C7", "#FFFFFF") {
            val u = urlEdit.text.toString().trim()
            val p = pinEdit.text.toString().trim()
            statusTv.text = "⏳ 正在握手并校验自签 TLS 证书与 PIN…"
            ioExecutor.execute {
                val res = hubClient.testHubConnection(u, p, resetTofuFirst = false)
                runOnUiThread {
                    if (res.ok) {
                        prefs.hubUrl = res.resolvedUrl
                        prefs.hubPin = p
                        prefs.standaloneOfflineMode = false
                        stageHost.evalJs("localStorage.setItem('agy_mobile_remote_pin', ${JSONObject.quote(p)});")
                        stageHost.syncConnectionConfigToJs()
                        refreshSnapshotAsync(updateHud = true)
                        Toast.makeText(
                            this,
                            "✅ 已连通中枢（${res.onlineNodeCount}台设备在线 · ${res.sessionCount}个会话）",
                            Toast.LENGTH_LONG
                        ).show()
                        dialog.dismiss()
                    } else {
                        statusTv.setTextColor(Color.parseColor("#FCA5A5"))
                        statusTv.text = "⚠️ 连接失败：${res.error}"
                    }
                }
            }
        }
        val btnOffline = makeTvButton("🎵 离线全息舞台模式", "#0F766E", "#ECFEFF") {
            prefs.standaloneOfflineMode = true
            stageHost.syncConnectionConfigToJs()
            refreshTopStatusBanner()
            dialog.dismiss()
        }
        val btnResetCert = makeTvButton("🔄 重置证书信任", "#334155", "#E2E8F0") {
            prefs.clearAllTrustedCerts()
            statusTv.setTextColor(Color.parseColor("#FDE047"))
            statusTv.text = "✅ 已清除证书缓存，点击「测试连接并启用」即可信任新证书"
        }
        val btnCancel = makeTvButton("关闭", "#1E293B", "#CBD5E1") {
            dialog.dismiss()
        }

        listOf(btnSave, btnOffline, btnResetCert, btnCancel).forEachIndexed { idx, b ->
            row.addView(
                b,
                LinearLayout.LayoutParams(0, dp(44), 1f).apply {
                    if (idx > 0) marginStart = dp(8)
                }
            )
        }
        box.addView(row)

        dialog.setContentView(box)
        dialog.setOnDismissListener {
            activeDialog = null
            focusVoicePromptEdit()
        }
        dialog.window?.setLayout(dp(660), ViewGroup.LayoutParams.WRAP_CONTENT)
        activeDialog = dialog
        dialog.show()
        urlEdit.post { urlEdit.requestFocus() }
    }

    // =========================================================================
    // Background Hub Sync & D-Pad High-Visibility Styling Helpers
    // =========================================================================

    private fun startBackgroundHubPolling() {
        val sched = Executors.newSingleThreadScheduledExecutor { r ->
            Thread(r, "KemiHoloTV-HubSync").apply { isDaemon = true }
        }
        pollScheduler = sched
        sched.scheduleWithFixedDelay({
            refreshSnapshotAsync(updateHud = splitHudOverlay.visibility == View.VISIBLE)
        }, 1, 4, TimeUnit.SECONDS)
    }

    private fun applyTvStageStateWithGuards(candidateState: String, totalSubagents: Int) {
        val now = android.os.SystemClock.elapsedRealtime()
        var effective = candidateState

        // 1. Sticky waiting_input against brief 0.2s-2.5s parallel update_focus flickers
        if (effective == "waiting_input") {
            if (tvStageState != "waiting_input") {
                tvWaitingStickyUntilMs = now + 2800L
            }
        } else if (tvStageState == "waiting_input" && now < tvWaitingStickyUntilMs &&
            (effective == "thinking" || effective == "working" || effective == "subagents")
        ) {
            effective = "waiting_input"
        } else {
            tvWaitingStickyUntilMs = 0L
        }

        // 2. Auto-expire celebrate -> idle after 5.5s
        if (effective == "celebrate") {
            if (tvCelebrateEnteredAtMs == 0L) {
                tvCelebrateEnteredAtMs = now
                mainHandler.removeCallbacks(expireTvCelebrateRunnable)
                mainHandler.postDelayed(expireTvCelebrateRunnable, 5500L)
            } else if (now - tvCelebrateEnteredAtMs >= 5500L) {
                effective = if (totalSubagents > 0) "subagents" else "idle"
            }
        } else {
            tvCelebrateEnteredAtMs = 0L
            mainHandler.removeCallbacks(expireTvCelebrateRunnable)
        }

        // 3. 5-second dedup cooldown on alert state cues
        if (effective != tvStageState && (effective == "waiting_input" || effective == "error" || effective == "celebrate")) {
            val prevCue = lastTvCueAtByState[effective] ?: 0L
            if (prevCue == 0L || now - prevCue >= 5200L) {
                lastTvCueAtByState[effective] = now
            }
        }

        tvStageState = effective
        stageHost.setStagePetState(effective, totalSubagents)
    }

    private fun refreshSnapshotAsync(updateHud: Boolean) {
        if (!prefs.isHubConfigured) {
            runOnUiThread { refreshTopStatusBanner() }
            return
        }
        ioExecutor.execute {
            val snap = hubClient.fetchDashboardSnapshot()
            latestSnapshot = snap
            runOnUiThread {
                refreshTopStatusBanner()
                if (snap.hubConnected) {
                    applyTvStageStateWithGuards(snap.petState, snap.totalSubagents)
                }
                if (updateHud && splitHudOverlay.visibility == View.VISIBLE) {
                    renderHudFromSnapshot(snap)
                }
            }
        }
    }

    private fun refreshTopStatusBanner() {
        if (!prefs.isHubConfigured) {
            topStatusDot.background = makeGlassDrawable("#F59E0B", "#00000000", 999)
            topStatusText.text = "🎵 离线全息舞台模式（电视自身不运行 AGY · 配置中枢服务器即可大屏操控全设备会话）"
            return
        }
        val snap = latestSnapshot
        if (snap == null || !snap.hubConnected) {
            topStatusDot.background = makeGlassDrawable("#EF4444", "#00000000", 999)
            topStatusText.text = "连接中枢受阻 (${prefs.hubUrl}) · 请检查网络或 PIN"
            return
        }
        val onlineNodes = snap.nodes.count { it.online }
        val activeCount = snap.sessions.count { !it.archived }
        val subPart = if (snap.totalSubagents > 0) " · 🪐 ${snap.totalSubagents}个子代理运行中" else ""
        topStatusDot.background = makeGlassDrawable(
            if (onlineNodes > 0) "#10B981" else "#F59E0B",
            "#00000000",
            999
        )
        val planPart = snap.planName?.trim()?.takeIf { it.isNotEmpty() }?.let {
            if (it.contains("ultra", ignoreCase = true)) " · ✦ ULTRA" else " · $it"
        }.orEmpty()
        topStatusText.text = "KemiHolo 4K$planPart · ${onlineNodes}台设备在线 · ${activeCount}个活跃会话$subPart"
    }

    private fun makeTvButton(
        label: String,
        bgHex: String,
        fgHex: String,
        onClick: () -> Unit
    ): Button = Button(this).apply {
        text = label
        isAllCaps = false
        textSize = 13f
        typeface = Typeface.DEFAULT_BOLD
        setTextColor(Color.parseColor(fgHex))
        isFocusable = true
        isFocusableInTouchMode = false
        setPadding(dp(14), 0, dp(14), 0)
        background = makeFocusAwareButtonDrawable(bgHex, focused = false, radiusDp = 11)
        setOnFocusChangeListener { v, hasFocus ->
            v.background = makeFocusAwareButtonDrawable(bgHex, focused = hasFocus, radiusDp = 11)
            v.animate()
                .scaleX(if (hasFocus) 1.05f else 1.0f)
                .scaleY(if (hasFocus) 1.05f else 1.0f)
                .setDuration(120)
                .start()
        }
        setOnClickListener { onClick() }
    }

    private fun makeTvCapsuleButton(
        label: String,
        bgHex: String,
        fgHex: String,
        onClick: () -> Unit
    ): Button = Button(this).apply {
        text = label
        isAllCaps = false
        textSize = 12.5f
        setTextColor(Color.parseColor(fgHex))
        isFocusable = true
        isFocusableInTouchMode = false
        minimumWidth = 0
        minWidth = 0
        setPadding(dp(12), 0, dp(12), 0)
        background = makeFocusAwareButtonDrawable(bgHex, focused = false, radiusDp = 999)
        setOnFocusChangeListener { v, hasFocus ->
            v.background = makeFocusAwareButtonDrawable(bgHex, focused = hasFocus, radiusDp = 999)
            v.animate()
                .scaleX(if (hasFocus) 1.05f else 1.0f)
                .scaleY(if (hasFocus) 1.05f else 1.0f)
                .setDuration(120)
                .start()
        }
        setOnClickListener { onClick() }
    }

    private fun makeFocusAwareButtonDrawable(
        baseHex: String,
        focused: Boolean,
        radiusDp: Int = 11
    ): GradientDrawable = GradientDrawable().apply {
        setColor(Color.parseColor(baseHex))
        cornerRadius = dp(radiusDp).toFloat()
        if (focused) {
            setStroke(dp(3), Color.parseColor("#38BDF8"))
        } else {
            setStroke(dp(1), Color.parseColor("#3838BDF8"))
        }
    }

    private fun makeEditFocusDrawable(focused: Boolean): GradientDrawable = GradientDrawable().apply {
        setColor(Color.parseColor(if (focused) "#112238" else "#0C1628"))
        cornerRadius = dp(12).toFloat()
        if (focused) {
            setStroke(dp(3), Color.parseColor("#2DD4BF"))
        } else {
            setStroke(dp(1), Color.parseColor("#4438BDF8"))
        }
    }

    private fun makeGlassDrawable(bgHex: String, strokeHex: String, radiusDp: Int): GradientDrawable =
        GradientDrawable().apply {
            setColor(Color.parseColor(bgHex))
            cornerRadius = dp(radiusDp).toFloat()
            setStroke(dp(1), Color.parseColor(strokeHex))
        }

    private fun View.isGone(): Boolean = this.visibility == View.GONE

    private fun dp(v: Int): Int = (v * resources.displayMetrics.density).toInt()
}
