package app.omniguide.web

import android.Manifest
import android.annotation.SuppressLint
import android.app.PictureInPictureParams
import android.content.Context
import android.content.SharedPreferences
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Rational
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.webkit.WebViewAssetLoader
import app.omniguide.OmniGuideApp
import app.omniguide.cast.CastItem
import app.omniguide.cast.CastResult
import app.omniguide.cast.OmniCastManager
import app.omniguide.ledger.LedgerKinds
import com.google.android.gms.cast.framework.CastContext
import com.google.android.gms.cast.framework.CastSession
import com.google.android.gms.cast.framework.SessionManagerListener
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put

/** OG-10: shows the shared web app in a WebView, with picture-in-picture, background audio and casting. */
class WebAppActivity : ComponentActivity() {
    private lateinit var webView: WebView
    private lateinit var prefs: SharedPreferences
    private val main = Handler(Looper.getMainLooper())

    private val isTv by lazy { packageManager.hasSystemFeature(PackageManager.FEATURE_LEANBACK) }
    private val isFireTv by lazy { WebRules.isFireTv(Build.MANUFACTURER, Build.MODEL) }

    @Volatile private var playing = false
    private var inPip = false
    private var castManager: OmniCastManager? = null
    private var castContext: CastContext? = null
    private var lastCastLive = true

    private val askNotifications =
        registerForActivityResult(ActivityResultContracts.RequestPermission()) { /* answer isn't needed */ }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        prefs = getSharedPreferences("omniguide_web", Context.MODE_PRIVATE)

        // Cast needs Google Play services; without it the bridge simply reports no cast support.
        castContext = try { CastContext.getSharedInstance(this) } catch (e: Exception) { null }
        castManager = castContext?.let { OmniCastManager(it) }
        castContext?.sessionManager?.addSessionManagerListener(castListener, CastSession::class.java)

        val loader = WebViewAssetLoader.Builder()
            .setDomain(WebRules.ASSET_HOST)
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        webView = WebView(this).apply {
            layoutParams = ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            settings.mediaPlaybackRequiresUserGesture = false
            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
                    !WebRules.isAssetUrl(request.url.toString())

                override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                    val url = request.url.toString()
                    if (!WebRules.isAllowedNavigation(url)) {
                        return WebResourceResponse("text/plain", "utf-8", 403, "Blocked", emptyMap(), null)
                    }
                    return loader.shouldInterceptRequest(request.url)
                }
            }
            addJavascriptInterface(Bridge(), "OmniAndroid")
        }
        setContentView(webView)
        webView.loadUrl(WebRules.startUrl())

        BackgroundAudio.handler = { cmd ->
            main.post { webView.evaluateJavascript(WebRules.playPauseScript(cmd == "play"), null) }
        }

        // Android 13 and newer: ask for notification permission once (for the background-audio notification).
        if (Build.VERSION.SDK_INT >= 33 && !isTv &&
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED &&
            !prefs.getBoolean(KEY_ASKED_NOTIFICATIONS, false)
        ) {
            prefs.edit().putBoolean(KEY_ASKED_NOTIFICATIONS, true).apply()
            askNotifications.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
    }

    // OG-10-03
    override fun onUserLeaveHint() {
        super.onUserLeaveHint()
        if (WebRules.shouldEnterPip(isTv, isFireTv, playing, Build.VERSION.SDK_INT)) {
            try {
                enterPictureInPictureMode(PictureInPictureParams.Builder().setAspectRatio(Rational(16, 9)).build())
            } catch (e: Exception) {
                // PiP not available on this device: carry on without it
            }
        }
    }

    override fun onPictureInPictureModeChanged(isInPictureInPictureMode: Boolean, newConfig: Configuration) {
        super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig)
        inPip = isInPictureInPictureMode
    }

    // OG-10-04
    override fun onStop() {
        super.onStop()
        // In PiP the activity is still visible, so isFinishing and inPip tell the real cases apart.
        if (!isFinishing && WebRules.shouldKeepAudio(isTv, inPip, playing, prefs.getBoolean(KEY_BACKGROUND_AUDIO, true))) {
            BackgroundAudio.start(this)
        }
    }

    override fun onStart() {
        super.onStart()
        BackgroundAudio.stop(this)
    }

    override fun onDestroy() {
        castContext?.sessionManager?.removeSessionManagerListener(castListener, CastSession::class.java)
        BackgroundAudio.handler = null
        BackgroundAudio.stop(this)
        webView.destroy()
        super.onDestroy()
    }

    // OG-10-05: while casting, the local player is paused and muted; afterwards it resumes.
    private val castListener = object : SessionManagerListener<CastSession> {
        private fun runScript(script: String) {
            main.post { webView.evaluateJavascript(script, null) }
        }

        private fun started() {
            runScript(WebRules.localAudioScript(WebRules.localAudioWhenCasting(true)))
        }

        private fun ended(session: CastSession?) {
            val position = session?.remoteMediaClient?.approximateStreamPosition ?: 0L
            runScript(WebRules.resumeScript(WebRules.resumePositionAfterCast(lastCastLive, position)))
        }

        override fun onSessionStarting(session: CastSession) {}
        override fun onSessionStarted(session: CastSession, sessionId: String) = started()
        override fun onSessionStartFailed(session: CastSession, error: Int) {}
        override fun onSessionEnding(session: CastSession) {}
        override fun onSessionEnded(session: CastSession, error: Int) = ended(session)
        override fun onSessionResuming(session: CastSession, sessionId: String) {}
        override fun onSessionResumed(session: CastSession, wasSuspended: Boolean) = started()
        override fun onSessionResumeFailed(session: CastSession, error: Int) {}
        override fun onSessionSuspended(session: CastSession, reason: Int) {}
    }

    private fun <T> onMainThread(block: () -> T): T? {
        if (Looper.myLooper() == Looper.getMainLooper()) return block()
        val result = AtomicReference<T?>()
        val done = CountDownLatch(1)
        main.post {
            try { result.set(block()) } finally { done.countDown() }
        }
        return if (done.await(5, TimeUnit.SECONDS)) result.get() else null
    }

    /** OG-10-02: what the web page can call as window.OmniAndroid.*. Never throws into JavaScript. */
    inner class Bridge {
        @JavascriptInterface
        fun platform(): String = buildJsonObject {
            put("isAndroidApp", true)
            put("isFireTv", isFireTv)
            put("hasCastBridge", WebRules.castAvailable(isFireTv, castManager != null))
        }.toString()

        @JavascriptInterface
        fun setPlaying(isPlaying: Boolean) {
            playing = isPlaying
        }

        @JavascriptInterface
        fun ledgerAppend(json: String?): String {
            return try {
                val o = WebRules.parseBridgeJson(json) ?: return WebRules.BAD_JSON
                val kind = (o["kind"] as? JsonPrimitive)?.contentOrNull ?: return WebRules.BAD_JSON
                if (!LedgerKinds.mayWrite("app", kind)) return """{"error":"OG_BAD_LEDGER_KIND"}"""
                val summary = (o["summary"] as? JsonPrimitive)?.contentOrNull ?: kind
                val keywords = (o["keywords"] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.contentOrNull } ?: emptyList()
                val status = (o["status"] as? JsonPrimitive)?.contentOrNull ?: "green"
                if (status != "green" && status != "red" && status != "grey") return WebRules.BAD_JSON
                val payload = o["payload"] as? JsonObject
                val app = application as OmniGuideApp
                app.appScope.launch {
                    try {
                        app.ledger.append(kind, summary, keywords, status, payload)
                    } catch (e: Exception) {
                        // a failed log write must never crash the app
                    }
                }
                """{"ok":true}"""
            } catch (e: Exception) {
                WebRules.BAD_JSON
            }
        }

        @JavascriptInterface
        fun cast(json: String?): String {
            return try {
                val o = WebRules.parseBridgeJson(json) ?: return WebRules.BAD_JSON
                val url = (o["streamUrl"] as? JsonPrimitive)?.contentOrNull
                if (url.isNullOrBlank() || !WebRules.isAllowedNavigation(url)) return WebRules.BAD_JSON
                val isLive = (o["isLive"] as? JsonPrimitive)?.booleanOrNull ?: true
                val kind = when ((o["kind"] as? JsonPrimitive)?.contentOrNull) {
                    "MOVIE" -> CastItem.Kind.MOVIE
                    "EPISODE" -> CastItem.Kind.EPISODE
                    else -> CastItem.Kind.LIVE_CHANNEL
                }
                val item = CastItem(
                    streamUrl = url,
                    mimeType = (o["mimeType"] as? JsonPrimitive)?.contentOrNull ?: "application/x-mpegURL",
                    isLive = isLive,
                    kind = kind,
                    title = (o["title"] as? JsonPrimitive)?.contentOrNull ?: "",
                    subtitle = (o["subtitle"] as? JsonPrimitive)?.contentOrNull,
                    imageUrl = (o["imageUrl"] as? JsonPrimitive)?.contentOrNull,
                    resumePositionMs = (o["resumePositionMs"] as? JsonPrimitive)?.longOrNull ?: 0L,
                )
                val castable = (o["castable"] as? JsonPrimitive)?.contentOrNull ?: "unknown"
                val drm = (o["drm"] as? JsonPrimitive)?.booleanOrNull ?: false
                val manager = castManager
                if (isFireTv || manager == null) return CastResult.NoDevice::class.simpleName ?: "NoDevice"
                lastCastLive = isLive
                val result = onMainThread { manager.cast(item, castable, drm) } ?: CastResult.Failed("timeout")
                result::class.simpleName ?: "Failed"
            } catch (e: Exception) {
                WebRules.BAD_JSON
            }
        }
    }

    companion object {
        private const val KEY_ASKED_NOTIFICATIONS = "asked_notifications"
        private const val KEY_BACKGROUND_AUDIO = "background_audio"
    }
}
