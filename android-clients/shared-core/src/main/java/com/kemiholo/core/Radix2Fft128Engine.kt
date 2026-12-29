package com.kemiholo.core

import kotlin.math.PI
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.ln
import kotlin.math.log10
import kotlin.math.log2
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * Zero-allocation 8192-point Radix-2 Cooley-Tukey FFT mapped logarithmically
 * across 128 bands (20 Hz - 20,000 Hz) with strict silence gating (0.000f on pause).
 * Uses reusable float scratch buffers for 32-bit & 64-bit ARM friendliness.
 */
class Radix2Fft128Engine(initialSampleRate: Int = 48000) {

    private data class BarMapping(
        val idx0: Float,
        val idxCenter: Float,
        val idx1: Float,
        val tiltGain: Float
    )

    private val ringBuffer = FloatArray(FFT_SIZE)
    private var ringWritePos = 0
    private var samplesAccumulated = 0

    private val real = FloatArray(FFT_SIZE)
    private val imag = FloatArray(FFT_SIZE)
    private val magDbNorm = FloatArray(HALF_FFT)
    private val rawBars = FloatArray(BAR_COUNT)
    private val smoothedBars = FloatArray(BAR_COUNT)

    private val hannWindow = FloatArray(FFT_SIZE)
    private val bitReverse = IntArray(FFT_SIZE)
    private val stageCos = FloatArray(LOG2_FFT)
    private val stageSin = FloatArray(LOG2_FFT)

    private var mappedSampleRate = 0
    private var barMappings: Array<BarMapping> = emptyArray()

    var lastRmsEnergy: Float = 0f
        private set

    init {
        for (i in 0 until FFT_SIZE) {
            hannWindow[i] = (0.5 * (1.0 - cos(2.0 * PI * i / (FFT_SIZE - 1)))).toFloat()
            bitReverse[i] = Integer.reverse(i) ushr (32 - LOG2_FFT)
        }
        for (s in 0 until LOG2_FFT) {
            val m = 1 shl (s + 1)
            val angle = -2.0 * PI / m
            stageCos[s] = cos(angle).toFloat()
            stageSin[s] = sin(angle).toFloat()
        }
        rebuildBarMappings(initialSampleRate)
    }

    fun rebuildBarMappings(sampleRate: Int) {
        val sr = if (sampleRate > 8000) sampleRate else 48000
        if (sr == mappedSampleRate && barMappings.size == BAR_COUNT) return
        mappedSampleRate = sr

        val binHz = sr.toFloat() / FFT_SIZE.toFloat()
        val maxBin = (HALF_FFT - 1).toFloat()
        val ratio = (MAX_HZ / MIN_HZ).toDouble()

        barMappings = Array(BAR_COUNT) { i ->
            val f0 = (MIN_HZ * ratio.pow(i.toDouble() / BAR_COUNT)).toFloat()
            val fc = (MIN_HZ * ratio.pow((i + 0.5) / BAR_COUNT)).toFloat()
            val f1 = (MIN_HZ * ratio.pow((i + 1.0) / BAR_COUNT)).toFloat()
            BarMapping(
                idx0 = min(maxBin, max(1f, f0 / binHz)),
                idxCenter = min(maxBin, max(1f, fc / binHz)),
                idx1 = min(maxBin, max(1f, f1 / binHz)),
                tiltGain = computeFrequencyTiltGain(fc)
            )
        }
    }

    fun reset() {
        ringBuffer.fill(0f)
        rawBars.fill(0f)
        smoothedBars.fill(0f)
        ringWritePos = 0
        samplesAccumulated = 0
        lastRmsEnergy = 0f
    }

    /**
     * Pushes 16-bit PCM samples (`ENCODING_PCM_16BIT`) into the 8192-sample sliding ring buffer.
     */
    fun pushPcm16(pcm: ShortArray, readCount: Int, channels: Int) {
        if (readCount <= 0) return
        val scale = 1f / 32768f
        if (channels >= 2) {
            var i = 0
            while (i + 1 < readCount) {
                val mono = ((pcm[i].toInt() + pcm[i + 1].toInt()) * 0.5f) * scale
                ringBuffer[ringWritePos] = mono
                ringWritePos = (ringWritePos + 1) and (FFT_SIZE - 1)
                samplesAccumulated++
                i += channels
            }
        } else {
            for (i in 0 until readCount) {
                ringBuffer[ringWritePos] = pcm[i].toFloat() * scale
                ringWritePos = (ringWritePos + 1) and (FFT_SIZE - 1)
                samplesAccumulated++
            }
        }
    }

    /**
     * Computes 8192-point FFT -> 128 logarithmic 20Hz-20kHz bands into [outBins128].
     * Returns RMS energy in [0..1]. Strictly decays to exact 0.000f when audio pauses.
     */
    fun compute128Bands(dtSec: Float, outBins128: FloatArray): Float {
        val dt = dtSec.coerceIn(0.004f, 0.1f)

        // Check time-domain RMS over the latest 2048 samples first for strict silence gating
        var tdSumSq = 0f
        val checkLen = min(2048, FFT_SIZE)
        var cursor = (ringWritePos - checkLen + FFT_SIZE) and (FFT_SIZE - 1)
        for (i in 0 until checkLen) {
            val s = ringBuffer[cursor]
            tdSumSq += s * s
            cursor = (cursor + 1) and (FFT_SIZE - 1)
        }
        val tdRms = sqrt(tdSumSq / checkLen)

        if (samplesAccumulated < 1024 || tdRms < SILENCE_RMS_THRESHOLD) {
            val decay = 1f - exp(-dt * 18f)
            var anyResidual = false
            for (i in 0 until BAR_COUNT) {
                var v = smoothedBars[i]
                if (v > 0f) {
                    v -= v * decay
                    if (v < 0.0015f) v = 0f else anyResidual = true
                    smoothedBars[i] = v
                }
                outBins128[i] = v
            }
            if (!anyResidual) lastRmsEnergy = 0f else lastRmsEnergy *= (1f - decay)
            return lastRmsEnergy
        }

        // 1. Copy ring buffer in chronological order, apply Hann window & bit-reversal
        var srcIdx = ringWritePos
        for (i in 0 until FFT_SIZE) {
            val sample = ringBuffer[srcIdx] * hannWindow[i]
            val rev = bitReverse[i]
            real[rev] = sample
            imag[rev] = 0f
            srcIdx = (srcIdx + 1) and (FFT_SIZE - 1)
        }

        // 2. In-place iterative Radix-2 butterfly across 13 stages (8192 points)
        for (s in 0 until LOG2_FFT) {
            val m = 1 shl (s + 1)
            val halfM = m ushr 1
            val wStepCos = stageCos[s]
            val wStepSin = stageSin[s]

            var k = 0
            while (k < FFT_SIZE) {
                var wCos = 1f
                var wSin = 0f
                for (j in 0 until halfM) {
                    val idxA = k + j
                    val idxB = idxA + halfM
                    val rB = real[idxB]
                    val iB = imag[idxB]

                    val tReal = wCos * rB - wSin * iB
                    val tImag = wCos * iB + wSin * rB

                    val rA = real[idxA]
                    val iA = imag[idxA]
                    real[idxA] = rA + tReal
                    imag[idxA] = iA + tImag
                    real[idxB] = rA - tReal
                    imag[idxB] = iA - tImag

                    val nextWCos = wCos * wStepCos - wSin * wStepSin
                    wSin = wCos * wStepSin + wSin * wStepCos
                    wCos = nextWCos
                }
                k += m
            }
        }

        // 3. Convert complex bins [1 .. 4095] to normalized dB [0..1] (-84 dB .. -20 dB)
        // Hann coherent gain = 0.5 -> scale by 2 / FFT_SIZE = 1 / 4096
        val invScale = 2f / FFT_SIZE.toFloat()
        val dbRangeInv = 1f / (MAX_DB - MIN_DB)
        magDbNorm[0] = 0f
        for (b in 1 until HALF_FFT) {
            val re = real[b] * invScale
            val im = imag[b] * invScale
            val mag = sqrt(re * re + im * im)
            val db = if (mag <= 1e-7f) MIN_DB else (20f * log10(mag))
            magDbNorm[b] = ((db - MIN_DB) * dbRangeInv).coerceIn(0f, 1f)
        }

        // 4. Map logarithmically to 128 bars (20 Hz - 20 kHz) with noise gate & perceptual tilt
        val maxBinIdx = HALF_FFT - 1
        var barSumSq = 0f
        for (i in 0 until BAR_COUNT) {
            val m = barMappings[i]
            val bw = m.idx1 - m.idx0
            val normVal = if (bw <= 1.25f) {
                val baseIdx = floor(m.idxCenter).toInt().coerceIn(1, maxBinIdx)
                val frac = m.idxCenter - baseIdx
                val v0 = magDbNorm[baseIdx]
                val v1 = magDbNorm[min(maxBinIdx, baseIdx + 1)]
                v0 + (v1 - v0) * frac
            } else {
                val start = max(1, floor(m.idx0).toInt())
                val end = min(maxBinIdx, ceil(m.idx1).toInt())
                var peak = 0f
                var sum = 0f
                var cnt = 0
                for (b in start..end) {
                    val v = magDbNorm[b]
                    if (v > peak) peak = v
                    sum += v
                    cnt++
                }
                val avg = if (cnt > 0) sum / cnt else 0f
                peak * 0.68f + avg * 0.32f
            }

            val gated = if (normVal <= NOISE_GATE) 0f else (normVal - NOISE_GATE) / (1f - NOISE_GATE)
            val shaped = if (gated > 0f) {
                min(1f, gated.toDouble().pow(1.26).toFloat() * m.tiltGain)
            } else {
                0f
            }
            rawBars[i] = shaped
            barSumSq += shaped * shaped
        }

        // 5. Spatial 3-tap smoothing & asymmetric attack/release temporal smoothing
        val attackAlpha = 1f - exp(-dt * 28f)
        val releaseAlpha = 1f - exp(-dt * 13f)
        for (i in 0 until BAR_COUNT) {
            val prev = if (i > 0) rawBars[i - 1] else rawBars[i]
            val curr = rawBars[i]
            val next = if (i < BAR_COUNT - 1) rawBars[i + 1] else rawBars[i]
            val filtered = prev * 0.17f + curr * 0.66f + next * 0.17f
            val curSmooth = smoothedBars[i]
            val alpha = if (filtered > curSmooth) attackAlpha else releaseAlpha
            var nextVal = curSmooth + (filtered - curSmooth) * alpha
            if (nextVal < 0.002f) nextVal = 0f
            smoothedBars[i] = nextVal
            outBins128[i] = nextVal
        }

        lastRmsEnergy = sqrt(barSumSq / BAR_COUNT)
        return lastRmsEnergy
    }

    companion object {
        const val BAR_COUNT = 128
        const val FFT_SIZE = 8192
        private const val HALF_FFT = FFT_SIZE / 2
        private const val LOG2_FFT = 13
        private const val MIN_HZ = 20f
        private const val MAX_HZ = 20000f
        private const val MIN_DB = -84f
        private const val MAX_DB = -20f
        private const val NOISE_GATE = 0.045f
        private const val SILENCE_RMS_THRESHOLD = 0.00032f

        private val TILT_ANCHORS = arrayOf(
            floatArrayOf(20f, 0.72f),
            floatArrayOf(40f, 0.78f),
            floatArrayOf(120f, 0.98f),
            floatArrayOf(440f, 1.24f),
            floatArrayOf(1000f, 1.45f),
            floatArrayOf(3500f, 1.88f),
            floatArrayOf(10000f, 2.35f),
            floatArrayOf(15000f, 2.42f),
            floatArrayOf(20000f, 2.48f)
        )

        private fun computeFrequencyTiltGain(freqHz: Float): Float {
            if (freqHz <= TILT_ANCHORS.first()[0]) return TILT_ANCHORS.first()[1]
            if (freqHz >= TILT_ANCHORS.last()[0]) return TILT_ANCHORS.last()[1]
            val logF = log2(freqHz)
            for (i in 0 until TILT_ANCHORS.size - 1) {
                val fA = TILT_ANCHORS[i][0]
                val gA = TILT_ANCHORS[i][1]
                val fB = TILT_ANCHORS[i + 1][0]
                val gB = TILT_ANCHORS[i + 1][1]
                if (freqHz in fA..fB) {
                    val logA = log2(fA)
                    val logB = log2(fB)
                    val t = if (logB > logA) (logF - logA) / (logB - logA) else 0f
                    return gA + (gB - gA) * t
                }
            }
            return 1.0f
        }
    }
}
