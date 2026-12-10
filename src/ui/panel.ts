/**
 * The panel under the editors, with the details of a result in columns: just tall enough for the
 * verdict, the others scrolling beside it. A sash over it changes its height, and a button folds it
 * down to its title, as editors fold their panel. On one column the page scrolls, and the panel
 * stays open.
 */
import { isStacked } from './dom.ts';
import { mountSash } from './sash.ts';
import type { Strings } from './strings/types.ts';

/** The panel's titles and a little of each column stay in view. */
const MIN_PANEL = 120;
/** And so do the tabs and a few lines of the editors over it. */
const MIN_EDITORS = 140;

/**
 * Makes the panel's own height (`--panel-fit`) just room for the verdict box, measured again
 * whenever the box changes size. While a new verdict is on its way, or there is none, the box is
 * smaller for a moment: the panel keeps the last height instead of shrinking and growing back.
 */
function fitVerdict(panel: HTMLElement): void {
  const box = panel.querySelector<HTMLElement>('.verdict-box');
  const body = box?.closest<HTMLElement>('.col-body');
  if (!box || !body) throw new Error('Missing verdict');
  new ResizeObserver(() => {
    const state = box.dataset.state;
    if (state === 'busy' || state === 'idle' || box.offsetHeight === 0 || isStacked()) return;
    const style = getComputedStyle(body);
    // From the panel's top edge to its column body: the border and the column's title.
    const head = body.getBoundingClientRect().top - panel.getBoundingClientRect().top;
    const fit =
      head +
      Number.parseFloat(style.paddingTop) +
      box.offsetHeight +
      Number.parseFloat(style.paddingBottom);
    panel.style.setProperty('--panel-fit', `${Math.ceil(fit)}px`);
  }).observe(box);
}

/** `mode`: the part of the page the panel is in, with the sash over the panel. */
export function mountPanel(mode: HTMLElement, strings: Strings): void {
  const panel = mode.querySelector<HTMLElement>(':scope > .panel');
  const toggle = panel?.querySelector<HTMLButtonElement>('.panel-toggle');
  const sash = mode.querySelector<HTMLElement>(':scope > .sash-y');
  const above = sash?.previousElementSibling;
  if (!panel || !toggle || !sash || !above) throw new Error('Missing panel');

  const setOpen = (open: boolean) => {
    panel.toggleAttribute('data-collapsed', !open);
    toggle.setAttribute('aria-expanded', String(open));
    toggle.setAttribute('aria-label', open ? strings.collapsePanel : strings.expandPanel);
    toggle.title = toggle.getAttribute('aria-label') ?? '';
  };
  setOpen(true);
  toggle.addEventListener('click', () => setOpen(panel.hasAttribute('data-collapsed')));

  const height = (el: Element) => el.getBoundingClientRect().height;
  const setHeight = (px: number | undefined) => {
    if (px === undefined) panel.style.removeProperty('--panel-h');
    else panel.style.setProperty('--panel-h', `${px}px`);
  };
  fitVerdict(panel);
  mountSash(sash, `${mode.id}:panel`, mode, {
    label: strings.resize.panel,
    axis: 'y',
    grows: -1,
    size: () => height(panel),
    bounds: () => [MIN_PANEL, height(panel) + height(above) - MIN_EDITORS],
    resize: (px) => {
      // Dragging a folded panel opens it.
      setOpen(true);
      setHeight(px);
      return px;
    },
    restore: setHeight,
  });
}
