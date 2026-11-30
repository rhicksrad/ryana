// Talks to Ryana's own backend (the Cloudflare Worker under /api). `sb` keeps the small part of
// the query style the pages were written in: sb.from('todos').select('*').eq('done', false)…
// Every request ends up as { data, error }, and q() turns that into data-or-throw.

// Service worker for "Add to Home Screen" installs and offline fallback (see sw.js).
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register(new URL('../sw.js', import.meta.url)).catch(() => {});
}

const API = new URL('../api/', import.meta.url).pathname;

/** Sign-in is a full-page trip through Cloudflare Access, which then returns to this page. */
export function signIn() {
  location.assign(`${API}login?next=${encodeURIComponent(location.pathname + location.search)}`);
  return new Promise(() => {}); // stop the page while navigating away
}

export const signOut = () => location.assign('/cdn-cgi/access/logout');

// Counters of how often each table has changed, as last seen by this page (see live() in shell.js).
export const seen = {};

export async function api(path, options = {}) {
  let res;
  try {
    // An expired sign-in shows up as a redirect to the sign-in page; don't follow it from a fetch.
    res = await fetch(API + path, { credentials: 'same-origin', redirect: 'manual', ...options });
  } catch {
    return { data: null, error: { code: 'network', message: 'Could not reach the server. Check your connection.' } };
  }
  if (res.type === 'opaqueredirect' || res.status === 401) return signIn();
  let body = null;
  try { body = await res.json(); } catch { /* not JSON */ }
  if (!body) return { data: null, error: { code: String(res.status), message: 'Something went wrong.' } };
  if (body.changed) Object.assign(seen, body.changed);
  return body;
}

const post = (path, body) =>
  api(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

/** "end_month.is.null,end_month.gte.2026-11" → [['end_month','is',null], ['end_month','gte','2026-11']] */
const parseOr = (text) => text.split(',').map((part) => {
  const [col, op, ...rest] = part.split('.');
  const value = rest.join('.');
  return [col, op, value === 'null' ? null : value];
});

class Query {
  constructor(table) { this.q = { table, op: 'select', filters: [], order: [] }; }
  select(columns = '*') { if (this.q.op === 'select') this.q.columns = columns; else this.q.returning = true; return this; }
  insert(values) { Object.assign(this.q, { op: 'insert', values }); return this; }
  upsert(values) { Object.assign(this.q, { op: 'upsert', values }); return this; }
  update(values) { Object.assign(this.q, { op: 'update', values }); return this; }
  delete() { this.q.op = 'delete'; return this; }
  filter(col, op, value) { this.q.filters.push([col, op, value]); return this; }
  eq(col, value) { return this.filter(col, 'eq', value); }
  gt(col, value) { return this.filter(col, 'gt', value); }
  gte(col, value) { return this.filter(col, 'gte', value); }
  lt(col, value) { return this.filter(col, 'lt', value); }
  lte(col, value) { return this.filter(col, 'lte', value); }
  not(col, op, value) { return this.filter(col, `not.${op}`, value); }
  or(text) { this.q.or = parseOr(text); return this; }
  order(col, { ascending = true, nullsFirst } = {}) { this.q.order.push([col, ascending, nullsFirst]); return this; }
  limit(n) { this.q.limit = n; return this; }
  then(resolve, reject) { return post('db', this.q).then(resolve, reject); }
}

export const sb = {
  from: (table) => new Query(table),
  rpc: (name, args = {}) => post(`rpc/${name}`, args),
};

/** Await a request and return its data, or throw an Error with a readable message. */
export async function q(request) {
  const { data, error } = await request;
  if (error) {
    const err = new Error(error.message || 'Something went wrong.');
    err.code = error.code;
    throw err;
  }
  return data;
}
