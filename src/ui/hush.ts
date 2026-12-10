/**
 * Chrome takes seconds to select all of a long source, or to paste over it, while anything on
 * the page is skipped as out of sight (`content-visibility`), as the blocks of a long result and
 * the tables of a long diff are: ten seconds and more for a few thousand lines. So while the
 * source is worked in, the views are hushed: their parts out of sight are taken out of the page,
 * the room they took kept by margins on the parts in sight, which are laid out as they are, and
 * nothing is left to skip. Scrolling a view, resizing the window, leaving the source or showing
 * something new wakes them, and the parts come back, to be found by the browser's find and read
 * aloud.
 */

/** A long view: the element that scrolls, and those whose children are the parts it shows. */
export interface Hushable {
  scroller: HTMLElement;
  lists: readonly HTMLElement[];
}

const views = new Set<Hushable>();
/** Undoes the hush, while there is one. */
let undo: (() => void) | undefined;

/** Lets `hush` take the view's parts out of sight out of the page. */
export function hushable(view: Hushable): void {
  views.add(view);
}

/** Takes the parts of each view shown that are out of its sight out of the page. */
export function hush(): void {
  if (undo) return;
  const undos: (() => void)[] = [];
  const shown = [...views].filter(({ scroller }) => scroller.getClientRects().length > 0);
  for (const { scroller, lists } of shown) {
    const view = scroller.getBoundingClientRect();
    // Read every place first, so that the page is laid out once.
    const placed = lists.map((list) => {
      const parts = [...list.children] as HTMLElement[];
      return { parts, boxes: parts.map((part) => part.getBoundingClientRect()) };
    });
    for (const { parts, boxes } of placed) {
      const seen = boxes.map((box) => box.bottom > view.top && box.top < view.bottom);
      const first = seen.indexOf(true);
      const last = seen.lastIndexOf(true);
      const box = (i: number) => boxes[i] as DOMRect;
      if (first < 0) continue;
      const top = parts[first] as HTMLElement;
      const bottom = parts[last] as HTMLElement;
      top.style.marginTop = `${box(first).top - box(0).top}px`;
      bottom.style.marginBottom = `${box(boxes.length - 1).bottom - box(last).bottom}px`;
      const out = parts.filter((_, i) => i < first || i > last);
      for (const part of out) part.hidden = true;
      undos.push(() => {
        for (const part of out) part.hidden = false;
        top.style.marginTop = '';
        bottom.style.marginBottom = '';
      });
    }
    scroller.classList.add('hushed');
    undos.push(() => scroller.classList.remove('hushed'));
  }
  // Caught on the way down, before the view's own listeners see a part missing.
  const scrolled = (event: Event) => {
    if (shown.some(({ scroller }) => scroller === event.target)) wake();
  };
  document.addEventListener('scroll', scrolled, { capture: true });
  addEventListener('resize', wake);
  undo = () => {
    document.removeEventListener('scroll', scrolled, { capture: true });
    removeEventListener('resize', wake);
    for (const step of undos) step();
  };
}

/** Puts every part back. */
export function wake(): void {
  undo?.();
  undo = undefined;
}
