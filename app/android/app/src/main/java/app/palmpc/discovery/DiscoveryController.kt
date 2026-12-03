package app.palmpc.discovery

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.net.wifi.WifiManager
import app.palmpc.net.PalmNet
import app.palmpc.pairing.PairedAgent
import app.palmpc.pairing.PairedStore
import app.palmpc.pairing.PalmPairingException
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.WritableMap
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetSocketAddress
import java.net.SocketTimeoutException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import javax.net.ssl.SSLException
import org.json.JSONObject

/** The `/v1/info` identity we verify before trusting a discovered endpoint. */
data class AgentIdentity(
    val agentId: String,
    val agentName: String,
    val proto: String,
    val serverTime: String,
)

/** The endpoint the transfer engine sends bytes to, or null while nothing is connected. */
data class ConnectedEndpoint(
    val host: String,
    val port: Int,
    val pin: String,
)

/**
 * S-4 discovery + connection state machine.
 *
 * All discovery results are hints (SPEC §6): a beacon or mDNS hit is accepted only after a pinned
 * mTLS `/v1/info` proves the endpoint is the paired laptop. Beacon is primary, mDNS is the normal
 * Wi-Fi path, and manual host:port is always available. Sockets and pins stay in Kotlin.
 */
class DiscoveryController(
    private val context: Context,
    private val net: PalmNet,
    private val store: PairedStore,
    private val emit: (WritableMap) -> Unit,
) {

    private val running = AtomicBoolean(false)
    private val connecting = AtomicBoolean(false)
    private val resolving = AtomicBoolean(false)
    private val lastAttempt = ConcurrentHashMap<String, Long>()

    @Volatile private var socket: DatagramSocket? = null
    @Volatile private var beaconThread: Thread? = null
    @Volatile private var nsd: NsdManager? = null
    @Volatile private var multicastLock: WifiManager.MulticastLock? = null
    @Volatile private var health: ScheduledExecutorService? = null

    @Volatile private var connected: PairedAgent? = null
    @Volatile private var connectedHost: String? = null
    @Volatile private var connectedPort: Int? = null
    @Volatile private var lastConnectedAgentId: String? = null
    @Volatile private var failures = 0
    @Volatile private var announced = false

    /** The endpoint the transfer engine should use, or null when nothing is connected. */
    fun currentEndpoint(): ConnectedEndpoint? {
        val agent = connected ?: return null
        val host = connectedHost ?: return null
        val port = connectedPort ?: return null
        return ConnectedEndpoint(host, port, agent.fp)
    }

    /** Starts beacon + mDNS listening. Returns how many paired laptops are known. */
    @Synchronized
    fun start(): Int {
        val paired = store.load()
        if (paired.isEmpty()) {
            emit(connectionEvent("NO_AGENT"))
            return 0
        }
        if (!running.getAndSet(true)) {
            connected = null
            connectedHost = null
            connectedPort = null
            lastConnectedAgentId = null
            failures = 0
            announced = false
            emit(connectionEvent("DISCOVERING"))
            startBeacon()
            startNsd()
            health = Executors.newSingleThreadScheduledExecutor { runnable ->
                Thread(runnable, "palmpc-health").apply { isDaemon = true }
            }.also {
                it.scheduleWithFixedDelay({ healthCheck() }, 10, 10, TimeUnit.SECONDS)
            }
        }
        return paired.size
    }

    @Synchronized
    fun stop() {
        if (!running.getAndSet(false)) {
            return
        }
        runCatching { socket?.close() }
        socket = null
        runCatching { beaconThread?.join(1_000) }
        beaconThread = null
        runCatching { nsd?.stopServiceDiscovery(discoveryListener) }
        nsd = null
        runCatching { multicastLock?.release() }
        multicastLock = null
        health?.shutdownNow()
        health = null
        connected = null
        connectedHost = null
        connectedPort = null
        emit(connectionEvent("NO_AGENT"))
    }

    /**
     * Tries every paired laptop's pin against `host:port`. The first endpoint whose pinned
     * `/v1/info` returns the stored `agent_id` wins; a wrong pin can never match.
     */
    fun connectManual(host: String, port: Int): String {
        val paired = store.load()
        if (paired.isEmpty()) {
            throw PalmPairingException("not_paired", "pair a laptop before connecting manually")
        }
        var lastError: Throwable? = null
        for (agent in paired) {
            try {
                val identity = parseIdentity(net.getInfo(host, port, agent.fp))
                if (identity.agentId != agent.agentId) {
                    lastError = IllegalStateException("agent_id mismatch at $host:$port")
                    continue
                }
                markConnected(agent, identity, host, port, "manual")
                return resultJson(identity, host, port, agent.fp)
            } catch (error: Throwable) {
                lastError = error
            }
        }
        val failure = lastError
        if (failure is SSLException) {
            throw failure
        }
        throw PalmPairingException(
            "tls_error",
            "no paired laptop answered at $host:$port",
        )
    }

    private fun startBeacon() {
        try {
            val listener = DatagramSocket(null).apply {
                reuseAddress = true
                bind(InetSocketAddress(BeaconCodec.PORT))
                soTimeout = 1_000
            }
            socket = listener
            beaconThread = Thread({ beaconLoop(listener) }, "palmpc-beacon").apply {
                isDaemon = true
                start()
            }
        } catch (_: SecurityException) {
            emit(connectionEvent("LOCAL_NETWORK_DENIED"))
        } catch (_: Throwable) {
            // mDNS may still work; keep the state machine alive.
        }
    }

    private fun beaconLoop(listener: DatagramSocket) {
        val buffer = ByteArray(BeaconCodec.MAX_BYTES)
        while (running.get()) {
            val packet = DatagramPacket(buffer, buffer.size)
            try {
                listener.receive(packet)
            } catch (_: SocketTimeoutException) {
                continue
            } catch (_: Exception) {
                if (!running.get()) break else continue
            }
            val beacon = BeaconCodec.parse(
                packet.data.copyOf(packet.length),
                System.currentTimeMillis() / 1000,
            ) ?: continue
            val host = packet.address?.hostAddress?.substringBefore('%') ?: continue
            onCandidate(beacon.agentId, host, beacon.port, "beacon")
        }
    }

    private fun startNsd() {
        val manager = context.getSystemService(Context.NSD_SERVICE) as? NsdManager ?: return
        nsd = manager
        try {
            val wifi = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
            multicastLock = wifi?.createMulticastLock("palmpc-mdns")?.apply {
                setReferenceCounted(false)
                acquire()
            }
        } catch (_: Throwable) {
            // The lock is an optimisation; NsdManager still works without it.
        }
        try {
            manager.discoverServices(
                SERVICE_TYPE,
                NsdManager.PROTOCOL_DNS_SD,
                discoveryListener,
            )
        } catch (_: Throwable) {
            // Ignore; beacon and manual remain available.
        }
    }

    private fun onCandidate(agentId: String, host: String, port: Int, source: String) {
        if (!running.get()) {
            return
        }
        val agent = store.load().firstOrNull { it.agentId == agentId } ?: return
        if (connected?.agentId == agentId && connectedHost == host && connectedPort == port) {
            return
        }
        val key = "$agentId@$host:$port"
        val now = System.currentTimeMillis()
        val previous = lastAttempt.put(key, now) ?: 0L
        if (now - previous < ATTEMPT_INTERVAL_MS) {
            return
        }
        if (!connecting.compareAndSet(false, true)) {
            return
        }
        try {
            attempt(agent, host, port, source)
        } finally {
            connecting.set(false)
        }
    }

    private fun attempt(agent: PairedAgent, host: String, port: Int, source: String): Boolean =
        try {
            val identity = parseIdentity(
                net.getInfo(host, port, agent.fp, net.probeClient(agent.fp)),
            )
            if (identity.agentId != agent.agentId) {
                false
            } else {
                markConnected(agent, identity, host, port, source)
                true
            }
        } catch (error: Throwable) {
            if (!looksLikePinMismatch(error) &&
                lastConnectedAgentId == agent.agentId &&
                error is SSLException
            ) {
                emit(connectionEvent("NEEDS_REPAIR", error = chainMessage(error)))
            }
            false
        }

    private fun markConnected(
        agent: PairedAgent,
        identity: AgentIdentity,
        host: String,
        port: Int,
        source: String,
    ) {
        val updated = agent.copy(
            name = identity.agentName.ifEmpty { agent.name },
            lastHost = host,
            lastPort = port,
        )
        store.upsert(updated)
        connected = updated
        connectedHost = host
        connectedPort = port
        lastConnectedAgentId = agent.agentId
        failures = 0
        announced = true
        emit(connectionEvent("CONNECTED", identity, host, port, agent.fp, source))
        emit(foundEvent(identity, host, port, source))
    }

    private fun healthCheck() {
        if (!running.get()) {
            return
        }
        val agent = connected ?: return
        val host = connectedHost ?: return
        val port = connectedPort ?: return
        try {
            val identity = parseIdentity(net.getInfo(host, port, agent.fp))
            if (identity.agentId != agent.agentId) {
                throw IllegalStateException("agent_id changed")
            }
            failures = 0
            if (!announced) {
                announced = true
                emit(connectionEvent("CONNECTED", identity, host, port, agent.fp, "last-known"))
            }
        } catch (error: Throwable) {
            if (looksLikePinMismatch(error)) {
                return
            }
            failures += 1
            if (failures == 1) {
                announced = false
                emit(connectionEvent("DEGRADED", error = chainMessage(error)))
            } else {
                connected = null
                connectedHost = null
                connectedPort = null
                emit(connectionEvent("DISCOVERING"))
            }
        }
    }

    private val discoveryListener = object : NsdManager.DiscoveryListener {
        override fun onStartDiscoveryFailed(serviceType: String?, errorCode: Int) = Unit
        override fun onStopDiscoveryFailed(serviceType: String?, errorCode: Int) = Unit
        override fun onDiscoveryStarted(serviceType: String?) = Unit
        override fun onDiscoveryStopped(serviceType: String?) = Unit
        override fun onServiceLost(serviceInfo: NsdServiceInfo?) = Unit

        override fun onServiceFound(serviceInfo: NsdServiceInfo?) {
            if (!running.get() || serviceInfo == null) {
                return
            }
            if (!serviceInfo.serviceType.contains(SERVICE_TYPE)) {
                return
            }
            if (!resolving.compareAndSet(false, true)) {
                return
            }
            try {
                nsd?.resolveService(serviceInfo, resolveListener)
            } catch (_: Throwable) {
                resolving.set(false)
            }
        }
    }

    private val resolveListener = object : NsdManager.ResolveListener {
        override fun onResolveFailed(serviceInfo: NsdServiceInfo?, errorCode: Int) {
            resolving.set(false)
        }

        override fun onServiceResolved(serviceInfo: NsdServiceInfo?) {
            resolving.set(false)
            if (!running.get() || serviceInfo == null) {
                return
            }
            val agentId = serviceInfo.attributes?.get("id")?.toString(Charsets.UTF_8) ?: return
            val host = serviceInfo.host?.hostAddress?.substringBefore('%') ?: return
            if (serviceInfo.port !in 1..65535) {
                return
            }
            onCandidate(agentId, host, serviceInfo.port, "mdns")
        }
    }

    private fun parseIdentity(text: String): AgentIdentity {
        val json = JSONObject(text)
        val agentId = json.optString("agent_id")
        require(AGENT_ID.matches(agentId)) { "invalid agent_id" }
        return AgentIdentity(
            agentId = agentId,
            agentName = json.optString("agent_name"),
            proto = json.optString("proto"),
            serverTime = json.optString("server_time"),
        )
    }

    private fun resultJson(
        identity: AgentIdentity,
        host: String,
        port: Int,
        pin: String,
    ): String = JSONObject()
        .put("agent_id", identity.agentId)
        .put("agent_name", identity.agentName)
        .put("proto", identity.proto)
        .put("server_time", identity.serverTime)
        .put("fp", pin)
        .put("host", host)
        .put("port", port)
        .toString()

    private fun connectionEvent(
        state: String,
        identity: AgentIdentity? = null,
        host: String? = null,
        port: Int? = null,
        pin: String? = null,
        source: String? = null,
        error: String? = null,
    ): WritableMap = Arguments.createMap().apply {
        putString("type", "connection/state")
        putString("state", state)
        if (identity != null) {
            putMap("agent", agentMap(identity))
        }
        if (host != null && port != null) {
            putMap("endpoint", Arguments.createMap().apply {
                putString("host", host)
                putInt("port", port)
            })
        }
        if (pin != null) {
            putString("pin", pin)
        }
        if (source != null) {
            putString("source", source)
        }
        if (error != null) {
            putString("error", error)
        }
    }

    private fun foundEvent(
        identity: AgentIdentity,
        host: String,
        port: Int,
        source: String,
    ): WritableMap = Arguments.createMap().apply {
        putString("type", "discovery/found")
        putMap("agent", agentMap(identity))
        putString("host", host)
        putInt("port", port)
        putString("source", source)
    }

    private fun agentMap(identity: AgentIdentity): WritableMap = Arguments.createMap().apply {
        putString("agent_id", identity.agentId)
        putString("agent_name", identity.agentName)
        putString("proto", identity.proto)
        putString("server_time", identity.serverTime)
    }

    private fun looksLikePinMismatch(error: Throwable): Boolean =
        chainMessage(error).contains("pin mismatch", ignoreCase = true)

    private fun chainMessage(error: Throwable): String =
        generateSequence(error as Throwable?) { it.cause }
            .joinToString(" | ") { it.message.orEmpty() }

    private companion object {
        const val SERVICE_TYPE = "_palmpc._tcp"
        const val ATTEMPT_INTERVAL_MS = 3_000L
        val AGENT_ID = Regex("^[0-9a-f]{16}$")
    }
}
