// A tiny DOM for tests that render browser modules from apps/web with ui.mjs's h(): elements, text, events, classes
// and attributes only. Enough for panels built from h(); not a browser. installFakeDom() sets the globals once.
class FakeNode {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase(); this.children = []; this.parent = null; this.attributes = {};
    this.listeners = {}; this._text = ''; this.value = ''; this.disabled = false; this.hidden = false; this.id = ''; this.dataset = {};
    this.className = ''; this.style = { cssText: '', removeProperty(name) { delete this[name]; } };
    const classes = new Set();
    this.classList = { add: c => classes.add(c), remove: c => classes.delete(c), contains: c => classes.has(c), toggle: (c, on) => (on ?? !classes.has(c)) ? classes.add(c) : classes.delete(c) };
  }
  get isConnected() { let n = this; while (n.parent) n = n.parent; return n === fakeDocument.body || n.connected === true; }
  append(...nodes) { for (const n of nodes) { const node = n instanceof FakeNode ? n : new FakeText(String(n)); node.parent = this; this.children.push(node); } }
  insertBefore(node, next) {
    if (!next) return this.append(node);
    this.children.splice(this.children.indexOf(next), 0, node);
    node.parent = this;
  }
  replaceChildren(...nodes) { for (const c of this.children) c.parent = null; this.children = []; this.append(...nodes); }
  replaceWith(node) {
    if (!this.parent) return;
    const parent = this.parent;
    parent.children[parent.children.indexOf(this)] = node;
    this.parent = null;
    node.parent = parent;
  }
  remove() { if (this.parent) { this.parent.children = this.parent.children.filter(c => c !== this); this.parent = null; } }
  setAttribute(k, v) {
    this.attributes[k] = String(v);
    if (k.startsWith('data-')) this.dataset[k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = String(v);
  }
  getAttribute(k) { return this.attributes[k] ?? null; }
  removeAttribute(k) { delete this.attributes[k]; }
  addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
  removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] ?? []).filter(f => f !== fn); }
  dispatchEvent(event) { const e = { type: event.type, target: this, currentTarget: this, preventDefault() {}, stopPropagation() {} }; for (const fn of this.listeners[event.type] ?? []) fn.call(this, e); return true; }
  click() { if (!this.disabled) this.dispatchEvent(new Event('click')); }
  get textContent() { return this.children.length ? this.children.map(c => c.textContent).join('') : this._text; }
  set textContent(v) { this.children = []; this._text = String(v ?? ''); }
  get firstChild() { return this.children[0] ?? null; }
  get nextSibling() { return this.parent?.children[this.parent.children.indexOf(this) + 1] ?? null; }
  all() { return this.children.flatMap(c => c instanceof FakeText ? [] : [c, ...c.all()]); }
  /** Simple tag, class and attribute selectors used by the test fixtures. */
  querySelectorAll(selector) {
    const [first, ...descendants] = selector.split(' ');
    if (descendants.length) return this.querySelectorAll(first).flatMap(node => node.querySelectorAll(descendants.join(' ')));
    const [, type, attr, value] = first.match(/^([^\[]*)(?:\[([^=\]]+)=["']?([^"'\]]+)["']?\])?$/) ?? [];
    if (type === undefined) return [];
    const [tag, cls] = type.split('.');
    return this.all().filter(n => (!tag || n.tagName === tag.toUpperCase())
      && (!cls || n.classList.contains(cls)) && (!attr || n.getAttribute(attr) === value));
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  focus() {}
}
class FakeText extends FakeNode {
  constructor(text) { super('#text'); this._text = text; }
  get textContent() { return this._text; }
  set textContent(v) { this._text = String(v); }
}
const fakeDocument = {
  createElement: tag => new FakeNode(tag),
  createElementNS: (_, tag) => new FakeNode(tag),
  createTextNode: text => new FakeText(text),
  body: new FakeNode('body'),
  documentElement: new FakeNode('html'),
  getElementById(id) { return this.body.all().find(el => el.id === id) ?? null; },
  addEventListener() {}, removeEventListener() {},
};

export function installFakeDom() {
  if (globalThis.document?.fake) return fakeDocument;
  fakeDocument.fake = true;
  globalThis.document = fakeDocument;
  globalThis.Node = FakeNode;
  globalThis.HTMLElement = FakeNode;
  globalThis.sessionStorage ??= { _m: new Map(), getItem(k) { return this._m.get(k) ?? null; }, setItem(k, v) { this._m.set(k, String(v)); }, removeItem(k) { this._m.delete(k); } };
  return fakeDocument;
}
/** Text of every node, for assertions. */
export const textOf = node => node.textContent;
export const settle = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms));
