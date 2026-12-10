import { createRequire } from 'node:module';
import vm from 'node:vm';
import {
  COMMONJS_PARAMETERS,
  commonJsBody,
  commonJsEntries,
  type Realm,
} from '../../src/verify/run.ts';
import type { Loading } from '../../src/verify/types.ts';

let nonce = 0;

/**
 * A realm for Node tests. Modules load from data: URLs (a fresh instance each time, thanks to a
 * nonce); CommonJS runs in a function of its own each time; scripts run in a fresh vm context,
 * so their globals do not leak between runs.
 */
export function nodeRealm(mode: Loading): Realm {
  if (mode === 'commonjs') {
    return {
      global: globalThis,
      async load(code, _mode, names) {
        const commonjs = { exports: {} };
        const run = vm.compileFunction(commonJsBody(code, names), COMMONJS_PARAMETERS);
        const require = createRequire(import.meta.url);
        const initial = commonjs.exports;
        const args = [initial, require, commonjs, '/input.js', '/'];
        const topLevel = run.apply(initial, args) as Record<string, unknown>;
        return commonJsEntries(commonjs.exports, initial, topLevel);
      },
    };
  }
  if (mode === 'module') {
    return {
      global: globalThis,
      async load(code) {
        const url = `data:text/javascript;charset=utf-8,${encodeURIComponent(`${code}\n//${nonce++}`)}`;
        return (await import(/* @vite-ignore */ url)) as Record<string, unknown>;
      },
    };
  }
  const quiet = () => {};
  const context = vm.createContext({
    console: { log: quiet, info: quiet, warn: quiet, error: quiet, debug: quiet, trace: quiet },
  });
  return {
    global: vm.runInContext('globalThis', context) as typeof globalThis,
    async load(code, _mode, names) {
      vm.runInContext(code, context);
      const api: Record<string, unknown> = {};
      for (const name of names) {
        api[name] = vm.runInContext(`typeof ${name} === 'function' ? ${name} : undefined`, context);
      }
      return api;
    },
  };
}
