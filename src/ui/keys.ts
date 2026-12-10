/** The shortcut that refuctors: Ctrl+Enter, or ⌘Enter where shortcuts take the Command key. */

/** Whether shortcuts take ⌘ rather than Ctrl, as on the keyboards of Apple's machines. */
export function usesCommandKey(userAgent: string): boolean {
  return /Macintosh|Mac OS X|iPhone|iPad|iPod/.test(userAgent);
}

/** The shortcut as the page shows it, the way VS Code writes it, and as `aria-keyshortcuts` names it. */
export function goShortcut(command: boolean): { shown: string; aria: string } {
  return command
    ? { shown: '⌘Enter', aria: 'Meta+Enter' }
    : { shown: 'Ctrl+Enter', aria: 'Control+Enter' };
}

/** Whether a key press is the shortcut: Enter with Ctrl or ⌘, and nothing else held. */
export function isGoShortcut(event: KeyboardEvent): boolean {
  return (
    event.key === 'Enter' &&
    (event.ctrlKey || event.metaKey) &&
    !event.altKey &&
    !event.shiftKey &&
    !event.isComposing
  );
}
