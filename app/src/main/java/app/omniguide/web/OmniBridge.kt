package app.omniguide.web

import android.webkit.JavascriptInterface

/** The `OmniAndroid` object the shared web app sees (OG-10-02). Every method returns text and never throws into JavaScript. */
class OmniBridge(
    private val isFireTv: Boolean,
    private val hasCastBridge: () -> Boolean,
    private val appendLedger: (WebAppRules.LedgerRequest) -> Unit,
    private val castOnMain: (WebAppRules.CastRequest) -> String,
    private val onPlaying: (Boolean) -> Unit,
) {
    @JavascriptInterface
    fun platform(): String = try {
        WebAppRules.platformJson(isFireTv, hasCastBridge())
    } catch (e: Throwable) {
        WebAppRules.platformJson(isFireTv, false)
    }

    @JavascriptInterface
    fun ledgerAppend(json: String?): String = try {
        val req = WebAppRules.parseLedgerRequest(json)
        if (req == null) {
            WebAppRules.ERROR_BAD_JSON
        } else {
            appendLedger(req)
            """{"ok":true}"""
        }
    } catch (e: Throwable) {
        WebAppRules.ERROR_BAD_JSON
    }

    @JavascriptInterface
    fun cast(json: String?): String = try {
        val req = WebAppRules.parseCastRequest(json)
        if (req == null) WebAppRules.ERROR_BAD_JSON else castOnMain(req)
    } catch (e: Throwable) {
        WebAppRules.ERROR_BAD_JSON
    }

    /** OG-10-03: the web app says whether video is playing. */
    @JavascriptInterface
    fun setPlaying(playing: Boolean) {
        try {
            onPlaying(playing)
        } catch (e: Throwable) {
            // never throw into JavaScript
        }
    }
}
