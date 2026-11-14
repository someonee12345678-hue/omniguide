package app.omniguide.web

import app.omniguide.cast.CastItem
import app.omniguide.cast.CastResult
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.BeforeClass
import org.junit.Test

class OG10Test {
    companion object {
        @BeforeClass @JvmStatic fun canary() {
            println("Canary check: PHONE = POCKET -> pip")
        }
    }

    // OG-10-01
    @Test fun og10_01_asset_url_is_https_app_assets() {
        assertEquals("https://appassets.androidplatform.net/assets/web/index.html", WebAppRules.startUrl())
        assertTrue(WebAppRules.isAssetUrl(WebAppRules.startUrl()))
    }

    @Test fun og10_01_blocks_non_asset_navigation() {
        assertTrue(WebAppRules.isAllowedNavigation("https://appassets.androidplatform.net/assets/web/src/main.js"))
        assertTrue(WebAppRules.isAllowedNavigation("https://example.com/demo.m3u8"))
        assertFalse(WebAppRules.isAllowedNavigation("file:///etc/hosts"))
        assertFalse(WebAppRules.isAllowedNavigation("javascript:alert(1)"))
        assertFalse(WebAppRules.isAllowedNavigation("http://example.com/demo.m3u8"))
        assertFalse(WebAppRules.isAllowedNavigation("not a url"))
        assertFalse(WebAppRules.isAssetUrl("https://example.com/assets/web/index.html"))
    }

    // OG-10-02
    @Test fun og10_02_parses_bridge_json_or_reports_error() {
        assertNotNull(WebAppRules.parseObject("""{"a":1}"""))
        assertNull(WebAppRules.parseObject("{oops"))
        assertNull(WebAppRules.parseObject(null))
        assertNull(WebAppRules.parseObject("[1,2]"))
        assertEquals("""{"error":"OG_BAD_BRIDGE_JSON"}""", WebAppRules.ERROR_BAD_JSON)
        val ok = WebAppRules.parseLedgerRequest("""{"kind":"stream_event","summary":"Example News 24 started","keywords":["play"]}""")
        assertNotNull(ok)
        assertEquals("stream_event", ok!!.kind)
        assertNull(WebAppRules.parseLedgerRequest("""{"kind":"approval","summary":"x"}"""))
        assertNull(WebAppRules.parseLedgerRequest("""{"summary":"no kind"}"""))
        val cast = WebAppRules.parseCastRequest("""{"streamUrl":"https://example.com/a.m3u8","title":"Example News 24"}""")
        assertNotNull(cast)
        assertEquals(CastItem.Kind.LIVE_CHANNEL, cast!!.item.kind)
        assertNull(WebAppRules.parseCastRequest("""{"streamUrl":"file:///x","title":"t"}"""))
        assertNull(WebAppRules.parseCastRequest("""{"title":"t"}"""))
    }

    @Test fun og10_02_fire_tv_detection() {
        assertTrue(WebAppRules.isFireTv("Amazon", "AFTMM"))
        assertTrue(WebAppRules.isFireTv("amazon", "Fire Stick"))
        assertFalse(WebAppRules.isFireTv("Google", "Pixel 8"))
        assertFalse(WebAppRules.isFireTv(null, null))
        assertEquals("""{"isAndroidApp":true,"isFireTv":false,"hasCastBridge":true}""", WebAppRules.platformJson(false, true))
        assertEquals("""{"isAndroidApp":true,"isFireTv":true,"hasCastBridge":false}""", WebAppRules.platformJson(true, true))
    }

    // OG-10-03
    @Test fun og10_03_pip_allowed_only_on_phones() {
        assertTrue(WebAppRules.shouldEnterPip(isTv = false, isFireTv = false, playing = true, sdkInt = 26))
        assertFalse(WebAppRules.shouldEnterPip(true, false, true, 34))
        assertFalse(WebAppRules.shouldEnterPip(false, true, true, 34))
        assertFalse(WebAppRules.shouldEnterPip(false, false, false, 34))
        assertFalse(WebAppRules.shouldEnterPip(false, false, true, 25))
    }

    // OG-10-04
    @Test fun og10_04_background_rules() {
        assertTrue(WebAppRules.shouldKeepAudio(isTv = false, inPip = false, playing = true, userSetting = true))
        assertFalse(WebAppRules.shouldKeepAudio(true, false, true, true))
        assertFalse(WebAppRules.shouldKeepAudio(false, true, true, true))
        assertFalse(WebAppRules.shouldKeepAudio(false, false, false, true))
        assertFalse(WebAppRules.shouldKeepAudio(false, false, true, false))
    }

    @Test fun og10_04_four_hour_cap() {
        val h = 3_600_000L
        assertFalse(WebAppRules.audioExpired(0L, 4 * h - 1))
        assertTrue(WebAppRules.audioExpired(0L, 4 * h))
        assertTrue(WebAppRules.audioExpired(1_000L, 5 * h))
    }

    // OG-10-05
    @Test fun og10_05_cast_state_to_local_audio() {
        assertEquals(WebAppRules.LocalAudio(muted = true, paused = true), WebAppRules.localAudioFor(WebAppRules.CastSessionState.STARTED))
        assertEquals(WebAppRules.LocalAudio(true, true), WebAppRules.localAudioFor(WebAppRules.CastSessionState.RESUMED))
        assertEquals(WebAppRules.LocalAudio(false, false), WebAppRules.localAudioFor(WebAppRules.CastSessionState.ENDED))
        assertEquals(WebAppRules.LocalAudio(false, false), WebAppRules.localAudioFor(WebAppRules.CastSessionState.FAILED))
        assertEquals("NotCastable", WebAppRules.castResultName(CastResult.NotCastable))
    }

    @Test fun og10_05_no_cast_on_fire_tv() {
        assertTrue(WebAppRules.castButtonVisible(isFireTv = false, hasCastBridge = true))
        assertFalse(WebAppRules.castButtonVisible(isFireTv = true, hasCastBridge = true))
        assertFalse(WebAppRules.castButtonVisible(isFireTv = false, hasCastBridge = false))
    }
}
