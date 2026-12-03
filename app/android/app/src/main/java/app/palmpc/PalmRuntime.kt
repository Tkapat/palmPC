package app.palmpc

import android.content.Context
import app.palmpc.discovery.DiscoveryController
import app.palmpc.net.PalmNet
import app.palmpc.net.PalmUploader
import app.palmpc.pairing.PairedStore
import app.palmpc.pairing.PalmPairing
import app.palmpc.security.PalmKeystore
import app.palmpc.storage.PalmStorage
import app.palmpc.transfer.TransferDatabase
import app.palmpc.transfer.TransferEngine
import app.palmpc.transfer.TransferStore
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.WritableMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.ConcurrentHashMap

/**
 * Single process-wide dependency graph. The bridge module and the transfer foreground service
 * share it, so discovery, the pinned client and the transfer engine have exactly one instance.
 */
class PalmRuntime private constructor(context: Context) {

    private val appContext = context.applicationContext

    val keystore = PalmKeystore()
    val net = PalmNet { keystore.ensureKey() }
    val uploader = PalmUploader(net, appContext.contentResolver)
    val storage = PalmStorage(appContext)
    val pairedStore = PairedStore(appContext)
    val pairing = PalmPairing(net)

    @Volatile
    var lastConnection: WritableMap? = null
        private set

    private val uiSinks = CopyOnWriteArrayList<(WritableMap) -> Unit>()
    private val engineSinks = CopyOnWriteArrayList<(String, Map<String, Any?>) -> Unit>()

    val discovery: DiscoveryController = DiscoveryController(appContext, net, pairedStore) { event ->
        lastConnection = event
        uiSinks.forEach { sink -> runCatching { sink(event) } }
    }

    val engine: TransferEngine = TransferEngine(
        store = TransferStore(TransferDatabase.getInstance(appContext)),
        net = net,
        uploader = uploader,
        storage = storage,
        endpointProvider = { discovery.currentEndpoint() },
    ).also { engine ->
        engine.addListener { type, payload ->
            val event = Arguments.createMap().apply {
                putString("type", type)
                when (type) {
                    "transfer/batch", "transfer/finished" ->
                        putMap("batch", jsonToWritable(payload))
                    "transfer/item" -> putMap("item", jsonToWritable(payload))
                    else -> payload.forEach { (key, value) -> putValue(key, value) }
                }
            }
            uiSinks.forEach { sink -> runCatching { sink(event) } }
            engineSinks.forEach { sink -> runCatching { sink(type, payload) } }
        }
    }

    fun addUiSink(sink: (WritableMap) -> Unit): () -> Unit {
        uiSinks.add(sink)
        return { uiSinks.remove(sink) }
    }

    fun addEngineSink(sink: (String, Map<String, Any?>) -> Unit): () -> Unit {
        engineSinks.add(sink)
        return { engineSinks.remove(sink) }
    }

    /** Idempotent: rewinds interrupted work and starts pumping the queue exactly once. */
    fun ensureStarted() {
        if (started.compareAndSet(false, true)) {
            engine.start()
        }
    }

    private val started = java.util.concurrent.atomic.AtomicBoolean(false)

    companion object {
        @Volatile
        private var instance: PalmRuntime? = null

        fun get(context: Context): PalmRuntime =
            instance ?: synchronized(this) {
                instance ?: PalmRuntime(context).also { instance = it }
            }

        fun peek(): PalmRuntime? = instance
    }
}

private fun jsonToWritable(payload: Map<String, Any?>): WritableMap {
    val map = Arguments.createMap()
    payload.forEach { (key, value) -> map.putValue(key, value) }
    return map
}

private fun WritableMap.putValue(key: String, value: Any?) {
    when (value) {
        null -> putNull(key)
        is String -> putString(key, value)
        is Int -> putInt(key, value)
        is Long -> putDouble(key, value.toDouble())
        is Double -> putDouble(key, value)
        is Float -> putDouble(key, value.toDouble())
        is Boolean -> putBoolean(key, value)
        is Map<*, *> -> {
            @Suppress("UNCHECKED_CAST")
            putMap(key, jsonToWritable(value as Map<String, Any?>))
        }
        is List<*> -> {
            val array = Arguments.createArray()
            value.forEach { item ->
                when (item) {
                    null -> array.pushNull()
                    is String -> array.pushString(item)
                    is Int -> array.pushInt(item)
                    is Long -> array.pushDouble(item.toDouble())
                    is Double -> array.pushDouble(item)
                    is Boolean -> array.pushBoolean(item)
                    is Map<*, *> -> {
                        @Suppress("UNCHECKED_CAST")
                        array.pushMap(jsonToWritable(item as Map<String, Any?>))
                    }
                    else -> array.pushString(item.toString())
                }
            }
            putArray(key, array)
        }
        else -> putString(key, value.toString())
    }
}
