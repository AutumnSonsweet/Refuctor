/**
 * Tabs as ARIA has them: a click, the arrow keys, Home or End picks one, and only its panel, the
 * element its `aria-controls` names, shows. Only the picked tab is in the tab order.
 */
export interface Tabs {
  /** Picks a tab. `focus`: also moves the keyboard there, as the arrow keys do. */
  select(index: number, focus?: boolean): void;
}

export function mountTabs(
  tabs: readonly HTMLElement[],
  onSelect: (index: number) => void = () => {},
): Tabs {
  const select = (index: number, focus = false) => {
    tabs.forEach((tab, i) => {
      const on = i === index;
      tab.setAttribute('aria-selected', String(on));
      tab.tabIndex = on ? 0 : -1;
      const panel = tab.ownerDocument.getElementById(tab.getAttribute('aria-controls') ?? '');
      if (panel) panel.hidden = !on;
      if (on && focus) tab.focus();
    });
    onSelect(index);
  };
  tabs.forEach((tab, i) => {
    tab.addEventListener('click', () => select(i));
    tab.addEventListener('keydown', (event) => {
      const step = { ArrowRight: 1, ArrowLeft: -1, Home: -i, End: tabs.length - 1 - i }[event.key];
      if (step === undefined) return;
      event.preventDefault();
      select((i + step + tabs.length) % tabs.length, true);
    });
  });
  return { select };
}
