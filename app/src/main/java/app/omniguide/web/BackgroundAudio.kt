package app.omniguide.web

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.session.MediaSession
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.SystemClock

/** Link between the notification buttons and the page in the WebView. */
object BackgroundAudio {
    /** Set by WebAppActivity: receives "play", "pause" or "stop". */
    @Volatile var handler: ((String) -> Unit)? = null

    fun start(context: Context) {
        val intent = Intent(context, BackgroundAudioService::class.java)
        context.startForegroundService(intent)
    }

    fun stop(context: Context) {
        context.stopService(Intent(context, BackgroundAudioService::class.java))
    }
}

/** OG-10-04: foreground service with a media notification and lock-screen controls. Stops after 4 hours. */
class BackgroundAudioService : Service() {
    private var session: MediaSession? = null
    private val handler = Handler(Looper.getMainLooper())
    private var startedAt = 0L

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        startedAt = SystemClock.elapsedRealtime()
        val mgr = getSystemService(NotificationManager::class.java)
        mgr.createNotificationChannel(NotificationChannel(CHANNEL, "Playback", NotificationManager.IMPORTANCE_LOW))
        session = MediaSession(this, "OmniGuide").apply {
            setCallback(object : MediaSession.Callback() {
                override fun onPlay() { BackgroundAudio.handler?.invoke("play") }
                override fun onPause() { BackgroundAudio.handler?.invoke("pause") }
                override fun onStop() { stopNow() }
            })
            isActive = true
        }
        handler.postDelayed({ stopNow() }, WebRules.MAX_BACKGROUND_MS)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_PLAY -> BackgroundAudio.handler?.invoke("play")
            ACTION_PAUSE -> BackgroundAudio.handler?.invoke("pause")
            ACTION_STOP -> { stopNow(); return START_NOT_STICKY }
        }
        val notification = buildNotification()
        if (Build.VERSION.SDK_INT >= 29) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
        return START_NOT_STICKY
    }

    private fun stopNow() {
        BackgroundAudio.handler?.invoke("stop")
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    private fun action(label: String, icon: Int, action: String, code: Int): Notification.Action {
        val pi = PendingIntent.getService(
            this, code, Intent(this, BackgroundAudioService::class.java).setAction(action),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        return Notification.Action.Builder(android.graphics.drawable.Icon.createWithResource(this, icon), label, pi).build()
    }

    private fun buildNotification(): Notification {
        val builder = Notification.Builder(this, CHANNEL)
        val open = PendingIntent.getActivity(
            this, 0, Intent(this, WebAppActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        return builder
            .setSmallIcon(android.R.drawable.ic_media_play)
            .setContentTitle("OmniGuide")
            .setContentText("Playing in the background")
            .setContentIntent(open)
            .setOngoing(true)
            .addAction(action("Pause", android.R.drawable.ic_media_pause, ACTION_PAUSE, 1))
            .addAction(action("Play", android.R.drawable.ic_media_play, ACTION_PLAY, 2))
            .addAction(action("Stop", android.R.drawable.ic_menu_close_clear_cancel, ACTION_STOP, 3))
            .setStyle(
                Notification.MediaStyle()
                    .setMediaSession(session?.sessionToken)
                    .setShowActionsInCompactView(0, 2)
            )
            .build()
    }

    override fun onDestroy() {
        handler.removeCallbacksAndMessages(null)
        session?.release()
        session = null
        super.onDestroy()
    }

    companion object {
        const val CHANNEL = "playback"
        const val NOTIFICATION_ID = 1010
        const val ACTION_PLAY = "app.omniguide.PLAY"
        const val ACTION_PAUSE = "app.omniguide.PAUSE"
        const val ACTION_STOP = "app.omniguide.STOP"
    }
}
