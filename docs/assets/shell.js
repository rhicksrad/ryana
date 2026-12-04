// Shared helpers for signed-in pages: sign-in gate, header, DOM building, toasts, form dialog.
import { sb, q, api, seen, signOut } from './client.js?v=20261203223854';

const PROPS = new Set(['checked', 'value', 'disabled', 'selected', 'innerHTML']);

/** Tiny element builder: h('li', { class: 'row', onclick }, child, ...). Strings become text nodes. */
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value == null || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'style') Object.assign(el.style, value); // object form; CSP blocks style="" attributes
    else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (PROPS.has(key)) el[key] = value;
    else el.setAttribute(key, value === true ? '' : value);
  }
  el.append(...children.flat(Infinity).filter((c) => c != null && c !== false));
  return el;
}

export const ICONS = {
  edit: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M11.5 2.5l2 2L6 12l-3 1 1-3 7.5-7.5z"/></svg>',
  trash: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5"/></svg>',
};

/** Edit + remove icon buttons for the end of a row. */
export function rowActions(label, onEdit, onDelete) {
  return h('div', { class: 'row-actions' },
    h('button', { class: 'icon-btn', type: 'button', 'aria-label': `Edit ${label}`, title: 'Edit', onclick: onEdit, innerHTML: ICONS.edit }),
    h('button', { class: 'icon-btn', type: 'button', 'aria-label': `Remove ${label}`, title: 'Remove', onclick: onDelete, innerHTML: ICONS.trash }));
}

/** CSS class giving a member their fixed color (p1, p2) by position in the members list. */
export const personClass = (members, email) =>
  `p${members.findIndex((m) => m.email === email?.toLowerCase()) + 1}`;

/**
 * Call onChange whenever the other person changes one of these tables. The server keeps a
 * counter per table; we check them every few seconds while the page is visible, and right
 * away when you come back to it. Our own saves update `seen` and so don't trigger a reload.
 */
export function live(tables, onChange) {
  let busy = false;
  async function check() {
    if (busy || document.hidden) return;
    busy = true;
    try {
      const now = await api('changes');
      if (now && !now.error) {
        const changed = tables.some((t) => (now[t] ?? 0) !== (seen[t] ?? 0));
        Object.assign(seen, now);
        if (changed) await onChange();
      }
    } finally {
      busy = false;
    }
  }
  api('changes').then((now) => now && !now.error && Object.assign(seen, now));
  setInterval(check, 5000);
  document.addEventListener('visibilitychange', check);
}

let toastTimer;
export function toast(message) {
  const el = document.getElementById('toast');
  el.textContent = message;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 4000);
}

/**
 * Gate a page behind sign-in and fill in the header.
 * Resolves to { user, members, nameOf }: members is [{ email, name }] in a fixed order
 * (alphabetical by name), and nameOf(email) gives a member's display name.
 */
export async function initShell() {
  const who = await api('me'); // sends the page to sign-in first if needed
  if (who.error) {
    document.querySelector('main').replaceChildren(h('p', { class: 'empty' }, who.error.message));
    document.body.classList.remove('loading');
    return new Promise(() => {}); // stop the page
  }
  document.getElementById('logout').addEventListener('click', signOut);

  const { email, members } = who;
  const names = new Map(members.map((m) => [m.email, m.name]));
  const name = names.get(email);
  if (!name) {
    document.querySelector('main').replaceChildren(
      h('p', { class: 'empty' }, `${email} isn't set up as a Ryana member yet. Ask Ryan to add you.`));
    document.body.classList.remove('loading');
    return new Promise(() => {});
  }

  document.getElementById('me-name').textContent = name;
  document.getElementById('me-initial').textContent = name.charAt(0).toUpperCase();
  document.body.classList.remove('loading');
  return { user: { email }, members, nameOf: (e) => names.get(e?.toLowerCase()) ?? e };
}

/**
 * Show a form in the shared <dialog>. Each field: { name, label, type, value, options, suggestions, required, ... }.
 * onInput(input, elements) runs as the user types or picks, e.g. to fill one field from another.
 * onSubmit receives the values; throw to show an error and keep the dialog open.
 */
export function openForm({ title, hint, fields, submitLabel = 'Save', onInput, onSubmit }) {
  const dialog = document.getElementById('dialog');
  const form = document.getElementById('dialog-form');
  const error = h('p', { class: 'form-error', role: 'alert' });
  const submit = h('button', { class: 'btn', type: 'submit' }, submitLabel);

  form.replaceChildren(
    h('h3', {}, title),
    hint ? h('p', { class: 'hint' }, hint) : '',
    ...fields.map(renderField),
    error,
    h('div', { class: 'actions' },
      h('button', { class: 'btn secondary', type: 'button', onclick: () => dialog.close() }, 'Cancel'),
      submit),
  );

  form.oninput = onInput ? (e) => onInput(e.target, form.elements) : null;
  form.onsubmit = async (e) => {
    e.preventDefault();
    error.textContent = '';
    const values = {};
    for (const f of fields.flatMap((f) => f.row ?? [f])) {
      const input = form.elements[f.name];
      values[f.name] = f.type === 'checkbox' ? input.checked
        : f.type === 'checks' ? [...form.querySelectorAll(`input[name="${f.name}"]:checked`)].map((i) => i.value)
        : input.value.trim();
      if (f.required && values[f.name] === '') {
        error.textContent = `${f.label} is required.`;
        return input.focus();
      }
    }
    submit.disabled = true;
    try {
      await onSubmit(values);
      dialog.close();
    } catch (err) {
      error.textContent = err.message;
    } finally {
      submit.disabled = false;
    }
  };

  dialog.showModal();
  form.querySelector('input, select')?.focus();
}

function renderField(f) {
  if (f.row) return h('div', { class: 'field-row' }, f.row.map(renderField));
  // A row of toggle chips, e.g. weekdays. f.value is the array of checked option values.
  if (f.type === 'checks') {
    return h('fieldset', { class: 'field checks' }, h('legend', {}, f.label),
      h('div', { class: 'check-chips' }, f.options.map((o) =>
        h('label', { class: 'check-chip' },
          h('input', { type: 'checkbox', name: f.name, value: o.value, checked: f.value?.includes(o.value) }),
          h('span', {}, o.label)))));
  }
  if (f.type === 'checkbox') {
    return h('label', { class: 'field inline' },
      h('input', { type: 'checkbox', name: f.name, checked: !!f.value }), h('span', {}, f.label));
  }
  // Select options are strings, or { value, label } when the stored value differs from what's shown.
  const options = (f.options ?? []).map((o) => (typeof o === 'string' ? { value: o, label: o } : o));
  const control = f.type === 'select'
    ? h('select', { name: f.name }, options.map((o) => h('option', { value: o.value, selected: o.value === f.value }, o.label)))
    : f.type === 'textarea'
    ? h('textarea', { name: f.name, rows: 3, placeholder: f.placeholder, maxlength: f.maxlength, value: f.value ?? '' })
    : h('input', {
        name: f.name,
        type: f.type === 'money' ? 'text' : f.type ?? 'text',
        inputmode: f.type === 'money' ? 'decimal' : f.inputmode,
        placeholder: f.placeholder,
        value: f.value ?? '',
        min: f.min, max: f.max,
        autocomplete: 'off',
        required: f.required,
        list: f.suggestions?.length ? `${f.name}-suggestions` : null,
      });
  // Suggestions show as a native autocomplete dropdown under the input.
  const datalist = !f.suggestions?.length ? null
    : h('datalist', { id: `${f.name}-suggestions` }, f.suggestions.map((value) => h('option', { value })));
  return h('label', { class: 'field' }, h('span', {}, f.label), control, datalist);
}
