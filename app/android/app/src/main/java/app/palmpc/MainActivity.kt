package app.palmpc

import android.content.ClipData
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.SystemClock
import android.util.Log
import android.view.DragEvent
import app.palmpc.storage.DragEvents
import app.palmpc.storage.IncomingSources
import app.palmpc.storage.InternalDrag
import com.facebook.react.ReactActivity
import com.facebook.react.ReactActivityDelegate
import com.facebook.react.bridge.Arguments
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint.fabricEnabled
import com.facebook.react.defaults.DefaultReactActivityDelegate

class MainActivity : ReactActivity() {

  override fun getMainComponentName(): String = "PalmPC"

  override fun createReactActivityDelegate(): ReactActivityDelegate =
      DefaultReactActivityDelegate(this, mainComponentName, fabricEnabled)

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    handleShareIntent(intent)
    installDropTarget()
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    handleShareIntent(intent)
  }

  private fun handleShareIntent(intent: Intent?) {
    if (intent == null) return
    val action = intent.action
    if (action != Intent.ACTION_SEND && action != Intent.ACTION_SEND_MULTIPLE) return
    if (intent.getBooleanExtra(HANDLED_EXTRA, false)) return
    intent.putExtra(HANDLED_EXTRA, true)

    val uris = mutableListOf<Uri>()
    if (action == Intent.ACTION_SEND_MULTIPLE) {
      @Suppress("DEPRECATION")
      intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM)?.let { uris += it }
    } else {
      @Suppress("DEPRECATION")
      intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM)?.let { uris += it }
    }
    uris += urisFrom(intent.clipData)
    val distinct = uris.distinct()
    if (distinct.isNotEmpty()) {
      IncomingSources.receive(applicationContext, distinct, "share")
    }
  }

  private fun installDropTarget() {
    window.decorView.setOnDragListener { _, event ->
      when (event.action) {
        DragEvent.ACTION_DRAG_STARTED -> {
          val session = InternalDrag.sessionId
          emitDrag("drag/started", event, internal = session != null, sessionId = session)
          // Accept optimistically: Samsung hides ClipData until ACTION_DROP, so rejecting here
          // would cancel a valid external drag before it can be inspected.
          true
        }
        DragEvent.ACTION_DRAG_LOCATION -> {
          val now = SystemClock.uptimeMillis()
          if (now - lastPositionAt >= POSITION_INTERVAL_MS) {
            lastPositionAt = now
            emitDrag("drag/position", event)
          }
          true
        }
        DragEvent.ACTION_DROP -> handleDrop(event)
        DragEvent.ACTION_DRAG_ENDED -> {
          emitDrag(
            "drag/ended",
            event,
            internal = InternalDrag.sessionId != null,
            dropped = event.result,
          )
          InternalDrag.sessionId = null
          true
        }
        else -> true
      }
    }
  }

  private fun handleDrop(event: DragEvent): Boolean {
    val session = InternalDrag.sessionId
    if (session != null) {
      emitDrag("drag/dropped", event, internal = true, sessionId = session)
      return true
    }
    val permissions = runCatching { requestDragAndDropPermissions(event) }
      .onFailure { Log.w(TAG, "drag permission request failed", it) }
      .getOrNull()
    val distinct = urisFrom(event.clipData)
    Log.i(TAG, "drop uris=${distinct.size} permissions=${permissions != null}")
    if (distinct.isEmpty()) {
      permissions?.release()
      return false
    }
    // The drag grant is kept with the batch so a later "Move" can delete the original, then
    // released by IncomingSources.finish/discard.
    IncomingSources.receive(
      applicationContext,
      distinct,
      "drop",
      event.x,
      event.y,
      permissions,
    )
    return true
  }

  /**
   * Accepts URI-bearing drags and palmPC's own internal drags.
   *
   * Samsung Gallery (and several other apps) put the content URI in the item text instead of
   * `ClipData.Item.uri`, so both shapes are read here.
   */
  private fun urisFrom(clip: ClipData?): List<Uri> {
    if (clip == null) return emptyList()
    val out = mutableListOf<Uri>()
    for (index in 0 until clip.itemCount) {
      val item = clip.getItemAt(index)
      item.uri?.let { out += it }
      item.intent?.let { intent ->
        @Suppress("DEPRECATION")
        intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM)?.let { out += it }
        intent.data?.let { out += it }
        urisFrom(intent.clipData).let { out += it }
      }
      val text = item.text?.toString()?.trim().orEmpty()
      if (text.isNotEmpty()) {
        text.split(WHITESPACE).forEach { token ->
          if (token.startsWith("content://") || token.startsWith("file://")) {
            runCatching { out += Uri.parse(token) }
          }
        }
      }
    }
    return out.distinct()
  }

  private fun emitDrag(
    type: String,
    event: DragEvent,
    internal: Boolean = false,
    sessionId: String? = null,
    dropped: Boolean? = null,
  ) {
    val map = Arguments.createMap()
    val density = resources.displayMetrics.density
    map.putString("type", type)
    map.putDouble("x", (event.x / density).toDouble())
    map.putDouble("y", (event.y / density).toDouble())
    if (internal) {
      map.putBoolean("internal", true)
    }
    if (sessionId != null) {
      map.putString("sessionId", sessionId)
    }
    if (dropped != null) {
      map.putBoolean("dropped", dropped)
    }
    DragEvents.emit(map)
  }

  companion object {
    private const val TAG = "PalmDrop"
    private const val HANDLED_EXTRA = "app.palmpc.share_handled"
    private const val POSITION_INTERVAL_MS = 40L
    private val WHITESPACE = Regex("\\s+")
  }

  private var lastPositionAt = 0L
}
