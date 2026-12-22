// Verdaccio Raisonné site engine.
// Reads the page files in pages/*.json (template + logic exported from the design canvas)
// and renders them as a normal website: hash routing, components, events, state.
{
const PAGES = window.VR_PAGES;            // stem -> hash name
const HASH_TO_STEM = {};
for (const [stem, h] of Object.entries(PAGES)) HASH_TO_STEM[h] = stem;
const defs = {};                          // stem -> {tpl:Element, Cls, css, lang, title}
const loading = {};
const app = document.getElementById('app');
const pageCss = document.getElementById('page-css');
const SVGNS = 'http://www.w3.org/2000/svg';

class DCLogic {
  constructor(props) { this.props = props || {}; this.state = this.state || {}; }
  setState(o) {
    const next = typeof o === 'function' ? o(this.state || {}) : o;
    this.state = Object.assign({}, this.state || {}, next);
    schedule();
  }
}

function load(stem) {
  if (defs[stem]) return Promise.resolve(defs[stem]);
  if (loading[stem]) return loading[stem];
  loading[stem] = fetch('pages/' + stem + '.json').then((r) => {
    if (!r.ok) throw new Error('missing page ' + stem);
    return r.json();
  }).then((p) => {
    const doc = new DOMParser().parseFromString('<root>' + p.tpl + '</root>', 'application/xml');
    const err = doc.querySelector('parsererror');
    if (err) throw new Error('template error in ' + stem);
    const Cls = new Function('DCLogic', p.code + '\nreturn Component;')(DCLogic);
    const d = { tpl: doc.documentElement, Cls, css: p.css, lang: p.lang, title: p.title, imports: new Set() };
    doc.documentElement.querySelectorAll('dc-import').forEach((n) => d.imports.add(n.getAttribute('name')));
    defs[stem] = d;
    return Promise.all([...d.imports].map(load)).then(() => d);
  });
  return loading[stem];
}

// ---------- template evaluation ----------
const LIT = /^\s*(true|false|null|-?\d+(\.\d+)?)\s*$/;
function look(expr, scopes) {
  const m = expr.match(LIT);
  if (m) return JSON.parse(m[1]);
  const parts = expr.trim().split('.');
  let v;
  for (let i = scopes.length - 1; i >= 0; i--) {
    const sc = scopes[i];
    if (sc && Object.prototype.hasOwnProperty.call(sc, parts[0])) { v = sc[parts[0]]; break; }
  }
  for (let i = 1; i < parts.length && v != null; i++) v = v[parts[i]];
  return v;
}
const HOLE = /\{\{([^}]*)\}\}/g;
function raw(str, scopes) {
  const one = str.match(/^\s*\{\{([^}]*)\}\}\s*$/);
  if (one) return look(one[1], scopes);
  return str.replace(HOLE, (_, e) => { const v = look(e, scopes); return v == null ? '' : String(v); });
}
const camel = (s) => s.replace(/-([a-z])/g, (_, c) => c.toUpperCase());

let instances = new Map(), used = new Set();
function renderComp(stem, props, key) {
  const d = defs[stem];
  if (!d) return [];
  let inst = instances.get(key);
  if (!inst || inst.__stem !== stem) {
    inst = new d.Cls(props);
    inst.__stem = stem;
    if (!inst.state) inst.state = {};
    instances.set(key, inst);
  }
  inst.props = props;
  used.add(key);
  let vals;
  try { vals = inst.renderVals() || {}; } catch (e) { console.error(stem, e); vals = {}; }
  return kids(d.tpl, [vals], key);
}

function kids(node, scopes, key) {
  const out = [];
  let i = 0;
  for (const c of node.childNodes) {
    i++;
    if (c.nodeType === 3) {
      const t = c.nodeValue;
      if (!t.includes('{{')) { out.push({ text: t }); continue; }
      out.push({ text: t.replace(HOLE, (_, e) => { const v = look(e, scopes); return v == null ? '' : String(v); }) });
    } else if (c.nodeType === 1) {
      el(c, scopes, key + '.' + i, out);
    }
  }
  return out;
}

function el(n, scopes, key, out) {
  const tag = n.tagName;
  if (tag === 'sc-for') {
    const list = raw(n.getAttribute('list') || '', scopes) || [];
    const as = n.getAttribute('as') || 'item';
    (Array.isArray(list) ? list : []).forEach((item, j) => {
      out.push(...kids(n, scopes.concat([{ [as]: item }]), key + '[' + j + ']'));
    });
    return;
  }
  if (tag === 'sc-if') {
    if (raw(n.getAttribute('value') || '', scopes)) out.push(...kids(n, scopes, key));
    return;
  }
  if (tag === 'dc-import') {
    const props = {};
    for (const a of n.attributes) {
      if (a.name === 'name' || a.name.startsWith('hint-')) continue;
      props[camel(a.name)] = raw(a.value, scopes);
    }
    out.push(...renderComp(n.getAttribute('name'), props, key + ':' + n.getAttribute('name')));
    return;
  }
  const v = { tag, attrs: {}, ev: {}, props: {}, ref: null, kids: null };
  for (const a of n.attributes) {
    const name = a.name;
    if (name.startsWith('hint-')) continue;
    const val = a.value.includes('{{') ? raw(a.value, scopes) : a.value;
    if (/^on[A-Z]/.test(name)) { if (typeof val === 'function') v.ev[name.slice(2).toLowerCase()] = val; continue; }
    if (name === 'ref') { if (typeof val === 'function') v.ref = val; continue; }
    if ((name === 'value' || name === 'checked') && (tag === 'input' || tag === 'select' || tag === 'textarea')) { v.props[name] = val; continue; }
    if (val === false || val == null) continue;
    if (name === 'disabled' && (val === 'false')) continue;
    v.attrs[name] = val === true ? '' : String(val);
  }
  v.kids = kids(n, scopes, key);
  out.push(v);
}

// ---------- DOM patching ----------
function evType(tag, attrs, t) {
  if (t !== 'change') return t;
  const ty = (attrs.type || '').toLowerCase();
  if (tag === 'select' || ty === 'checkbox' || ty === 'radio' || ty === 'file') return 'change';
  if (tag === 'input' || tag === 'textarea') return 'input';
  return 'change';
}
function create(v, svg) {
  if (v.text !== undefined) return document.createTextNode(v.text);
  const isSvg = svg || v.tag === 'svg';
  const e = isSvg ? document.createElementNS(SVGNS, v.tag) : document.createElement(v.tag);
  e.__new = true;
  update(e, v, isSvg);
  return e;
}
function update(e, v, svg) {
  const old = e.__a || {};
  for (const k in old) if (!(k in v.attrs)) e.removeAttribute(k);
  for (const k in v.attrs) if (old[k] !== v.attrs[k]) e.setAttribute(k, v.attrs[k]);
  e.__a = v.attrs;
  const h = e.__h || (e.__h = {});
  const want = {};
  for (const t in v.ev) want[evType(v.tag, v.attrs, t)] = v.ev[t];
  for (const t in want) {
    if (!h[t]) e.addEventListener(t, (ev) => { const f = e.__h[t]; if (f) { if (t === 'submit') ev.preventDefault(); f(ev); schedule(); } });
    h[t] = want[t];
  }
  for (const t in h) if (!(t in want)) h[t] = null;
  if ('value' in v.props) { const s = v.props.value == null ? '' : String(v.props.value); if (e.value !== s) e.value = s; }
  if ('checked' in v.props) e.checked = !!v.props.checked && v.props.checked !== 'false';
  patchKids(e, v.kids, svg && v.tag !== 'foreignObject');
  if (v.ref) e.__ref = v.ref;
}
function same(node, v) {
  if (v.text !== undefined) return node.nodeType === 3;
  return node.nodeType === 1 && node.tagName.toLowerCase() === v.tag.toLowerCase() && (node.getAttribute('type') || '') === (v.attrs.type || '');
}
function patchKids(parent, vs, svg) {
  const nodes = parent.childNodes;
  for (let i = 0; i < vs.length; i++) {
    const v = vs[i], cur = nodes[i];
    if (cur && same(cur, v)) {
      if (v.text !== undefined) { if (cur.nodeValue !== v.text) cur.nodeValue = v.text; }
      else update(cur, v, svg || v.tag === 'svg');
    } else {
      const n = create(v, svg);
      if (cur) parent.replaceChild(n, cur); else parent.appendChild(n);
    }
  }
  while (nodes.length > vs.length) parent.removeChild(parent.lastChild);
}
function runRefs(root) {
  root.querySelectorAll('*').forEach((e) => {
    if (e.__new) { e.__new = false; if (e.__ref) try { e.__ref(e); } catch (x) {} }
  });
}

// ---------- page cycle ----------
let current = null, queued = false;
function render() {
  queued = false;
  if (!current) return;
  used = new Set();
  const vs = renderComp(current, {}, 'page');
  for (const k of [...instances.keys()]) if (!used.has(k)) instances.delete(k);
  patchKids(app, vs, false);
  runRefs(app);
}
function schedule() { if (!queued) { queued = true; Promise.resolve().then(render); } }

function stemFromHash() {
  const h = decodeURIComponent(location.hash.slice(1));
  return HASH_TO_STEM[h] || 'Main';
}
function show(stem) {
  return load(stem).then(() => {
    const d = defs[stem];
    const css = [d.css];
    const seen = new Set([stem]);
    const walk = (s) => defs[s].imports.forEach((i) => { if (!seen.has(i) && defs[i]) { seen.add(i); css.push(defs[i].css); walk(i); } });
    walk(stem);
    pageCss.textContent = css.join('\n');
    document.documentElement.lang = d.lang;
    document.title = (d.title === 'Verdaccio Raisonné' ? '' : d.title + ' · ') + 'Verdaccio Raisonné';
    if (current !== stem) { instances = new Map(); app.textContent = ''; }
    current = stem;
    render();
    window.scrollTo(0, 0);
  }).catch((e) => { console.error(e); app.innerHTML = '<p style="padding:48px;font:16px sans-serif">Sayfa yüklenemedi / Page could not be loaded.</p>'; });
}
function go(stem, anchor) {
  if (!(stem in PAGES)) stem = /En$/.test(stem) ? 'MainEn' : 'Main';
  const h = PAGES[stem];
  if (location.hash.slice(1) !== h) {
    if (h) location.hash = h; else history.replaceState(null, '', location.pathname + location.search), show(stem);
  } else show(stem);
  if (anchor) setTimeout(() => { const t = document.getElementById(anchor); if (t) t.scrollIntoView(); }, 60);
}
window.addEventListener('hashchange', () => show(stemFromHash()));

document.addEventListener('click', (e) => {
  const a = e.target.closest && e.target.closest('a[href]');
  if (!a) return;
  const href = a.getAttribute('href');
  const m = href.match(/^([A-Za-z]+)\.dc\.html(?:#([\w-]+))?$/);
  if (m) { e.preventDefault(); go(m[1], m[2]); return; }
  if (href === '#') { e.preventDefault(); return; }
  if (href.startsWith('#')) {
    e.preventDefault();
    const t = document.getElementById(href.slice(1));
    if (t) t.scrollIntoView({ block: 'start' });
  }
}, true);
document.addEventListener('submit', (e) => e.preventDefault(), true);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') schedule(); });

// Medium-resolution download through the platform's downloads capability.
window.VR_download = async (url, filename, lang) => {
  const en = lang === 'en';
  if (!window.confirm(en ? 'Do you want to download this image?' : 'Bu görseli indirmek istiyor musunuz?')) return en ? 'Download cancelled.' : 'İndirme iptal edildi.';
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error('fetch');
    const href = URL.createObjectURL(await res.blob());
    const link = document.createElement('a');
    link.href = href; link.download = filename;
    document.body.appendChild(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(href), 10000);
    return (en ? 'Downloading: ' : 'İndiriliyor: ') + filename;
  } catch (e) {
    return en ? 'The download could not be started. Please try again.' : 'İndirme başlatılamadı. Lütfen tekrar dene.';
  }
};

show(stemFromHash());
}

(() => {
  const forms = /^#?(en-)?(giris|uyelik|odeme|hesap|sign-?in|login|membership|payment|checkout|account)/i;
  const names = /^(Giris|Uyelik|Odeme|Hesap)(En)?$/;
  const slugs = Object.entries(window.VR_PAGES).filter(([k]) => names.test(k)).map(([, v]) => v);
  const apply = () => {
    const slug = location.hash.slice(1).split('?')[0];
    const on = slugs.includes(slug);
    let bar = document.getElementById('vr-demo');
    if (!on) { if (bar) bar.remove(); return; }
    if (!bar) {
      bar = document.createElement('div'); bar.id = 'vr-demo'; bar.setAttribute('role', 'note');
      bar.style.cssText = 'position:fixed;left:0;right:0;bottom:0;z-index:9999;padding:12px 16px;background:#8a1c1c;color:#fff;font:14px/20px sans-serif;text-align:center';
      document.body.appendChild(bar);
    }
    const text = /(^|-)en(-|$)/.test(slug) ? 'Demo: sign-up, sign-in and payment are not active. Please do not enter real information.' : 'Demo: üyelik, giriş ve ödeme çalışmıyor. Lütfen gerçek bilgi girmeyin.';
    if (bar.textContent !== text) bar.textContent = text;
    document.querySelectorAll('#app main input:not([type=search]):not([disabled]), #app main textarea:not([disabled])').forEach((el) => { el.disabled = true; });
  };
  new MutationObserver(apply).observe(document.getElementById('app'), { childList: true, subtree: true });
  addEventListener('hashchange', apply); apply();
})();
