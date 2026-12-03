package app.palmpc.transfer

import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import app.palmpc.PalmRuntime
import java.util.concurrent.ConcurrentHashMap

/**
 * Foreground service (`dataSync`) that keeps the native transfer engine alive while the queue is
 * non-empty, including paused/waiting batches, and mirrors progress into notifications.
 */
class PalmTransferService : Service() {

    private lateinit var runtime: PalmRuntime
    private lateinit var notifications: TransferNotifications
    private val handler = Handler(Looper.getMainLooper())
    private val active = ConcurrentHashMap<String, Map<String, Any?>>()
    private val finished = ConcurrentHashMap.newKeySet<String>()
    private var stopUiSink: (() -> Unit)? = null
    private var engineSink: (() -> Unit)? = null
    private var stopping = false

    private val idleCheck = Runnable {
        if (runtime.engine.hasPending()) {
            scheduleIdleCheck()
        } else {
            shutdown()
        }
    }

    override fun onCreate() {
        super.onCreate()
        runtime = PalmRuntime.get(this)
        notifications = TransferNotifications(this)
        notifications.ensureChannels()
        runtime.ensureStarted()
        engineSink = runtime.addEngineSink { type, payload -> onEngineEvent(type, payload) }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        startInForeground()
        when (intent?.action) {
            TransferNotifications.ACTION_PAUSE ->
                intent.getStringExtra(TransferNotifications.EXTRA_BATCH_ID)?.let { runtime.engine.pause(it) }
            TransferNotifications.ACTION_RESUME ->
                intent.getStringExtra(TransferNotifications.EXTRA_BATCH_ID)?.let { runtime.engine.resume(it) }
            TransferNotifications.ACTION_CANCEL ->
                intent.getStringExtra(TransferNotifications.EXTRA_BATCH_ID)?.let { runtime.engine.cancel(it) }
        }
        scheduleIdleCheck()
        return START_NOT_STICKY
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onTimeout(startId: Int, fgsType: Int) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.VANILLA_ICE_CREAM) {
            super.onTimeout(startId, fgsType)
        }
        notifications.notify(ID_ATTENTION, notifications.attention("android_timeout"))
        stopSelf()
    }

    override fun onDestroy() {
        engineSink?.invoke()
        stopUiSink?.invoke()
        handler.removeCallbacksAndMessages(null)
        super.onDestroy()
    }

    private fun startInForeground() {
        val notification = notifications.progress(active.values.firstOrNull() ?: emptyMap())
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                TransferNotifications.ID_PROGRESS,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC,
            )
        } else {
            startForeground(TransferNotifications.ID_PROGRESS, notification)
        }
    }

    private fun onEngineEvent(type: String, payload: Map<String, Any?>) {
        when (type) {
            "transfer/batch" -> {
                val id = payload["batchId"] as? String ?: return
                val state = payload["state"] as? String
                if (state == "running" || state == "paused") {
                    active[id] = payload
                } else {
                    active.remove(id)
                }
                refreshProgress()
            }
            "transfer/finished" -> {
                val id = payload["batchId"] as? String
                if (id != null && finished.add(id)) {
                    notifications.notify(id.hashCode(), notifications.result(payload))
                }
                if (id != null) active.remove(id)
                refreshProgress()
                scheduleIdleCheck()
            }
            "transfer/attention" -> {
                val reason = payload["reason"] as? String ?: "waiting_for_laptop"
                notifications.notify(ID_ATTENTION, notifications.attention(reason))
            }
        }
    }

    private fun refreshProgress() {
        val summary = active.values.maxByOrNull { (it["bytesTotal"] as? Number)?.toLong() ?: 0L }
        if (summary == null) {
            return
        }
        notifications.notify(TransferNotifications.ID_PROGRESS, notifications.progress(summary))
    }

    private fun scheduleIdleCheck() {
        handler.removeCallbacks(idleCheck)
        handler.postDelayed(idleCheck, IDLE_DELAY_MS)
    }

    private fun shutdown() {
        if (stopping) {
            return
        }
        stopping = true
        notifications.cancel(TransferNotifications.ID_PROGRESS)
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    companion object {
        private const val ID_ATTENTION = 1002
        private const val IDLE_DELAY_MS = 10_000L

        fun start(context: Context) {
            val intent = Intent(context, PalmTransferService::class.java).apply {
                action = TransferNotifications.ACTION_START
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent)
            } else {
                context.startService(intent)
            }
        }
    }
}
