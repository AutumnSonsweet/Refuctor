/**
 * The tests that need Go or CPython skip on a machine without them. Where
 * REFUCTOR_TOOLCHAINS=required, as on CI, this one fails instead, so that none of them is
 * skipped unseen.
 */
import { expect, it } from 'vitest';
import { go } from './helpers/go.ts';
import { python } from './helpers/python.ts';

it.runIf(process.env.REFUCTOR_TOOLCHAINS === 'required')(
  'finds Go and CPython 3.10 or later, which the tests that need them would skip without',
  () => {
    expect(go, 'REFUCTOR_GO and REFUCTOR_GO_DATA').toBeTruthy();
    expect(python, 'python3 on the PATH').toBeTruthy();
  },
);
