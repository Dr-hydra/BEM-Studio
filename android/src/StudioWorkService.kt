package studio.betterendfield.bem

import android.app.*
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager

/** One visible, cancellable-from-Studio foreground turn. A system stop never replays a command. */
class StudioWorkService : Service() {
    private val handler = Handler(Looper.getMainLooper())
    private val wake by lazy {
        getSystemService(PowerManager::class.java)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "BEMStudio:activeTurn")
            .apply { setReferenceCounted(false) }
    }
    private val renew = object : Runnable {
        override fun run() {
            wake.acquire(12 * 60_000L)
            handler.postDelayed(this, 10 * 60_000L)
        }
    }

    override fun onBind(intent: Intent?) = null

    override fun onCreate() {
        super.onCreate()
        val channel = "model-task"
        getSystemService(NotificationManager::class.java)
            .createNotificationChannel(NotificationChannel(channel, "创作任务", NotificationManager.IMPORTANCE_LOW))
        val back = PendingIntent.getActivity(this, 0,
            Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val note = Notification.Builder(this, channel)
            .setSmallIcon(android.R.drawable.stat_notify_sync)
            .setContentTitle("BEM Studio 正在处理创作任务")
            .setContentText("点按返回工程，查看进度、审批或停止任务")
            .setOngoing(true).setContentIntent(back).build()
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(817, note, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        } else startForeground(817, note)
        renew.run()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int) = START_NOT_STICKY

    override fun onDestroy() {
        handler.removeCallbacks(renew)
        if (wake.isHeld) wake.release()
        stopForeground(STOP_FOREGROUND_REMOVE)
        super.onDestroy()
    }
}
