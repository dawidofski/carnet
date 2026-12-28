package app.micarnet

import org.json.JSONObject
import java.time.Instant
import java.time.LocalDate
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter

/** The version of the shape of every answer. Goes up only when a key changes its meaning or goes away. */
const val SHAPE = 1

/** Longest time one question counts for (`IDLE_CAP_MS` in app/lib/db.js). */
const val CAP_MS = 180_000L

/** A longer pause than this between two answers starts a new sitting. */
const val GAP_MS = 10 * 60_000L

private val MOMENT: DateTimeFormatter = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ssxxx")
private const val DAY_MS = 86_400_000L

/** ISO 8601, as the clock stood where it happened. `off` is in minutes east of UTC. */
fun moment(ts: Long, off: Int): String = OffsetDateTime.ofInstant(Instant.ofEpochMilli(ts), ZoneOffset.ofTotalSeconds(off * 60)).format(MOMENT)
fun dayOf(ts: Long, off: Int): LocalDate = LocalDate.ofEpochDay(Math.floorDiv(ts + off * 60_000L, DAY_MS))

/** Null when it is not there or not known, so that is never mistaken for 0. */
fun JSONObject.orNull(key: String): Any? = if (isNull(key)) null else get(key)
private fun JSONObject.long(key: String): Long? = (orNull(key) as? Number)?.toLong()
private fun JSONObject.set(key: String, value: Any?): JSONObject = put(key, value ?: JSONObject.NULL)

/** One stored answer, exam or day, as the page handed it over (`app/lib/share.js`). */
class Moment(val ts: Long, val off: Int, val row: JSONObject) {
    val day: LocalDate = dayOf(ts, off)
    val correct get() = row.optBoolean("correct")
}

class Sitting(val first: Moment) {
    var last = first
    var answered = 0
    var correct = 0
    fun add(a: Moment) { last = a; answered++; if (a.correct) correct++ }
}

class Range(val from: LocalDate?, val to: LocalDate?) {
    operator fun contains(d: LocalDate) = (from == null || d >= from) && (to == null || d <= to)
}

/**
 * Works out what other apps are told, at the moment they ask. The copy it starts from is as old as the last save in the
 * app, but today, the streak and the cards that are due move on by themselves.
 */
class Figures(private val kept: Kept, private val now: Instant, private val zone: ZoneId) {
    /** What the store holds: answers and exams oldest first, days by date. */
    interface Kept {
        val answers: List<Moment>
        val exams: List<Moment>
        val days: Map<LocalDate, JSONObject>
        val topics: JSONObject
        val examDate: String?
        val updatedAt: Long
        fun due(now: Long): Int
    }

    private val today: LocalDate = now.atZone(zone).toLocalDate()
    private fun row() = JSONObject().put("v", SHAPE)

    /** Runs of answers without a pause longer than ten minutes. */
    private fun allSittings(): List<Sitting> {
        val out = ArrayList<Sitting>()
        for (a in kept.answers) {
            if (out.isEmpty() || a.ts - out.last().last.ts > GAP_MS) out += Sitting(a)
            out.last().add(a)
        }
        return out
    }

    fun sittings(r: Range): List<JSONObject> = allSittings().filter { it.first.day in r }.map {
        row().put("start", moment(it.first.ts, it.first.off)).put("end", moment(it.last.ts, it.last.off)).put("answered", it.answered).put("correct", it.correct)
    }

    /**
     * Every day from the first one with anything on it until today. The app was there on all of them, so a day without
     * study really is 0. Days before the first and after today are not known and are left out.
     */
    fun days(r: Range): List<JSONObject> {
        val answers = kept.answers.groupBy { it.day }
        val first = (kept.days.keys + answers.keys).minOrNull() ?: return emptyList()
        val sittings = allSittings().groupingBy { it.first.day }.eachCount()
        val out = ArrayList<JSONObject>()
        var d = maxOf(first, r.from ?: first)
        val end = minOf(today, r.to ?: today)
        while (d <= end) {
            val said = kept.days[d]
            val given = answers[d].orEmpty()
            // Answers but no totals: something was studied, but how long is not known.
            fun total(key: String): Any? = if (said != null) said.orNull(key) else if (given.isEmpty()) 0 else null
            out += row().put("date", d.toString()).set("seconds", total("seconds")).set("secondsRaw", total("secondsRaw"))
                .put("answered", given.size).put("correct", given.count { it.correct })
                .set("newTerms", total("newTerms")).set("reviews", total("reviews")).set("xp", total("xp")).put("sittings", sittings[d] ?: 0)
            d = d.plusDays(1)
        }
        return out
    }

    fun attempts(r: Range): List<JSONObject> = kept.answers.filter { it.day in r }.map {
        val a = it.row
        val ms = a.long("ms")
        val topic = a.orNull("topic")
        row().put("at", moment(it.ts, it.off)).put("correct", it.correct).set("ms", ms).set("msCapped", ms?.coerceIn(0, CAP_MS))
            .set("topic", topic).set("topicTitle", topic?.let { t -> kept.topics.orNull(t.toString()) })
            .set("errorClass", a.orNull("errorClass")).set("origin", a.orNull("origin")).set("type", a.orNull("type"))
    }

    private fun exam(e: Moment): JSONObject {
        val x = e.row
        val out = row().put("at", moment(e.ts, e.off)).set("startedAt", x.long("startedAt")?.let { moment(it, e.off) })
        for (k in listOf("answered", "total", "wrong", "unanswered")) out.set(k, x.orNull(k))
        val finished = x.optBoolean("finished")
        return out.put("passed", finished && x.optBoolean("passed")).set("seconds", x.orNull("seconds")).put("finished", finished)
    }

    fun exams(r: Range): List<JSONObject> = kept.exams.filter { it.day in r }.map(::exam)

    /** The same rules as `computeStreak` in app/lib/db.js: a missed day uses up a freeze, a 7th day in a row earns one. */
    class Streak(val days: Int, val freezes: Int)
    fun streak(): Streak {
        val done = kept.days.filter { ((it.value.orNull("xp") as? Number)?.toDouble() ?: 0.0) > 0 }.keys
        var streak = 0
        var freezes = 1
        var d = done.minOrNull() ?: return Streak(0, 1)
        while (d <= today) {
            if (d in done) {
                streak++
                if (streak % 7 == 0) freezes = minOf(2, freezes + 1)
            } else if (d != today && streak > 0) {
                if (freezes > 0) freezes-- else streak = 0
            }
            d = d.plusDays(1)
        }
        return Streak(streak, freezes)
    }

    fun summary(): JSONObject {
        val t = days(Range(today, today)).firstOrNull()
        val s = streak()
        return row()
            .put("updatedAt", moment(kept.updatedAt, zone.rules.getOffset(Instant.ofEpochMilli(kept.updatedAt)).totalSeconds / 60))
            .set("lastStudiedAt", kept.answers.lastOrNull()?.let { moment(it.ts, it.off) })
            .put("today", JSONObject().put("date", today.toString()).set("seconds", t?.orNull("seconds")).set("answered", t?.orNull("answered")).set("correct", t?.orNull("correct")))
            .put("streak", s.days).put("streakFreezes", s.freezes)
            .put("cardsDue", kept.due(now.toEpochMilli()))
            .set("latestExam", kept.exams.lastOrNull { it.row.optBoolean("finished") }?.let { e -> exam(e).apply { remove("v") } })
            .set("examDate", kept.examDate)
    }
}
