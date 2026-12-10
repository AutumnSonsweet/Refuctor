/**
 * The two modes of the page as tabs: pasting code, and a whole project. The project mode loads
 * the first time it is opened. `#project` in the address opens it, also when typed with the page
 * open, and the link to the other language keeps the mode. No element has that id, so the
 * browser does not scroll to one.
 */
import { byId } from './dom.ts';
import type { Drop } from './drop.ts';
import type { ProjectMode } from './project.ts';
import type { PageServices } from './services.ts';
import type { Strings } from './strings/types.ts';
import { mountTabs } from './tabs.ts';

type Mode = 'snippet' | 'project';
const MODES: readonly Mode[] = ['snippet', 'project'];

export interface Modes {
  /** Switches to the project mode and opens a drop there: folders, zips, several files. */
  openProject(drop: Drop): void;
  /**
   * Calls `then` once the file mode shows: at once, or the first time its tab is picked, when the
   * page opens on the project mode.
   */
  whenFileShows(then: () => void): void;
}

export function mountModes(strings: Strings, services: PageServices): Modes {
  const tabs = MODES.map((mode) => byId(`tab-${mode}`, HTMLButtonElement));
  const projectPanel = byId('panel-project', HTMLElement);
  const languageLink = document.querySelector<HTMLAnchorElement>('.lang-switch');
  let projectCode: Promise<typeof import('./project.ts')> | undefined;
  /** The project mode once it is on the page; undefined until then, or after it failed to load. */
  let projectMode: Promise<ProjectMode> | undefined;
  let shown: Mode = 'snippet';
  /** What waits for the file mode to show. */
  let waiting: (() => void)[] = [];
  /** Starts loading the project mode, once: on the way to its tab, so it is there on arrival. */
  const loadProject = () =>
    (projectCode ??= import('./project.ts').catch((error: unknown) => {
      projectCode = undefined;
      throw error;
    }));
  const mountProject = (): Promise<ProjectMode> => {
    projectMode ??= loadProject().then(
      (code) => {
        projectPanel.replaceChildren();
        return code.mountProject(projectPanel, strings, services.project);
      },
      (error: unknown) => {
        // Offline, or a new version replaced the files: say so, and try again next time.
        projectMode = undefined;
        projectPanel.textContent = strings.broken;
        throw error;
      },
    );
    return projectMode;
  };

  const modeTabs = mountTabs(tabs, (index) => {
    const mode = MODES[index] as Mode;
    shown = mode;
    if (mode === 'snippet') {
      const now = waiting;
      waiting = [];
      for (const then of now) then();
    }
    const hash = mode === 'project' ? '#project' : '';
    if (location.hash !== hash)
      history.replaceState(null, '', `${location.pathname}${location.search}${hash}`);
    if (languageLink) languageLink.hash = hash;
    if (mode === 'project') void mountProject().catch(() => {});
  });
  tabs[1]?.addEventListener('pointerenter', () => void loadProject().catch(() => {}));

  // Also when the hash changes with the page open, as a link to #project on the page does.
  const fromHash = () => modeTabs.select(location.hash === '#project' ? 1 : 0);
  addEventListener('hashchange', fromHash);
  if (location.hash === '#project') fromHash();

  return {
    openProject(drop) {
      modeTabs.select(1);
      mountProject().then(
        (project) => project.open(drop),
        () => {},
      );
    },
    whenFileShows(then) {
      if (shown === 'snippet') then();
      else waiting.push(then);
    },
  };
}
