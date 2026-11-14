package app.omniguide.web

import android.Manifest
import android.annotation.SuppressLint
import android.app.PictureInPictureParams
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Rational
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.webkit.WebViewAssetLoader
import app.omniguide.OmniGuideApp
import app.omniguide.cast.OmniCastManager
import com.google.android.gms.cast.framework.CastContext
import com.google.android.gms.cast.framework.CastSession
import com.google.android.gms.cast.framework.SessionManagerListener
import kotlinx.coroutines.launch
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit

/** OG-10: shows the shared web app (bundled in assets/web) with picture-in-picture, background audio and casting. */
class WebAppActivity : ComponentActivity() {
    private lateinit var webView: WebView
    private val main = Handler(Looper.getMainLooper())
    private var isTv = false
    private var isFireTv = false
    @Volatile private var playing = false
    private var inPip = false
    private var castManager: OmniCastManager? = null
    private var castContext: CastContext? = null
    private var lastCastLive = true
    private var lastCastPositionMs = 0L

    private val askNotifications = registerForActivityResult(ActivityResultContracts.RequestPermission()) { }

    private val castListener = object : SessionManagerListener<CastSession> {
        private fun set(state: WebAppRules.CastSessionState) = applyCastState(state)
        override fun onSessionStarting(s: CastSession) = set(WebAppRules.CastSessionState.STARTING)
        override fun onSessionStarted(s: CastSession, id: String) = set(WebAppRules.CastSessionState.STARTED)
        override fun onSessionStartFailed(s: CastSession, e: Int) = set(WebAppRules.CastSessionState.FAILED)
        override fun onSessionEnding(s: CastSession) = set(WebAppRules.CastSessionState.ENDING)
        override fun onSessionEnded(s: CastSession, e: Int) = set(WebAppRules.CastSessionState.ENDED)
        override fun onSessionResuming(s: CastSession, id: String) = set(WebAppRules.CastSessionState.STARTING)
        override fun onSessionResumed(s: CastSession, was: Boolean) = set(WebAppRules.CastSessionState.RESUMED)
        override fun onSessionResumeFailed(s: CastSession, e: Int) = set(WebAppRules.CastSessionState.FAILED)
        override fun onSessionSuspended(s: CastSession, reason: Int) = set(WebAppRules.CastSessionState.SUSPENDED)
    }

    @SuppressLint("SetJavaScriptEnabled", "JavascriptInterface")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        isTv = packageManager.hasSystemFeature(PackageManager.FEATURE_LEANBACK)
        isFireTv = WebAppRules.isFireTv(Build.MANUFACTURER, Build.MODEL)

        if (!isFireTv) {
            try {
                val ctx = CastContext.getSharedInstance(this)
                castContext = ctx
                castManager = OmniCastManager(ctx) { item, pos -> lastCastLive = item.isLive; lastCastPositionMs = pos }
                ctx.sessionManager.addSessionManagerListener(castListener, CastSession::class.java)
            } catch (e: Throwable) {
                castManager = null // no Google Play services: the cast button stays hidden
            }
        }

        val loader = WebViewAssetLoader.Builder()
            .setDomain(WebAppRules.ASSET_HOST)
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        webView = WebView(this).also { wv ->
            wv.settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                allowFileAccess = false
                allowContentAccess = false
                mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                mediaPlaybackRequiresUserGesture = false
            }
            wv.webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
                    !WebAppRules.isAssetUrl(request.url.toString())

                override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                    val url = request.url.toString()
                    if (!WebAppRules.isAllowedNavigation(url)) {
                        return WebResourceResponse("text/plain", "utf-8", 403, "Blocked", emptyMap(), "".byteInputStream())
                    }
                    return loader.shouldInterceptRequest(request.url)
                }
            }
            wv.addJavascriptInterface(
                OmniBridge(
                    isFireTv = isFireTv,
                    hasCastBridge = { WebAppRules.castButtonVisible(isFireTv, castManager != null) },
                    appendLedger = { req ->
                        val app = application as OmniGuideApp
                        app.appScope.launch {
                            try {
                                app.ledger.append(req.kind, req.summary, req.keywords, req.status)
                            } catch (e: Exception) {
                                // a refused entry must not crash the app
                            }
                        }
                    },
                    castOnMain = { req -> castOnMainThread(req) },
                    onPlaying = { playing = it },
                ),
                "OmniAndroid",
            )
            setContentView(wv)
            wv.loadUrl(WebAppRules.startUrl())
        }

        AudioKeepAliveService.command = { cmd ->
            main.post { runJs("var v=document.querySelector('video'); if(v){ v.$cmd(); }") }
        }

        val prefs = getSharedPreferences("omni_web", MODE_PRIVATE)
        if (Build.VERSION.SDK_INT >= 33 && !isTv && !prefs.getBoolean("asked_notifications", false)) {
            prefs.edit().putBoolean("asked_notifications", true).apply()
            askNotifications.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
    }

    private fun runJs(js: String) {
        if (::webView.isInitialized) webView.evaluateJavascript(js, null)
    }

    private fun castOnMainThread(req: WebAppRules.CastRequest): String {
        val manager = castManager ?: return "NoDevice"
        val f = CompletableFuture<String>()
        main.post {
            try {
                lastCastLive = req.item.isLive
                f.complete(WebAppRules.castResultName(manager.cast(req.item, req.knownCastable, req.drm)))
            } catch (e: Throwable) {
                f.complete("Failed")
            }
        }
        return try { f.get(3, TimeUnit.SECONDS) } catch (e: Exception) { "Failed" }
    }

    /** OG-10-05: mute and pause the local player while casting; on return, resume at the cast position (on demand) or the live edge. */
    private fun applyCastState(state: WebAppRules.CastSessionState) {
        val local = WebAppRules.localAudioFor(state)
        val casting = local.muted
        val resume = if (!casting && !lastCastLive && lastCastPositionMs > 0) lastCastPositionMs.toString() else "null"
        runJs("if(window.localAudioWhenCasting){window.localAudioWhenCasting($casting,{live:$lastCastLive,resumeAtMs:$resume});}")
    }

    override fun onUserLeaveHint() {
        super.onUserLeaveHint()
        if (WebAppRules.shouldEnterPip(isTv, isFireTv, playing, Build.VERSION.SDK_INT)) {
            try {
                enterPictureInPictureMode(PictureInPictureParams.Builder().setAspectRatio(Rational(16, 9)).build())
                inPip = true
            } catch (e: Exception) {
                inPip = false
            }
        }
    }

    override fun onPictureInPictureModeChanged(isInPictureInPictureMode: Boolean, newConfig: Configuration) {
        super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig)
        inPip = isInPictureInPictureMode
    }

    override fun onPause() {
        super.onPause()
        val setting = getSharedPreferences("omni_web", MODE_PRIVATE).getBoolean("background_audio", true)
        if (WebAppRules.shouldKeepAudio(isTv, inPip, playing, setting)) {
            try { AudioKeepAliveService.start(this) } catch (e: Exception) { /* not allowed right now */ }
        }
    }

    override fun onResume() {
        super.onResume()
        AudioKeepAliveService.stop(this)
        if (::webView.isInitialized) webView.onResume()
    }

    override fun onStop() {
        super.onStop()
        val setting = getSharedPreferences("omni_web", MODE_PRIVATE).getBoolean("background_audio", true)
        // Pause the page only when we are not keeping its sound alive.
        if (!WebAppRules.shouldKeepAudio(isTv, inPip, playing, setting) && ::webView.isInitialized) webView.onPause()
    }

    override fun onDestroy() {
        castContext?.sessionManager?.removeSessionManagerListener(castListener, CastSession::class.java)
        AudioKeepAliveService.command = null
        AudioKeepAliveService.stop(this)
        if (::webView.isInitialized) webView.destroy()
        super.onDestroy()
    }
}
