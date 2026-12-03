package app.palmpc.pairing

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

/**
 * A laptop this phone is paired with. The pin (`fp`) is a public SPKI fingerprint, not a secret;
 * the matching private key never leaves the Android Keystore.
 */
data class PairedAgent(
    val agentId: String,
    val fp: String,
    val name: String,
    val lastHost: String?,
    val lastPort: Int?,
    val pairedMs: Long,
)

/**
 * Persists paired laptops in app-private SharedPreferences so a restart can reconnect without
 * re-pairing. There is no secret here: the trust anchor is the server SPKI pin and the device key
 * is owned by the Keystore.
 */
class PairedStore(context: Context) {

    private val prefs =
        context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    @Synchronized
    fun load(): List<PairedAgent> {
        val raw = prefs.getString(KEY, null) ?: return emptyList()
        return try {
            val array = JSONArray(raw)
            (0 until array.length()).mapNotNull { index ->
                val item = array.optJSONObject(index) ?: return@mapNotNull null
                val agentId = item.optString("agent_id")
                val fp = item.optString("fp")
                if (!AGENT_ID.matches(agentId) || fp.isEmpty()) {
                    return@mapNotNull null
                }
                val port = item.optInt("last_port", 0)
                PairedAgent(
                    agentId = agentId,
                    fp = fp,
                    name = item.optString("name"),
                    lastHost = item.optString("last_host").takeIf { it.isNotEmpty() },
                    lastPort = port.takeIf { it in 1..65535 },
                    pairedMs = item.optLong("paired_ms", 0),
                )
            }
        } catch (_: Exception) {
            emptyList()
        }
    }

    @Synchronized
    fun upsert(agent: PairedAgent) {
        val agents = load().toMutableList()
        val index = agents.indexOfFirst { it.agentId == agent.agentId }
        if (index >= 0) {
            agents[index] = agent
        } else {
            agents.add(agent)
        }
        write(agents)
    }

    @Synchronized
    fun remove(agentId: String) {
        write(load().filterNot { it.agentId == agentId })
    }

    @Synchronized
    fun clear() {
        prefs.edit().remove(KEY).apply()
    }

    private fun write(agents: List<PairedAgent>) {
        val array = JSONArray()
        agents.forEach { agent ->
            array.put(
                JSONObject()
                    .put("agent_id", agent.agentId)
                    .put("fp", agent.fp)
                    .put("name", agent.name)
                    .put("last_host", agent.lastHost.orEmpty())
                    .put("last_port", agent.lastPort ?: 0)
                    .put("paired_ms", agent.pairedMs),
            )
        }
        prefs.edit().putString(KEY, array.toString()).apply()
    }

    private companion object {
        const val PREFS = "palmpc-paired"
        const val KEY = "agents"
        val AGENT_ID = Regex("^[0-9a-f]{16}$")
    }
}
