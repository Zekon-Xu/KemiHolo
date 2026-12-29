package com.kemiholo.core

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioPlaybackCaptureConfiguration
import android.media.AudioRecord
import android.media.projection.MediaProjection
import android.os.Build
import android.os.Process
import androidx.annotation.RequiresApi
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Real Android 10+ (API 29+) internal device audio loopback capture engine using
 * [AudioPlaybackCaptureConfiguration] + `ENCODING_PCM_16BIT` (32-bit & 64-bit Zygote safe)
 * feeding [Radix2Fft128Engine] at ~60fps.
 */
object HoloAudioCaptureBus {
    interface Listener {
        fun onSpectrumFrame(bins128: FloatArray, rmsEnergy: Float, sourceLabel: String)
        fun onCaptureStateChanged(active: Boolean, sourceLabel: String)
    }

    private val listeners = CopyOnWriteArrayList<Listener>()

    @Volatile
    var isCapturing: Boolean = false
        private set

    @Volatile
    var activeLabel: String = ""
        private set

    fun addListener(listener: Listener) {
        if (!listeners.contains(listener)) {
            listeners.add(listener)
        }
        listener.onCaptureStateChanged(isCapturing, activeLabel)
    }

    fun removeListener(listener: Listener) {
        listeners.remove(listener)
    }

    internal fun dispatchState(active: Boolean, label: String) {
        isCapturing = active
        activeLabel = if (active) label else ""
        for (l in listeners) {
            try {
                l.onCaptureStateChanged(active, activeLabel)
            } catch (_: Throwable) {
            }
        }
    }

    internal fun dispatchFrame(bins128: FloatArray, rmsEnergy: Float, label: String) {
        for (l in listeners) {
            try {
                l.onSpectrumFrame(bins128, rmsEnergy, label)
            } catch (_: Throwable) {
            }
        }
    }
}

@RequiresApi(Build.VERSION_CODES.Q)
class HoloAudioCaptureEngine(
    private val context: Context,
    private val defaultSourceLabel: String = "系统内部音乐直采 (48kHz 128段)"
) {
    private val running = AtomicBoolean(false)
    private var captureThread: Thread? = null
    private var audioRecord: AudioRecord? = null
    private var mediaProjectionRef: MediaProjection? = null

    private val projectionCallback = object : MediaProjection.Callback() {
        override fun onStop() {
            stop()
        }
    }

    @SuppressLint("MissingPermission")
    fun start(mediaProjection: MediaProjection): Boolean {
        stop()

        val config = try {
            AudioPlaybackCaptureConfiguration.Builder(mediaProjection)
                .addMatchingUsage(AudioAttributes.USAGE_MEDIA)
                .addMatchingUsage(AudioAttributes.USAGE_GAME)
                .addMatchingUsage(AudioAttributes.USAGE_UNKNOWN)
                .build()
        } catch (_: Throwable) {
            return false
        }

        // Try 48000 Hz Stereo PCM_16BIT first, falling back to 44100 Hz / Mono if needed
        val candidates = arrayOf(
            intArrayOf(48000, AudioFormat.CHANNEL_IN_STEREO, 2),
            intArrayOf(48000, AudioFormat.CHANNEL_IN_MONO, 1),
            intArrayOf(44100, AudioFormat.CHANNEL_IN_STEREO, 2),
            intArrayOf(44100, AudioFormat.CHANNEL_IN_MONO, 1)
        )

        var chosenRecord: AudioRecord? = null
        var chosenRate = 48000
        var chosenChannels = 2

        for (c in candidates) {
            val rate = c[0]
            val mask = c[1]
            val chCount = c[2]
            val minBuf = AudioRecord.getMinBufferSize(rate, mask, AudioFormat.ENCODING_PCM_16BIT)
            if (minBuf <= 0) continue
            val bufBytes = maxOf(minBuf * 2, 16384)
            try {
                val format = AudioFormat.Builder()
                    .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                    .setSampleRate(rate)
                    .setChannelMask(mask)
                    .build()
                val rec = AudioRecord.Builder()
                    .setAudioPlaybackCaptureConfig(config)
                    .setAudioFormat(format)
                    .setBufferSizeInBytes(bufBytes)
                    .build()
                if (rec.state == AudioRecord.STATE_INITIALIZED) {
                    chosenRecord = rec
                    chosenRate = rate
                    chosenChannels = chCount
                    break
                } else {
                    rec.release()
                }
            } catch (_: Throwable) {
            }
        }

        val record = chosenRecord ?: return false
        try {
            mediaProjection.registerCallback(projectionCallback, null)
            record.startRecording()
        } catch (_: Throwable) {
            try {
                record.release()
            } catch (_: Throwable) {
            }
            return false
        }

        this.mediaProjectionRef = mediaProjection
        this.audioRecord = record
        running.set(true)

        val audioManager = context.applicationContext.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
        HoloAudioCaptureBus.dispatchState(true, defaultSourceLabel)

        captureThread = Thread({
            Process.setThreadPriority(Process.THREAD_PRIORITY_AUDIO)
            val fft = Radix2Fft128Engine(chosenRate)
            // ~16ms hop at 48kHz = 768 frames
            val hopFrames = (chosenRate / 60).coerceAtLeast(512)
            val pcmBuf = ShortArray(hopFrames * chosenChannels)
            val outBins = FloatArray(Radix2Fft128Engine.BAR_COUNT)
            var lastNs = System.nanoTime()

            while (running.get()) {
                val readRes = try {
                    record.read(pcmBuf, 0, pcmBuf.size, AudioRecord.READ_BLOCKING)
                } catch (_: Throwable) {
                    -1
                }
                if (readRes < 0) {
                    break
                }
                val nowNs = System.nanoTime()
                val dtSec = ((nowNs - lastNs) * 1e-9f).coerceIn(0.005f, 0.08f)
                lastNs = nowNs

                if (readRes > 0) {
                    fft.pushPcm16(pcmBuf, readRes, chosenChannels)
                }
                val rms = fft.compute128Bands(dtSec, outBins)
                val musicPlaying = audioManager?.isMusicActive == true || rms > 0.002f
                val label = if (musicPlaying) defaultSourceLabel else "$defaultSourceLabel · 静音待机"
                HoloAudioCaptureBus.dispatchFrame(outBins, rms, label)
            }

            outBins.fill(0f)
            HoloAudioCaptureBus.dispatchFrame(outBins, 0f, "")
            HoloAudioCaptureBus.dispatchState(false, "")
        }, "KemiHolo-FFT8192-Loopback").apply {
            isDaemon = true
            start()
        }

        return true
    }

    fun stop() {
        val wasRunning = running.getAndSet(false)
        try {
            audioRecord?.let { rec ->
                if (rec.recordingState == AudioRecord.RECORDSTATE_RECORDING) {
                    rec.stop()
                }
                rec.release()
            }
        } catch (_: Throwable) {
        }
        audioRecord = null

        try {
            captureThread?.join(250)
        } catch (_: Throwable) {
        }
        captureThread = null

        try {
            mediaProjectionRef?.unregisterCallback(projectionCallback)
            mediaProjectionRef?.stop()
        } catch (_: Throwable) {
        }
        mediaProjectionRef = null

        if (wasRunning || HoloAudioCaptureBus.isCapturing) {
            val zero = FloatArray(Radix2Fft128Engine.BAR_COUNT)
            HoloAudioCaptureBus.dispatchFrame(zero, 0f, "")
            HoloAudioCaptureBus.dispatchState(false, "")
        }
    }
}
