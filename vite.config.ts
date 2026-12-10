import { createReadStream, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, extname, join, resolve } from 'node:path';
import * as babelTypes from '@babel/types';
import { defineConfig, type Plugin } from 'vite';
import { PYODIDE_FILES, PYODIDE_FOLDER, PYODIDE_VERSION } from './src/workers/pyodide.ts';

/** The icon, a swirl of a cartoon poop: the favicon, and the mark beside the name. */
const ICON = readFileSync(resolve(import.meta.dirname, 'src/brand/icon.svg'), 'utf8').trim();

/**
 * What the built pages may load: their own scripts, styles and workers, and nothing else, so that
 * markup that got into the page by some mistake could not run anything. Styles set in markup
 * stay, as the code view and the diff size their blocks by them; the favicon is a data URL. The
 * workers are not under it: each takes its own from its response, and the sandboxes import the
 * code under test from blob URLs. The dev server's styles come inline, so it goes without.
 */
const CONTENT_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "style-src-attr 'unsafe-inline'",
  "img-src 'self' data:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
].join('; ');

/** Writes the icon and, in the build, the content policy into both pages, and drops comments meant for the linter. */
function headHtml(): Plugin {
  return {
    name: 'refuctor-head',
    transformIndexHtml: {
      order: 'pre',
      handler: (html, { server }) =>
        html
          .replace(
            '<!--rf:head-->',
            [
              server
                ? ''
                : `<meta http-equiv="Content-Security-Policy" content="${CONTENT_POLICY}" />\n    `,
              `<link rel="icon" href="data:image/svg+xml,${encodeURIComponent(ICON)}" type="image/svg+xml" />`,
            ].join(''),
          )
          .replace('<!--rf:mark-->', ICON.replace('<svg ', '<svg class="brand-mark" '))
          .replace(/\n\s*<!-- biome-ignore [^>]*-->/g, ''),
    },
  };
}

/**
 * Pyodide, for the tests of Python code on the page: copied from node_modules into the build under
 * a folder named after its release, with the notice of its licences, and served from node_modules
 * by the dev server.
 */
function pyodide(): Plugin {
  const from = dirname(createRequire(import.meta.url).resolve('pyodide/package.json'));
  const types: Record<string, string> = {
    '.mjs': 'text/javascript',
    '.wasm': 'application/wasm',
    '.zip': 'application/zip',
  };
  return {
    name: 'refuctor-pyodide',
    buildStart() {
      const { version } = JSON.parse(readFileSync(join(from, 'package.json'), 'utf8'));
      if (version !== PYODIDE_VERSION)
        this.error(`node_modules has Pyodide ${version}; the page expects ${PYODIDE_VERSION}`);
    },
    generateBundle() {
      for (const file of PYODIDE_FILES)
        this.emitFile({
          type: 'asset',
          fileName: `${PYODIDE_FOLDER}${file}`,
          source: readFileSync(join(from, file)),
        });
      // The notices of what the site holds of other projects go with it: at its root, and beside
      // Pyodide's files, which are copied as they are. The page does not link to them.
      const notices = readFileSync(resolve(import.meta.dirname, 'THIRD_PARTY_NOTICES.md'));
      for (const fileName of ['THIRD_PARTY_NOTICES.md', `${PYODIDE_FOLDER}THIRD_PARTY_NOTICES.md`])
        this.emitFile({ type: 'asset', fileName, source: notices });
    },
    configureServer(server) {
      server.middlewares.use(`${BASE}${PYODIDE_FOLDER}`, (request, response, next) => {
        const file = PYODIDE_FILES.find((name) => request.url === `/${name}`);
        if (!file) return next();
        response.setHeader('Content-Type', types[extname(file)] ?? 'application/octet-stream');
        createReadStream(join(from, file)).pipe(response);
      });
    },
  };
}

/**
 * Lets the engine worker leave out what of @babel/types the engine never calls, about 17 KB
 * gzipped of builders and asserts. Babel's own packages take what they need from it as
 * `const { a, b: c } = _t`, and @babel/traverse looks its `isX` checks up by name, so the bundler
 * has to keep all of it. Rewritten as `const a = _t.a` and a table of the `isX` checks, they name
 * what they use. The build fails when the code is not what this expects, as after an update of
 * Babel, rather than growing again unseen.
 */
function babelTypesByName(): Plugin {
  const exported = babelTypes as unknown as Record<string, unknown>;
  const checks = babelTypes.TYPES.map((type) => `is${type}`).filter(
    (name) => typeof exported[name] === 'function',
  );
  const lookup = 'const fn = _t[typeKey];';
  const loop = 'for (const type of _t.TYPES) {';
  return {
    name: 'refuctor-babel-types-by-name',
    transform(code, id) {
      const name = /@babel[\\/](traverse|generator|template)[\\/]lib[\\/]index\.js$/.exec(id)?.[1];
      if (!name) return undefined;
      let out = code.replace(/^const \{([^}]*)\} = _t;$/gm, (_, list: string) =>
        list
          .split(',')
          .map((entry) => entry.trim())
          .filter(Boolean)
          .map((entry) => {
            const [key = '', as = key] = entry.split(/\s*:\s*/);
            if (!/^[\w$]+$/.test(key) || !/^[\w$]+$/.test(as))
              this.error(`@babel/${name}: cannot rewrite "${entry}"`);
            return `const ${as} = _t.${key};`;
          })
          .join('\n'),
      );
      if (name === 'traverse') {
        if (!out.includes(lookup) || !out.includes(loop))
          this.error('@babel/traverse no longer looks its isX checks up as expected');
        const table = checks.map((check) => `${check}: _t.${check}`).join(', ');
        out = out
          .replace(loop, `const isChecks = { ${table} };\n${loop}`)
          .replace(lookup, 'const fn = isChecks[typeKey];');
      }
      // Left: the import, and names read off it.
      if ((out.match(/(?<![\w$])_t(?![\w$.])/g) ?? []).length !== 1)
        this.error(`@babel/${name} still uses @babel/types as a whole`);
      return { code: out, map: null };
    },
  };
}

/** Where the site lives: https://autumnsonsweet.github.io/Refuctor/ (Chinese) and en/ (English). */
export const BASE = '/Refuctor/';
/** The port for `npm run dev` and `npm run preview`. */
export const DEV_PORT = 5179;

export default defineConfig({
  base: BASE,
  appType: 'mpa',
  plugins: [headHtml(), pyodide()],
  // The sandbox imports the user's code as a module, so workers must be modules too.
  worker: {
    format: 'es',
    plugins: () => [babelTypesByName()],
    rolldownOptions: {
      // Each engine that loads on its own is named after its language, python-snippet-….js and
      // go-snippet-….js, and what they share, web-tree-sitter with it, tree-sitter-….js, so that
      // each has its size budget (scripts/size.mjs).
      output: {
        chunkFileNames: (chunk) => {
          const id = chunk.facadeModuleId ?? '';
          const language = /[\\/]engine[\\/](\w+)[\\/]snippet\.ts$/.exec(id)?.[1];
          if (!language && chunk.moduleIds.some((m) => /[\\/]web-tree-sitter[\\/]/.test(m)))
            return 'assets/tree-sitter-[hash].js';
          return `assets/${language ? `${language}-` : ''}[name]-[hash].js`;
        },
      },
    },
  },
  build: {
    // Module workers need Safari 15, Chrome 80 and Firefox 114; these targets sit a little above.
    target: ['es2022', 'safari16', 'chrome100', 'firefox115', 'edge100'],
    cssTarget: ['safari16', 'chrome100', 'firefox115', 'edge100'],
    rolldownOptions: {
      // web-tree-sitter ships Node branches (fs, path) and emscripten's evals. Neither runs in
      // the browser build, so their warnings are noise.
      onLog(level, log, handler) {
        if (/web-tree-sitter/.test(`${log.id ?? ''} ${log.message}`)) return;
        handler(level, log);
      },
      input: {
        zh: resolve(import.meta.dirname, 'index.html'),
        en: resolve(import.meta.dirname, 'en/index.html'),
      },
      output: {
        // What both pages share goes by one name, app-….js and app-….css, not by whichever of
        // its modules the bundler picks: the app and what it imports, the examples, the styles,
        // what the two languages' words share, and Vite's modulepreload for Safari 16.
        codeSplitting: {
          groups: [
            {
              name: 'app',
              test: /[\\/]src[\\/](ui[\\/]app\.ts|examples[\\/]page\.ts|ui[\\/]strings[\\/]known\.ts|styles[\\/]base\.css)$|vite[\\/]modulepreload-polyfill/,
            },
          ],
        },
      },
    },
  },
  server: { port: DEV_PORT, strictPort: true },
  preview: { port: DEV_PORT, strictPort: true },
});
