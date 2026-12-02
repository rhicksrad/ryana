// One-time move from Supabase. Step 1 loads the exported tables (the server accepts this only
// while its database is still empty); step 2 uploads the photos under their original names.
// This page and import.html can be deleted once the move is done.
import { api } from './client.js?v=20261201194838';

/** Minimal CSV reader: quoted fields, doubled quotes, newlines inside quotes. */
function parseCsv(text) {
  const rows = [];
  let row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; } else if (c === '"') quoted = false; else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows;
}

const dataForm = document.getElementById('data-form');
const dataStatus = document.getElementById('data-status');
dataForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const button = dataForm.querySelector('button');
  button.disabled = true;
  dataStatus.textContent = 'Importing…';
  try {
    const dump = {};
    const keep = (table, rows) => {
      if (typeof rows === 'string') rows = rows && rows.toLowerCase() !== 'null' ? JSON.parse(rows) : [];
      if (table) dump[table] = rows ?? [];
    };
    const pasted = dataForm.pasted.value.trim();
    if (pasted) {
      // "Copy as JSON" gives [{ "t": "members", "rows": [...] }, …]
      for (const row of JSON.parse(pasted)) keep(row.t, row.rows);
    } else if (dataForm.file.files[0]) {
      const [header, ...rows] = parseCsv((await dataForm.file.files[0].text()).replace(/^\uFEFF/, ''));
      const t = header.indexOf('t'), r = header.indexOf('rows');
      if (t < 0 || r < 0) throw new Error("That doesn't look like the Ryana export (expected columns t and rows).");
      for (const row of rows) keep(row[t], row[r]);
    } else {
      throw new Error('Choose the export file or paste the export first.');
    }
    if (!dump.members) throw new Error("That doesn't look like the Ryana export (no members table in it).");
    const { data, error } = await api('import', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(dump) });
    if (error) throw new Error(error.message);
    const expected = (dump.photos ?? []).length;
    dataStatus.textContent = `Imported: ${Object.entries(data).map(([table, n]) => `${table} ${n}`).join(', ')}.`
      + (expected ? ` The export lists ${expected} photo${expected === 1 ? '' : 's'} to upload next.` : '');
  } catch (err) {
    dataStatus.textContent = err.message;
    button.disabled = false;
  }
});

const photoForm = document.getElementById('photo-form');
const photoStatus = document.getElementById('photo-status');
photoForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const button = photoForm.querySelector('button');
  button.disabled = true;
  const files = [...photoForm.files.files];
  let done = 0;
  const failed = [];
  for (const file of files) {
    photoStatus.textContent = `Uploading ${done + 1} of ${files.length}…`;
    const { error } = await api(`photos/${encodeURIComponent(file.name)}`, { method: 'PUT', headers: { 'content-type': file.type || 'image/jpeg' }, body: file });
    if (error) failed.push(`${file.name}: ${error.message}`); else done++;
  }
  photoStatus.textContent = `Uploaded ${done} of ${files.length}.${failed.length ? ` Failed: ${failed.join('; ')}` : ''}`;
  button.disabled = false;
});
