package app.omniguide.cast

import android.content.Context
import android.net.Uri
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.viewinterop.AndroidView
import androidx.mediarouter.app.MediaRouteButton
import com.google.android.gms.cast.CastMediaControlIntent
import com.google.android.gms.cast.MediaInfo
import com.google.android.gms.cast.MediaLoadRequestData
import com.google.android.gms.cast.MediaMetadata
import com.google.android.gms.cast.framework.CastButtonFactory
import com.google.android.gms.cast.framework.CastContext
import com.google.android.gms.cast.framework.CastOptions
import com.google.android.gms.cast.framework.OptionsProvider
import com.google.android.gms.cast.framework.SessionProvider
import com.google.android.gms.cast.framework.media.RemoteMediaClient
import com.google.android.gms.common.images.WebImage

/**
 * OmniGuide casting — one path for BOTH live channels and on-demand titles.
 *
 * Gradle:
 *   implementation("com.google.android.gms:play-services-cast-framework:22.0.0")
 *   implementation("androidx.mediarouter:mediarouter:1.7.0")
 *
 * Manifest (inside <application>):
 *   <meta-data
 *       android:name="com.google.android.gms.cast.framework.OPTIONS_PROVIDER_CLASS_NAME"
 *       android:value="app.omniguide.cast.OmniCastOptionsProvider" />
 *
 * Uses Google's free Default Media Receiver (no $5 developer registration).
 * Limits of that receiver, handled below by the `castable` flag:
 *   - no DRM-protected streams
 *   - the stream's server must allow requests from the Chromecast (CORS);
 *     many free-channel HLS servers don't, so each stream is test-cast once
 *     and marked castable = yes/no in the database.
 * Fire TV does not support Google Cast at all: on Fire TV, install the APK
 * directly. Phones and Android/Google TV devices can cast; a Chromecast or
 * Google TV is a cast target.
 */

/** Everything the TV needs to play one item. Built from a channel or a library row. */
data class CastItem(
    val streamUrl: String,
    val mimeType: String = "application/x-mpegURL", // HLS; "video/mp4" or "application/dash+xml" also work
    val isLive: Boolean,
    val kind: Kind,
    val title: String,
    val subtitle: String? = null,      // channel number/provider, or "S2 E5"
    val imageUrl: String? = null,      // channel logo or poster
    val resumePositionMs: Long = 0L,   // ignored for live
) {
    enum class Kind { LIVE_CHANNEL, MOVIE, EPISODE }
}

/** Result the UI can show in one line. */
sealed interface CastResult {
    data object Started : CastResult
    data object NoDevice : CastResult          // show the cast button / device picker
    data object NotCastable : CastResult       // "This channel can't be cast — playing here instead"
    data class Failed(val reason: String) : CastResult
}

class OmniCastManager(
    private val castContext: CastContext,
    /** Called with (item, positionMs) so the ledger can update sync_state for resume on another device. */
    private val onProgress: (CastItem, Long) -> Unit = { _, _ -> },
) {

    fun isConnected(): Boolean =
        castContext.sessionManager.currentCastSession?.isConnected == true

    /**
     * Cast a live channel or an on-demand title.
     * @param knownCastable the `castable` value stored for this source ("yes" / "no" / "unknown").
     * @param drm true if the source is DRM-protected.
     */
    fun cast(item: CastItem, knownCastable: String = "unknown", drm: Boolean = false): CastResult {
        if (drm || knownCastable == "no") return CastResult.NotCastable

        val session = castContext.sessionManager.currentCastSession
        val client: RemoteMediaClient = session?.remoteMediaClient ?: return CastResult.NoDevice

        val metadata = MediaMetadata(
            when (item.kind) {
                CastItem.Kind.MOVIE -> MediaMetadata.MEDIA_TYPE_MOVIE
                CastItem.Kind.EPISODE -> MediaMetadata.MEDIA_TYPE_TV_SHOW
                CastItem.Kind.LIVE_CHANNEL -> MediaMetadata.MEDIA_TYPE_GENERIC
            }
        ).apply {
            putString(MediaMetadata.KEY_TITLE, item.title)
            item.subtitle?.let { putString(MediaMetadata.KEY_SUBTITLE, it) }
            item.imageUrl?.let { addImage(WebImage(Uri.parse(it))) }
        }

        val mediaInfo = MediaInfo.Builder(item.streamUrl)
            .setStreamType(if (item.isLive) MediaInfo.STREAM_TYPE_LIVE else MediaInfo.STREAM_TYPE_BUFFERED)
            .setContentType(item.mimeType)
            .setMetadata(metadata)
            .build()

        val request = MediaLoadRequestData.Builder()
            .setMediaInfo(mediaInfo)
            .setAutoplay(true)
            .apply { if (!item.isLive && item.resumePositionMs > 0) setCurrentTime(item.resumePositionMs) }
            .build()

        return try {
            client.load(request)
            if (!item.isLive) {
                // Report position every 10 s so another device can resume.
                client.addProgressListener({ position, _ -> onProgress(item, position) }, 10_000L)
            }
            CastResult.Started
        } catch (e: Exception) {
            CastResult.Failed(e.message ?: "unknown error")
        }
    }

    /** Switch channel while already casting (live channel surfing on the TV). */
    fun switchChannel(item: CastItem, knownCastable: String = "unknown", drm: Boolean = false): CastResult =
        cast(item.copy(isLive = true, kind = CastItem.Kind.LIVE_CHANNEL), knownCastable, drm)

    fun stop() {
        castContext.sessionManager.currentCastSession?.remoteMediaClient?.stop()
    }
}

/** Registered in the manifest; tells the Cast SDK to use the free Default Media Receiver. */
class OmniCastOptionsProvider : OptionsProvider {
    override fun getCastOptions(context: Context): CastOptions =
        CastOptions.Builder()
            .setReceiverApplicationId(CastMediaControlIntent.DEFAULT_MEDIA_RECEIVER_APPLICATION_ID)
            .build()

    override fun getAdditionalSessionProviders(context: Context): List<SessionProvider>? = null
}

/**
 * The standard cast icon for the top-right of EVERY player screen (live and on-demand).
 * It hides itself automatically when no cast device is on the Wi-Fi.
 */
@Composable
fun CastButton(modifier: Modifier = Modifier) {
    AndroidView(
        modifier = modifier,
        factory = { ctx ->
            MediaRouteButton(ctx).also { CastButtonFactory.setUpMediaRouteButton(ctx, it) }
        },
    )
}
