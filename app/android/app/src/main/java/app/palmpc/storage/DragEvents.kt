package app.palmpc.storage

import com.facebook.react.bridge.WritableMap

/**
 * Bridge for the system drag-and-drop channel.
 *
 * Both external drops and drags started inside palmPC arrive on the window's drag listener. The
 * listener pushes lifecycle events here; the native module forwards them to JS. Coordinates are
 * window-relative so they can be matched against `measureInWindow` rects.
 */
object DragEvents {

    @Volatile
    private var listener: ((WritableMap) -> Unit)? = null

    fun setListener(callback: ((WritableMap) -> Unit)?) {
        listener = callback
    }

    fun emit(event: WritableMap) {
        listener?.invoke(event)
    }
}
