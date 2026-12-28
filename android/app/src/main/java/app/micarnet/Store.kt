package app.micarnet

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import android.net.Uri
import org.json.JSONArray
import org.json.JSONObject
import java.time.LocalDate

/**
 * Android's own copy of the study figures, so other apps get an answer while this one is closed. The page's storage
 * stays the real one: this is filled from it and can be made anew at any time. Nothing is ever thinned out.
 */
class Store private constructor(private val context: Context) : SQLiteOpenHelper(context, "stats.db", null, 1) {
    companion object {
        private var one: Store? = null
        @Synchronized fun of(context: Context): Store = one ?: Store(context.applicationContext).also { one = it }
        /** Told once, this reaches whoever watches any address under it. */
        fun uri(context: Context): Uri = Uri.parse("content://${context.packageName}.stats")
        /** For tests, where each starts with a new phone. */
        @Synchronized fun forget() { one?.close(); one = null }
    }

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE attempts (id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, off INTEGER NOT NULL, json TEXT NOT NULL)")
        db.execSQL("CREATE INDEX attempts_ts ON attempts (ts)")
        db.execSQL("CREATE TABLE exams (id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, off INTEGER NOT NULL, json TEXT NOT NULL)")
        db.execSQL("CREATE TABLE days (id TEXT PRIMARY KEY, json TEXT NOT NULL)")
        db.execSQL("CREATE TABLE cards (id TEXT PRIMARY KEY, due REAL NOT NULL)")
        db.execSQL("CREATE TABLE about (id TEXT PRIMARY KEY, value TEXT)")
    }
    override fun onUpgrade(db: SQLiteDatabase, old: Int, new: Int) = Unit

    private fun JSONObject.each(key: String, f: (Any) -> Unit) { val a = optJSONArray(key) ?: JSONArray(); for (i in 0 until a.length()) f(a.get(i)) }

    /** Takes over what the page saved (`app/lib/share.js`): all of it, or only the rows that changed. All or nothing. */
    @Synchronized
    fun take(text: String, now: Long = System.currentTimeMillis()) {
        val o = JSONObject(text)
        val db = writableDatabase
        db.beginTransaction()
        try {
            val full = o.optBoolean("full")
            if (full) for (t in listOf("attempts", "exams", "days", "cards")) db.delete(t, null, null)
            fun keep(table: String, vararg values: Pair<String, Any>) {
                val v = ContentValues()
                for ((k, x) in values) when (x) { is Long -> v.put(k, x); is Int -> v.put(k, x); is Double -> v.put(k, x); else -> v.put(k, x.toString()) }
                db.insertWithOnConflict(table, null, v, SQLiteDatabase.CONFLICT_REPLACE)
            }
            for (t in listOf("attempts", "exams")) o.each(t) { val r = it as JSONObject; keep(t, "id" to r.getLong("id"), "ts" to r.getLong("ts"), "off" to r.getInt("off"), "json" to r) }
            o.each("days") { val r = it as JSONObject; keep("days", "id" to r.getString("date"), "json" to r) }
            o.each("cards") { val r = it as JSONObject; keep("cards", "id" to r.getString("key"), "due" to r.getDouble("due")) }
            o.optJSONObject("gone")?.let { g ->
                for (t in listOf("attempts", "exams", "days", "cards")) g.each(t) { db.delete(t, "id = ?", arrayOf(it.toString())) }
            }
            keep("about", "id" to "topics", "value" to (o.optJSONObject("topics") ?: JSONObject()))
            if (o.isNull("examDate")) db.delete("about", "id = 'examDate'", null) else keep("about", "id" to "examDate", "value" to o.getString("examDate"))
            keep("about", "id" to "updatedAt", "value" to now)
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
        context.contentResolver.notifyChange(uri(context), null)
    }

    /** How many rows there are of each, for the page to compare with its own, and whether it ever gave any. */
    @Synchronized
    fun counts(): String {
        val out = JSONObject().put("given", about("updatedAt") != null)
        for (t in listOf("attempts", "exams", "days", "cards")) readableDatabase.rawQuery("SELECT count(*) FROM $t", null).use { it.moveToFirst(); out.put(t, it.getInt(0)) }
        return out.toString()
    }

    private fun about(key: String): String? = readableDatabase.rawQuery("SELECT value FROM about WHERE id = ?", arrayOf(key)).use { if (it.moveToFirst()) it.getString(0) else null }
    private fun moments(table: String): List<Moment> = readableDatabase.rawQuery("SELECT ts, off, json FROM $table ORDER BY ts, id", null).use { c ->
        ArrayList<Moment>(c.count).apply { while (c.moveToNext()) add(Moment(c.getLong(0), c.getInt(1), JSONObject(c.getString(2)))) }
    }

    /** Null before the page has handed over anything. What it gives is of one moment, read when it is needed. */
    @Synchronized
    fun kept(): Figures.Kept? {
        val at = about("updatedAt")?.toLong() ?: return null
        return object : Figures.Kept {
            override val answers by lazy { moments("attempts") }
            override val exams by lazy { moments("exams") }
            override val days by lazy {
                readableDatabase.rawQuery("SELECT id, json FROM days", null).use { c -> HashMap<LocalDate, JSONObject>().apply { while (c.moveToNext()) put(LocalDate.parse(c.getString(0)), JSONObject(c.getString(1))) } }
            }
            override val topics by lazy { JSONObject(about("topics") ?: "{}") }
            override val examDate by lazy { about("examDate") }
            override val updatedAt = at
            override fun due(now: Long) = readableDatabase.rawQuery("SELECT count(*) FROM cards WHERE due <= ?", arrayOf(now.toString())).use { it.moveToFirst(); it.getInt(0) }
        }
    }
    /** Runs `f` while nothing can be written, so its figures belong together. */
    @Synchronized fun <T> still(f: (Figures.Kept) -> T): T? = kept()?.let(f)
}
