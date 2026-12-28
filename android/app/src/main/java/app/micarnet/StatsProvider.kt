package app.micarnet

import android.content.ContentProvider
import android.content.ContentValues
import android.database.Cursor
import android.database.MatrixCursor
import android.net.Uri
import org.json.JSONObject
import java.time.Clock
import java.time.LocalDate
import java.time.format.DateTimeParseException

/**
 * Study figures for other apps: rows with one column, `json`. Described in docs/reading-from-another-app.md.
 * Android itself lets nobody in without the permission named in the manifest. Nothing can be written.
 */
class StatsProvider : ContentProvider() {
    /** Replaced in tests. */
    var clock: Clock? = null

    override fun onCreate() = true

    override fun query(uri: Uri, projection: Array<out String>?, selection: String?, selectionArgs: Array<out String>?, sortOrder: String?): Cursor {
        val context = context!!
        val range = Range(day(uri, "from"), day(uri, "to"))
        val clock = clock ?: Clock.systemDefaultZone()
        fun ask(f: (Figures) -> List<JSONObject>): List<JSONObject> = Store.of(context).still { f(Figures(it, clock.instant(), clock.zone)) } ?: emptyList()
        val rows = when (uri.path) {
            "/summary" -> ask { listOf(it.summary()) }
            "/days" -> ask { it.days(range) }
            "/sittings" -> ask { it.sittings(range) }
            "/attempts" -> ask { it.attempts(range) }
            "/exams" -> ask { it.exams(range) }
            else -> throw IllegalArgumentException("there is /summary, /days, /sittings, /attempts and /exams, not ${uri.path}")
        }
        val out = MatrixCursor(arrayOf("json"), rows.size)
        for (r in rows) out.addRow(arrayOf(r.toString()))
        out.setNotificationUri(context.contentResolver, Store.uri(context))
        return out
    }

    private fun day(uri: Uri, name: String): LocalDate? = uri.getQueryParameter(name)?.let {
        try { LocalDate.parse(it) } catch (e: DateTimeParseException) { throw IllegalArgumentException("$name is not a day like 2026-12-31: $it") }
    }

    override fun getType(uri: Uri) = "vnd.android.cursor.${if (uri.path == "/summary") "item" else "dir"}/vnd.app.micarnet.stats"
    override fun insert(uri: Uri, values: ContentValues?): Uri? = throw UnsupportedOperationException("read only")
    override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?): Int = throw UnsupportedOperationException("read only")
    override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int = throw UnsupportedOperationException("read only")
}
