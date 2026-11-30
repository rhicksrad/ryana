// What the pages may do to each table. This replaces the database's row-level security:
// every request is already from a signed-in member, and the rules below narrow it further.
//
//   cols     every column (anything else in a request is refused)
//   bools    stored 0/1, sent as true/false          times  'HH:MM' is stored as 'HH:MM:00'
//   json     stored as JSON text                     ops    allowed operations (default: all)
//   mine     { column: [ops…] }: on insert the column is set to the caller; on the other listed
//            ops only rows where it equals the caller are touched
//   defaults columns filled with the caller's email on insert when left out
//   hidden   column that must NOT equal the caller for a row to be readable
//   updatable  the only columns an update may set

const ALL = ['select', 'insert', 'update', 'delete', 'upsert'];

export const TABLES = {
  members: {
    cols: ['email', 'name', 'birthday'], pk: ['email'],
    ops: ['select', 'update'], mine: { email: ['update'] }, updatable: ['birthday'],
  },
  bills: {
    cols: ['id', 'name', 'amount_cents', 'due_day', 'category', 'autopay', 'start_month', 'end_month', 'created_by', 'created_at'],
    bools: ['autopay'], defaults: ['created_by'], ops: ['select'], // written through save_bill / remove_bill
  },
  bill_payments: {
    cols: ['bill_id', 'month', 'amount_cents', 'paid_by', 'paid_at'], pk: ['bill_id', 'month', 'paid_by'],
    defaults: ['paid_by'], ops: ['select', 'insert', 'update', 'delete'],
  },
  income: {
    cols: ['id', 'source', 'amount_cents', 'recurring', 'start_month', 'end_month', 'created_by', 'created_at'],
    bools: ['recurring'], defaults: ['created_by'], ops: ['select'], // written through save_income / remove_income
  },
  expenses: {
    cols: ['id', 'spent_on', 'description', 'amount_cents', 'category', 'paid_by', 'created_by', 'created_at'],
    defaults: ['paid_by', 'created_by'],
  },
  transfers: {
    cols: ['id', 'sent_on', 'from_email', 'to_email', 'amount_cents', 'note', 'created_by', 'created_at'],
    defaults: ['created_by'],
  },
  shopping_lists: { cols: ['id', 'name', 'created_by', 'created_at'], defaults: ['created_by'] },
  shopping_items: {
    cols: ['id', 'list_id', 'name', 'quantity', 'checked', 'checked_by', 'checked_at', 'created_by', 'created_at'],
    bools: ['checked'], defaults: ['created_by'],
  },
  todos: {
    cols: ['id', 'title', 'notes', 'due_on', 'assigned_to', 'done', 'done_by', 'done_at', 'created_by', 'created_at'],
    bools: ['done'], defaults: ['created_by'],
  },
  events: {
    cols: ['id', 'title', 'day', 'end_day', 'start_time', 'end_time', 'who', 'notes', 'created_by', 'created_at'],
    times: ['start_time', 'end_time'], defaults: ['created_by'],
  },
  work_schedules: {
    cols: ['email', 'weekdays', 'start_time', 'end_time', 'feed_url', 'feed_synced_at', 'feed_error', 'teamup_subcalendar', 'updated_at'],
    pk: ['email'], json: ['weekdays'], times: ['start_time', 'end_time'],
    ops: ['select', 'upsert'], updatable: ['email', 'weekdays', 'start_time', 'end_time', 'feed_url'],
  },
  // Shifts are written only by the calendar sync; the pages just read them.
  work_shifts: {
    cols: ['email', 'uid', 'day', 'end_day', 'start_time', 'end_time', 'title'], ops: ['select'],
  },
  milestones: {
    cols: ['name', 'on_date', 'monthly', 'created_by', 'created_at'], pk: ['name'],
    bools: ['monthly'], defaults: ['created_by'],
  },
  // Everyone reads every wish; only its owner adds, changes or removes it.
  wishes: {
    cols: ['id', 'owner', 'title', 'url', 'price', 'occasion', 'notes', 'really_want', 'created_at'],
    bools: ['really_want'], mine: { owner: ['insert', 'update', 'delete'] }, ops: ['select', 'insert', 'update', 'delete'],
  },
  // The surprise: nobody can read claims on their own wishes. Only the claimer changes a claim.
  wish_claims: {
    cols: ['id', 'wish_id', 'wish_owner', 'title', 'url', 'bought', 'claimed_by', 'claimed_at'],
    bools: ['bought'], mine: { claimed_by: ['insert', 'update', 'delete'] }, hidden: 'wish_owner',
    updatable: ['bought'], ops: ['select', 'insert', 'update', 'delete'],
  },
};

for (const spec of Object.values(TABLES)) spec.ops ??= ALL;

/** Tables the app's data lives in, in an order that satisfies foreign keys (used by the one-time import). */
export const IMPORT_ORDER = ['members', 'bills', 'bill_payments', 'income', 'expenses', 'transfers', 'shopping_lists',
  'shopping_items', 'todos', 'events', 'work_schedules', 'milestones', 'wishes', 'wish_claims'];
