// 纯 Node 的 DOM 替身：思索页的检查用它跑真实渲染与事件，不开浏览器
// —— 轻量纯 Node DOM 替身（供 dom.ts / HOST / thought.ts 运行真实渲染与捕获/冒泡事件，零第三方依赖）——
const toCamel = s => s.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
const toKebab = s => s.replace(/[A-Z]/g, c => '-' + c.toLowerCase());

class MiniNode {
  constructor(nodeType, doc) {
    this.nodeType = nodeType;
    this.ownerDocument = doc;
    this.parentNode = null;
    this.childNodes = [];
  }
  get doc() { return this.ownerDocument; }
  get win() { return globalThis.window; }
  get parentElement() { return this.parentNode?.nodeType === 1 ? this.parentNode : null; }
  get lastChild() { return this.childNodes.at(-1) || null; }
  get firstElementChild() { return this.childNodes.find(c => c.nodeType === 1) || null; }
  get children() { return this.childNodes.filter(c => c.nodeType === 1); }
  get isConnected() {
    let cur = this;
    while (cur.parentNode) cur = cur.parentNode;
    return cur === this.ownerDocument?.body || cur.id === 'compass-test-root';
  }
  get firstChild() { return this.childNodes[0] || null; }
  get nextSibling() { const s = this.parentNode?.childNodes; return s ? s[s.indexOf(this) + 1] || null : null; }
  appendChild(child) {
    if (!child) return child;
    if (child.nodeType === 11) {
      for (const x of [...child.childNodes]) this.appendChild(x);
      return child;
    }
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }
  removeChild(child) {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }
  insertBefore(child, ref) {
    if (!ref) return this.appendChild(child);
    if (child.nodeType === 11) {
      for (const x of [...child.childNodes]) this.insertBefore(x, ref);
      return child;
    }
    if (child.parentNode) child.parentNode.removeChild(child);
    const idx = this.childNodes.indexOf(ref);
    if (idx < 0) return this.appendChild(child);
    child.parentNode = this;
    this.childNodes.splice(idx, 0, child);
    return child;
  }
  append(...nodes) { for (const n of nodes) this.appendChild(typeof n === 'string' ? this.ownerDocument.createTextNode(n) : n); }
  prepend(...nodes) {
    const first = this.childNodes[0] || null;
    for (const n of nodes) this.insertBefore(typeof n === 'string' ? this.ownerDocument.createTextNode(n) : n, first);
  }
  replaceChildren(...nodes) {
    for (const c of this.childNodes) c.parentNode = null;
    this.childNodes = [];
    this.append(...nodes);
  }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  before(...nodes) { if (this.parentNode) for (const n of nodes) this.parentNode.insertBefore(n, this); }
  after(...nodes) {
    if (!this.parentNode) return;
    const idx = this.parentNode.childNodes.indexOf(this);
    const next = this.parentNode.childNodes[idx + 1] || null;
    for (const n of nodes) this.parentNode.insertBefore(n, next);
  }
  replaceWith(...nodes) { this.before(...nodes); this.remove(); }
  contains(other) {
    let cur = other;
    while (cur) { if (cur === this) return true; cur = cur.parentNode; }
    return false;
  }
  compareDocumentPosition(other) {
    if (this === other) return 0;
    const all = [];
    const walk = n => { all.push(n); for (const c of n.childNodes || []) walk(c); };
    let top = this; while (top.parentNode) top = top.parentNode;
    walk(top);
    return all.indexOf(other) < all.indexOf(this) ? 2 : 4;
  }
}

class MiniText extends MiniNode {
  constructor(data, doc) { super(3, doc); this.data = String(data); }
  appendData(s) { this.data += String(s); }
  get textContent() { return this.data; }
  set textContent(v) { this.data = String(v ?? ''); }
  cloneNode() { return new MiniText(this.data, this.ownerDocument); }
}

function matchSingle(el, seg) {
  if (!el || el.nodeType !== 1) return false;
  let rem = seg.trim();
  if (!rem || rem === '*') return true;
  // 提取属性选择器 [attr="val"] / [attr]
  const attrRe = /\[\s*([a-zA-Z0-9_-]+)(?:(\$?=)["']?([^"'\]]*)["']?)?\s*\]/g;
  let m;
  while ((m = attrRe.exec(rem)) !== null) {
    const [, name, how, val] = m, has = el.getAttribute(name), want = val?.replace(/\\(.)/g, '$1');
    if (!el.hasAttribute(name)) return false;
    if (how && !(how === '=' ? has === want : has.endsWith(want))) return false;
  }
  rem = rem.replace(attrRe, '');
  const not = /:not\(([^)]*)\)/.exec(rem);
  if (not) { if (matchSingle(el, not[1])) return false; rem = rem.replace(not[0], ''); }
  const idMatch = /#([a-zA-Z0-9_-]+)/.exec(rem);
  if (idMatch && el.id !== idMatch[1]) return false;
  rem = rem.replace(/#[a-zA-Z0-9_-]+/g, '');
  const classes = [...rem.matchAll(/\.([a-zA-Z0-9_-]+)/g)].map(x => x[1]);
  for (const cls of classes) if (!el.classList.contains(cls)) return false;
  rem = rem.replace(/\.[a-zA-Z0-9_-]+/g, '').trim();
  if (rem && el.localName !== rem.toLowerCase()) return false;
  return true;
}

function matchSelectorChain(el, selector) {
  for (const part of selector.split(',').map(s => s.trim()).filter(Boolean)) {
    const tokens = part.split(/\s+/).filter(Boolean);
    let cur = el, ok = matchSingle(cur, tokens.at(-1));
    for (let i = tokens.length - 2; ok && i >= 0; i--) {
      cur = cur.parentElement;
      while (cur && !matchSingle(cur, tokens[i])) cur = cur.parentElement;
      if (!cur) ok = false;
    }
    if (ok) return true;
  }
  return false;
}

class MiniElement extends MiniNode {
  constructor(tag, doc) {
    super(1, doc);
    this.localName = tag.toLowerCase();
    this.tagName = tag.toUpperCase();
    this._attrs = new Map();
    this._listeners = [];
    this.value = '';
    this.scrollTop = 0;
    this.scrollLeft = 0;
    this.scrollHeight = 32;
    this.clientWidth = 1280;
    this.clientHeight = 800;
    this.offsetWidth = 240;
    this.offsetHeight = 160;
    this.inert = false;
    this.style = {
      removeProperty(k) { delete this[toCamel(k)]; delete this[k]; },
      setProperty(k, v) { this[k] = v; },
    };
    const self = this;
    this.dataset = new Proxy({}, {
      get(_, prop) {
        if (typeof prop !== 'string') return undefined;
        const k = 'data-' + toKebab(prop);
        return self._attrs.has(k) ? self._attrs.get(k) : undefined;
      },
      set(_, prop, val) {
        self.setAttribute('data-' + toKebab(String(prop)), String(val));
        return true;
      },
      deleteProperty(_, prop) {
        self.removeAttribute('data-' + toKebab(String(prop)));
        return true;
      },
    });
    this.classList = {
      _set() { return new Set((self._attrs.get('class') || '').split(/\s+/).filter(Boolean)); },
      _save(s) { if (s.size) self._attrs.set('class', [...s].join(' ')); else self._attrs.delete('class'); },
      add(...cls) { const s = this._set(); for (const c of cls) if (c) s.add(c); this._save(s); },
      remove(...cls) { const s = this._set(); for (const c of cls) s.delete(c); this._save(s); },
      contains(c) { return this._set().has(c); },
      toggle(c, force) {
        const s = this._set(), on = force !== undefined ? !!force : !s.has(c);
        if (on) s.add(c); else s.delete(c);
        this._save(s);
        return on;
      },
    };
  }
  get id() { return this._attrs.get('id') || ''; }
  set id(v) { this.setAttribute('id', v); }
  get hidden() { return this._attrs.has('hidden'); }
  set hidden(v) { if (v) this.setAttribute('hidden', ''); else this.removeAttribute('hidden'); }
  get disabled() { return this._attrs.has('disabled'); }
  set disabled(v) { if (v) this.setAttribute('disabled', ''); else this.removeAttribute('disabled'); }
  get attributes() { return [...this._attrs.entries()].map(([name, value]) => ({name, value})); }
  get textContent() { return this.childNodes.map(c => c.textContent).join(''); }
  set textContent(v) { this.replaceChildren(...(v ? [this.ownerDocument.createTextNode(String(v))] : [])); }
  setAttribute(k, v) {
    const s = String(v);
    this._attrs.set(k, s);
    if (k === 'value') this.value = s;
  }
  getAttribute(k) { return this._attrs.has(k) ? this._attrs.get(k) : null; }
  hasAttribute(k) { return this._attrs.has(k); }
  removeAttribute(k) { this._attrs.delete(k); }
  toggleAttribute(k, force) {
    const on = force !== undefined ? !!force : !this._attrs.has(k);
    if (on) this.setAttribute(k, ''); else this.removeAttribute(k);
    return on;
  }
  matches(sel) { return matchSelectorChain(this, sel); }
  closest(sel) {
    let cur = this;
    while (cur && cur.nodeType === 1) { if (cur.matches(sel)) return cur; cur = cur.parentElement; }
    return null;
  }
  querySelectorAll(sel) {
    const out = [];
    const walk = n => {
      for (const c of n.childNodes) {
        if (c.nodeType === 1) {
          if (c.matches(sel)) out.push(c);
          walk(c);
        }
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  getBoundingClientRect() { return {left: 0, top: 0, right: this.clientWidth, bottom: this.clientHeight, width: this.clientWidth, height: this.clientHeight}; }
  getClientRects() { return []; }
  animate() { return {cancel() {}, finished: Promise.resolve()}; }
  get elements() { return {namedItem: name => this.querySelector(`[name="${name}"]`)}; }
  focus() { this.ownerDocument.activeElement = this; }
  blur() { if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = this.ownerDocument.body; }
  select() {}
  setSelectionRange() {}
  scrollIntoView() { this._scrolled = (this._scrolled || 0) + 1; }
  /** Obsidian 加在元素上的：搬到别的窗口时叫一声。这里只有一个窗口，不会叫 */
  onWindowMigrated() { return () => {}; }
  cloneNode(deep = false) {
    const copy = new MiniElement(this.localName, this.ownerDocument);
    for (const [k, v] of this._attrs) copy.setAttribute(k, v);
    if (deep) for (const c of this.childNodes) copy.appendChild(c.cloneNode(true));
    return copy;
  }
  addEventListener(type, fn, opts) {
    const capture = typeof opts === 'boolean' ? opts : !!opts?.capture;
    this._listeners.push({type, fn, capture});
  }
  removeEventListener(type, fn, opts) {
    const capture = typeof opts === 'boolean' ? opts : !!opts?.capture;
    this._listeners = this._listeners.filter(l => !(l.type === type && l.fn === fn && l.capture === capture));
  }
  dispatchEvent(rawEv) {
    const ev = Object.create(rawEv);
    Object.defineProperty(ev, 'target', {value: rawEv.target ?? this, configurable: true});
    const path = [];
    for (let cur = this; cur; cur = cur.parentNode) if (cur._listeners) path.push(cur);
    let stopped = false, immediate = false, prevented = false;
    ev.stopPropagation = () => { stopped = true; };
    ev.stopImmediatePropagation = () => { stopped = true; immediate = true; };
    ev.preventDefault = () => { prevented = true; };
    Object.defineProperty(ev, 'defaultPrevented', {get: () => prevented, configurable: true});
    // Capture phase (top -> target)
    for (let i = path.length - 1; i >= 0 && !stopped; i--) {
      Object.defineProperty(ev, 'currentTarget', {value: path[i], configurable: true});
      for (const l of [...path[i]._listeners]) {
        if (l.type === rawEv.type && l.capture) {
          l.fn(ev);
          if (immediate) break;
        }
      }
    }
    // Bubble phase (target -> top)
    if (rawEv.bubbles !== false && !stopped) {
      for (let i = 0; i < path.length && !stopped; i++) {
        Object.defineProperty(ev, 'currentTarget', {value: path[i], configurable: true});
        for (const l of [...path[i]._listeners]) {
          if (l.type === rawEv.type && !l.capture) {
            l.fn(ev);
            if (immediate) break;
          }
        }
      }
    }
    return !prevented;
  }
}

const doc = {
  body: null,
  activeElement: null,
  createElement: t => new MiniElement(t, doc),
  createElementNS: (_, t) => new MiniElement(t, doc),
  createTextNode: s => new MiniText(s, doc),
  createDocumentFragment: () => new MiniNode(11, doc),
};
doc.body = new MiniElement('body', doc);
doc.activeElement = doc.body;

globalThis.Node = {DOCUMENT_POSITION_PRECEDING: 2, DOCUMENT_POSITION_FOLLOWING: 4};
globalThis.CSS = {escape: s => String(s).replace(/[^a-zA-Z0-9_-]/g, '\\$&')};
globalThis.getComputedStyle = () => ({rowGap: '8px'});
globalThis.window = {
  document: doc,
  innerHeight: 900,
  performance,
  setTimeout,
  clearTimeout,
};

export {doc};
