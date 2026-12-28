package app.micarnetreader

import android.app.Activity
import android.content.pm.PackageManager
import android.database.ContentObserver
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log

private const val TAG = "StatsReader"

/** Says in the log what it was given, then asks to be allowed and says it again. `from` is the package to read from. */
class ReaderActivity : Activity() {
    private val from by lazy { intent.getStringExtra("from")!! }
    private val changes = object : ContentObserver(Handler(Looper.getMainLooper())) {
        override fun onChange(selfChange: Boolean) = read("changed")
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val permission = "$from.permission.READ_STATS"
        if (checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED) return watch()
        read("before")
        requestPermissions(arrayOf(permission), 1)
    }

    override fun onRequestPermissionsResult(code: Int, permissions: Array<out String>, results: IntArray) {
        if (results.firstOrNull() == PackageManager.PERMISSION_GRANTED) watch() else Log.i(TAG, "not allowed")
    }

    override fun onDestroy() {
        contentResolver.unregisterContentObserver(changes)
        super.onDestroy()
    }

    private fun watch() {
        read("allowed")
        contentResolver.registerContentObserver(Uri.parse("content://$from.stats/summary"), false, changes)
    }

    private fun read(why: String) {
        for (path in listOf("summary", "days", "sittings", "attempts", "exams")) {
            val said = try {
                contentResolver.query(Uri.parse("content://$from.stats/$path"), null, null, null, null)?.use { if (it.moveToLast()) "${it.count} rows, last ${it.getString(0)}" else "0 rows" } ?: "nothing"
            } catch (_: SecurityException) {
                "refused"
            }
            Log.i(TAG, "$why /$path: $said")
        }
        Log.i(TAG, "$why done")
    }
}
