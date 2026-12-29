package com.kemiholo.core

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer

/**
 * Strictly Main-Thread Android [SpeechRecognizer] bridge (zh-CN free-form dictation with live partial streaming).
 * Guarantees all [SpeechRecognizer] lifecycle operations (`createSpeechRecognizer`, `startListening`,
 * `stopListening`, `cancel`, `destroy`) execute strictly on [Looper.getMainLooper].
 */
class NativeSpeechHelper(private val context: Context) {

    interface Callback {
        fun onListeningStarted()
        fun onPartialText(partial: String)
        fun onFinalText(finalText: String)
        fun onError(message: String)
        fun onErrorCode(errorCode: Int, message: String) {
            onError(message)
        }
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private var recognizer: SpeechRecognizer? = null
    private var activeCallback: Callback? = null
    private var lastPartial: String = ""

    @Volatile
    var isListening: Boolean = false
        private set

    private fun runOnMain(block: () -> Unit) {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            block()
        } else {
            mainHandler.post(block)
        }
    }

    fun startListening(
        callback: Callback,
        language: String = "zh-CN",
        hostContext: Context = context
    ) {
        runOnMain {
            stopInternalOnMain(notifyCancel = false)

            val recognizerAvailable = try {
                SpeechRecognizer.isRecognitionAvailable(hostContext)
            } catch (_: Throwable) {
                true
            }
            if (!recognizerAvailable) {
                callback.onErrorCode(
                    SpeechRecognizer.ERROR_CLIENT,
                    "当前系统未安装原生语音识别引擎，请检查系统语音识别服务"
                )
                return@runOnMain
            }

            activeCallback = callback
            lastPartial = ""

            val sr = try {
                SpeechRecognizer.createSpeechRecognizer(hostContext)
            } catch (e: Throwable) {
                try {
                    SpeechRecognizer.createSpeechRecognizer(context.applicationContext)
                } catch (e2: Throwable) {
                    callback.onErrorCode(
                        SpeechRecognizer.ERROR_CLIENT,
                        "语音引擎初始化失败: ${e2.message ?: "未知错误"}"
                    )
                    return@runOnMain
                }
            }
            recognizer = sr

            sr.setRecognitionListener(object : RecognitionListener {
                override fun onReadyForSpeech(params: Bundle?) {
                    isListening = true
                    callback.onListeningStarted()
                }

                override fun onBeginningOfSpeech() {
                    isListening = true
                }

                override fun onRmsChanged(rmsdB: Float) {}

                override fun onBufferReceived(buffer: ByteArray?) {}

                override fun onEndOfSpeech() {}

                override fun onError(error: Int) {
                    isListening = false
                    if ((error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT) &&
                        lastPartial.isNotBlank()
                    ) {
                        val recovered = lastPartial.trim()
                        lastPartial = ""
                        callback.onFinalText(recovered)
                        return
                    }
                    val reason = when (error) {
                        SpeechRecognizer.ERROR_AUDIO -> "麦克风音频采集异常（请确认手机在前台解锁状态）"
                        SpeechRecognizer.ERROR_CLIENT -> "语音会话已结束"
                        SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "请解锁手机屏幕并授予麦克风录音权限"
                        SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT -> "语音识别网络连接超时"
                        SpeechRecognizer.ERROR_NO_MATCH -> "未听清语音内容，请重试"
                        SpeechRecognizer.ERROR_RECOGNIZER_BUSY -> "语音引擎正忙，请稍候"
                        SpeechRecognizer.ERROR_SERVER -> "语音识别服务暂时不可用"
                        SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> "未检测到说话声音"
                        else -> "语音识别中断 ($error)"
                    }
                    callback.onErrorCode(error, reason)
                }

                override fun onResults(results: Bundle?) {
                    isListening = false
                    val matches = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                    val best = matches?.firstOrNull { it.isNotBlank() }?.trim()
                        ?: lastPartial.trim()
                    lastPartial = ""
                    if (best.isNotEmpty()) {
                        callback.onFinalText(best)
                    } else {
                        callback.onErrorCode(SpeechRecognizer.ERROR_NO_MATCH, "未识别到有效文字")
                    }
                }

                override fun onPartialResults(partialResults: Bundle?) {
                    val matches = partialResults?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                    val part = matches?.firstOrNull { it.isNotBlank() }?.trim().orEmpty()
                    if (part.isNotEmpty() && part != lastPartial) {
                        lastPartial = part
                        callback.onPartialText(part)
                    }
                }

                override fun onEvent(eventType: Int, params: Bundle?) {}
            })

            val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                putExtra(RecognizerIntent.EXTRA_LANGUAGE, language)
                putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, language)
                putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 3)
                putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, context.packageName)
            }

            try {
                isListening = true
                sr.startListening(intent)
            } catch (e: Throwable) {
                isListening = false
                callback.onErrorCode(
                    SpeechRecognizer.ERROR_CLIENT,
                    "无法启动语音听写: ${e.message ?: "服务不可用"}"
                )
            }
        }
    }

    fun stopListening() {
        runOnMain {
            isListening = false
            try {
                recognizer?.stopListening()
            } catch (_: Throwable) {
            }
        }
    }

    fun cancelListening() {
        runOnMain {
            stopInternalOnMain(notifyCancel = true)
        }
    }

    fun destroy() {
        runOnMain {
            stopInternalOnMain(notifyCancel = false)
        }
    }

    private fun stopInternalOnMain(notifyCancel: Boolean) {
        isListening = false
        lastPartial = ""
        val cb = activeCallback
        activeCallback = null
        try {
            recognizer?.cancel()
            recognizer?.destroy()
        } catch (_: Throwable) {
        }
        recognizer = null
        if (notifyCancel) {
            cb?.onErrorCode(SpeechRecognizer.ERROR_CLIENT, "已取消语音输入")
        }
    }
}
