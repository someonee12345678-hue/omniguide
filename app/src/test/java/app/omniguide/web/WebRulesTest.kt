package app.omniguide.web

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Batch OG-10: the pure rules behind the Android shell (made-up data only). */
class WebRulesTest {

    @Test fun og10_01_asset_url_is_https_app_assets() {
        println("Canary check: PHONE = POCKET -> pip")
        assertEquals("https://appassets.androidplatform.net/assets/web/index.html", WebRules.startUrl())
        assertTrue(WebRules.isAssetUrl(WebRules.startUrl()))
        assertFalse(WebRules.isAssetUrl("https://example.com/assets/web/index.html"))
        assertFalse(WebRules.isAssetUrl("http://appassets.androidplatform.net/assets/web/index.html"))
        assertFalse(WebRules.isAssetUrl(null))
    }

    @Test fun og10_01_blocks_non_asset_navigation() {
        assertTrue(WebRules.isAllowedNavigation(WebRules.startUrl()))
        assertTrue(WebRules.isAllowedNavigation("https://example.com/live/example-news-24.m3u8"))
        assertFalse(WebRules.isAllowedNavigation("file:///data/data/app.omniguide/secret.txt"))
        assertFalse(WebRules.isAllowedNavigation("javascript:alert(1)"))
        assertFalse(WebRules.isAllowedNavigation("http://example.com/stream.m3u8"))
        assertFalse(WebRules.isAllowedNavigation("content://example/contacts"))
        assertFalse(WebRules.isAllowedNavigation("data:text/html,hello"))
        assertFalse(WebRules.isAllowedNavigation(""))
        assertFalse(WebRules.isAllowedNavigation(null))
        assertFalse(WebRules.isAllowedNavigation("https://"))
    }

    @Test fun og10_02_parses_bridge_json_or_reports_error() {
        val ok = WebRules.parseBridgeJson("""{"kind":"app_start","summary":"Example"}""")
        assertNotNull(ok)
        assertEquals(2, ok!!.size)
        assertNull(WebRules.parseBridgeJson("not json"))
        assertNull(WebRules.parseBridgeJson("[1,2,3]"))
        assertNull(WebRules.parseBridgeJson(""))
        assertNull(WebRules.parseBridgeJson(null))
        assertEquals("""{"error":"OG_BAD_BRIDGE_JSON"}""", WebRules.BAD_JSON)
    }

    @Test fun og10_02_fire_tv_detection() {
        assertTrue(WebRules.isFireTv("Amazon", "AFTMM"))
        assertTrue(WebRules.isFireTv("amazon", "Example"))
        assertTrue(WebRules.isFireTv("Example", "AFTSS"))
        assertFalse(WebRules.isFireTv("Example Maker", "Example Phone"))
        assertFalse(WebRules.isFireTv(null, null))
    }

    @Test fun og10_03_pip_allowed_only_on_phones() {
        assertTrue(WebRules.shouldEnterPip(isTv = false, isFireTv = false, playing = true, sdkInt = 26))
        assertTrue(WebRules.shouldEnterPip(false, false, true, 34))
        assertFalse(WebRules.shouldEnterPip(true, false, true, 34))
        assertFalse(WebRules.shouldEnterPip(false, true, true, 34))
        assertFalse(WebRules.shouldEnterPip(false, false, false, 34))
        assertFalse(WebRules.shouldEnterPip(false, false, true, 25))
    }

    @Test fun og10_04_background_rules() {
        assertTrue(WebRules.shouldKeepAudio(isTv = false, inPip = false, playing = true, userSetting = true))
        assertFalse(WebRules.shouldKeepAudio(true, false, true, true))
        assertFalse(WebRules.shouldKeepAudio(false, true, true, true))
        assertFalse(WebRules.shouldKeepAudio(false, false, false, true))
        assertFalse(WebRules.shouldKeepAudio(false, false, true, false))
    }

    @Test fun og10_04_four_hour_cap() {
        val start = 1_000L
        assertFalse(WebRules.backgroundExpired(start, start))
        assertFalse(WebRules.backgroundExpired(start, start + 4L * 60 * 60 * 1000 - 1))
        assertTrue(WebRules.backgroundExpired(start, start + 4L * 60 * 60 * 1000))
        assertEquals(14_400_000L, WebRules.MAX_BACKGROUND_MS)
    }

    @Test fun og10_05_cast_state_to_local_audio() {
        assertEquals(WebRules.LocalAudio(muted = true, paused = true), WebRules.localAudioWhenCasting(true))
        assertEquals(WebRules.LocalAudio(muted = false, paused = false), WebRules.localAudioWhenCasting(false))
        // Titles resume from the cast position, channels at the live edge (null); a bad negative position becomes 0.
        assertEquals(90_000L, WebRules.resumePositionAfterCast(isLive = false, castPositionMs = 90_000L))
        assertNull(WebRules.resumePositionAfterCast(isLive = true, castPositionMs = 90_000L))
        assertEquals(0L, WebRules.resumePositionAfterCast(false, -5L))
        assertTrue(WebRules.localAudioScript(WebRules.LocalAudio(true, true)).contains("muted=true"))
        assertTrue(WebRules.resumeScript(90_000L).contains("currentTime=90.0"))
        assertTrue(WebRules.resumeScript(null).contains("seekable"))
    }

    @Test fun og10_05_no_cast_on_fire_tv() {
        assertTrue(WebRules.castAvailable(isFireTv = false, hasCastBridge = true))
        assertFalse(WebRules.castAvailable(isFireTv = true, hasCastBridge = true))
        assertFalse(WebRules.castAvailable(isFireTv = false, hasCastBridge = false))
    }
}
