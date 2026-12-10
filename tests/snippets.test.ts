import { beforeAll, expect, it } from 'vitest';
import { claimsGo } from '../src/engine/go/claims.ts';
import { claimsPython } from '../src/engine/python/claims.ts';
import { EXAMPLES } from '../src/examples/index.ts';
import { LANGUAGE_IDS } from '../src/languages.ts';
import { detectLanguage, identifyCode, locateEngineWasm } from '../src/snippets.ts';
import { engineWasmPath } from './helpers/wasm.ts';

beforeAll(() => locateEngineWasm(engineWasmPath));

it('reads every example as the language it is in', async () => {
  for (const language of LANGUAGE_IDS) {
    for (const example of EXAMPLES[language])
      expect(await detectLanguage(example.code), example.id).toBe(language);
  }
});

it('reads short Python as Python, though JavaScript reads it too', async () => {
  expect(await detectLanguage('print("Hello, World!")\n')).toBe('python');
  expect(await detectLanguage('#!/usr/bin/env python3\nx = 1\n')).toBe('python');
  expect(await detectLanguage('import os\nx = os.getcwd()\n')).toBe('python');
  expect(await detectLanguage('def f(x):\n    return x\n')).toBe('python');
});

it('reads code with no sign of Python as the first other language that reads it', async () => {
  expect(await detectLanguage('x = 1\n')).toBe('javascript');
  expect(await detectLanguage('let n: number = 1;\n')).toBe('typescript');
  expect(await detectLanguage('def f(:\n')).toBeUndefined();
});

it('sees no sign of Python in JavaScript or TypeScript, broken or whole', () => {
  for (const language of ['javascript', 'typescript'] as const) {
    for (const example of EXAMPLES[language])
      expect(claimsPython(example.code), example.id).toBe(false);
  }
  for (const code of [
    'function f( {',
    'if (a) {\n  b();\n} else {\n  c();\n}',
    'for (const x of xs) console.log(x);',
    'import fs from "node:fs";',
    "import { readFile } from 'node:fs';",
    'class A extends B {}',
    'switch (x) {\n  case 1:\n    break;\n  default:\n}',
    'const o = { if: 1, else: 2 };',
    'label:\nfor (;;) break label;',
  ])
    expect(claimsPython(code), code).toBe(false);
});

it('reads Go as Go where it starts with its package clause, comments before it or not', async () => {
  const main = 'package main\n\nfunc main() {}\n';
  expect(await detectLanguage(main)).toBe('go');
  expect(await detectLanguage(`// Command hello.\n/* says hi */\n${main}`)).toBe('go');
  expect(await detectLanguage(`\uFEFF${main}`)).toBe('go');
  expect(await detectLanguage('package 名字\n')).toBe('go');
  // Go without its package clause is no Go the engine reads, and broken Go is none at all.
  expect(await detectLanguage('func main() {}\n')).toBeUndefined();
  expect(await detectLanguage('package main\n\nfunc main( {\n')).toBeUndefined();
});

it('sees the sign of Go in no other language', () => {
  for (const language of ['javascript', 'typescript', 'python'] as const) {
    for (const example of EXAMPLES[language])
      expect(claimsGo(example.code), example.id).toBe(false);
  }
  for (const code of [
    'package = 1;',
    'packages main',
    'const pkg = "package main";',
    '# package main',
    '/* unclosed package main',
    'x = 1\npackage main',
  ])
    expect(claimsGo(code), code).toBe(false);
});

it('tells code no language reads by the language it looks like, done here or not', async () => {
  expect(await identifyCode('def f(x):\n    return x\n')).toEqual({
    kind: 'reads',
    language: 'python',
  });
  expect(await identifyCode('import os\n\ndef f(:\n    return 1\n')).toEqual({
    kind: 'looks',
    language: 'python',
  });
  expect(await identifyCode('package main\n\nfunc main( {\n')).toEqual({
    kind: 'looks',
    language: 'go',
  });
  const others: [string, string][] = [
    ['JSON', '{ "name": "shop", "items": [1, 2] }\n'],
    ['Rust', 'fn main() {\n    let mut total = 0;\n    println!("{}", total);\n}\n'],
    ['Rust', 'use std::io;\n\npub fn read() -> String {\n    String::new()\n}\n'],
    ['C/C++', '#include <iostream>\nint main() { std::cout << 1; }\n'],
    ['C/C++', '#include <stdio.h>\nint main() { return 0; }'],
    ['C#', 'using System;\nclass A { static void Main() { Console.WriteLine(1); } }\n'],
    ['PHP', '<?php\necho "hi";\n'],
    // A package clause, as Go has, but Java's.
    [
      'Java',
      'package shop;\n\npublic class Cart {\n  public static void main(String[] args) {\n    System.out.println(1);\n  }\n}\n',
    ],
  ];
  for (const [name, code] of others)
    expect(await identifyCode(code), code).toEqual({ kind: 'other', name });
  expect(await identifyCode('function f( {\n')).toEqual({ kind: 'unknown' });
});

it('takes no broken example of a language done here for one that is not', async () => {
  for (const language of LANGUAGE_IDS) {
    for (const example of EXAMPLES[language]) {
      const found = await identifyCode(`${example.code}\n)(\n`);
      expect(found.kind, example.id).not.toBe('other');
    }
  }
});
