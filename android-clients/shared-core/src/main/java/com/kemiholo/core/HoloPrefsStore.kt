package com.kemiholo.core

import android.content.Context
import android.content.SharedPreferences
import java.net.URI

class HoloPrefsStore(context: Context) {
    private val prefs: SharedPreferences =
        context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    var hubUrl: String
        get() = prefs.getString(KEY_HUB_URL, "")?.trim().orEmpty()
        set(value) {
            prefs.edit().putString(KEY_HUB_URL, normalizeHubUrl(value)).apply()
        }

    var hubPin: String
        get() = prefs.getString(KEY_HUB_PIN, "")?.trim().orEmpty()
        set(value) {
            prefs.edit().putString(KEY_HUB_PIN, value.trim()).apply()
        }

    var standaloneOfflineMode: Boolean
        get() = prefs.getBoolean(KEY_STANDALONE_MODE, hubUrl.isBlank())
        set(value) {
            prefs.edit().putBoolean(KEY_STANDALONE_MODE, value).apply()
        }

    var tvAutoSendVoice: Boolean
        get() = prefs.getBoolean(KEY_TV_AUTO_SEND_VOICE, false)
        set(value) {
            prefs.edit().putBoolean(KEY_TV_AUTO_SEND_VOICE, value).apply()
        }

    var notificationsEnabled: Boolean
        get() = prefs.getBoolean(KEY_NOTIFICATIONS_ENABLED, true)
        set(value) {
            prefs.edit().putBoolean(KEY_NOTIFICATIONS_ENABLED, value).apply()
        }

    var hasShownFirstLaunchSetup: Boolean
        get() = prefs.getBoolean(KEY_SHOWN_FIRST_SETUP, false)
        set(value) {
            prefs.edit().putBoolean(KEY_SHOWN_FIRST_SETUP, value).apply()
        }

    var mobileKeepScreenOnClock: Boolean
        get() = prefs.getBoolean(KEY_MOBILE_KEEP_SCREEN_ON_CLOCK, false)
        set(value) {
            prefs.edit().putBoolean(KEY_MOBILE_KEEP_SCREEN_ON_CLOCK, value).apply()
        }

    var pedestalVisible: Boolean
        get() = prefs.getBoolean(KEY_PEDESTAL_VISIBLE, true)
        set(value) {
            prefs.edit().putBoolean(KEY_PEDESTAL_VISIBLE, value).apply()
        }

    var characterVisible: Boolean
        get() = prefs.getBoolean(KEY_CHARACTER_VISIBLE, true)
        set(value) {
            prefs.edit().putBoolean(KEY_CHARACTER_VISIBLE, value).apply()
        }

    var dioramaEnabled: Boolean
        get() = prefs.getBoolean(KEY_DIORAMA_ENABLED, true)
        set(value) {
            prefs.edit().putBoolean(KEY_DIORAMA_ENABLED, value).apply()
        }

    val isHubConfigured: Boolean
        get() = !standaloneOfflineMode && hubUrl.isNotBlank()

    fun configuredHubHost(): String {
        val raw = hubUrl
        if (raw.isBlank()) return ""
        return try {
            URI(raw).host?.lowercase().orEmpty()
        } catch (_: Throwable) {
            ""
        }
    }

    fun getTrustedCertSha256(host: String): String {
        if (host.isBlank()) return ""
        return prefs.getString("$KEY_CERT_PREFIX${host.lowercase()}", "").orEmpty()
    }

    fun setTrustedCertSha256(host: String, sha256: String) {
        if (host.isBlank()) return
        prefs.edit().putString("$KEY_CERT_PREFIX${host.lowercase()}", sha256.uppercase()).apply()
    }

    fun clearTrustedCertForHost(host: String) {
        if (host.isBlank()) return
        prefs.edit().remove("$KEY_CERT_PREFIX${host.lowercase()}").apply()
    }

    fun clearAllTrustedCerts() {
        val editor = prefs.edit()
        for (k in prefs.all.keys) {
            if (k.startsWith(KEY_CERT_PREFIX)) {
                editor.remove(k)
            }
        }
        editor.apply()
    }

    companion object {
        private const val PREFS_NAME = "kemiholo_client_prefs_v1"
        private const val KEY_HUB_URL = "hub_url"
        private const val KEY_HUB_PIN = "hub_pin"
        private const val KEY_STANDALONE_MODE = "standalone_offline_mode"
        private const val KEY_TV_AUTO_SEND_VOICE = "tv_auto_send_voice"
        private const val KEY_NOTIFICATIONS_ENABLED = "notifications_enabled"
        private const val KEY_SHOWN_FIRST_SETUP = "shown_first_setup"
        private const val KEY_MOBILE_KEEP_SCREEN_ON_CLOCK = "mobile_keep_screen_on_clock"
        private const val KEY_PEDESTAL_VISIBLE = "stage_pedestal_visible"
        private const val KEY_CHARACTER_VISIBLE = "stage_character_visible"
        private const val KEY_DIORAMA_ENABLED = "stage_diorama_enabled"
        private const val KEY_CERT_PREFIX = "tofu_cert_sha256_"

        fun normalizeHubUrl(input: String): String {
            val trimmed = input.trim()
            if (trimmed.isBlank()) return ""
            val withScheme = if (trimmed.startsWith("http://", ignoreCase = true) ||
                trimmed.startsWith("https://", ignoreCase = true)
            ) {
                trimmed
            } else {
                "https://$trimmed"
            }
            return withScheme.trimEnd('/')
        }
    }
}
