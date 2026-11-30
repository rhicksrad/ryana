// Calendar-link sync: fetch each person's work calendar (.ics link, or Teamup through the PEVS
// Worker), turn it into shifts in household local time, and replace that person's work_shifts.

const HOME = 'America/Indiana/Indianapolis';
const DAY = 86_400_000;

// "Wall" values are local date-times kept as Dates whose UTC fields hold the local clock reading.
const pad = (n) => String(n).padStart(2, '0');
const dayOf = (wall) => wall.toISOString().slice(0, 10);
const timeOf = (wall) => wall.toISOString().slice(11, 19);

/** The clock reading in `tz` at a real instant. Throws RangeError for an unknown zone name. */
function toWall(instant, tz) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(instant);
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
  return new Date(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}Z`);
}

/** The real instant at which clocks in `tz` read `wall`. */
function fromWall(wall, tz) {
  let guess = wall;
  for (let i = 0; i < 2; i++) guess = new Date(guess.getTime() + (wall - toWall(guess, tz)));
  return guess;
}

export const today = () => dayOf(toWall(new Date(), HOME));
const addDays = (day, n) => dayOf(new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY));

/** One .ics date/time value → household wall time. Handles UTC ("…Z"), TZID=…, floating and date-only. */
function icsLocal(params, val, feedTz) {
  if (/^\d{8}$/.test(val)) return new Date(`${val.slice(0, 4)}-${val.slice(4, 6)}-${val.slice(6, 8)}T00:00:00Z`);
  const wall = new Date(`${val.slice(0, 4)}-${val.slice(4, 6)}-${val.slice(6, 8)}T${val.slice(9, 11)}:${val.slice(11, 13)}:${val.slice(13, 15) || '00'}Z`);
  if (val.endsWith('Z')) return toWall(wall, HOME);
  const tzid = /TZID=([^;:]+)/.exec(params)?.[1]?.replace(/^"|"$/g, '');
  // Unknown zone names (e.g. Outlook's "Eastern Standard Time") fall back to the feed's own zone.
  for (const tz of [tzid, feedTz, HOME]) {
    if (!tz) continue;
    try { return toWall(fromWall(wall, tz), HOME); } catch { /* try the next */ }
  }
  return wall;
}

function durationMs(text) {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(text);
  if (!m) return 0;
  const [, sign, w = 0, d = 0, h = 0, mi = 0, s = 0] = m;
  return (sign === '-' ? -1 : 1) * (((+w * 7 + +d) * 24 + +h) * 3600 + +mi * 60 + +s) * 1000;
}

/** Parse an .ics document into shifts (local day/time), skipping cancelled events. */
export function parseIcs(body) {
  const doc = body.replace(/\r\n/g, '\n').replace(/\n[ \t]/g, ''); // unfold lines
  const feedTz = /^X-WR-TIMEZONE:(.+)$/m.exec(doc)?.[1]?.trim();
  const shifts = [];
  let n = 0;
  for (const [, ev] of doc.matchAll(/BEGIN:VEVENT\n([\s\S]*?)END:VEVENT/g)) {
    n += 1;
    if (/^STATUS:CANCELLED/m.test(ev)) continue;
    const s = /^DTSTART([^:\n]*):(\S+)/m.exec(ev);
    if (!s) continue;
    const allDay = /^\d{8}$/.test(s[2]);
    const starts = icsLocal(s[1], s[2], feedTz);
    const e = /^DTEND([^:\n]*):(\S+)/m.exec(ev);
    const dur = /^DURATION:(\S+)/m.exec(ev)?.[1];
    const ends = e ? icsLocal(e[1], e[2], feedTz)
      : dur ? new Date(starts.getTime() + durationMs(dur))
      : allDay ? new Date(starts.getTime() + DAY) : starts;
    const summary = (/^SUMMARY[^:\n]*:(.+)$/m.exec(ev)?.[1] ?? '').replace(/\\([,;\\])/g, '$1').trim();
    const day = dayOf(starts);
    const last = dayOf(allDay ? new Date(ends.getTime() - DAY) : ends); // all-day DTEND is exclusive
    shifts.push({
      uid: /^UID:(.+)$/m.exec(ev)?.[1]?.trim() ?? `event-${n}`,
      day, end_day: last > day ? last : day,
      start_time: allDay ? null : timeOf(starts), end_time: allDay ? null : timeOf(ends),
      title: (summary || 'Work').slice(0, 120),
    });
  }
  return shifts;
}

/** Teamup events (from the PEVS Worker) on one sub-calendar → shifts in household local time. */
export function parseTeamup(doc, subcalendar) {
  const local = (text) => (/([+-]\d\d:?\d\d|Z)$/.test(text) ? toWall(new Date(text), HOME) : new Date(`${text.slice(0, 19)}Z`));
  const shifts = [];
  for (const e of doc.events ?? []) {
    if (!(e.subcalendar_ids ?? [e.subcalendar_id]).includes(subcalendar) || e.delete_dt) continue;
    const allDay = !!e.all_day;
    const starts = local(e.start_dt);
    const ends = local(e.end_dt);
    const day = dayOf(starts);
    // Timed events ending exactly at midnight belong to the day before; all-day ends are inclusive.
    const last = dayOf(allDay || timeOf(ends) !== '00:00:00' ? ends : new Date(ends.getTime() - DAY));
    shifts.push({
      uid: `${e.id}@${e.start_dt}`, day, end_day: last > day ? last : day,
      start_time: allDay ? null : timeOf(starts), end_time: allDay ? null : timeOf(ends),
      title: ((e.title ?? '').trim() || 'Work').slice(0, 120),
    });
  }
  return shifts;
}

async function fetchShifts(ws) {
  const from = addDays(today(), -60);
  const to = addDays(today(), 400);
  const get = (url) => fetch(url, { signal: AbortSignal.timeout(15_000), redirect: 'follow' });
  if (ws.teamup_subcalendar != null) {
    const res = await get(`${ws.feed_url.replace(/\/+$/, '')}/events?startDate=${from}&endDate=${to}&tz=${HOME}`);
    const text = await res.text();
    if (res.status !== 200 || !text.trimStart().startsWith('{')) throw new Error(`PEVS answered with ${res.status}, not a schedule.`);
    return parseTeamup(JSON.parse(text), ws.teamup_subcalendar);
  }
  const res = await get(ws.feed_url);
  const text = await res.text();
  if (res.status !== 200 || !text.includes('BEGIN:VCALENDAR')) throw new Error(`The calendar link answered with ${res.status}, not a calendar.`);
  return parseIcs(text).filter((s) => s.day >= from && s.day <= to);
}

/** Refresh every calendar link not synced within `staleMs` (0 = all of them). */
export async function syncWorkFeeds(env, staleMs) {
  const db = env.DB;
  const cutoff = new Date(Date.now() - staleMs).toISOString();
  const schedules = (await db.prepare(
    'select * from work_schedules where feed_url is not null and (feed_synced_at is null or feed_synced_at <= ?1)').bind(cutoff).all()).results;
  for (const ws of schedules) {
    const now = new Date().toISOString();
    const bumps = ['work_schedules', 'work_shifts'].map((t) =>
      db.prepare('insert into changes (tbl, n) values (?1, 1) on conflict (tbl) do update set n = n + 1').bind(t));
    try {
      const seen = new Set();
      const shifts = (await fetchShifts(ws)).filter((s) => !seen.has(`${s.uid}|${s.day}`) && seen.add(`${s.uid}|${s.day}`));
      const inserts = [];
      for (let i = 0; i < shifts.length; i += 12) { // 12 rows x 7 values stays under D1's 100-parameter limit
        const chunk = shifts.slice(i, i + 12);
        inserts.push(db.prepare(
          `insert into work_shifts (email, uid, day, end_day, start_time, end_time, title) values ${chunk.map(() => '(?, ?, ?, ?, ?, ?, ?)').join(', ')}`)
          .bind(...chunk.flatMap((s) => [ws.email, s.uid, s.day, s.end_day, s.start_time, s.end_time, s.title])));
      }
      await db.batch([
        db.prepare('delete from work_shifts where email = ?1').bind(ws.email),
        ...inserts,
        db.prepare('update work_schedules set feed_synced_at = ?1, feed_error = null where email = ?2').bind(now, ws.email),
        ...bumps,
      ]);
    } catch (err) {
      await db.batch([
        db.prepare('update work_schedules set feed_synced_at = ?1, feed_error = ?2 where email = ?3').bind(now, String(err.message ?? err).slice(0, 200), ws.email),
        ...bumps,
      ]);
    }
  }
}
