// Ryana's backend: one Cloudflare Worker in front of a D1 database and an R2 photo bucket.
// The static site in docs/ is served by Cloudflare directly; only /api/* reaches this code.
// Sign-in is Cloudflare Access (an emailed one-time code): Access puts a signed token on every
// request, and the caller must also be listed in the members table.

import { ensureSchema } from './schema.js';
import { TABLES, IMPORT_ORDER } from './tables.js';
import { identify, HttpError } from './auth.js';
import { RPC } from './rpc.js';
import { syncWorkFeeds } from './feeds.js';

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    try {
      return await route(request, env, url);
    } catch (err) {
      if (err instanceof HttpError) return json({ data: null, error: { code: err.code, message: err.message } }, err.status);
      console.error(err);
      return json({ data: null, error: sqlError(err) }, 400);
    }
  },

  // Hourly: refresh calendar-link work shifts even when nobody has the app open.
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(ensureSchema(env.DB).then(() => syncWorkFeeds(env, 50 * 60_000)));
  },
};

async function route(request, env, url) {
  const path = url.pathname.slice('/api'.length);
  const method = request.method;
  const email = await identify(request, env); // throws 401 without a valid sign-in

  // Top-level navigation target: Access has just signed the person in, so send them back to the page.
  if (path === '/login') {
    const next = url.searchParams.get('next') ?? '/';
    return Response.redirect(new URL(/^\/(?!\/)/.test(next) ? next : '/', url).href, 302);
  }

  await ensureSchema(env.DB);
  const members = (await env.DB.prepare('select email, name from members order by name').all()).results;

  // One-time move from Supabase: allowed only while there are no members yet.
  if (path === '/import' && method === 'POST') {
    if (members.length) throw new HttpError(409, 'This database already has data, so the import is closed.');
    return json({ data: await importAll(env, await request.json()), error: null });
  }

  if (path === '/me') return json({ email, members, member: members.some((m) => m.email === email) });
  if (!members.some((m) => m.email === email)) throw new HttpError(403, `${email} isn't set up as a Ryana member.`, 'not_member');

  if (path === '/changes') return json(await changes(env));

  if (path === '/db' && method === 'POST') {
    const { data, touched } = await dbOp(env, email, await request.json());
    return json({ data, error: null, changed: touched.length ? await changes(env) : undefined });
  }

  if (path.startsWith('/rpc/') && method === 'POST') {
    const fn = RPC[path.slice('/rpc/'.length)];
    if (!fn) throw new HttpError(404, 'Unknown function.', 'PGRST202');
    const data = await fn(env, email, (await request.json()) ?? {}, members);
    return json({ data: data ?? null, error: null, changed: await changes(env) });
  }

  if (path === '/photos' && method === 'GET') {
    const names = [];
    let cursor;
    do {
      const page = await env.PHOTOS.list({ cursor, limit: 1000 });
      names.push(...page.objects.map((o) => o.key));
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    return json({ data: names.sort().reverse().slice(0, 200), error: null }); // names start with a timestamp
  }
  if (path.startsWith('/photos/')) {
    const name = decodeURIComponent(path.slice('/photos/'.length));
    if (!/^[\w.-]{1,120}\.(jpe?g|png|webp)$/i.test(name)) throw new HttpError(400, 'Bad photo name.');
    if (method === 'GET') {
      const object = await env.PHOTOS.get(name);
      if (!object) throw new HttpError(404, 'Photo not found.');
      return new Response(object.body, {
        headers: { 'content-type': object.httpMetadata?.contentType ?? 'image/jpeg', 'cache-control': 'private, max-age=86400', etag: object.httpEtag },
      });
    }
    if (method === 'PUT') {
      const type = request.headers.get('content-type') ?? '';
      if (!/^image\/(jpeg|png|webp)$/.test(type)) throw new HttpError(400, 'Photos must be JPEG, PNG or WebP.');
      const body = await request.arrayBuffer();
      if (body.byteLength > 5 * 1024 * 1024) throw new HttpError(413, 'That photo is over 5 MB.');
      await env.PHOTOS.put(name, body, { httpMetadata: { contentType: type } });
      return json({ data: { name }, error: null });
    }
    if (method === 'DELETE') {
      await env.PHOTOS.delete(name);
      return json({ data: null, error: null });
    }
  }
  throw new HttpError(404, 'Not found.');
}

// ---------- Generic table access (what the pages' sb.from(…) calls turn into) ----------

const OPS = { eq: '=', neq: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=' };

function sqlError(err) {
  const msg = String(err?.message ?? err);
  if (/UNIQUE constraint failed/i.test(msg)) return { code: '23505', message: 'That already exists.' };
  if (/CHECK constraint failed|NOT NULL constraint failed|datatype mismatch|cannot store/i.test(msg)) return { code: '23514', message: 'Please check the values and try again.' };
  if (/FOREIGN KEY constraint failed/i.test(msg)) return { code: '23503', message: 'That refers to something that no longer exists.' };
  return { code: 'error', message: 'Something went wrong.' };
}

const bump = (db, table) =>
  db.prepare('insert into changes (tbl, n) values (?1, 1) on conflict (tbl) do update set n = n + 1').bind(table);

async function changes(env) {
  const rows = (await env.DB.prepare('select tbl, n from changes').all()).results;
  return Object.fromEntries(rows.map((r) => [r.tbl, r.n]));
}

function column(spec, name) {
  if (typeof name !== 'string' || !spec.cols.includes(name)) throw new HttpError(400, `Unknown column ${String(name).slice(0, 40)}.`);
  return name;
}

function encode(spec, col, value) {
  if (value === undefined || value === null) return null;
  if (spec.bools?.includes(col)) return value ? 1 : 0;
  if (spec.json?.includes(col)) return JSON.stringify(value);
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value !== 'string' && typeof value !== 'number') throw new HttpError(400, 'Please check the values and try again.', '23514');
  if (spec.times?.includes(col) && /^\d\d:\d\d$/.test(value)) return `${value}:00`;
  return value;
}

export function decode(spec, row) {
  for (const col of spec.bools ?? []) if (col in row && row[col] !== null) row[col] = !!row[col];
  for (const col of spec.json ?? []) if (col in row && row[col] !== null) row[col] = JSON.parse(row[col]);
  return row;
}

function condition(spec, [col, op, value], args) {
  column(spec, col);
  if (op === 'is' && value === null) return `${col} is null`;
  if (op === 'not.is' && value === null) return `${col} is not null`;
  if (!OPS[op]) throw new HttpError(400, 'Unknown filter.');
  if (value === null) return op === 'eq' ? `${col} is null` : `${col} is not null`;
  args.push(encode(spec, col, value));
  return `${col} ${OPS[op]} ?${args.length}`;
}

function whereClause(spec, q, op, me, args) {
  const parts = (q.filters ?? []).map((f) => condition(spec, f, args));
  if (q.or?.length) parts.push(`(${q.or.map((f) => condition(spec, f, args)).join(' or ')})`);
  for (const [col, ops] of Object.entries(spec.mine ?? {})) {
    if (ops.includes(op)) { args.push(me); parts.push(`${col} = ?${args.length}`); }
  }
  if (op === 'select' && spec.hidden) { args.push(me); parts.push(`${spec.hidden} <> ?${args.length}`); }
  return parts.length ? ` where ${parts.join(' and ')}` : '';
}

/** Columns and bound values for one row being written. */
function assignments(spec, values, me, op) {
  if (!values || typeof values !== 'object' || Array.isArray(values)) throw new HttpError(400, 'Nothing to save.');
  const row = {};
  for (const [col, value] of Object.entries(values)) {
    column(spec, col);
    if (op !== 'insert' && spec.updatable && !spec.updatable.includes(col)) throw new HttpError(403, `${col} can't be changed.`);
    row[col] = encode(spec, col, value);
  }
  if (op !== 'update') {
    for (const col of spec.defaults ?? []) row[col] ??= me;
    for (const [col, ops] of Object.entries(spec.mine ?? {})) if (ops.includes('insert')) row[col] = me;
  } else {
    for (const col of Object.keys(spec.mine ?? {})) if (col in row && row[col] !== me) throw new HttpError(403, `${col} can't be changed.`);
  }
  if (!Object.keys(row).length) throw new HttpError(400, 'Nothing to save.');
  return row;
}

async function dbOp(env, me, q) {
  const spec = TABLES[q?.table];
  if (!spec) throw new HttpError(404, 'Unknown table.', '42P01');
  const { table, op } = q;
  if (!spec.ops.includes(op)) throw new HttpError(403, "That isn't allowed.");
  const db = env.DB;
  const args = [];

  if (op === 'select') {
    const cols = q.columns && q.columns !== '*' ? q.columns.split(',').map((c) => column(spec, c.trim())).join(', ') : spec.cols.join(', ');
    let sql = `select ${cols} from ${table}${whereClause(spec, q, op, me, args)}`;
    if (q.order?.length) {
      sql += ` order by ${q.order.map(([col, asc = true, nullsFirst]) =>
        `${column(spec, col)} ${asc ? 'asc' : 'desc'} nulls ${(nullsFirst ?? !asc) ? 'first' : 'last'}`).join(', ')}`; // Postgres defaults
    }
    if (q.limit != null) sql += ` limit ${Math.max(0, Math.min(1000, Number(q.limit) | 0))}`;
    const rows = (await db.prepare(sql).bind(...args).all()).results;
    return { data: rows.map((r) => decode(spec, r)), touched: [] };
  }

  const touched = [table];
  const extra = []; // statements that must run in the same transaction, after the main one
  let sql;

  if (op === 'insert' || op === 'upsert') {
    const rows = (Array.isArray(q.values) ? q.values : [q.values]).map((v) => assignments(spec, v, me, op));
    if (rows.length !== 1) throw new HttpError(400, 'Save one row at a time.');
    const row = rows[0];
    if (table === 'wish_claims') await checkClaim(db, row, me);
    if (table === 'work_schedules') extra.push(...await scheduleChanged(db, row, touched));
    const cols = Object.keys(row);
    cols.forEach((c) => args.push(row[c]));
    sql = `insert into ${table} (${cols.join(', ')}) values (${cols.map((_, i) => `?${i + 1}`).join(', ')})`;
    if (op === 'upsert') {
      const rest = cols.filter((c) => !spec.pk.includes(c));
      sql += ` on conflict (${spec.pk.join(', ')}) do ${rest.length ? `update set ${rest.map((c) => `${c} = excluded.${c}`).join(', ')}` : 'nothing'}`;
    }
  } else {
    if (!q.filters?.length) throw new HttpError(400, 'Say which rows to change.');
    if (op === 'update') {
      const row = assignments(spec, q.values, me, op);
      const sets = Object.keys(row).map((c) => { args.push(row[c]); return `${c} = ?${args.length}`; });
      sql = `update ${table} set ${sets.join(', ')}${whereClause(spec, q, op, me, args)}`;
    } else {
      sql = `delete from ${table}${whereClause(spec, q, op, me, args)}`;
    }
  }

  const results = await db.batch([db.prepare(`${sql} returning *`).bind(...args), ...extra, ...touched.map((t) => bump(db, t))]);
  const rows = results[0].results.map((r) => decode(spec, r));
  return { data: q.returning ? rows : null, touched };
}

/** A claim must be for someone else's wish, and name its real owner. */
async function checkClaim(db, row, me) {
  const wish = await db.prepare('select owner from wishes where id = ?1').bind(row.wish_id ?? null).first();
  if (!wish || wish.owner !== row.wish_owner || wish.owner === me) throw new HttpError(403, "You can't pick that one.");
}

/** A calendar link that changes or goes away takes its old shifts with it. */
async function scheduleChanged(db, row, touched) {
  row.updated_at = new Date().toISOString();
  const old = await db.prepare('select feed_url from work_schedules where email = ?1').bind(row.email ?? null).first();
  if (!('feed_url' in row) || (old?.feed_url ?? null) === row.feed_url) return [];
  row.feed_synced_at = null;
  row.feed_error = null;
  if (row.feed_url === null) row.teamup_subcalendar = null;
  touched.push('work_shifts');
  return [db.prepare('delete from work_shifts where email = ?1').bind(row.email)];
}

// ---------- One-time import of the Supabase export ----------

async function importAll(env, dump) {
  const db = env.DB;
  const statements = [];
  const counts = {};
  const iso = (v) => (typeof v === 'string' && /^\d{4}-\d\d-\d\d[T ]\d\d:\d\d/.test(v) ? new Date(v.replace(' ', 'T')).toISOString() : v);
  for (const table of IMPORT_ORDER) {
    const spec = TABLES[table];
    const rows = dump[table] ?? [];
    counts[table] = rows.length;
    for (const source of rows) {
      const cols = spec.cols.filter((c) => source[c] !== undefined);
      const values = cols.map((c) => {
        const v = /_at$/.test(c) ? iso(source[c]) : source[c];
        return v === null ? null : spec.bools?.includes(c) ? (v ? 1 : 0) : spec.json?.includes(c) ? JSON.stringify(v) : v;
      });
      statements.push(db.prepare(`insert into ${table} (${cols.join(', ')}) values (${cols.map((_, i) => `?${i + 1}`).join(', ')})`).bind(...values));
    }
    statements.push(bump(db, table));
  }
  if (!counts.members) throw new HttpError(400, "That file has no members in it, so it isn't a Ryana export.");
  await db.batch(statements); // all or nothing
  return counts;
}
