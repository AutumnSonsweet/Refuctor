/**
 * Dividers that resize the parts of the workbench, as an editor's sashes do: drag one, or focus it
 * and press the arrow keys; a double click puts it back. Sizes are kept for the next visit. On one
 * column the parts are stacked and the sashes are hidden.
 */
import { isStacked } from './dom.ts';

/** The part a sash resizes. */
export interface SashPart {
  /** What the sash is called: what it resizes. */
  label: string;
  /** `x`: the sash stands upright and moves sideways. `y`: it lies flat and moves up and down. */
  axis: 'x' | 'y';
  /** 1 when moving the sash right or down makes the part larger, −1 when it makes it smaller. */
  grows: 1 | -1;
  /** The part's size now, in px. */
  size(): number;
  /** The smallest and largest it may be now, in px. */
  bounds(): readonly [number, number];
  /** Gives the part a size in px. Returns what to keep for the next visit. */
  resize(px: number): number;
  /** Gives the part the size kept from a visit, or its own default for `undefined`. */
  restore(kept: number | undefined): void;
}

const STORE = 'refuctor-sizes';
/** How far an arrow key moves a sash, in px; with Shift, five times as far. */
const STEP = 20;

function loadAll(): Record<string, unknown> {
  try {
    const all: unknown = JSON.parse(localStorage.getItem(STORE) ?? '{}');
    return all && typeof all === 'object' ? (all as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function keep(key: string, value: number | undefined): void {
  const all = loadAll();
  if (value === undefined) delete all[key];
  else all[key] = value;
  try {
    localStorage.setItem(STORE, JSON.stringify(all));
  } catch {
    // Private browsing or a full store: the size lasts until the page closes.
  }
}

/**
 * `key`: where the size is kept between visits. `room`: the part of the page the sash is in; when
 * it changes size, or first shows, the kept size is put back as far as it fits.
 */
export function mountSash(sash: HTMLElement, key: string, room: HTMLElement, part: SashPart): void {
  const saved = loadAll()[key];
  let kept = typeof saved === 'number' && Number.isFinite(saved) ? saved : undefined;

  sash.setAttribute('role', 'separator');
  sash.setAttribute('aria-label', part.label);
  sash.setAttribute('aria-orientation', part.axis === 'x' ? 'vertical' : 'horizontal');
  sash.tabIndex = 0;

  const clamp = (px: number) => {
    const [min, max] = part.bounds();
    return Math.round(Math.min(Math.max(px, min), Math.max(min, max)));
  };
  const describe = () => {
    const [min, max] = part.bounds();
    sash.setAttribute('aria-valuemin', String(Math.round(min)));
    sash.setAttribute('aria-valuemax', String(Math.round(Math.max(min, max))));
    sash.setAttribute('aria-valuenow', String(Math.round(part.size())));
  };
  const set = (px: number) => {
    kept = part.resize(clamp(px));
    describe();
  };
  /** The kept size, made smaller if the room no longer fits it. The kept size itself stays. */
  const fit = () => {
    if (isStacked() || room.offsetHeight === 0) return;
    part.restore(kept);
    const now = part.size();
    if (kept !== undefined && now > part.bounds()[1]) part.resize(clamp(now));
    describe();
  };
  new ResizeObserver(fit).observe(room);

  sash.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || isStacked()) return;
    event.preventDefault();
    sash.setPointerCapture(event.pointerId);
    const at = (e: PointerEvent) => (part.axis === 'x' ? e.clientX : e.clientY);
    const start = at(event);
    const from = part.size();
    const root = document.documentElement;
    root.dataset.resizing = part.axis;
    sash.toggleAttribute('data-active', true);
    const move = (e: PointerEvent) => set(from + part.grows * (at(e) - start));
    sash.addEventListener('pointermove', move);
    sash.addEventListener(
      'lostpointercapture',
      () => {
        sash.removeEventListener('pointermove', move);
        delete root.dataset.resizing;
        sash.removeAttribute('data-active');
        keep(key, kept);
      },
      { once: true },
    );
  });

  sash.addEventListener('keydown', (event) => {
    const [back, forth] =
      part.axis === 'x' ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown'];
    const direction = event.key === back ? -1 : event.key === forth ? 1 : 0;
    if (!direction) return;
    event.preventDefault();
    set(part.size() + part.grows * direction * STEP * (event.shiftKey ? 5 : 1));
    keep(key, kept);
  });

  sash.addEventListener('dblclick', () => {
    kept = undefined;
    part.restore(undefined);
    keep(key, undefined);
    describe();
  });
}
