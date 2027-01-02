package com.motocomm.app

import android.app.Application
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.drawable.Icon
import android.net.wifi.WifiManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager

class MotoCommApp : Application() {
    val intercom by lazy { Intercom(this) }
}

val Context.intercom get() = (applicationContext as MotoCommApp).intercom

/** Keeps the room running with the screen off or in another app. Lives exactly as long as the rider is in a room. */
class IntercomService : Service() {
    private lateinit var wake: PowerManager.WakeLock
    private lateinit var wifi: WifiManager.WifiLock
    private var types = -1

    override fun onBind(intent: Intent?): IBinder? = null

    @Suppress("DEPRECATION") // the newer Wi-Fi lock only works with the screen on
    override fun onCreate() {
        wake = getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "motocomm:room")
        wifi = getSystemService(WifiManager::class.java).createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "motocomm:room")
        wake.acquire()
        wifi.acquire()
        getSystemService(NotificationManager::class.java)
            .createNotificationChannel(NotificationChannel(CHANNEL, "Intercom", NotificationManager.IMPORTANCE_LOW))
        running = this
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            MUTE -> intercom.setMuted(!intercom.state.value.muted)
            LEAVE -> intercom.leave()
        }
        show()
        if (intercom.state.value.room == null) stopSelf()
        return START_NOT_STICKY // after a kill, Android only allows the microphone again once the rider opens the app
    }

    private fun show() {
        val s = intercom.state.value
        var wanted = if (Build.VERSION.SDK_INT >= 29) ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK else 0
        if (Build.VERSION.SDK_INT >= 30 && s.live) wanted = wanted or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
        val notification = notification(s)
        if (types == wanted) {
            getSystemService(NotificationManager::class.java).notify(ID, notification)
            return
        }
        if (Build.VERSION.SDK_INT >= 29) startForeground(ID, notification, wanted) else startForeground(ID, notification)
        types = wanted
    }

    private fun notification(s: UiState): Notification {
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val b = Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle("Room ${s.room ?: ""}")
            .setContentText(if (!s.live) "Standby, listening" else if (s.muted) "Microphone muted" else "Live")
            .setContentIntent(open)
            .setOngoing(true)
            .setCategory(Notification.CATEGORY_CALL)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
        if (s.live) b.addAction(action(MUTE, if (s.muted) "Unmute" else "Mute"))
        b.addAction(action(LEAVE, "Leave"))
        if (Build.VERSION.SDK_INT >= 31) b.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
        return b.build()
    }

    private fun action(name: String, label: String): Notification.Action {
        val tap = PendingIntent.getService(this, 0, Intent(this, IntercomService::class.java).setAction(name), PendingIntent.FLAG_IMMUTABLE)
        return Notification.Action.Builder(Icon.createWithResource(this, R.drawable.ic_notification), label, tap).build()
    }

    override fun onDestroy() {
        running = null
        wake.release()
        wifi.release()
    }

    companion object {
        private const val CHANNEL = "intercom"
        private const val ID = 1
        private const val MUTE = "mute"
        private const val LEAVE = "leave"

        private var running: IntercomService? = null

        /** Call whenever the room, live or mute state changes. */
        fun sync(context: Context) {
            val inRoom = context.intercom.state.value.room != null
            val service = running?.takeIf { it.types != -1 } // Android crashes an app that stops a service before it has shown itself
            when {
                service != null -> if (inRoom) service.show() else service.stopSelf()
                inRoom -> context.startForegroundService(Intent(context, IntercomService::class.java))
            }
        }
    }
}
