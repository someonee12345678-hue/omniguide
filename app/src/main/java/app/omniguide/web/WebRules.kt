package app.omniguide.web

import java.net.URI
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject

/** Batch OG-10: pure rules (no Android classes) so JVM unit tests can check them. */
object WebRules {
    const val ASSET_HOST = "appassets.androidplatform.net"
    const val BAD_JSON = """{"error":"OG_BAD_BRIDGE_JSON"}"""

    /** Background audio stops by itself after 4 hours. */
    const val MAX_BACKGROUND_MS = 4L * 60 * 60 * 1000

    /** OG-10-01: where the shared web app is loaded from. */
    fun startUrl(): String = "https://$ASSET_HOST/assets/web/index.html"

    private fun parts(url: String?): URI? = try {
        if (url.isNullOrBlank()) null else URI(url.trim())
    } catch (e: Exception) {
        null
    }

    /** True for the bundled web app's own pages. */
    fun isAssetUrl(url: String?): Boolean {
        val u = parts(url) ?: return false
        return u.scheme.equals("https", true) && u.host.equals(ASSET_HOST, true) &&
            (u.path ?: "").startsWith("/assets/")
    }

    /**
     * OG-10-01: only the asset host and https hosts (streams, logos, guide data) are allowed.
     * Never file:, javascript:, content:, data: or plain http:.
     */
    fun isAllowedNavigation(url: String?): Boolean {
        val u = parts(url) ?: return false
        return u.scheme.equals("https", true) && !u.host.isNullOrEmpty()
    }

    /** OG-10-02: the text sent by the web app, or null when it isn't a JSON object. */
    fun parseBridgeJson(text: String?): JsonObject? = try {
        if (text.isNullOrBlank()) null else Json.parseToJsonElement(text).jsonObject
    } catch (e: Exception) {
        null
    }

    /** OG-10-02: Fire TV devices report Amazon as the maker (their model names start with AFT). */
    fun isFireTv(manufacturer: String?, model: String?): Boolean =
        manufacturer.equals("Amazon", ignoreCase = true) || (model ?: "").startsWith("AFT", ignoreCase = true)

    /** OG-10-03: picture-in-picture only on phones (Android 8 or newer), only while video plays. */
    fun shouldEnterPip(isTv: Boolean, isFireTv: Boolean, playing: Boolean, sdkInt: Int): Boolean =
        !isTv && !isFireTv && playing && sdkInt >= 26

    /** OG-10-04: keep audio going in the background only on phones, not in PiP, while playing, if allowed. */
    fun shouldKeepAudio(isTv: Boolean, inPip: Boolean, playing: Boolean, userSetting: Boolean): Boolean =
        !isTv && !inPip && playing && userSetting

    /** OG-10-04: true once the 4 hour limit is reached. */
    fun backgroundExpired(startedAtMs: Long, nowMs: Long): Boolean = nowMs - startedAtMs >= MAX_BACKGROUND_MS

    data class LocalAudio(val muted: Boolean, val paused: Boolean)

    /** OG-10-05: same mapping as the web app's localAudioWhenCasting. */
    fun localAudioWhenCasting(castActive: Boolean): LocalAudio =
        if (castActive) LocalAudio(muted = true, paused = true) else LocalAudio(muted = false, paused = false)

    /** OG-10-05: the cast button shows only on the Android app, not on Fire TV, and only with a cast bridge. */
    fun castAvailable(isFireTv: Boolean, hasCastBridge: Boolean): Boolean = !isFireTv && hasCastBridge

    /** OG-10-05: where local playback resumes after casting: the cast position for titles, null (live edge) for channels. */
    fun resumePositionAfterCast(isLive: Boolean, castPositionMs: Long): Long? =
        if (isLive) null else castPositionMs.coerceAtLeast(0L)

    /** JavaScript run in the page to apply the local-audio state (pause and mute the local video). */
    fun localAudioScript(audio: LocalAudio): String =
        "(function(){var v=document.querySelectorAll('video');for(var i=0;i<v.length;i++){" +
            "v[i].muted=${audio.muted};if(${audio.paused}){v[i].pause();}}})();"

    /** JavaScript run when casting ends: resume locally, from the cast position or at the live edge. */
    fun resumeScript(resumeMs: Long?): String {
        val seek = if (resumeMs != null) {
            "v[i].currentTime=${resumeMs / 1000.0};"
        } else {
            "if(v[i].seekable&&v[i].seekable.length){v[i].currentTime=Math.max(v[i].seekable.start(0),v[i].seekable.end(v[i].seekable.length-1)-3);}"
        }
        return "(function(){var v=document.querySelectorAll('video');for(var i=0;i<v.length;i++){" +
            "v[i].muted=false;$seek var p=v[i].play();if(p&&p.catch){p.catch(function(){});}}})();"
    }

    /** JavaScript for the notification buttons. */
    fun playPauseScript(play: Boolean): String =
        "(function(){var v=document.querySelectorAll('video');for(var i=0;i<v.length;i++){" +
            (if (play) "var p=v[i].play();if(p&&p.catch){p.catch(function(){});}" else "v[i].pause();") + "}})();"
}
