package app.palmpc.storage

/**
 * Remembers which drag session palmPC itself started.
 *
 * Samsung's drag implementation hands the app a `null` ClipData in ACTION_DRAG_STARTED (the
 * clip only shows up on some devices), so the clip cannot be used to tell an in-app drag from a
 * drag that came from another app. The native module records the session here instead.
 */
object InternalDrag {
    @Volatile
    var sessionId: String? = null
}
