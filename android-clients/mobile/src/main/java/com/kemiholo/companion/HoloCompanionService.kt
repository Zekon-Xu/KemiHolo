package com.kemiholo.companion

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Binder
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import com.kemiholo.core.HoloPrefsStore
import com.kemiholo.core.HubApiClient
import org.json.JSONArray
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit

/**
 * Background companion service maintaining:
 * 1. Xiaomi Smart Band 9 Pro `@system.interconnect` BLE gateway ([VelaInterconnectGateway])
 * 2. Real-time Hub session completion (`celebrate`), error (`429/503/error`), and confirmation (`waiting_input`)
 *    push notifications + Band haptic alerts!
 */
class HoloCompanionService : Service() {

    inner class LocalBinder : Binder() {
        fun getService(): HoloCompanionService = this@HoloCompanionService
    }

    private val binder = LocalBinder()
    private lateinit var prefs: HoloPrefsStore
    private lateinit var hubClient: HubApiClient
    lateinit var velaGateway: VelaInterconnectGateway
        private set

    private var monitorScheduler: ScheduledExecutorService? = null
    private val lastSessionStates = ConcurrentHashMap<String, String>()
    private val lastCelebratedAtByConv = ConcurrentHashMap<String, Long>()
    private val waitingInputStickyUntil = ConcurrentHashMap<String, Long>()
    private val sessionCelebrateEnteredAt = ConcurrentHashMap<String, Long>()
    private val lastAlertAtByEvent = ConcurrentHashMap<String, Long>()
    private var snapshotCelebrateEnteredAt: Long = 0L
    private var initializedBaseline = false
    private var lastPushedBandSig = ""
    private var lastBandPushAtMs: Long = 0L
    private var alertSeq = 20000

    override fun onCreate() {
        super.onCreate()
        prefs = HoloPrefsStore(applicationContext)
        hubClient = HubApiClient(prefs)
        velaGateway = VelaInterconnectGateway(applicationContext, prefs, hubClient)

        ensureChannels()
        startForegroundCompat()
        velaGateway.start()
        startHubMonitorLoop()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_REFRESH_GATEWAY) {
            velaGateway.refreshBandConnection()
        }
        return START_STICKY
    }

    override fun onBind(intent: Intent?): IBinder = binder

    override fun onDestroy() {
        monitorScheduler?.shutdownNow()
        monitorScheduler = null
        velaGateway.stop()
        super.onDestroy()
    }

    private fun startForegroundCompat() {
        val notif = buildOngoingNotification()
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                startForeground(
                    ONGOING_NOTIF_ID,
                    notif,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE or
                        ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
                )
            } else {
                startForeground(ONGOING_NOTIF_ID, notif)
            }
        } catch (_: Throwable) {
            // Graceful fallback if foreground permission restricted in background
        }
    }

    private fun startHubMonitorLoop() {
        val scheduler = Executors.newSingleThreadScheduledExecutor { r ->
            Thread(r, "KemiHolo-HubStateMonitor").apply { isDaemon = true }
        }
        monitorScheduler = scheduler
        scheduler.scheduleWithFixedDelay({
            try {
                pollHubAndDispatchAlerts()
            } catch (_: Throwable) {
            }
        }, 3, 4, TimeUnit.SECONDS)
    }

    private fun pollHubAndDispatchAlerts() {
        val nowMs = android.os.SystemClock.elapsedRealtime()
        if (!prefs.isHubConfigured) {
            lastSessionStates.clear()
            lastCelebratedAtByConv.clear()
            waitingInputStickyUntil.clear()
            sessionCelebrateEnteredAt.clear()
            snapshotCelebrateEnteredAt = 0L
            initializedBaseline = false
            if (velaGateway.hasConnectedBand() && (nowMs - lastBandPushAtMs >= PERIODIC_BAND_REPUSH_MS)) {
                lastBandPushAtMs = nowMs
                val offlineQuota = velaGateway.prepareQuotaPacketForBroadcast(hubClient.fetchBandQuotaFast())
                velaGateway.broadcastJsonToBand(offlineQuota)
            }
            return
        }

        val snap = hubClient.fetchBandCompactSnapshotFast(includeArchived = true)
        if (!snap.optBoolean("hubConnected", false)) {
            if (velaGateway.hasConnectedBand() && (nowMs - lastBandPushAtMs >= PERIODIC_BAND_REPUSH_MS)) {
                lastBandPushAtMs = nowMs
                val fallbackQuota = velaGateway.prepareQuotaPacketForBroadcast(
                    hubClient.buildBandQuotaJsonFromSnapshot(snap)
                )
                velaGateway.broadcastJsonToBand(fallbackQuota)
            }
            return
        }
        val activeArr = snap.optJSONArray("active") ?: JSONArray()
        var summedSubagents = 0

        for (i in 0 until activeArr.length()) {
            val s = activeArr.optJSONObject(i) ?: continue
            val id = s.optString("id")
            if (id.isBlank()) continue
            val title = s.optString("title", "AGY 会话")
            val dev = s.optString("dev", "终端")
            val subCount = s.optInt("sub", 0).coerceAtLeast(0)
            summedSubagents += subCount

            var curState = s.optString("st", "idle")
            if (subCount > 0 && (curState == "idle" || curState == "celebrate")) {
                curState = "subagents"
                s.put("st", "subagents")
            }

            // 1. Keep waiting_input sticky for 2.8s against parallel update_focus thinking/working flickers
            val stickyUntil = waitingInputStickyUntil[id] ?: 0L
            if (curState == "waiting_input") {
                if (stickyUntil == 0L) {
                    waitingInputStickyUntil[id] = nowMs + WAITING_INPUT_STICKY_MS
                }
            } else if (stickyUntil > nowMs && curState in WORKING_STATES) {
                curState = "waiting_input"
                s.put("st", "waiting_input")
            } else if (curState != "waiting_input") {
                waitingInputStickyUntil.remove(id)
            }

            // Clear per-conversation celebrate dedup latch once session actively works again
            if (curState in WORKING_STATES || curState == "waiting_input") {
                lastCelebratedAtByConv.remove(id)
            }

            // 2. Auto-expire celebrate -> idle after 5.5s even while backgrounded / screen off
            val isVerifiedCelebrate = curState == "celebrate" && subCount <= 0
            if (curState == "celebrate") {
                val entered = sessionCelebrateEnteredAt.getOrPut(id) { nowMs }
                if (nowMs - entered >= CELEBRATE_AUTO_IDLE_MS) {
                    curState = "idle"
                    s.put("st", "idle")
                }
            } else {
                sessionCelebrateEnteredAt.remove(id)
            }

            val prevState = lastSessionStates.put(id, curState)

            if (initializedBaseline && prevState != null && prevState != curState) {
                when {
                    // Strictly fire ONLY on verified Main-Session celebrate with 0 active subagents
                    // (NEVER on passive hook-TTL timeout from working/subagents -> idle!)
                    isVerifiedCelebrate && curState == "celebrate" -> {
                        val prevConvCelebAt = lastCelebratedAtByConv[id] ?: 0L
                        val notDuplicateConv = prevConvCelebAt == 0L ||
                            (nowMs - prevConvCelebAt >= CONV_CELEBRATE_DEDUP_MS)
                        if (notDuplicateConv && tryAcquireAlertCooldown("celebrate", nowMs)) {
                            lastCelebratedAtByConv[id] = nowMs
                            fireSessionNotification(
                                event = "celebrate",
                                heading = "🎉 AGY 任务已完成",
                                detail = "[$dev] $title"
                            )
                            velaGateway.broadcastHapticAlert("celebrate", "[$dev] $title", "long")
                        }
                    }
                    curState == "error" -> {
                        if (tryAcquireAlertCooldown("error", nowMs)) {
                            fireSessionNotification(
                                event = "error",
                                heading = "❗ AGY 会话异常 / 限流提醒",
                                detail = "[$dev] $title 遇到报错或中断"
                            )
                            velaGateway.broadcastHapticAlert("error", "[$dev] $title", "double")
                        }
                    }
                    curState == "waiting_input" -> {
                        if (tryAcquireAlertCooldown("waiting_input", nowMs)) {
                            fireSessionNotification(
                                event = "waiting_input",
                                heading = "❓ AGY 等待你的确认",
                                detail = "[$dev] $title 需要批准或输入"
                            )
                            velaGateway.broadcastHapticAlert("waiting_input", "[$dev] $title", "short")
                        }
                    }
                }
            }
        }
        initializedBaseline = true

        if (summedSubagents > snap.optInt("subagents", 0)) {
            snap.put("subagents", summedSubagents)
        }

        // Auto-expire top-level snapshot petState == celebrate -> idle after 5.5s
        var snapPetState = snap.optString("petState", "idle")
        if (snapPetState == "celebrate") {
            if (snapshotCelebrateEnteredAt == 0L) {
                snapshotCelebrateEnteredAt = nowMs
            } else if (nowMs - snapshotCelebrateEnteredAt >= CELEBRATE_AUTO_IDLE_MS) {
                snapPetState = if (summedSubagents > 0) "subagents" else "idle"
                snap.put("petState", snapPetState)
            }
        } else {
            snapshotCelebrateEnteredAt = 0L
        }

        // Push QUOTA live update to connected Band 9 Pro / Watch when state, top summary, or quota/reset changes,
        // AND re-push at least every 12s (3 monitor ticks) while connected so a newly woken band receives fresh state!
        val quotaPacket = velaGateway.prepareQuotaPacketForBroadcast(
            hubClient.buildBandQuotaJsonFromSnapshot(snap)
        )
        val sig = "${quotaPacket.optInt("ok")}|${quotaPacket.optInt("devs")}|" +
            "${quotaPacket.optString("st")}|${quotaPacket.optInt("sub")}|${quotaPacket.optString("top")}|" +
            "${activeArr.length()}|" +
            "${quotaPacket.optInt("g5")}|${quotaPacket.optInt("gw")}|" +
            "${quotaPacket.optInt("c5")}|${quotaPacket.optInt("cw")}|" +
            "${quotaPacket.optString("g5r")}|${quotaPacket.optString("gwr")}|" +
            "${quotaPacket.optString("c5r")}|${quotaPacket.optString("cwr")}"
        val periodicRefreshDue = velaGateway.hasConnectedBand() && (nowMs - lastBandPushAtMs >= PERIODIC_BAND_REPUSH_MS)
        if (sig != lastPushedBandSig || periodicRefreshDue) {
            lastPushedBandSig = sig
            lastBandPushAtMs = nowMs
            velaGateway.broadcastJsonToBand(quotaPacket)
        }
    }

    private fun tryAcquireAlertCooldown(event: String, nowMs: Long): Boolean {
        val prev = lastAlertAtByEvent[event] ?: 0L
        if (prev > 0L && nowMs - prev < ALERT_COOLDOWN_MS) {
            return false
        }
        lastAlertAtByEvent[event] = nowMs
        return true
    }

    private fun fireSessionNotification(event: String, heading: String, detail: String) {
        if (!prefs.notificationsEnabled) return
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val openIntent = Intent(this, MobileMainActivity::class.java)
        val pi = PendingIntent.getActivity(
            this,
            200,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val notif = NotificationCompat.Builder(this, ALERT_CHANNEL_ID)
            .setSmallIcon(
                if (event == "error") android.R.drawable.stat_notify_error
                else android.R.drawable.stat_notify_chat
            )
            .setContentTitle(heading)
            .setContentText(detail)
            .setContentIntent(pi)
            .setAutoCancel(true)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setDefaults(NotificationCompat.DEFAULT_VIBRATE)
            .build()

        nm.notify(alertSeq++, notif)
    }

    private fun ensureChannels() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val ongoing = NotificationChannel(
                ONGOING_CHANNEL_ID,
                "KemiHolo 手环互联与后台守护",
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "保持小米手环 9 Pro 腕上互联与多端 AGY 会话状态监听"
                setShowBadge(false)
            }
            val alerts = NotificationChannel(
                ALERT_CHANNEL_ID,
                "AGY 任务完成与异常推送",
                NotificationManager.IMPORTANCE_HIGH
            ).apply {
                description = "当远端电脑 AGY 主会话执行完成、等待确认或遇到 429/503 报错时立即提醒"
                enableVibration(true)
            }
            nm.createNotificationChannel(ongoing)
            nm.createNotificationChannel(alerts)
        }
    }

    private fun buildOngoingNotification(): Notification {
        val openIntent = Intent(this, MobileMainActivity::class.java)
        val pi = PendingIntent.getActivity(
            this,
            199,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val subtitle = if (prefs.isHubConfigured) {
            "中枢已配置 · 小米手环 9 Pro 腕上互联网关运行中"
        } else {
            "离线手办律动模式 · 手环网关待命"
        }
        return NotificationCompat.Builder(this, ONGOING_CHANNEL_ID)
            .setSmallIcon(android.R.drawable.stat_notify_sync_noanim)
            .setContentTitle("KemiHolo 全息伴侣网关")
            .setContentText(subtitle)
            .setContentIntent(pi)
            .setOngoing(true)
            .build()
    }

    companion object {
        private const val ONGOING_CHANNEL_ID = "kemiholo_companion_ongoing"
        private const val ALERT_CHANNEL_ID = "kemiholo_session_alerts"
        private const val ONGOING_NOTIF_ID = 19541
        private const val ALERT_COOLDOWN_MS = 5200L
        private const val CONV_CELEBRATE_DEDUP_MS = 18000L
        private const val WAITING_INPUT_STICKY_MS = 2800L
        private const val CELEBRATE_AUTO_IDLE_MS = 5500L
        private const val PERIODIC_BAND_REPUSH_MS = 12_000L
        const val ACTION_REFRESH_GATEWAY = "com.kemiholo.companion.ACTION_REFRESH_GATEWAY"
        private val WORKING_STATES = setOf("thinking", "working", "subagents", "RUN_STATE_RUNNING")
    }
}
