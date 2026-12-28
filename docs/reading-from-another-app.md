# Reading Mi Carnet's study figures from another app

The Android app (`app.micarnet`) shares study figures with other apps on the same phone through a read-only
`ContentProvider`. No server, no account, no network. Android 10 (API 29) or newer.

## What the reader needs

```xml
<uses-permission android:name="app.micarnet.permission.READ_STATS" />
<queries>
    <package android:name="app.micarnet" />
</queries>
```

`READ_STATS` is a runtime permission (`dangerous`): ask for it with `requestPermissions`, and the person allows it in
Android's own window. Without it a query throws `SecurityException`. Android only knows the permission once Mi Carnet is
installed: **if the reader was installed first, it may have to be installed again (or updated) before it can ask**.
When Mi Carnet is not installed, `query` returns null.

```kotlin
val uri = Uri.parse("content://app.micarnet.stats/days?from=2026-12-01&to=2026-12-31")
contentResolver.query(uri, null, null, null, null)?.use { c -> while (c.moveToNext()) { val row = JSONObject(c.getString(0)) } }
```

Query off the main thread. Projection, selection and sort order are ignored.

## Rules

- Every row has one text column, `json`. Every row carries `v` (now `1`). Ignore keys you do not know.
- A value that is not known is `null`, never 0. (`optInt` and `optString` hide that: check `isNull` first.)
- Days are local, `YYYY-MM-DD`. Moments are ISO 8601 with the UTC offset of that moment.
- `from` and `to` are both included and both optional. Leave them out for everything. Nothing is ever pruned.
- No rows from `/summary` means Mi Carnet has not been opened since it was installed.
- An address it does not know, or a day that is not one, throws `IllegalArgumentException`.
- `notifyChange` is called on `content://app.micarnet.stats` after every save. An observer on that address with
  `notifyForDescendants` either way, or on any path under it, hears it.
- **Time passing is not a change.** At midnight, or when a card falls due, nobody is told: query again when it matters.
- Mi Carnet in a browser keeps its own progress. Studying there does not show up here.

## `/summary` (one row)

| key | meaning |
|---|---|
| `updatedAt` | when Mi Carnet last saved something |
| `lastStudiedAt` | moment of the last answer, `null` when there is none. Use this for "not studied in 9 days" |
| `today` | `{date, seconds, answered, correct}`, worked out when you ask, so right even if the app was closed for days. The figures are `null` until something was studied for the first time |
| `streak` | days in a row, by the app's own rules: a missed day can be bridged by a freeze |
| `streakFreezes` | freezes left, 0 to 2 |
| `cardsDue` | review cards due at this moment |
| `latestExam` | the latest **finished** mock exam, with the keys of `/exams`, or `null` |
| `examDate` | the day the person aims for, `YYYY-MM-DD`, or `null` |

## `/days?from=&to=` (one row per day, oldest first)

`date`, `seconds` (idle time capped), `secondsRaw` (not capped), `answered`, `correct`, `newTerms`, `reviews`, `xp`,
`sittings` (sittings that began that day).

There is a row for every day from the first one with anything on it until today. A day without study is a row of zeros,
because the app knows nothing was done. Days before the first and after today are left out, because it does not know.

## `/sittings?from=&to=` (one row per sitting, oldest first)

`start`, `end`, `answered`, `correct`. A sitting is a run of answers with no more than 10 minutes between two of them.
`start` and `end` are the moments of its first and last answer, so a sitting of one answer has no length. It belongs to
the day it started.

## `/attempts?from=&to=` (one row per answer, oldest first)

`at`, `correct`, `ms` (raw), `msCapped` (at most 180000), `topic` (1 to 18), `topicTitle` (Spanish), `errorClass`,
`origin`, `type`.

- `errorClass`: `null` for a right answer, else `language.grammar`, `language.vocab`, `language.modal`,
  `language.absolute`, `theory.number`, `theory.rule` or `careless`.
- `origin`: `official` (DGT question) or `practice`; `null` for anything that is not an exam question.
- `type`: `question`, `term`, `sentence`, `grammar` or `comprehension`.

## `/exams?from=&to=` (one row per mock exam, oldest first)

`at` (when it ended), `startedAt`, `answered`, `total`, `wrong` (answered wrongly), `unanswered`, `passed`, `seconds`,
`finished`.

A finished exam is passed with at most 3 of `wrong` + `unanswered`. `finished: false` means it was left early, or never
come back to before its time ran out; `passed` is then always `false`. For old exams `startedAt` is `null`, and for old
unfinished ones `answered` and `unanswered` are too.
