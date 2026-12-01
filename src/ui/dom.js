// Tiny DOM helpers.
export function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k in el && typeof v !== 'string') el[k] = v;
    else if (k === 'value' || k === 'checked' || k === 'disabled' || k === 'selected') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) if (kid !== null && kid !== undefined && kid !== false) el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  return el;
}

export const svg = (tag, attrs = {}) => {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
};

export function button(label, onClick, { kind = '', title = '', disabled = false } = {}) {
  return h('button', { class: `btn ${kind}`, title, onclick: onClick, disabled }, label);
}

export function field(label, input, hint) {
  return h('label', { class: 'field' }, h('span', { class: 'field-label' }, label), input, hint ? h('span', { class: 'hint' }, hint) : null);
}

export function num(value, onChange, { step = 1, min, max, width } = {}) {
  return h('input', { type: 'number', class: 'num', value: String(+(+value).toFixed(4)), step: String(step), min: min ?? undefined, max: max ?? undefined, style: width ? { width } : undefined, onchange: (e) => onChange(parseFloat(e.target.value)) });
}

export function slider(value, onInput, { min = 0, max = 1, step = 0.01 } = {}) {
  const out = h('output', { class: 'slider-val' }, fmt(value));
  const inp = h('input', { type: 'range', min, max, step, value, oninput: (e) => { const v = parseFloat(e.target.value); out.textContent = fmt(v); onInput(v); } });
  return h('div', { class: 'slider' }, inp, out);
}

export function select(options, value, onChange) {
  return h('select', { onchange: (e) => onChange(e.target.value) }, options.map((o) => {
    const [v, l] = Array.isArray(o) ? o : [o, o];
    return h('option', { value: v, selected: v === value }, l);
  }));
}

export function toggle(value, onChange, label = '') {
  return h('label', { class: 'toggle' }, h('input', { type: 'checkbox', checked: !!value, onchange: (e) => onChange(e.target.checked) }), h('span', { class: 'track' }), label ? h('span', {}, label) : null);
}

export function section(title, ...kids) { return h('section', { class: 'card' }, h('h3', {}, title), ...kids); }

export const fmt = (v, d = 3) => (typeof v === 'number' ? (Math.abs(v) >= 1000 ? v.toFixed(0) : (+v.toFixed(d)).toString()) : String(v));
