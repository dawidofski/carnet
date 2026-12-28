package app.micarnet

import android.content.ContentValues
import android.content.Context
import android.net.Uri
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.time.Clock
import java.time.Instant
import java.time.OffsetDateTime
import java.time.ZoneId

/** Asks the provider the way another app does, on the real Android code and a real database. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class FiguresTest {
    private val context: Context get() = RuntimeEnvironment.getApplication()
    private val store get() = Store.of(context)
    private lateinit var provider: StatsProvider

    @Before fun start() { Store.forget(); provider = Robolectric.setupContentProvider(StatsProvider::class.java, "app.micarnet.stats"); at("2026-12-15T10:00:00+01:00") }
    @After fun end() = Store.forget()

    private fun at(when_: String) { provider.clock = Clock.fixed(OffsetDateTime.parse(when_).toInstant(), ZoneId.of("Europe/Madrid")) }
    private fun ask(path: String): List<JSONObject> = provider.query(Uri.parse("content://app.micarnet.stats$path"), null, null, null, null).use { c ->
        assertEquals(listOf("json"), c.columnNames.toList())
        ArrayList<JSONObject>().apply { while (c.moveToNext()) add(JSONObject(c.getString(0))) }
    }.onEach { assertEquals("every row says its version", 1, it.getInt("v")) }

    private fun ms(t: String) = OffsetDateTime.parse(t).toInstant().toEpochMilli()
    private fun off(t: String) = OffsetDateTime.parse(t).offset.totalSeconds / 60
    private var id = 0
    private fun answer(t: String, correct: Boolean = true, ms: Any? = 9000, origin: Any? = "official", error: Any? = null, topic: Any? = 3) = JSONObject()
        .put("id", ++id).put("ts", ms(t)).put("off", off(t)).put("correct", correct).put("ms", ms ?: JSONObject.NULL).put("topic", topic ?: JSONObject.NULL)
        .put("errorClass", error ?: JSONObject.NULL).put("origin", origin ?: JSONObject.NULL).put("type", "question")
    private fun day(date: String, seconds: Any? = 600, xp: Any? = 50) = JSONObject().put("date", date).put("seconds", seconds ?: JSONObject.NULL).put("secondsRaw", seconds ?: JSONObject.NULL)
        .put("newTerms", 3).put("reviews", 8).put("xp", xp ?: JSONObject.NULL)
    private fun exam(t: String, finished: Boolean, passed: Boolean, answered: Any?, wrong: Int) = JSONObject().put("id", ++id).put("ts", ms(t)).put("off", off(t)).put("startedAt", ms(t) - 600_000)
        .put("total", 30).put("answered", answered ?: JSONObject.NULL).put("unanswered", (answered as Int?)?.let { 30 - it } ?: JSONObject.NULL).put("wrong", wrong).put("passed", passed).put("seconds", 600).put("finished", finished)
    private fun give(attempts: List<JSONObject> = emptyList(), days: List<JSONObject> = emptyList(), exams: List<JSONObject> = emptyList(), cards: List<JSONObject> = emptyList(), full: Boolean = true, more: JSONObject.() -> Unit = {}) =
        store.take(JSONObject().put("v", 1).put("full", full).put("topics", JSONObject().put("3", "El estado del conductor")).put("examDate", JSONObject.NULL)
            .put("attempts", JSONArray(attempts)).put("days", JSONArray(days)).put("exams", JSONArray(exams)).put("cards", JSONArray(cards)).apply(more).toString(), ms("2026-12-14T19:00:00+01:00"))

    @Test fun `before the app was ever opened there are no rows`() {
        for (p in listOf("/summary", "/days", "/sittings", "/attempts", "/exams")) assertEquals(p, 0, ask(p).size)
    }

    @Test fun `a new phone without any study has a summary`() {
        assertEquals("""{"given":false,"attempts":0,"exams":0,"days":0,"cards":0}""", store.counts())
        give()
        val s = ask("/summary").single()
        assertTrue(s.isNull("lastStudiedAt") && s.isNull("latestExam"))
        assertEquals(0, s.getInt("streak"))
        assertEquals(0, ask("/days").size)
    }

    @Test fun `summary has today, the streak, due cards and the latest finished exam`() {
        give(attempts = listOf(answer("2026-12-14T18:00:00+01:00"), answer("2026-12-15T09:00:00+01:00", false), answer("2026-12-15T09:01:00+01:00")),
            days = listOf(day("2026-12-14"), day("2026-12-15", 120)),
            exams = listOf(exam("2026-12-14T18:30:00+01:00", true, true, 30, 2), exam("2026-12-14T19:30:00+01:00", false, false, 4, 0)),
            cards = listOf(JSONObject().put("key", "a").put("due", ms("2026-12-15T09:59:00+01:00")), JSONObject().put("key", "b").put("due", ms("2026-12-15T10:01:00+01:00")))) { put("examDate", "2027-03-01") }
        val s = ask("/summary").single()
        assertEquals("2026-12-14T19:00:00+01:00", s.getString("updatedAt"))
        assertEquals("2026-12-15T09:01:00+01:00", s.getString("lastStudiedAt"))
        assertEquals("""{"date":"2026-12-15","seconds":120,"answered":2,"correct":1}""", s.getJSONObject("today").toString())
        assertEquals(2, s.getInt("streak"))
        assertEquals(1, s.getInt("cardsDue"))
        assertEquals("the unfinished one after it is not the latest result", "2026-12-14T18:30:00+01:00", s.getJSONObject("latestExam").getString("at"))
        assertTrue(s.getJSONObject("latestExam").getBoolean("passed"))
        assertEquals("2027-03-01", s.getString("examDate"))
    }

    @Test fun `summary moves on by itself while the app stays closed`() {
        give(attempts = listOf(answer("2026-12-14T18:00:00+01:00")), days = listOf(day("2026-12-13"), day("2026-12-14")), cards = listOf(JSONObject().put("key", "a").put("due", ms("2026-12-20T10:00:00+01:00"))))
        at("2026-12-23T10:00:00+01:00")
        val s = ask("/summary").single()
        assertEquals("2026-12-14T18:00:00+01:00", s.getString("lastStudiedAt"))
        assertEquals("""{"date":"2026-12-23","seconds":0,"answered":0,"correct":0}""", s.getJSONObject("today").toString())
        assertEquals("nine days without study end a streak", 0, s.getInt("streak"))
        assertEquals("the card came due in the meantime", 1, s.getInt("cardsDue"))
        assertTrue("no exam yet is null", s.isNull("latestExam") && s.has("latestExam") && s.isNull("examDate"))
    }

    @Test fun `the streak follows the app's own rules`() {
        fun streak(today: String, vararg done: String): String { give(days = done.map { day(it) }); at("${today}T12:00:00+01:00"); return ask("/summary").single().let { "${it.getInt("streak")}/${it.getInt("streakFreezes")}" } }
        assertEquals("3/0", streak("2026-12-04", "2026-12-01", "2026-12-02", "2026-12-04"))
        assertEquals("1/0", streak("2026-12-04", "2026-12-01", "2026-12-04"))
        assertEquals("7/2", streak("2026-12-08", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06", "2026-12-07"))
        assertEquals("0/1", streak("2026-12-08"))
    }

    @Test fun `days are one row each, and a day without study is 0`() {
        give(attempts = listOf(answer("2026-12-10T23:58:00+01:00"), answer("2026-12-11T00:01:00+01:00", false), answer("2026-12-13T08:00:00+01:00")), days = listOf(day("2026-12-10"), day("2026-12-11", 60), day("2026-12-13")))
        val d = ask("/days?from=2026-12-01&to=2026-12-31")
        assertEquals("from the first day known until today", listOf("2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13", "2026-12-14", "2026-12-15"), d.map { it.getString("date") })
        assertEquals("""{"v":1,"date":"2026-12-12","seconds":0,"secondsRaw":0,"answered":0,"correct":0,"newTerms":0,"reviews":0,"xp":0,"sittings":0}""", d[2].toString())
        assertEquals("""{"v":1,"date":"2026-12-10","seconds":600,"secondsRaw":600,"answered":1,"correct":1,"newTerms":3,"reviews":8,"xp":50,"sittings":1}""", d[0].toString())
        assertEquals("a sitting over midnight belongs to the day it began", 0, d[1].getInt("sittings"))
        assertEquals(1, ask("/days?from=2026-12-12&to=2026-12-12").size)
        assertEquals("before anything was known", 0, ask("/days?from=2020-01-01&to=2026-12-09").size)
        assertEquals("no range is everything", 6, ask("/days").size)
    }

    @Test fun `what is not known is null and not 0`() {
        give(attempts = listOf(answer("2026-12-14T18:00:00+01:00", ms = null, origin = null, topic = null)), days = listOf(day("2026-12-13", seconds = null)))
        val d = ask("/days")
        assertTrue("a day whose time is not known", d[0].isNull("seconds") && d[0].has("seconds"))
        assertTrue("answers without totals", d[1].isNull("seconds") && d[1].isNull("xp") && d[1].getInt("answered") == 1)
        val a = ask("/attempts").single()
        for (k in listOf("ms", "msCapped", "topic", "topicTitle", "errorClass", "origin")) assertTrue(k, a.has(k) && a.isNull(k))
    }

    @Test fun `sittings end after a pause of more than ten minutes`() {
        give(attempts = listOf(answer("2026-12-14T18:00:00+01:00"), answer("2026-12-14T18:10:00+01:00", false), answer("2026-12-14T18:20:01+01:00"), answer("2026-12-15T09:00:00+01:00")))
        val s = ask("/sittings")
        assertEquals("""{"v":1,"start":"2026-12-14T18:00:00+01:00","end":"2026-12-14T18:10:00+01:00","answered":2,"correct":1}""", s[0].toString())
        assertEquals(3, s.size)
        assertEquals(1, ask("/sittings?from=2026-12-15").size)
        assertEquals(2, ask("/days?from=2026-12-14&to=2026-12-14").single().getInt("sittings"))
    }

    @Test fun `attempts have the raw time and the capped one`() {
        give(attempts = listOf(answer("2026-12-14T18:00:00+01:00", false, 10_800_000, error = "theory.rule"), answer("2026-07-01T18:00:00+02:00")))
        val a = ask("/attempts?from=2026-12-01&to=2026-12-31").single()
        assertEquals("""{"v":1,"at":"2026-12-14T18:00:00+01:00","correct":false,"ms":10800000,"msCapped":180000,"topic":3,"topicTitle":"El estado del conductor","errorClass":"theory.rule","origin":"official","type":"question"}""", a.toString())
        assertEquals("oldest first, with the offset of that time", "2026-07-01T18:00:00+02:00", ask("/attempts")[0].getString("at"))
    }

    @Test fun `an unfinished exam is there, but never as a pass`() {
        give(exams = listOf(exam("2026-12-14T18:00:00+01:00", false, true, 1, 0), exam("2026-12-14T19:00:00+01:00", true, true, 30, 3), exam("2026-11-01T19:00:00+01:00", false, false, null, 0)))
        val e = ask("/exams?from=2026-12-01&to=2026-12-31")
        assertEquals("""{"v":1,"at":"2026-12-14T18:00:00+01:00","startedAt":"2026-12-14T17:50:00+01:00","answered":1,"total":30,"wrong":0,"unanswered":29,"passed":false,"seconds":600,"finished":false}""", e[0].toString())
        assertTrue(e[1].getBoolean("passed") && e[1].getBoolean("finished"))
        assertTrue("how many were answered is not known", ask("/exams")[0].isNull("answered"))
    }

    @Test fun `only what changed is handed over, and watchers are told`() {
        give(attempts = listOf(answer("2026-12-14T18:00:00+01:00", false)), days = listOf(day("2026-12-14")))
        val told = shadowOf(context.contentResolver).notifiedUris.size
        val same = answer("2026-12-14T18:00:00+01:00").put("id", 1)
        give(attempts = listOf(same, answer("2026-12-14T18:01:00+01:00")), full = false)
        assertEquals("the first was corrected, one is new, the day is still there", listOf(2, 2, 600), ask("/days?to=2026-12-14").single().let { listOf(it.getInt("answered"), it.getInt("correct"), it.getInt("seconds")) })
        give(full = false) { put("gone", JSONObject().put("attempts", JSONArray(listOf(1)))) }
        assertEquals(1, ask("/attempts").size)
        val uris = shadowOf(context.contentResolver).notifiedUris
        assertEquals(told + 2, uris.size)
        assertEquals("content://${context.packageName}.stats", uris.last().uri.toString())
        give()
        assertEquals("""{"given":true,"attempts":0,"exams":0,"days":0,"cards":0}""", store.counts())
    }

    @Test fun `a broken hand-over changes nothing`() {
        give(attempts = listOf(answer("2026-12-14T18:00:00+01:00")))
        assertThrows(Exception::class.java) { store.take("""{"v":1,"full":true,"attempts":[{"id":9}]}""") }
        assertEquals(1, ask("/attempts").size)
    }

    @Test fun `an import from a real export of the published app`() {
        val text = javaClass.getResource("/shared.json")!!.readText()
        store.take(text)
        val o = JSONObject(text)
        assertEquals(o.getJSONArray("attempts").length(), ask("/attempts").size)
        val days = ask("/days")
        assertEquals("2026-12-10", days[0].getString("date"))
        assertEquals("nothing on the 12th", listOf(0, 0, 0), days[2].let { listOf(it.getInt("seconds"), it.getInt("answered"), it.getInt("sittings")) })
        assertTrue("three idle hours are not three hours of study", days[1].getInt("secondsRaw") > 10_000 && days[1].getInt("seconds") < 600)
        assertEquals("the answers of a day are the ones the app counted", o.getJSONArray("attempts").length(), days.sumOf { it.getInt("answered") })
        val e = ask("/exams").single()
        assertEquals(listOf(true, false, 28, 30, 2), listOf(e.getBoolean("finished"), e.getBoolean("passed"), e.getInt("answered"), e.getInt("total"), e.getInt("unanswered")))
        assertEquals(e.getString("at"), ask("/summary").single().getJSONObject("latestExam").getString("at"))
    }

    @Test fun `nothing is thinned out over the years`() {
        val start = Instant.parse("2020-01-01T12:00:00Z")
        give(attempts = List(20_000) { answer(start.plusSeconds(it * 10_000L).toString()) })
        assertEquals(20_000, ask("/attempts").size)
        assertEquals("2020-01-01", ask("/days")[0].getString("date"))
        assertEquals(366, ask("/days?from=2020-01-01&to=2020-12-31").size)
    }

    @Test fun `it says no to writing and to what it does not know`() {
        val u = Uri.parse("content://app.micarnet.stats/days")
        assertThrows(UnsupportedOperationException::class.java) { provider.insert(u, ContentValues()) }
        assertThrows(UnsupportedOperationException::class.java) { provider.update(u, ContentValues(), null, null) }
        assertThrows(UnsupportedOperationException::class.java) { provider.delete(u, null, null) }
        assertThrows(IllegalArgumentException::class.java) { ask("/days?from=yesterday") }
        assertThrows(IllegalArgumentException::class.java) { ask("/other") }
    }

    @Test fun `the manifest guards it with a permission the person gives`() {
        val pm = context.packageManager
        val p = pm.resolveContentProvider("${context.packageName}.stats", 0)!!
        assertTrue(p.exported)
        assertEquals("${context.packageName}.permission.READ_STATS", p.readPermission)
        assertEquals(android.content.pm.PermissionInfo.PROTECTION_DANGEROUS, pm.getPermissionInfo(p.readPermission, 0).protection)
        val asked = pm.getPackageInfo(context.packageName, android.content.pm.PackageManager.GET_PERMISSIONS).requestedPermissions.orEmpty()
        assertFalse("the app has no way onto the network", "android.permission.INTERNET" in asked)
        assertNull(pm.resolveContentProvider("nobody", 0))
    }
}
