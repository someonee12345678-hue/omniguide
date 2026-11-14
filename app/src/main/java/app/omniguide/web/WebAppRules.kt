package app.omniguide.web

import app.omniguide.cast.CastItem
import app.omniguide.cast.CastResult
import app.omniguide.ledger.LedgerKinds
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import java.net.URI

/** Pure rules for the Android shell around the shared web app (OG-10). No Android classes here, so JVM tests can run them. */
object WebAppRules {
    const val ASSET_HOST = "appassets.androidplatform.net"
    const val ERROR_BAD_JSON = """{"error":"OG_BAD_BRIDGE_JSON"}"""
    const val FOUR_HOURS_MS = 4L * 60 * 60 * 1000

    /** OG-10-01: where the bundled web app is loaded from. */
    fun startUrl(): String = "https://$ASSET_HOST/assets/web/index.html"

    private fun parts(url: String): Pair<String, String?>? = try {
        val u = URI(url.trim())
        val scheme = u.scheme?.lowercase()
        if (scheme == null) null else scheme to u.host?.lowercase()
    } catch (e: Exception) {
        null
    }

    /** True only for the bundled app's own address. Page navigation is limited to this. */
    fun isAssetUrl(url: String): Boolean {
        val p = parts(url) ?: return false
        return p.first == "https" && p.second == ASSET_HOST
    }

    /** OG-10-01: the asset host, and https hosts for media. Never file:, javascript:, http: or anything else. */
    fun isAllowedNavigation(url: String): Boolean {
        val p = parts(url) ?: return false
        return p.first == "https" && !p.second.isNullOrEmpty()
    }

    /** OG-10-02: Fire TV when the maker is Amazon (model strings like AFTT also count). */
    fun isFireTv(manufacturer: String?, model: String?): Boolean {
        val maker = manufacturer?.trim()?.lowercase().orEmpty()
        val m = model?.trim()?.uppercase().orEmpty()
        return maker == "amazon" || (maker.isEmpty() && m.startsWith("AFT"))
    }

    fun platformJson(isFireTv: Boolean, hasCastBridge: Boolean): String =
        buildJsonObject {
            put("isAndroidApp", true)
            put("isFireTv", isFireTv)
            put("hasCastBridge", hasCastBridge && !isFireTv)
        }.toString()

    /** OG-10-02: text from JavaScript to a JSON object, or null when it is not one. Never throws. */
    fun parseObject(text: String?): JsonObject? = try {
        if (text == null) null else Json.parseToJsonElement(text).jsonObject
    } catch (e: Exception) {
        null
    }

    data class LedgerRequest(val kind: String, val summary: String, val keywords: List<String>, val status: String)

    /** Null when the text is bad, the kind is missing, or the app may not write that kind. */
    fun parseLedgerRequest(text: String?): LedgerRequest? {
        val o = parseObject(text) ?: return null
        val kind = (o["kind"] as? JsonPrimitive)?.takeIf { it.isString }?.content ?: return null
        if (!LedgerKinds.mayWrite("app", kind)) return null
        val summary = (o["summary"] as? JsonPrimitive)?.takeIf { it.isString }?.content ?: return null
        val kw = when (val k = o["keywords"]) {
            null -> emptyList()
            is JsonArray -> k.map { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content ?: return null }
            else -> return null
        }
        val status = (o["status"] as? JsonPrimitive)?.contentOrNull ?: "green"
        return LedgerRequest(kind, summary, kw, status)
    }

    data class CastRequest(val item: CastItem, val knownCastable: String, val drm: Boolean)

    fun parseCastRequest(text: String?): CastRequest? {
        val o = parseObject(text) ?: return null
        val url = (o["streamUrl"] as? JsonPrimitive)?.takeIf { it.isString }?.content ?: return null
        if (!isAllowedNavigation(url)) return null
        val title = (o["title"] as? JsonPrimitive)?.takeIf { it.isString }?.content ?: return null
        val kind = when ((o["kind"] as? JsonPrimitive)?.contentOrNull ?: "LIVE_CHANNEL") {
            "LIVE_CHANNEL" -> CastItem.Kind.LIVE_CHANNEL
            "MOVIE" -> CastItem.Kind.MOVIE
            "EPISODE" -> CastItem.Kind.EPISODE
            else -> return null
        }
        val live = (o["isLive"] as? JsonPrimitive)?.booleanOrNull ?: (kind == CastItem.Kind.LIVE_CHANNEL)
        val item = CastItem(
            streamUrl = url,
            isLive = live,
            kind = kind,
            title = title,
            subtitle = (o["subtitle"] as? JsonPrimitive)?.takeIf { it.isString }?.content,
            imageUrl = (o["imageUrl"] as? JsonPrimitive)?.takeIf { it.isString }?.content,
            resumePositionMs = ((o["resumePositionMs"] as? JsonPrimitive)?.longOrNull ?: 0L).coerceAtLeast(0L),
        )
        val castable = (o["knownCastable"] as? JsonPrimitive)?.contentOrNull ?: "unknown"
        val drm = (o["drm"] as? JsonPrimitive)?.booleanOrNull ?: false
        return CastRequest(item, castable, drm)
    }

    fun castResultName(r: CastResult): String = when (r) {
        CastResult.Started -> "Started"
        CastResult.NoDevice -> "NoDevice"
        CastResult.NotCastable -> "NotCastable"
        is CastResult.Failed -> "Failed"
    }

    /** OG-10-03: picture-in-picture only on phones (not TVs, not Fire TV), while playing, Android 8.0 (SDK 26) and up. */
    fun shouldEnterPip(isTv: Boolean, isFireTv: Boolean, playing: Boolean, sdkInt: Int): Boolean =
        !isTv && !isFireTv && playing && sdkInt >= 26

    /** OG-10-04: keep sound going in the background on phones only, while playing, when not in a PiP window and the user allows it. */
    fun shouldKeepAudio(isTv: Boolean, inPip: Boolean, playing: Boolean, userSetting: Boolean): Boolean =
        !isTv && !inPip && playing && userSetting

    /** OG-10-04: background audio stops by itself after 4 hours. */
    fun audioExpired(startedAtMs: Long, nowMs: Long): Boolean = nowMs - startedAtMs >= FOUR_HOURS_MS

    data class LocalAudio(val muted: Boolean, val paused: Boolean)

    enum class CastSessionState { STARTING, STARTED, RESUMED, SUSPENDED, ENDING, ENDED, FAILED }

    /** OG-10-05: while a cast session is on, the local player is muted and paused. */
    fun localAudioFor(state: CastSessionState): LocalAudio = when (state) {
        CastSessionState.STARTED, CastSessionState.RESUMED -> LocalAudio(muted = true, paused = true)
        else -> LocalAudio(muted = false, paused = false)
    }

    /** OG-10-05: the cast button shows only on phones and Android TV with a working cast bridge. */
    fun castButtonVisible(isFireTv: Boolean, hasCastBridge: Boolean): Boolean = !isFireTv && hasCastBridge
}
