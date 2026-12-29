package com.kemiholo.tv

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

class TvAudioCaptureService : Service() {

    private var captureEngine: HoloAudioCaptureEngine? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP || Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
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
        val notif = buildNotification()
        startForeground(
            NOTIFICATION_ID,
            notif,
            ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
        )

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
            defaultSourceLabel = "电视内部音乐/B站TV直采 (48kHz 128段)"
        )
        captureEngine = engine
        if (!engine.start(projection)) {
            stopCaptureAndSelf()
            return START_NOT_STICKY
        }

        return START_NOT_STICKY
    }

    override fun onDestroy() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            captureEngine?.stop()
        }
        captureEngine = null
        super.onDestroy()
    }

    private fun stopCaptureAndSelf() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            captureEngine?.stop()
        }
        captureEngine = null
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(STOP_FOREGROUND_REMOVE)
        } else {
            @Suppress("DEPRECATION")
            stopForeground(true)
        }
        stopSelf()
    }

    private fun ensureChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val ch = NotificationChannel(
                CHANNEL_ID,
                "KemiHolo TV 电视内录频谱",
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "采集 B站TV / QQ音乐TV / 网易云TV 内部音频驱动 4K 128段全息频谱"
                setShowBadge(false)
            }
            nm.createNotificationChannel(ch)
        }
    }

    private fun buildNotification(): Notification {
        val openIntent = Intent(this, TvMainActivity::class.java)
        val pi = PendingIntent.getActivity(
            this,
            300,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_lock_silent_mode_off)
            .setContentTitle("🎵 电视音乐/B站真内录频谱运行中")
            .setContentText("48kHz · 8192-FFT · 128段 20Hz–20kHz 全息激光频谱")
            .setContentIntent(pi)
            .setOngoing(true)
            .build()
    }

    companion object {
        private const val CHANNEL_ID = "kemiholo_tv_audio_capture"
        private const val NOTIFICATION_ID = 19548
        const val ACTION_START = "com.kemiholo.tv.ACTION_START_TV_AUDIO"
        const val ACTION_STOP = "com.kemiholo.tv.ACTION_STOP_TV_AUDIO"
        const val EXTRA_RESULT_CODE = "extra_result_code"
        const val EXTRA_RESULT_DATA = "extra_result_data"
    }
}
