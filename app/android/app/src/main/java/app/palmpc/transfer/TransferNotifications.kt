package app.palmpc.transfer

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import app.palmpc.MainActivity
import app.palmpc.R

/**
 * Local notifications only (no FCM, no cloud). Progress is silent and ongoing; results and
 * attention states are louder. File names never appear on the lock screen.
 */
class TransferNotifications(private val context: Context) {

    private val manager =
        context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

    fun ensureChannels() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            return
        }
        val channels = listOf(
            NotificationChannel(CHANNEL_PROGRESS, "Transfer progress", NotificationManager.IMPORTANCE_LOW)
                .apply {
                    description = "Ongoing transfer progress"
                    setShowBadge(false)
                    lockscreenVisibility = Notification.VISIBILITY_PRIVATE
                },
            NotificationChannel(CHANNEL_RESULT, "Transfer results", NotificationManager.IMPORTANCE_DEFAULT)
                .apply {
                    description = "Finished transfers and errors"
                    lockscreenVisibility = Notification.VISIBILITY_PRIVATE
                },
            NotificationChannel(CHANNEL_ATTENTION, "Transfer attention", NotificationManager.IMPORTANCE_DEFAULT)
                .apply {
                    description = "Transfers waiting for the laptop or the user"
                    lockscreenVisibility = Notification.VISIBILITY_PRIVATE
                },
            NotificationChannel(CHANNEL_CONNECTION, "Connection", NotificationManager.IMPORTANCE_LOW)
                .apply {
                    description = "Laptop found or connection lost"
                    lockscreenVisibility = Notification.VISIBILITY_PRIVATE
                },
        )
        manager.createNotificationChannels(channels)
    }

    fun progress(batch: Map<String, Any?>): Notification {
        val filesDone = (batch["filesDone"] as? Number)?.toInt() ?: 0
        val filesTotal = (batch["filesTotal"] as? Number)?.toInt() ?: 0
        val bytesDone = (batch["bytesDone"] as? Number)?.toLong() ?: 0L
        val bytesTotal = (batch["bytesTotal"] as? Number)?.toLong() ?: 0L
        val speed = (batch["speedBps"] as? Number)?.toLong() ?: 0L
        val eta = (batch["etaSec"] as? Number)?.toLong() ?: -1L
        val sending = batch["direction"] == "phone_to_laptop"
        val verb = if (sending) "Sending" else "Receiving"
        val idle = batch["state"] == "paused" || batch["state"] == "waiting_for_laptop"
        val title = if (idle) {
            "Transfer paused"
        } else {
            "$verb $filesDone of $filesTotal files"
        }
        val detail = when {
            idle -> "Tap to resume"
            speed <= 0 -> formatBytes(bytesDone) + " of " + formatBytes(bytesTotal)
            eta >= 0 -> "${formatSpeed(speed)} · ${formatEta(eta)} left"
            else -> formatSpeed(speed)
        }
        val builder = base(CHANNEL_PROGRESS)
            .setContentTitle(title)
            .setContentText(detail)
            .setSmallIcon(R.drawable.ic_stat_palmpc)
            .setColor(0xFFFF8A4C.toInt())
            .setOnlyAlertOnce(true)
            .setOngoing(true)
            .setCategory(Notification.CATEGORY_PROGRESS)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setContentIntent(openApp(null))
        if (bytesTotal > 0) {
            builder.setProgress(1000, ((bytesDone * 1000) / bytesTotal).toInt().coerceIn(0, 1000), false)
        }
        builder.addAction(0, "Pause", serviceAction(ACTION_PAUSE, batchId(batch)))
        builder.addAction(0, "Cancel", serviceAction(ACTION_CANCEL, batchId(batch)))
        return builder.build()
    }

    fun result(batch: Map<String, Any?>): Notification {
        val filesDone = (batch["filesDone"] as? Number)?.toInt() ?: 0
        val failed = (batch["failedCount"] as? Number)?.toInt() ?: 0
        val sending = batch["direction"] == "phone_to_laptop"
        val title = when {
            failed > 0 -> "$failed files could not be ${if (sending) "sent" else "received"}"
            sending -> "Sent $filesDone files to your laptop"
            else -> "Received $filesDone files from your laptop"
        }
        val builder = base(CHANNEL_RESULT)
            .setContentTitle(title)
            .setContentText(palmPcLabel())
            .setSmallIcon(R.drawable.ic_stat_palmpc)
            .setColor(0xFFFF8A4C.toInt())
            .setAutoCancel(true)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setContentIntent(openApp(batchId(batch)))
        return builder.build()
    }

    fun attention(reason: String): Notification {
        val text = when (reason) {
            "waiting_for_laptop" -> "Waiting for your laptop… will resume automatically"
            "android_timeout" -> "Paused by Android. Tap to resume"
            else -> "A transfer needs your attention"
        }
        return base(CHANNEL_ATTENTION)
            .setContentTitle("palmPC transfer")
            .setContentText(text)
            .setSmallIcon(R.drawable.ic_stat_palmpc)
            .setColor(0xFFFF8A4C.toInt())
            .setAutoCancel(true)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setContentIntent(openApp(null))
            .build()
    }

    fun progressId(): Int = ID_PROGRESS

    fun notify(id: Int, notification: Notification) {
        runCatching { manager.notify(id, notification) }
    }

    fun cancel(id: Int) {
        runCatching { manager.cancel(id) }
    }

    private fun base(channel: String): Notification.Builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        Notification.Builder(context, channel)
    } else {
        @Suppress("DEPRECATION")
        Notification.Builder(context)
    }

    private fun palmPcLabel(): String = "palmPC transfer"

    private fun batchId(batch: Map<String, Any?>): String = (batch["batchId"] as? String).orEmpty()

    private fun openApp(batchId: String?): PendingIntent {
        val deepLink = if (batchId.isNullOrEmpty()) {
            null
        } else {
            android.net.Uri.parse("palmpc://transfers/$batchId")
        }
        val intent = Intent(context, MainActivity::class.java).apply {
            action = Intent.ACTION_VIEW
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            if (deepLink != null) {
                data = deepLink
            }
        }
        return PendingIntent.getActivity(
            context,
            batchId?.hashCode() ?: 0,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    private fun serviceAction(action: String, batchId: String): PendingIntent {
        val intent = Intent(context, PalmTransferService::class.java).apply {
            this.action = action
            putExtra(EXTRA_BATCH_ID, batchId)
        }
        return PendingIntent.getForegroundService(
            context,
            (action + batchId).hashCode(),
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    companion object {
        const val CHANNEL_PROGRESS = "transfers_progress"
        const val CHANNEL_RESULT = "transfers_result"
        const val CHANNEL_ATTENTION = "transfers_attention"
        const val CHANNEL_CONNECTION = "connection"

        const val ID_PROGRESS = 1001
        const val EXTRA_BATCH_ID = "batchId"

        const val ACTION_PAUSE = "app.palmpc.transfer.PAUSE"
        const val ACTION_RESUME = "app.palmpc.transfer.RESUME"
        const val ACTION_CANCEL = "app.palmpc.transfer.CANCEL"
        const val ACTION_START = "app.palmpc.transfer.START"

        fun formatBytes(bytes: Long): String {
            if (bytes < 1024) return "$bytes B"
            val units = arrayOf("KB", "MB", "GB", "TB")
            var value = bytes.toDouble() / 1024.0
            var unit = 0
            while (value >= 1024 && unit < units.size - 1) {
                value /= 1024.0
                unit += 1
            }
            return String.format("%.1f %s", value, units[unit])
        }

        fun formatSpeed(bytesPerSecond: Long): String = formatBytes(bytesPerSecond) + "/s"

        fun formatEta(seconds: Long): String {
            if (seconds < 60) return "${seconds}s"
            val minutes = seconds / 60
            if (minutes < 60) return "${minutes}m"
            return "${minutes / 60}h ${minutes % 60}m"
        }
    }
}
