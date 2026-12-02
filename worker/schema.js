// D1 (SQLite) schema. The Worker applies it by itself: each entry runs once, in order, and the
// number applied so far is kept in `meta`. To change the schema, append a new entry; never edit one.
// Months are 'YYYY-MM' text, days 'YYYY-MM-DD', times 'HH:MM:SS', money integer cents, booleans 0/1.

const NOW = "(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))";
const MONTH = (c) => `${c} glob '[0-9][0-9][0-9][0-9]-[01][0-9]'`;
const CENTS = (c) => `${c} between 0 and 1000000000`;

export const MIGRATIONS = [
  [
    // Members: the only people allowed to see or change anything.
    `create table members (
      email text primary key check (email = lower(email)),
      name text not null check (length(name) between 1 and 40),
      birthday text check (birthday glob '[01][0-9]-[0-3][0-9]')
    ) strict`,

    // ---- Budget ----
    `create table bills (
      id integer primary key autoincrement,
      name text not null check (length(name) between 1 and 80),
      amount_cents integer not null check (${CENTS('amount_cents')}),
      due_day integer not null check (due_day between 1 and 31),
      category text not null default 'Other' check (length(category) between 1 and 40),
      autopay integer not null default 0 check (autopay in (0, 1)),
      start_month text not null check (${MONTH('start_month')}),
      end_month text check (${MONTH('end_month')}),
      created_by text not null,
      created_at text not null default ${NOW}
    ) strict`,
    // What each person put toward a bill in a month: one row per person, so a bill can be split.
    `create table bill_payments (
      bill_id integer not null references bills (id) on delete cascade,
      month text not null check (${MONTH('month')}),
      amount_cents integer not null check (${CENTS('amount_cents')}),
      paid_by text not null,
      paid_at text not null default ${NOW},
      primary key (bill_id, month, paid_by)
    ) strict`,
    `create table income (
      id integer primary key autoincrement,
      source text not null check (length(source) between 1 and 80),
      amount_cents integer not null check (${CENTS('amount_cents')}),
      recurring integer not null default 1 check (recurring in (0, 1)),
      start_month text not null check (${MONTH('start_month')}),
      end_month text check (${MONTH('end_month')}),
      created_by text not null,
      created_at text not null default ${NOW}
    ) strict`,
    `create table expenses (
      id integer primary key autoincrement,
      spent_on text not null check (spent_on glob '[0-9][0-9][0-9][0-9]-[01][0-9]-[0-3][0-9]'),
      description text not null check (length(description) between 1 and 80),
      amount_cents integer not null check (${CENTS('amount_cents')}),
      category text not null default 'Other' check (length(category) between 1 and 40),
      paid_by text not null,
      created_by text not null,
      created_at text not null default ${NOW}
    ) strict`,
    `create index expenses_spent_on on expenses (spent_on)`,
    `create table transfers (
      id integer primary key autoincrement,
      sent_on text not null check (sent_on glob '[0-9][0-9][0-9][0-9]-[01][0-9]-[0-3][0-9]'),
      from_email text not null,
      to_email text not null,
      amount_cents integer not null check (amount_cents between 1 and 1000000000),
      note text check (length(note) <= 80),
      created_by text not null,
      created_at text not null default ${NOW},
      check (to_email <> from_email)
    ) strict`,
    `create index transfers_sent_on on transfers (sent_on)`,

    // ---- Shopping and to-dos ----
    `create table shopping_lists (
      id integer primary key autoincrement,
      name text not null check (length(name) between 1 and 40),
      created_by text not null,
      created_at text not null default ${NOW}
    ) strict`,
    `create table shopping_items (
      id integer primary key autoincrement,
      list_id integer not null references shopping_lists (id) on delete cascade,
      name text not null check (length(name) between 1 and 80),
      quantity text check (length(quantity) <= 20),
      checked integer not null default 0 check (checked in (0, 1)),
      checked_by text,
      checked_at text,
      created_by text not null,
      created_at text not null default ${NOW}
    ) strict`,
    `create index shopping_items_list on shopping_items (list_id)`,
    `create table todos (
      id integer primary key autoincrement,
      title text not null check (length(title) between 1 and 120),
      notes text check (length(notes) <= 1000),
      due_on text,
      assigned_to text,
      done integer not null default 0 check (done in (0, 1)),
      done_by text,
      done_at text,
      created_by text not null,
      created_at text not null default ${NOW}
    ) strict`,

    // ---- Calendar. Times are household wall-clock time (Indiana, Eastern). ----
    `create table events (
      id integer primary key autoincrement,
      title text not null check (length(title) between 1 and 120),
      day text not null,
      end_day text check (end_day >= day),
      start_time text,
      end_time text,
      who text,
      notes text check (length(notes) <= 1000),
      created_by text not null,
      created_at text not null default ${NOW}
    ) strict`,
    `create index events_day on events (day)`,
    // weekdays is a JSON array (0 = Sunday … 6 = Saturday).
    `create table work_schedules (
      email text primary key references members (email) on delete cascade,
      weekdays text not null default '[]',
      start_time text,
      end_time text,
      feed_url text check (feed_url is null or feed_url like 'https://%'),
      feed_synced_at text,
      feed_error text,
      teamup_subcalendar integer,
      updated_at text not null default ${NOW}
    ) strict`,
    `create table work_shifts (
      email text not null references members (email) on delete cascade,
      uid text not null,
      day text not null,
      end_day text not null,
      start_time text,
      end_time text,
      title text not null default 'Work',
      primary key (email, uid, day)
    ) strict`,
    `create index work_shifts_day on work_shifts (day)`,

    // ---- Wishlist ----
    `create table milestones (
      name text primary key check (length(name) between 1 and 40),
      on_date text not null,
      monthly integer not null default 0 check (monthly in (0, 1)),
      created_by text not null,
      created_at text not null default ${NOW}
    ) strict`,
    `create table wishes (
      id integer primary key autoincrement,
      owner text not null,
      title text not null check (length(title) between 1 and 120),
      url text check ((url like 'http://%' or url like 'https://%') and length(url) <= 2000),
      price text check (length(price) <= 20),
      occasion text not null default 'any' check (occasion in ('any', 'christmas', 'birthday', 'anniversary')),
      notes text check (length(notes) <= 500),
      really_want integer not null default 0 check (really_want in (0, 1)),
      created_at text not null default ${NOW}
    ) strict`,
    // A claim keeps the wish's title and link, so the giver still has them if the wish is removed.
    `create table wish_claims (
      id integer primary key autoincrement,
      wish_id integer unique references wishes (id) on delete set null,
      wish_owner text not null,
      title text not null check (length(title) between 1 and 120),
      url text check (length(url) <= 2000),
      bought integer not null default 0 check (bought in (0, 1)),
      claimed_by text not null,
      claimed_at text not null default ${NOW}
    ) strict`,

    // One counter per table, bumped on every write, so the other person's screen can refresh.
    `create table changes (tbl text primary key, n integer not null) strict`,
  ],
];

/** Bring the database up to date. Cheap after the first call in each Worker instance. */
let ready = null;
export function ensureSchema(db) {
  ready ??= migrate(db).catch((err) => { ready = null; throw err; });
  return ready;
}

async function migrate(db) {
  await db.prepare('create table if not exists meta (key text primary key, value integer not null)').run();
  const row = await db.prepare("select value from meta where key = 'schema'").first();
  for (let v = row?.value ?? 0; v < MIGRATIONS.length; v++) {
    await db.batch([
      ...MIGRATIONS[v].map((sql) => db.prepare(sql)),
      db.prepare("insert into meta (key, value) values ('schema', ?1) on conflict (key) do update set value = ?1").bind(v + 1),
    ]);
  }
}
