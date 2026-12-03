package app.palmpc.net

/**
 * Non-2xx API response. The body is the spec error object when the server follows the spec.
 * `code` is the §9 error code when present, otherwise `http_<status>`.
 */
class PalmHttpException(
    val statusCode: Int,
    val responseBody: String,
    val headers: Map<String, String> = emptyMap(),
) : RuntimeException("HTTP $statusCode: $responseBody") {

    val code: String = Regex("\"code\"\\s*:\\s*\"([^\"]+)\"")
        .find(responseBody)
        ?.groupValues
        ?.getOrNull(1)
        ?: "http_$statusCode"

    fun header(name: String): String? =
        headers.entries.firstOrNull { it.key.equals(name, ignoreCase = true) }?.value
}
