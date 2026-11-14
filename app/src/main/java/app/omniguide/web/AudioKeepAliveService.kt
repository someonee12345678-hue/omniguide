package app.omniguide.web

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.drawable.Icon
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.SystemClock

/** OG-10-04: keeps the sound going when the phone app is in the background; media notification with play/pause and stop. */
class AudioKeepAliveService : Service() {
    private var session: MediaSession? = null
    private var startedAt = 0L
    private var paused = false
    private val handler = Handler(Looper.getMainLooper())
    private val expire = Runnable { shutDown() }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        startedAt = SystemClock.elapsedRealtime()
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CHANNEL, "Background audio", NotificationManager.IMPORTANCE_LOW))
        session = MediaSession(this, "OmniGuide").apply {
            setCallback(object : MediaSession.Callback() {
                override fun onPlay() = setPaused(false)
                override fun onPause() = setPaused(true)
                override fun onStop() = shutDown()
            })
            isActive = true
        }
        handler.postDelayed(expire, WebAppRules.FOUR_HOURS_MS)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> { shutDown(); return START_NOT_STICKY }
            ACTION_TOGGLE -> setPaused(!paused)
        }
        if (WebAppRules.audioExpired(startedAt, SystemClock.elapsedRealtime())) {
            shutDown()
            return START_NOT_STICKY
        }
        show()
        return START_NOT_STICKY
    }

    private fun setPaused(value: Boolean) {
        paused = value
        command?.invoke(if (value) "pause" else "play")
        show()
    }

    private fun show() {
        session?.setPlaybackState(
            PlaybackState.Builder()
                .setActions(PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE or PlaybackState.ACTION_PLAY_PAUSE or PlaybackState.ACTION_STOP)
                .setState(if (paused) PlaybackState.STATE_PAUSED else PlaybackState.STATE_PLAYING, PlaybackState.PLAYBACK_POSITION_UNKNOWN, 1f)
                .build()
        )
        val n = notification()
        if (Build.VERSION.SDK_INT >= 29) {
            startForeground(NOTE_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
        } else {
            startForeground(NOTE_ID, n)
        }
    }

    private fun action(icon: Int, label: String, action: String, code: Int): Notification.Action {
        val pi = PendingIntent.getService(
            this, code, Intent(this, AudioKeepAliveService::class.java).setAction(action),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        return Notification.Action.Builder(Icon.createWithResource(this, icon), label, pi).build()
    }

    private fun notification(): Notification {
        val open = PendingIntent.getActivity(
            this, 0, Intent(this, WebAppActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val toggle = if (paused) action(android.R.drawable.ic_media_play, "Play", ACTION_TOGGLE, 1)
        else action(android.R.drawable.ic_media_pause, "Pause", ACTION_TOGGLE, 1)
        val stop = action(android.R.drawable.ic_menu_close_clear_cancel, "Stop", ACTION_STOP, 2)
        val b = Notification.Builder(this, CHANNEL)
            .setSmallIcon(android.R.drawable.ic_media_play)
            .setContentTitle("OmniGuide")
            .setContentText(if (paused) "Paused" else "Playing in the background")
            .setContentIntent(open)
            .setOngoing(true)
            .addAction(toggle)
            .addAction(stop)
        val token = session?.sessionToken
        b.setStyle(Notification.MediaStyle().setShowActionsInCompactView(0, 1).also { if (token != null) it.setMediaSession(token) })
        return b.build()
    }

    private fun shutDown() {
        command?.invoke("pause")
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    override fun onDestroy() {
        handler.removeCallbacks(expire)
        session?.release()
        session = null
        super.onDestroy()
    }

    companion object {
        private const val CHANNEL = "omni_background_audio"
        private const val NOTE_ID = 1010
        const val ACTION_TOGGLE = "app.omniguide.web.TOGGLE"
        const val ACTION_STOP = "app.omniguide.web.STOP"

        /** Set by the activity: "play" or "pause" is run on the web app's video. */
        @Volatile var command: ((String) -> Unit)? = null

        fun start(context: Context) {
            context.startForegroundService(Intent(context, AudioKeepAliveService::class.java))
        }

        fun stop(context: Context) {
            context.stopService(Intent(context, AudioKeepAliveService::class.java))
        }
    }
}
