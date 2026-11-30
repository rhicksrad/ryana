// Edits that keep history. Changing or removing a recurring bill or income applies from the
// month being viewed onward; earlier months keep the old version.

import { HttpError } from './auth.js';
import { syncWorkFeeds } from './feeds.js';

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

function prevMonth(m) {
  const [y, mo] = m.split('-').map(Number);
  return mo === 1 ? `${y - 1}-12` : `${y}-${String(mo - 1).padStart(2, '0')}`;
}

function month(m) {
  if (!MONTH_RE.test(m ?? '')) throw new HttpError(400, 'Please check the values and try again.', '23514');
  return m;
}

const bump = (db, ...tables) => tables.map((t) =>
  db.prepare('insert into changes (tbl, n) values (?1, 1) on conflict (tbl) do update set n = n + 1').bind(t));

const NEW_ID = 'select last_insert_rowid() as id';

export const RPC = {
  async save_bill(env, me, a) {
    const db = env.DB;
    const m = month(a.p_month);
    const fields = [a.p_name, a.p_amount_cents, a.p_due_day, a.p_category, a.p_autopay ? 1 : 0];
    if (a.p_id == null) {
      const [row] = await db.batch([
        db.prepare(`insert into bills (name, amount_cents, due_day, category, autopay, start_month, created_by)
                    values (?1, ?2, ?3, ?4, ?5, ?6, ?7) returning id`).bind(...fields, m, me),
        ...bump(db, 'bills'),
      ]);
      return row.results[0].id;
    }
    const old = await db.prepare('select * from bills where id = ?1').bind(a.p_id).first();
    if (!old) throw new HttpError(404, 'Bill not found.');

    // A bill one person paid in full follows the new amount. A split or part payment keeps what
    // each person actually put in.
    const follow = (billId) => db.prepare(`
      update bill_payments set amount_cents = ?1
      where bill_id = ${billId} and month >= ?3 and amount_cents = ?4
        and not exists (select 1 from bill_payments o
                        where o.bill_id = bill_payments.bill_id and o.month = bill_payments.month and o.paid_by <> bill_payments.paid_by)`)
      .bind(a.p_amount_cents, a.p_id, m, old.amount_cents);

    if (old.start_month >= m) {
      await db.batch([
        db.prepare('update bills set name = ?1, amount_cents = ?2, due_day = ?3, category = ?4, autopay = ?5 where id = ?6').bind(...fields, a.p_id),
        follow('?2'),
        ...bump(db, 'bills', 'bill_payments'),
      ]);
      return a.p_id;
    }
    // Started earlier: end the old version last month and start a new one this month.
    const results = await db.batch([
      db.prepare('update bills set end_month = ?1 where id = ?2').bind(prevMonth(m), a.p_id),
      db.prepare(`insert into bills (name, amount_cents, due_day, category, autopay, start_month, end_month, created_by)
                  values (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`).bind(...fields, m, old.end_month, old.created_by),
      db.prepare('update bill_payments set bill_id = last_insert_rowid() where bill_id = ?1 and month >= ?2').bind(a.p_id, m),
      follow('last_insert_rowid()'),
      db.prepare(NEW_ID),
      ...bump(db, 'bills', 'bill_payments'),
    ]);
    return results[4].results[0].id;
  },

  async remove_bill(env, me, a) {
    const db = env.DB;
    const end = prevMonth(month(a.p_month));
    const bill = await db.prepare('select start_month from bills where id = ?1').bind(a.p_id).first();
    if (!bill) return null;
    await db.batch(end < bill.start_month
      ? [db.prepare('delete from bills where id = ?1').bind(a.p_id), ...bump(db, 'bills', 'bill_payments')]
      : [db.prepare('update bills set end_month = ?1 where id = ?2').bind(end, a.p_id),
         db.prepare('delete from bill_payments where bill_id = ?1 and month > ?2').bind(a.p_id, end),
         ...bump(db, 'bills', 'bill_payments')]);
    return null;
  },

  /** Set what each person paid toward a bill for one month: p_shares is { email: cents }. */
  async set_bill_payments(env, me, a, members) {
    const db = env.DB;
    const m = month(a.p_month);
    const bill = await db.prepare(
      'select amount_cents from bills where id = ?1 and start_month <= ?2 and (end_month is null or end_month >= ?2)').bind(a.p_id ?? a.p_bill_id, m).first();
    if (!bill) throw new HttpError(404, 'Bill not found.');
    const shares = Object.entries(a.p_shares ?? {});
    if (shares.some(([email, cents]) => !Number.isInteger(cents) || cents < 0 || !members.some((x) => x.email === email))) {
      throw new HttpError(400, 'Please check the amounts and try again.', '23514');
    }
    if (shares.reduce((t, [, cents]) => t + cents, 0) > bill.amount_cents) throw new HttpError(400, 'That adds up to more than the bill.', 'P0001');
    const paying = shares.filter(([, cents]) => cents > 0);
    const id = a.p_id ?? a.p_bill_id;
    await db.batch([
      db.prepare(`delete from bill_payments where bill_id = ?1 and month = ?2 and paid_by not in (select value from json_each(?3))`)
        .bind(id, m, JSON.stringify(paying.map(([email]) => email))),
      ...paying.map(([email, cents]) => db.prepare(`
        insert into bill_payments (bill_id, month, amount_cents, paid_by) values (?1, ?2, ?3, ?4)
        on conflict (bill_id, month, paid_by) do update set amount_cents = excluded.amount_cents`).bind(id, m, cents, email)),
      ...bump(db, 'bill_payments'),
    ]);
    return null;
  },

  async save_income(env, me, a) {
    const db = env.DB;
    const m = month(a.p_month);
    if (a.p_id == null) {
      const [row] = await db.batch([
        db.prepare(`insert into income (source, amount_cents, recurring, start_month, end_month, created_by)
                    values (?1, ?2, ?3, ?4, ?5, ?6) returning id`)
          .bind(a.p_source, a.p_amount_cents, a.p_recurring ? 1 : 0, m, a.p_recurring ? null : m, me),
        ...bump(db, 'income'),
      ]);
      return row.results[0].id;
    }
    const old = await db.prepare('select * from income where id = ?1').bind(a.p_id).first();
    if (!old) throw new HttpError(404, 'Income not found.');
    if (!old.recurring || old.start_month >= m) {
      await db.batch([
        db.prepare('update income set source = ?1, amount_cents = ?2 where id = ?3').bind(a.p_source, a.p_amount_cents, a.p_id),
        ...bump(db, 'income'),
      ]);
      return a.p_id;
    }
    const results = await db.batch([
      db.prepare('update income set end_month = ?1 where id = ?2').bind(prevMonth(m), a.p_id),
      db.prepare(`insert into income (source, amount_cents, recurring, start_month, end_month, created_by)
                  values (?1, ?2, 1, ?3, ?4, ?5)`).bind(a.p_source, a.p_amount_cents, m, old.end_month, old.created_by),
      db.prepare(NEW_ID),
      ...bump(db, 'income'),
    ]);
    return results[2].results[0].id;
  },

  async remove_income(env, me, a) {
    const db = env.DB;
    const end = prevMonth(month(a.p_month));
    const row = await db.prepare('select recurring, start_month from income where id = ?1').bind(a.p_id).first();
    if (!row) return null;
    await db.batch([
      !row.recurring || end < row.start_month
        ? db.prepare('delete from income where id = ?1').bind(a.p_id)
        : db.prepare('update income set end_month = ?1 where id = ?2').bind(end, a.p_id),
      ...bump(db, 'income'),
    ]);
    return null;
  },

  /** Refresh calendar-link shifts: right away when force is set, otherwise only stale ones. */
  async sync_work_feeds(env, me, a) {
    await syncWorkFeeds(env, a.force ? 0 : 30 * 60_000);
    return null;
  },
};
