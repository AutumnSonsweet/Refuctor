/**
 * A Vite app laid out as `npm create vite` lays out its React template, in plain TypeScript: a
 * tsconfig.json that only points at tsconfig.app.json for src/ and tsconfig.node.json for
 * vite.config.ts, each with the template's lint options, which make tsc refuse names nobody
 * reads, and `moduleDetection: force`, which makes a file without imports a module all the same.
 * src/banner.ts is such a file, loaded for what it does. Type-checks with tsc as it is.
 */
import type { ProjectFile } from '../../src/engine/types.ts';

/** The template's options, as tsconfig.app.json and tsconfig.node.json both write them. */
const SHARED = `    "module": "ESNext",
    "skipLibCheck": true,

    /* Bundler mode */
    "moduleResolution": "bundler",
    "allowImportingTsExtensions": true,
    "verbatimModuleSyntax": true,
    "moduleDetection": "force",
    "noEmit": true,

    /* Linting */
    "strict": true,
    "noUnusedLocals": true,
    "noUnusedParameters": true,
    "erasableSyntaxOnly": true,
    "noFallthroughCasesInSwitch": true,
    "noUncheckedSideEffectImports": true`;

export const VITE: readonly ProjectFile[] = [
  {
    path: 'package.json',
    code: `${JSON.stringify(
      {
        name: 'vite-ts-app',
        private: true,
        version: '0.0.0',
        type: 'module',
        scripts: { dev: 'vite', build: 'tsc -b && vite build', preview: 'vite preview' },
      },
      null,
      2,
    )}\n`,
  },
  {
    path: 'index.html',
    code: `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <title>Vite + TS</title>
  </head>
  <body>
    <div id="app"></div>
    <script type="module" src="/src/main.ts"></script>
  </body>
</html>
`,
  },
  {
    path: 'tsconfig.json',
    code: `{
  "files": [],
  "references": [
    { "path": "./tsconfig.app.json" },
    { "path": "./tsconfig.node.json" }
  ]
}
`,
  },
  {
    path: 'tsconfig.app.json',
    code: `{
  "compilerOptions": {
    "tsBuildInfoFile": "./node_modules/.tmp/tsconfig.app.tsbuildinfo",
    "target": "ES2022",
    "useDefineForClassFields": true,
    "lib": ["ES2022", "DOM", "DOM.Iterable"],
${SHARED}
  },
  "include": ["src"]
}
`,
  },
  {
    path: 'tsconfig.node.json',
    code: `{
  "compilerOptions": {
    "tsBuildInfoFile": "./node_modules/.tmp/tsconfig.node.tsbuildinfo",
    "target": "ES2023",
    "lib": ["ES2023"],
${SHARED}
  },
  "include": ["vite.config.ts"]
}
`,
  },
  {
    // The template's defineConfig and React plugin come from packages the tests do not have.
    path: 'vite.config.ts',
    code: `export default {
  server: { port: 5173 },
};
`,
  },
  { path: 'src/env.d.ts', code: `declare module '*.css';\n` },
  { path: 'src/style.css', code: `#app {\n  font-family: system-ui, sans-serif;\n}\n` },
  {
    path: 'src/main.ts',
    code: `import './style.css';
import './banner.ts';
import { setupCounter } from './counter.ts';
import { renderTodos } from './todos/render.ts';
import { addTodo, loadTodos } from './todos/store.ts';

const app = document.querySelector<HTMLDivElement>('#app');
if (app) {
  app.innerHTML = \`
  <div>
    <h1>Vite + TypeScript</h1>
    <button id="counter" type="button"></button>
    <ul id="todos"></ul>
  </div>
\`;
  setupCounter(app.querySelector<HTMLButtonElement>('#counter')!);
  const todos = addTodo(loadTodos(), 'Write the docs');
  renderTodos(app.querySelector<HTMLUListElement>('#todos')!, todos);
}
`,
  },
  {
    path: 'src/counter.ts',
    code: `export function setupCounter(element: HTMLButtonElement) {
  let counter = 0;
  const setCounter = (count: number) => {
    counter = count;
    element.innerHTML = \`count is \${counter}\`;
  };
  element.addEventListener('click', () => setCounter(counter + 1));
  setCounter(0);
}
`,
  },
  {
    path: 'src/banner.ts',
    code: `function stamp(when: Date): string {
  return when.toISOString().slice(0, 10);
}

function greeting(name: string, when: Date): string {
  return \`\${name} built on \${stamp(when)}\`;
}

console.info(greeting('vite-ts-app', new Date()));
`,
  },
  {
    path: 'src/format.ts',
    code: `export function formatCount(count: number, noun: string): string {
  return \`\${count} \${count === 1 ? noun : plural(noun)}\`;
}

function plural(noun: string): string {
  return noun.endsWith('s') ? \`\${noun}es\` : \`\${noun}s\`;
}

export function formatDate(date: Date, locale = 'en-US'): string {
  return date.toLocaleDateString(locale, { year: 'numeric', month: 'short', day: 'numeric' });
}
`,
  },
  {
    path: 'src/todos/types.ts',
    code: `export interface Todo {
  id: number;
  title: string;
  done: boolean;
}

export type Filter = 'all' | 'open' | 'done';
`,
  },
  {
    path: 'src/todos/store.ts',
    code: `import type { Filter, Todo } from './types.ts';

const KEY = 'todos';

function isTodo(value: unknown): value is Todo {
  return typeof value === 'object' && value !== null && 'id' in value && 'title' in value;
}

function parseTodos(text: string | null): Todo[] {
  if (!text) return [];
  try {
    const data: unknown = JSON.parse(text);
    return Array.isArray(data) ? data.filter(isTodo) : [];
  } catch {
    return [];
  }
}

export function loadTodos(): Todo[] {
  return parseTodos(localStorage.getItem(KEY));
}

export function saveTodos(todos: readonly Todo[]): void {
  localStorage.setItem(KEY, JSON.stringify(todos));
}

export function addTodo(todos: readonly Todo[], title: string): Todo[] {
  const id = todos.reduce((max, todo) => Math.max(max, todo.id), 0) + 1;
  return [...todos, { id, title: title.trim(), done: false }];
}

export function toggleTodo(todos: readonly Todo[], id: number): Todo[] {
  return todos.map((todo) => (todo.id === id ? { ...todo, done: !todo.done } : todo));
}

export function visible(todos: readonly Todo[], filter: Filter): Todo[] {
  switch (filter) {
    case 'open':
      return todos.filter((todo) => !todo.done);
    case 'done':
      return todos.filter((todo) => todo.done);
    default:
      return [...todos];
  }
}
`,
  },
  {
    path: 'src/todos/render.ts',
    code: `import { formatCount } from '../format.ts';
import { visible } from './store.ts';
import type { Todo } from './types.ts';

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function itemHtml(todo: Todo): string {
  const mark = todo.done ? '[x]' : '[ ]';
  return \`<li data-id="\${todo.id}">\${mark} \${escapeHtml(todo.title)}</li>\`;
}

export function renderTodos(list: HTMLUListElement, todos: readonly Todo[]): void {
  const left = visible(todos, 'open').length;
  list.innerHTML = todos.map(itemHtml).join('') + \`<li>\${formatCount(left, 'task')} left</li>\`;
}
`,
  },
];
