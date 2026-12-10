import type { ProjectFile } from '../../src/engine/index.ts';

/**
 * A small Python project in the src layout: a package whose modules import each other, one of
 * them with a star, unittest tests that patch a function by its dotted name and replace another
 * by assigning to the module, a conftest.py and a setup.py that tools run by name, and files
 * that are not Python.
 */
export const PYSHOP: readonly ProjectFile[] = [
  {
    path: 'pyproject.toml',
    code: `[project]
name = "pyshop"
version = "0.1.0"

[tool.setuptools.packages.find]
where = ["src"]
`,
  },
  { path: 'README.md', code: '# pyshop\n\nAdds up a basket: `pyshop.receipt([1, 2])`.\n' },
  { path: 'setup.py', code: 'from setuptools import setup\n\nsetup()\n' },
  {
    path: 'src/pyshop/__init__.py',
    code: `"""Adds up a basket."""
from .cart import receipt, count

__all__ = ["receipt", "count"]
`,
  },
  {
    path: 'src/pyshop/money.py',
    code: `RATE = 0.1


def tax(amount):
    return round(amount * RATE, 2)


def with_tax(amount):
    total = amount
    total += tax(amount)
    return round(total, 2)


def label(amount):
    if amount < 0:
        return "refund " + str(-amount)
    return "pay " + str(amount)
`,
  },
  {
    path: 'src/pyshop/codes.py',
    code: `CODES = {"HALF": 0.5, "TEN": 0.1}


def discount(amount, code):
    rate = CODES.get(code, 0)
    return round(amount * rate, 2)


def known(code):
    return code in CODES
`,
  },
  {
    path: 'src/pyshop/cart.py',
    code: `from .codes import *
from .money import label, with_tax


def total(items):
    n = 0
    for item in items:
        if not isinstance(item, (int, float)):
            continue
        n += item
    return n


def count(items):
    found = 0
    for item in items or []:
        if isinstance(item, (int, float)):
            found += 1
    return found


def receipt(items, code=None):
    if not isinstance(items, list):
        return label(0)
    amount = total(items)
    if code is not None and known(code):
        amount -= discount(amount, code)
    return label(with_tax(amount))
`,
  },
  {
    path: 'src/pyshop/report.py',
    code: `import json

from . import money


def summary(items):
    lines = []
    for item in items:
        lines.append(money.label(item))
    return json.dumps({"lines": lines, "count": len(lines)})


if __name__ == "__main__":
    print(summary([1, 2, 3]))
`,
  },
  { path: 'tests/__init__.py', code: '' },
  {
    path: 'tests/conftest.py',
    code: `import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent / "src"))
`,
  },
  {
    path: 'tests/test_cart.py',
    code: `import unittest
from unittest import mock

from pyshop import cart, money, receipt
from pyshop.report import summary


class CartTest(unittest.TestCase):
    def test_receipt(self):
        self.assertEqual(receipt([10, 20]), "pay 33.0")
        self.assertEqual(receipt([10, 20], "HALF"), "pay 16.5")
        self.assertEqual(receipt("nothing"), "pay 0")

    def test_total_is_patched_by_name(self):
        with mock.patch("pyshop.cart.total", return_value=100):
            self.assertEqual(receipt([1]), "pay 110.0")

    def test_tax_is_replaced_on_the_module(self):
        old = money.tax
        money.tax = lambda amount: 0
        try:
            self.assertEqual(money.with_tax(10), 10)
        finally:
            money.tax = old

    def test_summary(self):
        self.assertEqual(summary([1, -2]), '{"lines": ["pay 1", "refund 2"], "count": 2}')

    def test_count(self):
        self.assertEqual(cart.count([1, "x", 2.5, None]), 2)


if __name__ == "__main__":
    unittest.main()
`,
  },
];

/**
 * The shop as an application: no config packages it for others to install, so nothing outside
 * imports its modules by name, and they may move.
 */
export const PYSHOP_APP: readonly ProjectFile[] = PYSHOP.filter(
  (f) => f.path !== 'pyproject.toml' && f.path !== 'setup.py',
);
