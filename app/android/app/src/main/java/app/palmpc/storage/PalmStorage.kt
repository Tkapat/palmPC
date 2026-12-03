package app.palmpc.storage

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.StatFs
import android.provider.Settings
import java.io.File
import org.json.JSONArray
import org.json.JSONObject

/**
 * Phone-side file access for the local browser.
 *
 * Android 11+ uses the "All files access" appop (`MANAGE_EXTERNAL_STORAGE`); older releases use the
 * legacy read/write runtime permissions. Listing is restricted to the shared external storage root
 * so a malicious path can never escape it (canonicalised before the check). Deletion is always
 * driven by an explicit user action from the JS layer.
 */
class PalmStorage(private val context: Context) {

    fun hasAccess(): Boolean =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            Environment.isExternalStorageManager()
        } else {
            context.checkSelfPermission(Manifest.permission.READ_EXTERNAL_STORAGE) ==
                PackageManager.PERMISSION_GRANTED
        }

    /** Opens the system "All files access" screen; false when the OS has no such screen. */
    fun openSettings(): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            return false
        }
        val appIntent = Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION)
            .setData(Uri.parse("package:${context.packageName}"))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        return try {
            context.startActivity(appIntent)
            true
        } catch (_: Throwable) {
            val globalIntent = Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            try {
                context.startActivity(globalIntent)
                true
            } catch (_: Throwable) {
                false
            }
        }
    }

    fun roots(): String {
        if (!hasAccess()) {
            return JSONObject().put("granted", false).toString()
        }
        val base = Environment.getExternalStorageDirectory()
        val candidates = listOf(
            "internal" to ("Internal storage" to base),
            "downloads" to ("Downloads" to File(base, Environment.DIRECTORY_DOWNLOADS)),
            "documents" to ("Documents" to File(base, Environment.DIRECTORY_DOCUMENTS)),
            "pictures" to ("Pictures" to File(base, Environment.DIRECTORY_PICTURES)),
            "dcim" to ("Camera" to File(base, Environment.DIRECTORY_DCIM)),
            "music" to ("Music" to File(base, Environment.DIRECTORY_MUSIC)),
            "movies" to ("Movies" to File(base, Environment.DIRECTORY_MOVIES)),
        )
        val roots = JSONArray()
        for ((id, pair) in candidates) {
            val (name, dir) = pair
            if (!dir.isDirectory) {
                continue
            }
            roots.put(
                JSONObject()
                    .put("id", id)
                    .put("name", name)
                    .put("path", dir.absolutePath)
                    .put("writable", true)
                    .put("free_bytes", runCatching { StatFs(dir.absolutePath).availableBytes }.getOrDefault(0L))
                    .put("total_bytes", runCatching { StatFs(dir.absolutePath).totalBytes }.getOrDefault(0L)),
            )
        }
        return JSONObject().put("granted", true).put("roots", roots).toString()
    }

    /**
     * Returns one page. Directories come first (name order), then files newest-first; the JS
     * browser appends pages as the user scrolls. `next_offset` is null on the last page.
     */
    fun list(path: String, offset: Int, limit: Int): String {
        require(hasAccess()) { "all-files access not granted" }
        val canonical = File(path).canonicalFile
        require(canonical.isDirectory) { "not a directory" }
        require(isAllowed(canonical)) { "path outside shared storage" }
        val children = canonical.listFiles() ?: emptyArray()
        val dirs = children
            .filter { runCatching { it.isDirectory }.getOrDefault(false) }
            .sortedBy { it.name.lowercase() }
        val files = children
            .filterNot { runCatching { it.isDirectory }.getOrDefault(false) }
            .sortedWith(
                compareByDescending<File> { runCatching { it.lastModified() }.getOrDefault(0L) }
                    .thenBy { it.name.lowercase() },
            )
        val ordered = dirs + files
        val start = offset.coerceAtLeast(0)
        val pageSize = limit.coerceIn(1, 500)
        val page = ordered.drop(start).take(pageSize)
        val entries = JSONArray()
        page.forEach { child ->
            val isDir = runCatching { child.isDirectory }.getOrDefault(false)
            val size = if (isDir) 0L else runCatching { child.length() }.getOrDefault(0L)
            val mtime = runCatching { child.lastModified() }.getOrDefault(0L)
            entries.put(
                JSONObject()
                    .put("name", child.name)
                    .put("path", child.absolutePath)
                    .put("kind", if (isDir) "dir" else "file")
                    .put("size", size)
                    .put("mtime_ms", mtime)
                    .put("hidden", child.name.startsWith(".")),
            )
        }
        val next = start + page.size
        return JSONObject()
            .put("path", canonical.absolutePath)
            .put("entries", entries)
            .put("next_offset", if (next < ordered.size) next else JSONObject.NULL)
            .toString()
    }

    /**
     * Bounded breadth-first search under [rootPath]. Matches names containing the query
     * (case-insensitive), ranks prefix matches first, and stops at [limit] hits or a short
     * deadline so a huge tree never blocks the UI thread.
     */
    fun search(rootPath: String, query: String, limit: Int): String {
        require(hasAccess()) { "all-files access not granted" }
        val needle = query.trim().lowercase()
        require(needle.isNotEmpty()) { "empty query" }
        val root = File(rootPath).canonicalFile
        require(root.isDirectory) { "not a directory" }
        require(isAllowed(root)) { "path outside shared storage" }
        val cap = limit.coerceIn(1, 500)
        val matches = mutableListOf<Pair<Int, File>>()
        val queue = ArrayDeque<File>()
        queue.add(root)
        val deadline = System.currentTimeMillis() + 4_000
        var scanned = 0
        while (queue.isNotEmpty() && matches.size < cap * 3 && System.currentTimeMillis() < deadline) {
            val dir = queue.removeFirst()
            val children = dir.listFiles() ?: continue
            for (child in children) {
                if (System.currentTimeMillis() >= deadline) {
                    break
                }
                val name = child.name
                if (name.startsWith(".")) {
                    continue
                }
                val isDir = runCatching { child.isDirectory }.getOrDefault(false)
                val haystack = name.lowercase()
                if (haystack.contains(needle)) {
                    val rank = if (haystack.startsWith(needle)) 0 else 1
                    matches.add(rank to child)
                }
                if (isDir && name != "Android" && name != "LOST.DIR" && scanned < 50_000) {
                    queue.add(child)
                }
                scanned++
            }
        }
        val entries = JSONArray()
        matches
            .sortedWith(
                compareBy<Pair<Int, File>> { it.first }
                    .thenBy { if (runCatching { it.second.isDirectory }.getOrDefault(false)) 0 else 1 }
                    .thenBy { it.second.name.lowercase() },
            )
            .take(cap)
            .forEach { (_, child) ->
                val isDir = runCatching { child.isDirectory }.getOrDefault(false)
                entries.put(
                    JSONObject()
                        .put("name", child.name)
                        .put("path", child.absolutePath)
                        .put("kind", if (isDir) "dir" else "file")
                        .put("size", if (isDir) 0L else runCatching { child.length() }.getOrDefault(0L))
                        .put("mtime_ms", runCatching { child.lastModified() }.getOrDefault(0L))
                        .put("hidden", false),
                )
            }
        return JSONObject()
            .put("entries", entries)
            .put("truncated", matches.size > cap)
            .toString()
    }

    fun createDir(path: String): String {
        require(hasAccess()) { "all-files access not granted" }
        val dir = File(path).canonicalFile
        require(isAllowed(dir)) { "path outside shared storage" }
        require(!dir.exists()) { "already exists" }
        require(dir.mkdirs()) { "could not create folder" }
        return "{}"
    }

    /** Idempotent mkdir used by transfers: an existing directory is fine. */
    fun ensureDir(path: String): String {
        require(hasAccess()) { "all-files access not granted" }
        val dir = File(path).canonicalFile
        require(isAllowed(dir)) { "path outside shared storage" }
        if (dir.exists()) {
            require(dir.isDirectory) { "a file already exists at this path" }
            return "{}"
        }
        require(dir.mkdirs()) { "could not create folder" }
        return "{}"
    }

    /**
     * Resolves a destination for a downloaded file, creating parents and avoiding overwrites by
     * appending " (n)" before the extension when the name is already taken.
     */
    fun prepareNewFile(path: String): File {
        require(hasAccess()) { "all-files access not granted" }
        val desired = File(path).canonicalFile
        require(isAllowed(desired)) { "path outside shared storage" }
        val parent = desired.parentFile ?: throw IllegalArgumentException("invalid destination")
        require(parent.exists() || parent.mkdirs()) { "could not create parent folder" }
        require(!desired.isDirectory) { "target is a directory" }
        if (!desired.exists()) {
            return desired
        }
        val name = desired.name
        val dot = name.lastIndexOf('.')
        val stem = if (dot > 0) name.substring(0, dot) else name
        val extension = if (dot > 0) name.substring(dot) else ""
        var index = 1
        while (true) {
            val candidate = File(parent, "$stem ($index)$extension")
            if (!candidate.exists()) {
                return candidate
            }
            index += 1
        }
    }

    fun delete(path: String): String {
        require(hasAccess()) { "all-files access not granted" }
        val target = File(path).canonicalFile
        require(isAllowed(target)) { "path outside shared storage" }
        require(target.canonicalPath != storageRoot().canonicalPath) {
            "refusing to delete the storage root"
        }
        require(target.exists()) { "not found" }
        require(target.deleteRecursively()) { "could not delete" }
        return "{}"
    }

    fun describe(path: String): String {
        val file = File(path)
        return JSONObject()
            .put("name", file.name)
            .put("path", file.absolutePath)
            .put("kind", if (file.isDirectory) "dir" else "file")
            .put("size", if (file.isFile) file.length() else 0L)
            .put("mtime_ms", file.lastModified())
            .toString()
    }

    private fun isAllowed(file: File): Boolean {
        val root = storageRoot().canonicalPath + File.separator
        val candidate = file.canonicalPath
        return candidate == storageRoot().canonicalPath || candidate.startsWith(root)
    }

    private fun storageRoot(): File = Environment.getExternalStorageDirectory()
}
