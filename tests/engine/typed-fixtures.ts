/**
 * TypeScript that tempts a careless transform: into breaking its types, where a value and a type
 * share a name, or where TypeScript's own constructs hide uses Babel's scopes cannot see. Each
 * one type-checks with --strict and runs once its types are stripped.
 */
export const TYPED: Record<string, string> = {
  typeofValue: `const LIMITS = { low: 1, high: 10 };

export function clamp(n: number, limits: typeof LIMITS = LIMITS): number {
  if (n < limits.low) return limits.low;
  if (n > limits.high) return limits.high;
  return n;
}`,
  classAsType: `class Point {
  constructor(public x: number, public y: number) {}
  plus(other: Point): Point {
    return new Point(this.x + other.x, this.y + other.y);
  }
}

export function walk(steps: number): number {
  let at: Point = new Point(0, 0);
  for (let i = 0; i < steps; i++) at = at.plus(new Point(1, 2));
  return at.x * 100 + at.y;
}`,
  predicates: `function isText(value: unknown): value is string {
  return typeof value === 'string';
}

function isPresent(value: number | undefined) {
  return value !== undefined;
}

export function longest(values: unknown[]): number {
  let best = 0;
  for (const value of values) {
    if (isText(value) && value.length > best) best = value.length;
  }
  return best;
}

export function total(values: (number | undefined)[]): number {
  return values.filter(isPresent).reduce((sum, n) => sum + n, 0);
}`,
  enums: `enum Level {
  Low = 1,
  Mid,
  High = Mid * 2,
}

enum Unit {
  Metre = 'm',
  Mile = 'mi',
}

const Mid = 'not the member';

export function rank(level: Level): string {
  return Level[level] ?? Mid;
}

export function label(value: number, unit: Unit): string {
  return value + (unit === Unit.Mile ? ' ' + Unit.Mile : Unit.Metre);
}

export function levels(): number[] {
  return [Level.Low, Level.Mid, Level.High];
}`,
  parameterProperties: `class Account {
  history: number[] = [];
  constructor(private balance: number, readonly owner = 'nobody') {
    const balanceNote = balance > 0;
    if (balanceNote) this.history.push(balance);
  }
  pay(amount: number): number {
    this.balance -= amount;
    this.history.push(-amount);
    return this.balance;
  }
}

export function spend(start: number, costs: number[]): string {
  const balance = new Account(start, 'Ada');
  let left = start;
  for (const cost of costs) left = balance.pay(cost);
  return balance.owner + ':' + left + ':' + balance.history.length;
}`,
  overloads: `function pad(value: string, width: number): string;
function pad(value: number, width: number): string;
function pad(value: string | number, width: number): string {
  return String(value).padStart(width, '0');
}

function flip(text: string): number;
function flip(text: number): string;
function flip(text: string | number): string | number {
  if (typeof text === 'number') return String(text);
  return Number(text);
}

export function stamp(hours: number, minutes: number): string {
  return pad(hours, 2) + ':' + pad(String(minutes), 2) + '/' + flip('7').toFixed(1) + flip(8).length;
}`,
  generics: `function first<T>(items: readonly T[], fallback: T): T {
  return items.length > 0 ? (items[0] as T) : fallback;
}

function pluck<T, K extends keyof T>(items: T[], key: K): T[K][] {
  return items.map((item) => item[key]);
}

class Stack<T> {
  private items: T[] = [];
  push(item: T): this {
    this.items.push(item);
    return this;
  }
  pop(): T | undefined {
    return this.items.pop();
  }
}

export function names(people: { name: string; age: number }[]): string {
  const stack = new Stack<string>();
  for (const name of pluck(people, 'name')) stack.push(name);
  return first(pluck(people, 'name'), '?') + '/' + (stack.pop() ?? '-');
}`,
  typeOnlyCode: `interface Shape {
  kind: 'circle' | 'square';
  size: number;
}
type Area = number;
namespace Units {
  export type Name = 'cm' | 'in';
}
declare const DEBUG: boolean | undefined;

export function area(shape: Shape, unit: Units.Name = 'cm'): string {
  const value: Area =
    shape.kind === 'circle' ? Math.PI * shape.size * shape.size : shape.size * shape.size;
  if (typeof DEBUG !== 'undefined' && DEBUG) console.log(shape);
  return value.toFixed(1) + unit;
}`,
  optionalParams: `export function greet(name?: string, punctuation = '!', ...titles: string[]): string {
  const who = name ?? 'friend';
  return titles.concat(who).join(' ') + punctuation;
}

export function scale(value: number, by?: number): number {
  let factor = 1;
  if (by !== undefined) factor = by;
  return value * factor;
}`,
  narrowing: `export function size(value: string | number | null): number {
  if (value === null) return -1;
  if (typeof value === 'string') return value.length;
  return value;
}

export function initial(name: string): string {
  if (!name) return '?';
  return name.charAt(0).toUpperCase();
}

export function describe(flag: boolean, count: number): string {
  const many = count > 1;
  if (flag && many) return 'many on';
  return flag ? 'on' : 'off';
}`,
  thisParameter: `interface Named {
  name: string;
}

function introduce(this: Named, greeting: string): string {
  return greeting + ', ' + this.name;
}

export function hello(name: string): string {
  return introduce.call({ name }, 'Hello');
}`,
  assertions: `const settings = { retries: 3, mode: 'fast' } as const;

export function retries(extra: number): number {
  const base = settings.retries satisfies number;
  const input = extra as unknown as number;
  const list: number[] | undefined = input > 0 ? [base, input] : undefined;
  return list ? list!.reduce((a, b) => a + b, 0) : base;
}`,
  abstractClasses: `abstract class Animal {
  abstract sound(): string;
  speak(times: number): string {
    return Array.from({ length: times }, () => this.sound()).join(' ');
  }
}

interface Pet {
  name: string;
}

class Dog extends Animal implements Pet {
  name = 'Rex';
  sound(): string {
    return 'woof';
  }
}

export function bark(times: number): string {
  const dog: Animal & Pet = new Dog();
  return dog.name + ': ' + dog.speak(times);
}`,
  tuples: `type Range = readonly [start: number, end: number];

function widen([start, end]: Range, by: number): Range {
  return [start - by, end + by];
}

export function span(start: number, end: number, by: number): number {
  const [low, high] = widen([start, end], by);
  return high - low;
}`,
  closuresOverTyped: `type Handler = (value: number) => number;

const handlers: Record<string, Handler> = {
  double: (value) => value * 2,
  square: (value) => value * value,
};

export function apply(name: string, value: number): number {
  const handler = handlers[name];
  if (!handler) return value;
  return handler(value);
}`,
  reusedLocals: `export function stats(values: number[]): string {
  const total: number = values.reduce((a, b) => a + b, 0);
  console.log(total);
  const mean: number = total / Math.max(values.length, 1);
  const spread = Math.max(...values) - Math.min(...values);
  console.log(spread);
  let steps = values.length * 2;
  steps += 1;
  const label: string = mean.toFixed(2);
  return label + '/' + steps;
}`,
  assertionFunctions: `function assertNumber(value: unknown, label: string): asserts value is number {
  if (typeof value !== 'number') throw new TypeError(label + ' is not a number');
}

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error('check failed');
}

export function double(input: unknown): number {
  assertNumber(input, 'input');
  check(input > 0);
  return input * 2;
}`,
  classMembers: `class Counter {
  static #made = 0;
  #count = 0;
  readonly id: number;
  constructor() {
    this.id = ++Counter.#made;
  }
  get count(): number {
    return this.#count;
  }
  set count(value: number) {
    this.#count = Math.max(0, value);
  }
  static reset(): void {
    Counter.#made = 0;
  }
}

export function tally(steps: number[]): string {
  Counter.reset();
  const counter = new Counter();
  for (const step of steps) counter.count += step;
  return counter.id + ':' + counter.count;
}`,
  accessorFields: `class Gauge {
  static accessor made = 0;
  accessor level: number = 0;
  accessor #peak = 0;

  raise(by: number): number {
    const next = this.level + by;
    this.level = next;
    if (next > this.#peak) this.#peak = next;
    Gauge.made++;
    return this.#peak;
  }
}

export function measure(steps: number[]): string {
  const gauge = new Gauge();
  let peak = 0;
  for (const step of steps) peak = gauge.raise(step);
  return gauge.level + '/' + peak + '/' + Gauge.made;
}`,
  narrowedStrings: `type Unit = 'cm' | 'mm';
const FACTORS: Record<Unit, number> = { cm: 10, mm: 1 };

function isUnit(text: string): text is Unit {
  return text in FACTORS;
}

export function toMillimetres(value: number, unit: string): number {
  const factor = isUnit(unit) ? FACTORS[unit] : 1;
  return value * factor;
}

export function describe(mode: string, count: number): string {
  let text = mode;
  if (mode === 'cm') text = FACTORS[mode] + ' per ' + mode;
  switch (count) {
    case 1:
      return text + ' once';
    default:
      return text + ' ' + count + ' times';
  }
}`,
  declaredClass: `declare class Money {
  amount: number;
  currency: string;
}

export function total(prices: Money[], currency: string): number {
  let sum = 0;
  for (const price of prices) {
    if (price.currency === currency) sum += price.amount;
  }
  return sum;
}`,
  // A call to a function that returns never ends the code after it, so parse needs no return.
  neverReturns: `function fail(reason: unknown, where: string): never {
  throw new Error(where + ': ' + String(reason));
}

export function parse(text: string): number {
  const value = Number(text);
  if (!Number.isNaN(value)) return value;
  fail(text, 'parse');
}

export function parseAll(texts: string[]): number[] {
  return texts.map((text) => parse(text));
}

export async function settle<T>(work: Promise<T>, signal: AbortSignal | undefined, name: string): Promise<T> {
  if (!signal) return work;
  const stop = () => undefined;
  signal.addEventListener('abort', stop);
  try {
    const result = await work;
    if (result !== undefined) return result;
    fail(signal.reason, name);
  } finally {
    signal.removeEventListener('abort', stop);
  }
}`,
  // Methods and parameters of signatures that share names with functions: renaming a function
  // must leave them be.
  signatureNames: `export interface Schema {
  describe(description: string): Schema;
  meta(): string | undefined;
  label: string;
}
type Shape = { area(): number; scale(k: number): Shape; [label: string]: unknown };
type Range = [low: number, high: number];
abstract class Base {
  abstract title(): string;
  greet(): string {
    return 'hi ' + this.title();
  }
}
class Impl extends Base {
  title(): string {
    return 'impl';
  }
}
class Box {
  size: number;
  constructor(size: number) {
    this.size = size;
  }
  grow(by: number): Box;
  grow(by: string): Box;
  grow(by: number | string): Box {
    return new Box(this.size * Number(by));
  }
}
function describe(s: Schema, d: string): Schema {
  return s.describe(d);
}
function meta(s: Schema): string | undefined {
  return s.meta();
}
function area(s: Shape): number {
  return s.area();
}
function scale(s: Shape, k: number): Shape {
  return s.scale(k);
}
function title(x: Base): string {
  return x.greet();
}
function grow(b: Box, by: number): number {
  return b.grow(by).size;
}
function low(r: Range): number {
  return r[0];
}
function square(side: number): Shape {
  return { area: () => side * side, scale: (k: number) => square(side * k) };
}
export function run(n: number): string {
  const schema: Schema = {
    label: 'x',
    describe(description: string): Schema {
      return { ...this, label: description };
    },
    meta() {
      return this.label;
    },
  };
  const parts = [describe(schema, 'd' + n).label, meta(schema), area(scale(square(n), 2))];
  return [...parts, title(new Impl()), grow(new Box(n), 3), low([n, n + 1])].join(',');
}`,
  exportedOverloads: `export function label(value: number): string;
export function label(value: string, suffix: string): string;
export function label(value: number | string, suffix = ''): string {
  return typeof value === 'number' ? value.toFixed(2) : value + suffix;
}

export function both(): string {
  return label(1) + label('a', 'b');
}`,
  // A value and a type of one name, as Kysely writes every node: the type names the interface.
  companions: `export interface Point {
  x: number;
  y: number;
}

export const Point = {
  origin(): Point {
    return { x: 0, y: 0 };
  },
  is(value: unknown): value is Point {
    return typeof value === 'object' && value !== null && 'x' in value && 'y' in value;
  },
};

interface Size {
  width: number;
}

const Size = {
  of(width: number): Readonly<Size> {
    return Object.freeze({ width });
  },
};

export function area(corner: unknown, size: Size): number {
  const start: Point = Point.is(corner) ? corner : Point.origin();
  const box: Readonly<Size> = Size.of(size.width);
  return (box.width - start.x) * (box.width - start.y);
}`,
  // A parameter named as a top-level value: a copy of code that reads the value must not land
  // where the parameter stands for it, nor in code that lands there later.
  shadowedNames: `const mark: unique symbol = Symbol('mark');

function tagOf(): symbol {
  const found = mark;
  return found;
}

function hasTag(value: object): boolean {
  const key: symbol = mark;
  return key in value;
}

export function label(mark: string, count: number): string {
  let text = mark;
  for (let i = 0; i < count; i++) text += '!';
  return text;
}

export function shout(mark: string): string {
  const loud = mark.toUpperCase();
  return loud + '!';
}

export function line(width: number): string {
  let out = '';
  for (let i = 0; i < width; i++) out += '-';
  return out;
}

export function pad(text: string, width: number): string {
  let out = text;
  while (out.length < width) out += ' ';
  return out;
}

export function tagged(value: object): string {
  return hasTag(value) ? String(tagOf().description) : line(3);
}`,
  // Types that only TypeScript's own messes rewrite, beside the ones tsc reads as written: keys
  // of index signatures and mapped types, template literal types, inferred types, namespaces.
  typeSpellings: `type Id = \`id-\${number}\`;
type Inner<T> = T extends Array<infer U extends string> ? U : T;
type Flags = { [K in 'bold' | 'quiet']: boolean };
interface Counts {
  [word: string]: number;
}
namespace Units {
  export type Millimetres = number;
}
declare namespace Legacy {
  function scale(value: number): number;
}
export type Scale = typeof Legacy.scale;

const RATES: Record<string, number> = { cm: 10, mm: 1 };
const FLAGS: Flags = { bold: true, quiet: false };

function isId(text: string): text is Id {
  return /^id-\\d+$/.test(text);
}

export function measure(value: number, unit: string = 'cm', ...extras: number[]): Units.Millimetres {
  const rate = RATES[unit] ?? 1;
  return value * rate + extras.length;
}

export function shift(offset: number = 1, by: number): number {
  return offset + by;
}

export function tally(words: readonly string[], counts: Counts = {}): string {
  for (const word of words) counts[word] = (counts[word] ?? 0) + 1;
  return Object.keys(counts).join(',');
}

export function label(ids: string[], loud: boolean): string {
  const found: Inner<string[]>[] = ids.filter(isId);
  const mark = FLAGS.bold && loud ? '!' : '';
  return found.join(',') + mark + ids.length;
}`,
};

/** TSX: elements, and a generic arrow written so TSX parses it. Type-checked, never run. */
export const TSX = `type Props = { label: string; count: number };

const pick = <T,>(items: T[]): T | undefined => items[0];

export function Badge({ label, count }: Props) {
  const shown = count > 99 ? '99+' : String(count);
  return <span title={label}>{pick([shown])}</span>;
}`;

/**
 * Decorated classes shaped like Angular's and NestJS's, with the decorators declared as theirs
 * are. They type-check with --strict, --experimentalDecorators and --emitDecoratorMetadata; as
 * stripping cannot run decorators, they are never run.
 */
export const DECORATED: Record<string, string> = {
  nest: `declare function Injectable(): ClassDecorator;
declare function Controller(prefix?: string): ClassDecorator;
declare function Get(path?: string): MethodDecorator;
declare function Post(path?: string): MethodDecorator;
declare function UseGuards(...guards: unknown[]): MethodDecorator & ClassDecorator;
declare function Body(): ParameterDecorator;
declare function Param(name: string): ParameterDecorator;
declare function Query(name: string): ParameterDecorator;
declare function Inject(token: unknown): ParameterDecorator;
declare function IsString(): PropertyDecorator;
declare function IsInt(): PropertyDecorator;
declare function Min(value: number): PropertyDecorator;
declare function Max(value: number): PropertyDecorator;
declare function ValidateIf(condition: (dto: CreateCatDto) => boolean): PropertyDecorator;
declare function Transform(change: (params: { value: unknown }) => unknown): PropertyDecorator;
declare function Type(make: () => Function): PropertyDecorator;
declare function SetMetadata(key: string, value: unknown): MethodDecorator;
declare function mixin<T>(type: T): T;
declare class ConfigService {
  get(key: string): string | undefined;
}
interface ExecutionContext {
  switchToHttp(): { getRequest(): { headers: Record<string, string | undefined> } };
}

export const CATS_LIMIT = 'CATS_LIMIT';
const MAX_AGE = 30;

export class Owner {
  name = '';
}

export class CreateCatDto {
  @IsString() name!: string;
  @IsInt() @Min(0) @Max(MAX_AGE * 2) age!: number;
  @ValidateIf((dto) => dto.age > 1 && !dto.name.startsWith('x'))
  @Transform(({ value }) => {
    if (typeof value !== 'string') return value;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  })
  breed?: string;
  @Type(() => Owner) owner?: Owner;
}

export interface Cat {
  id: number;
  name: string;
  age: number;
}

@Injectable()
export class CatsRepository {
  readonly table: string;

  constructor(config: ConfigService) {
    const prefix = config.get('TABLE_PREFIX') ?? '';
    this.table = prefix + 'cats';
  }
}

@Injectable()
export class CatsService {
  private readonly cats: Cat[] = [];
  private nextId = 1;

  constructor(
    @Inject(CATS_LIMIT) private readonly limit: number,
    repository: CatsRepository,
  ) {
    if (repository.table.length === 0) throw new Error('no table');
  }

  create(dto: CreateCatDto): Cat {
    if (this.cats.length >= this.limit) throw new Error('too many cats');
    const cat = { id: this.nextId++, name: dto.name.trim(), age: dto.age };
    this.cats.push(cat);
    return cat;
  }

  findOlderThan(age: number, limit = 10): Cat[] {
    const found: Cat[] = [];
    for (const cat of this.cats) {
      if (found.length === limit) break;
      if (cat.age > age) found.push(cat);
    }
    return found;
  }
}

@Injectable()
export class ApiKeyGuard {
  canActivate(context: ExecutionContext): boolean {
    const key = context.switchToHttp().getRequest().headers['x-api-key'];
    return key !== undefined && key.length > 8;
  }
}

@Controller('cats')
@UseGuards(ApiKeyGuard)
export class CatsController {
  constructor(private readonly catsService: CatsService) {}

  @Post()
  create(@Body() dto: CreateCatDto): Cat {
    return this.catsService.create(dto);
  }

  @Get(':age')
  older(@Param('age') age: string, @Query('limit') limit?: string): string[] {
    const years = Number(age);
    if (Number.isNaN(years)) return [];
    const most = limit === undefined ? 10 : Number(limit);
    return this.catsService.findOlderThan(years, most).map((cat) => cat.name);
  }
}

// A guard made per role, as NestJS's mixins are: a decorated class inside a function.
export function RoleGuard(role: string) {
  const header = 'x-role';
  @Injectable()
  class MixinRoleGuard {
    @SetMetadata('role', role)
    canActivate(context: ExecutionContext): boolean {
      const sent = context.switchToHttp().getRequest().headers[header];
      return sent !== undefined && sent === role;
    }
  }
  return mixin(MixinRoleGuard);
}

export function totalAge(cats: Cat[]): number {
  let total = 0;
  for (const cat of cats) total += cat.age;
  return total;
}`,
  angular: `declare function Injectable(options?: { providedIn: 'root' }): ClassDecorator;
declare function Component(options: { selector: string; template: string }): ClassDecorator;
declare function Input(options?: { required: boolean }): PropertyDecorator;
declare function Output(): PropertyDecorator;
declare function ViewChild(selector: string): PropertyDecorator;
declare function HostListener(event: string, args?: string[]): MethodDecorator;
declare function Inject(token: unknown): ParameterDecorator;
declare function Optional(): ParameterDecorator;
declare function forwardRef<T>(make: () => T): T;
declare class EventEmitter<T> {
  emit(value: T): void;
}
declare class ElementRef<T = HTMLElement> {
  nativeElement: T;
}
declare class HttpClient {
  get<T>(url: string): Promise<T>;
}

export const API_URL = 'API_URL';

@Injectable({ providedIn: 'root' })
export class CounterStore {
  private values: number[] = [];

  constructor(private http: HttpClient, @Optional() @Inject(API_URL) private apiUrl: string | null) {}

  record(value: number): number {
    this.values.push(value);
    return this.values.length;
  }

  async load(): Promise<number[]> {
    const loaded = await this.http.get<number[]>((this.apiUrl ?? '') + '/counts');
    this.values = loaded.filter((value) => value >= 0);
    return this.values;
  }
}

@Component({ selector: 'app-counter', template: '<button #button>{{ label }}: {{ count }}</button>' })
export class CounterComponent {
  @Input({ required: true }) label!: string;
  @Input() step: number = 1;
  @Output() changed = new EventEmitter<number>();
  @ViewChild('button') button?: ElementRef<HTMLButtonElement>;
  count = 0;
  private clicks = 0;

  constructor(@Inject(forwardRef(() => CounterStore)) private store: CounterStore) {}

  @Input()
  set start(value: number) {
    this.count = value;
  }

  @HostListener('click', ['$event'])
  onClick(event: MouseEvent): void {
    this.clicks++;
    if (event.shiftKey) this.count -= this.step;
    else this.count += this.step;
    this.store.record(this.count);
    this.changed.emit(this.count);
  }

  summary(): string {
    let text = this.label;
    if (this.clicks > 0) text += ' (' + this.clicks + ' clicks)';
    if (this.button) text += ' on ' + this.button.nativeElement.tagName.toLowerCase();
    return text;
  }
}

export default @Component({ selector: 'app-root', template: '<app-counter label="Total" />' }) class AppComponent {
  title = 'app';
}

export function clampStep(step: number, most: number): number {
  if (step < 1) return 1;
  return step > most ? most : step;
}`,
};
