package app.palmpc.haptics

import android.app.Activity
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import android.view.HapticFeedbackConstants

/**
 * Haptic map for palmPC 2.0. Strong mode uses predefined Vibrator effects for lift/drop/reject
 * so the buzz is felt even when the system touch-feedback switch is off.
 */
object PalmHaptics {

    private val predefined = setOf("lift", "drop", "reject", "error")

    fun play(activity: Activity?, kind: String, mode: String) {
        if (mode == "off" || activity == null) {
            return
        }

        if (mode == "strong" && kind in predefined) {
            if (vibratePredefined(activity, kind)) {
                return
            }
        }

        val constant = feedbackConstant(kind)
        activity.window?.decorView?.performHapticFeedback(constant)
    }

    private fun vibratePredefined(activity: Activity, kind: String): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            return false
        }
        val vibrator = activity.getSystemService(Vibrator::class.java) ?: return false
        if (!vibrator.hasVibrator()) {
            return false
        }
        val effect = when (kind) {
            "lift" -> VibrationEffect.EFFECT_HEAVY_CLICK
            "reject", "error" -> VibrationEffect.EFFECT_DOUBLE_CLICK
            else -> VibrationEffect.EFFECT_CLICK
        }
        return try {
            vibrator.vibrate(VibrationEffect.createPredefined(effect))
            true
        } catch (_: Throwable) {
            false
        }
    }

    private fun feedbackConstant(kind: String): Int = when (kind) {
        "select" -> HapticFeedbackConstants.LONG_PRESS
        "tick" -> HapticFeedbackConstants.CLOCK_TICK
        "lift" -> when {
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE ->
                HapticFeedbackConstants.DRAG_START
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.R -> HapticFeedbackConstants.GESTURE_START
            else -> HapticFeedbackConstants.LONG_PRESS
        }
        "hover" -> when {
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE ->
                HapticFeedbackConstants.SEGMENT_TICK
            else -> HapticFeedbackConstants.CLOCK_TICK
        }
        "drop", "success" -> when {
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.R -> HapticFeedbackConstants.CONFIRM
            else -> HapticFeedbackConstants.VIRTUAL_KEY
        }
        "reject", "error" -> when {
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.R -> HapticFeedbackConstants.REJECT
            else -> HapticFeedbackConstants.LONG_PRESS
        }
        else -> HapticFeedbackConstants.VIRTUAL_KEY
    }
}
