/**
 * The Python examples, with the calls their tests make: the page loads them the first time one is
 * picked, and takes their ids and titles from the menu.
 */
import { PYTHON_MENU, type PythonExampleId } from './python-menu.ts';
import type { Example } from './types.ts';

/** An example without what the menu says of it. */
type Body = Omit<Example, 'id' | 'title'>;

const reportCard: Body = {
  code: `import json

PASS_MARK = 60


def letter(score):
    if score >= 90:
        return "A"
    elif score >= 80:
        return "B"
    elif score >= 70:
        return "C"
    elif score >= PASS_MARK:
        return "D"
    return "F"


def average(scores):
    if not scores:
        return 0.0
    return round(sum(scores) / len(scores), 1)


def report(name, scores):
    passed = [s for s in scores if s >= PASS_MARK]
    mean = average(scores)
    grade = letter(mean)
    summary = {"name": name, "average": mean, "grade": grade, "passed": len(passed)}
    return json.dumps(summary, ensure_ascii=False)


def honor_roll(students):
    names = []
    for name in sorted(students):
        grade = letter(average(students[name]))
        if grade == "A":
            names.append(f"{name} ({grade})")
    return names
`,
  cases: [
    { call: 'letter', args: [95], expect: { returns: 'A' } },
    { call: 'letter', args: [60], expect: { returns: 'D' } },
    { call: 'letter', args: [12], expect: { returns: 'F' } },
    { call: 'average', args: [[]], expect: { returns: 0 } },
    { call: 'average', args: [[90, 85, 77]], expect: { returns: 84 } },
    {
      call: 'report',
      args: ['小明', [90, 55, 70]],
      expect: { returns: '{"name": "小明", "average": 71.7, "grade": "C", "passed": 2}' },
    },
    {
      call: 'honor_roll',
      args: [{ Bob: [95, 91], Amy: [99, 93], Cid: [70] }],
      expect: { returns: ['Amy (A)', 'Bob (A)'] },
    },
  ],
};

const cart: Body = {
  code: `FREE_SHIPPING = 99
RATES = {"CN": 8, "US": 25}


def subtotal(items):
    return sum(item["price"] * item["qty"] for item in items)


def discount(total, coupon):
    if not coupon:
        return 0
    if coupon["type"] == "percent":
        return total * coupon["value"] / 100
    if coupon["type"] == "fixed":
        return min(coupon["value"], total)
    return 0


def shipping(total, country):
    if total >= FREE_SHIPPING:
        return 0
    return RATES.get(country, 25)


def checkout(items, coupon=None, country="CN"):
    base = subtotal(items)
    off = discount(base, coupon)
    ship = shipping(base - off, country)
    return {"base": base, "off": off, "ship": ship, "total": base - off + ship}
`,
  cases: [
    { call: 'subtotal', args: [[]], expect: { returns: 0 } },
    {
      call: 'subtotal',
      args: [
        [
          { price: 10, qty: 3 },
          { price: 2.5, qty: 2 },
        ],
      ],
      expect: { returns: 35 },
    },
    { call: 'discount', args: [200, null], expect: { returns: 0 } },
    { call: 'discount', args: [200, { type: 'percent', value: 15 }], expect: { returns: 30 } },
    { call: 'discount', args: [20, { type: 'fixed', value: 50 }], expect: { returns: 20 } },
    { call: 'shipping', args: [120, 'US'], expect: { returns: 0 } },
    { call: 'shipping', args: [50, 'CN'], expect: { returns: 8 } },
    { call: 'shipping', args: [50, 'JP'], expect: { returns: 25 } },
    {
      call: 'checkout',
      args: [[{ price: 40, qty: 2 }], { type: 'fixed', value: 10 }, 'CN'],
      expect: { returns: { base: 80, off: 10, ship: 8, total: 78 } },
    },
    { call: 'subtotal', args: [null], expect: { throws: 'TypeError' } },
  ],
};

const wordCount: Body = {
  code: `def words(text):
    return [w.strip(".,!?;:").lower() for w in text.split()]


def count_words(text):
    counts = {}
    for word in words(text):
        if word:
            counts[word] = counts.get(word, 0) + 1
    return counts


def top_words(text, n=3):
    counts = count_words(text)
    ranked = sorted(counts, key=lambda word: (-counts[word], word))
    return ranked[:n]
`,
  cases: [
    {
      call: 'words',
      args: ['Hello, hello world!'],
      expect: { returns: ['hello', 'hello', 'world'] },
    },
    { call: 'count_words', args: [''], expect: { returns: {} } },
    { call: 'count_words', args: ['a b a'], expect: { returns: { a: 2, b: 1 } } },
    {
      call: 'top_words',
      args: ['the cat and the hat and the bat', 2],
      expect: { returns: ['the', 'and'] },
    },
  ],
};

const fizzBuzz: Body = {
  code: `def fizzbuzz(n):
    out = []
    for i in range(1, n + 1):
        if i % 15 == 0:
            out.append("FizzBuzz")
        elif i % 3 == 0:
            out.append("Fizz")
        elif i % 5 == 0:
            out.append("Buzz")
        else:
            out.append(str(i))
    return out
`,
  cases: [
    { call: 'fizzbuzz', args: [0], expect: { returns: [] } },
    { call: 'fizzbuzz', args: [5], expect: { returns: ['1', '2', 'Fizz', '4', 'Buzz'] } },
    {
      call: 'fizzbuzz',
      args: [15],
      expect: {
        returns: [
          '1',
          '2',
          'Fizz',
          '4',
          'Buzz',
          'Fizz',
          '7',
          '8',
          'Fizz',
          'Buzz',
          '11',
          'Fizz',
          '13',
          '14',
          'FizzBuzz',
        ],
      },
    },
  ],
};

const forecast: Body = {
  code: `FREEZING = 0


def to_fahrenheit(celsius):
    return celsius * 9 / 5 + 32


def describe(celsius):
    if celsius <= FREEZING:
        return "freezing"
    if celsius < 15:
        return "cold"
    if celsius < 25:
        return "mild"
    return "hot"


def forecast(days):
    lines = []
    for i, celsius in enumerate(days):
        lines.append("day {}: {} ({:.0f}F)".format(i + 1, describe(celsius), to_fahrenheit(celsius)))
    return lines
`,
  cases: [
    { call: 'to_fahrenheit', args: [100], expect: { returns: 212 } },
    { call: 'to_fahrenheit', args: [-40], expect: { returns: -40 } },
    { call: 'describe', args: [-3], expect: { returns: 'freezing' } },
    { call: 'describe', args: [20], expect: { returns: 'mild' } },
    {
      call: 'forecast',
      args: [[31, 10]],
      expect: { returns: ['day 1: hot (88F)', 'day 2: cold (50F)'] },
    },
  ],
};

const hello: Body = {
  code: `def greet(name):
    return f"Hello, {name}!"


if __name__ == "__main__":
    print(greet("Python"))
`,
  cases: [
    { call: 'greet', args: ['World'], expect: { returns: 'Hello, World!' } },
    { call: 'greet', args: [''], expect: { returns: 'Hello, !' } },
  ],
};

const BODIES: Readonly<Record<PythonExampleId, Body>> = {
  'report-card': reportCard,
  cart,
  'word-count': wordCount,
  fizzbuzz: fizzBuzz,
  temperature: forecast,
  hello,
};

export const PYTHON_EXAMPLES: readonly Example[] = PYTHON_MENU.map((entry) => ({
  ...entry,
  ...BODIES[entry.id],
}));
