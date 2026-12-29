package com.kemiholo.companion

import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import com.kemiholo.core.HoloAudioCaptureEngine

class HoloAudioCaptureService : Service() {

    private var captureEngine: HoloAudioCaptureEngine? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopCaptureAndSelf()
            return START_NOT_STICKY
        }

        val resultCode = intent?.getIntExtra(EXTRA_RESULT_CODE, Activity.RESULT_CANCELED)
            ?: Activity.RESULT_CANCELED
        val resultData: Intent? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            intent?.getParcelableExtra(EXTRA_RESULT_DATA, Intent::class.java)
        } else {
            @Suppress("DEPRECATION")
            intent?.getParcelableExtra(EXTRA_RESULT_DATA)
        }

        if (resultCode != Activity.RESULT_OK || resultData == null) {
            stopCaptureAndSelf()
            return START_NOT_STICKY
        }

        ensureChannel()
        val notification = buildNotification()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
            )
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }

        val mpm = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as? MediaProjectionManager
        val projection = try {
            mpm?.getMediaProjection(resultCode, resultData)
        } catch (_: Throwable) {
            null
        }

        if (projection == null) {
            stopCaptureAndSelf()
            return START_NOT_STICKY
        }

        captureEngine?.stop()
        val engine = HoloAudioCaptureEngine(
            context = applicationContext,
            defaultSourceLabel = "手机系统音乐真内录 (48kHz 128段)"
        )
        captureEngine = engine
        if (!engine.start(projection)) {
            stopCaptureAndSelf()
            return START_NOT_STICKY
        }

        return START_NOT_STICKY
    }

    override fun onDestroy() {
        captureEngine?.stop()
        captureEngine = null
        super.onDestroy()
    }

    private fun stopCaptureAndSelf() {
        captureEngine?.stop()
        captureEngine = null
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    private fun ensureChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val ch = NotificationChannel(
                CHANNEL_ID,
                "KemiHolo 手机音乐真内录",
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "实时采集系统内部音乐并驱动 8192-FFT 128段全息激光频谱"
                setShowBadge(false)
            }
            nm.createNotificationChannel(ch)
        }
    }

    private fun buildNotification(): Notification {
        val openIntent = Intent(this, MobileMainActivity::class.java)
        val openPi = PendingIntent.getActivity(
            this,
            100,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val stopIntent = Intent(this, HoloAudioCaptureService::class.java).apply {
            action = ACTION_STOP
        }
        val stopPi = PendingIntent.getService(
            this,
            101,
            stopIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_lock_silent_mode_off)
            .setContentTitle("📱 手机音乐真内录律动中")
            .setContentText("48kHz · 8192点FFT · 128段 20Hz–20kHz 实时激光频谱")
            .setContentIntent(openPi)
            .setOngoing(true)
            .addAction(android.R.drawable.ic_media_pause, "停止内录", stopPi)
            .build()
    }

    companion object {
        private const val CHANNEL_ID = "kemiholo_audio_capture"
        private const val NOTIFICATION_ID = 19542
        const val ACTION_START = "com.kemiholo.companion.ACTION_START_AUDIO_CAPTURE"
        const val ACTION_STOP = "com.kemiholo.companion.ACTION_STOP_AUDIO_CAPTURE"
        const val EXTRA_RESULT_CODE = "extra_result_code"
        const val EXTRA_RESULT_DATA = "extra_result_data"
    }
}
