/** Looks up an element from the page and checks its type. */
export function byId<T extends HTMLElement>(id: string, type: { new (): T; prototype: T }): T {
  const el = document.getElementById(id);
  if (!(el instanceof type)) throw new Error(`Missing #${id}`);
  return el;
}

/** Phones and narrow windows, where the two panes stack and diffs have room for one column. */
export const STACKED = '(max-width: 899px)';

export function isStacked(): boolean {
  return typeof matchMedia === 'function' && matchMedia(STACKED).matches;
}

export function prefersReducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

type Attributes = Record<string, string | number | boolean | undefined>;

/**
 * Makes an element with attributes and children. `true` sets an attribute empty, `false` and
 * `undefined` leave it out; strings among the children become text.
 */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attributes: Attributes = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (value === true) el.setAttribute(name, '');
    else if (value !== false && value !== undefined) el.setAttribute(name, String(value));
  }
  el.append(...children);
  return el;
}
