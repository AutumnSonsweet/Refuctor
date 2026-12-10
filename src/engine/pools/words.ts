/**
 * English word lists. The words that names are turned into their opposites with, and the
 * misspellings, serve both locales: they work on the names the code already has. The names made
 * up from nothing are the English page's (`names` in en.ts); the Chinese page has its own, in
 * pinyin (zh.ts). Python's transforms still take theirs from here.
 */

/** Names that say nothing. Repeats across functions are fine, real code does that too. */
// biome-ignore format: word list
export const MEANINGLESS = [
  'a1', 'a2', 'b1', 'tmp', 'tmp2', 'temp', 'temp1', 'data', 'data2', 'data_new', 'data_new2',
  'obj', 'obj1', 'res', 'res2', 'val', 'val2', 'flag', 'flag2', 'xx', 'xxx', 'aa', 'bb', 'arr',
  'arr2', 'list1', 'info', 'info1', 'str1', 'num', 'n1', 'x1', 'ret', 'ret2', 'tt', 'dd', 'vv',
  'abc', 'foo', 'test1', 'newData', 'dataList', 'myVar', 'value1', 'p1', 'kk', 'item1', 'thing',
  'stuff2', 'dataObj',
] as const;

/** Verbs and nouns for function names that describe some other function entirely. */
// biome-ignore format: word list
export const LIE_VERBS = [
  'validate', 'init', 'get', 'fetch', 'parse', 'send', 'check', 'format', 'load', 'refresh',
  'sync', 'render', 'handle', 'upload', 'clean', 'update', 'reset', 'encrypt', 'export', 'calc',
] as const;

// biome-ignore format: word list
export const LIE_NOUNS = [
  'UserToken', 'Logger', 'UserList', 'Config', 'Email', 'Permission', 'Date', 'Cache', 'Session',
  'Database', 'Click', 'Avatar', 'TempFiles', 'Order', 'Menu', 'Header', 'Password', 'Report',
  'Tax', 'Timezone',
] as const;

/** Predicates for functions that are not predicates. */
// biome-ignore format: word list
export const LIE_PREDICATES = [
  'isUserLoggedIn', 'hasPermission', 'isLeapYear', 'canRetry', 'shouldRefreshToken', 'isMobile',
  'hasExpired', 'isValidEmail',
] as const;

/** Word pairs for names that say the opposite of what they hold. Both directions are used. */
// biome-ignore format: word list
export const ANTONYMS: readonly (readonly [string, string])[] = [
  ['enabled', 'disabled'], ['enable', 'disable'], ['visible', 'hidden'], ['show', 'hide'],
  ['valid', 'invalid'], ['open', 'closed'], ['min', 'max'], ['minimum', 'maximum'],
  ['start', 'end'], ['first', 'last'], ['success', 'failure'], ['allow', 'deny'],
  ['active', 'inactive'], ['add', 'remove'], ['increase', 'decrease'], ['inc', 'dec'],
  ['left', 'right'], ['up', 'down'], ['before', 'after'], ['prev', 'next'], ['previous', 'next'],
  ['old', 'new'], ['on', 'off'], ['yes', 'no'], ['win', 'lose'], ['push', 'pop'],
  ['enter', 'leave'], ['lock', 'unlock'], ['empty', 'full'], ['online', 'offline'],
  ['input', 'output'], ['read', 'write'], ['buy', 'sell'], ['positive', 'negative'],
  ['odd', 'even'], ['top', 'bottom'], ['head', 'tail'], ['inner', 'outer'], ['upper', 'lower'],
  ['asc', 'desc'], ['accept', 'reject'], ['include', 'exclude'], ['light', 'dark'],
  ['big', 'small'], ['long', 'short'], ['fast', 'slow'], ['high', 'low'], ['more', 'less'],
  ['all', 'none'], ['sum', 'diff'], ['total', 'partial'], ['free', 'paid'], ['done', 'pending'],
];

/** Boolean prefixes that get a negation when the rest of the name has no antonym. */
export const BOOLEAN_PREFIXES = ['is', 'has', 'can', 'should', 'need', 'needs', 'was'] as const;

/**
 * Common misspellings, most of them seen in real code bases. A Map, so words such as
 * `constructor` cannot find something on Object.prototype.
 */
// biome-ignore format: word list
export const MISSPELLINGS: ReadonlyMap<string, string> = new Map(Object.entries({
  receive: 'recieve', length: 'lenght', height: 'heigth', width: 'widht', address: 'adress',
  success: 'sucess', separate: 'seperate', necessary: 'neccessary', environment: 'enviroment',
  parameter: 'paramter', response: 'responce', message: 'mesage', calendar: 'calender',
  threshold: 'treshold', argument: 'arguement', occurred: 'occured', count: 'cuont',
  total: 'totle', price: 'prise', number: 'numbr', index: 'idnex', result: 'resutl',
  value: 'vaule', discount: 'discout', shipping: 'shiping', items: 'itmes', order: 'oder',
  coupon: 'cupon', delete: 'delet', update: 'upadte', check: 'chek', password: 'pasword',
  button: 'buton', valid: 'vaild', current: 'currnet', previous: 'previus', quantity: 'quantiy',
  amount: 'amout', available: 'availble', category: 'catagory', default: 'defualt',
  status: 'staus', token: 'tokne', validate: 'valiadte', calculate: 'caculate', format: 'fromat',
  config: 'confg', user: 'uesr', list: 'lsit', data: 'daat', date: 'dtae', email: 'emial',
}));

/**
 * Names for the layers of a pass-through chain, built from the real function's name: `%s` is the
 * name as it is, `%S` the name with a capital.
 */
// biome-ignore format: word list
export const LAYERS = [
  '_%s', '__%s', 'real%S', '%sImpl', 'do%S', '%sInternal', '%sWrapper', '%sProxy', '%sHelper',
  '%sCore', 'inner%S', '_do%S', 'handle%S', 'new%S', 'old%S', '%sFn', 'safe%S', 'base%S',
] as const;

/** Names for the parameters of a do-everything function, one list per style. */
// biome-ignore format: word list
export const GOD_PARAMS: readonly (readonly string[])[] = [
  ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'],
  ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8', 'p9', 'p10'],
  ['arg1', 'arg2', 'arg3', 'arg4', 'arg5', 'arg6', 'arg7', 'arg8', 'arg9', 'arg10'],
  ['data', 'data2', 'data3', 'data4', 'data5', 'data6', 'data7', 'data8', 'data9', 'data10'],
  ['x', 'y', 'z', 'w', 'u', 'v', 'x2', 'y2', 'z2', 'w2'],
];

/** The first parameter of a do-everything function, saying which job to do. */
export const GOD_SELECTORS = [
  'type',
  'mode',
  'op',
  'action',
  'kind',
  'cmd',
  'opType',
  't',
] as const;

/** Trailing parameters of a do-everything function that nothing reads. */
// biome-ignore format: word list
export const GOD_FLAGS = [
  'flag', 'flag2', 'isOk', 'force', 'debug', 'opt', 'extra', 'isNew', 'bFlag', 'useCache',
  'silent', 'retry',
] as const;

/** Fields a function counts its calls in, which nothing reads. */
export const COUNTERS = ['calls', 'callCount', 'times', 'hits', 'counter'] as const;

/** Fields a function sets to say it ran to the end, which nothing reads. */
export const MARKS = ['done', 'dirty', 'inited', 'loaded', 'flag', 'ok'] as const;

/** Names for a local that keeps a field's value, to put it back later. */
// biome-ignore format: word list
export const SAVED = ['old_%s', '_%s', 'bak%S', '%sOld', 'saved%S', 'prev_%s'] as const;

/** Names for an old version of something. */
// biome-ignore format: word list
export const OLD = ['%s_old', '%sOld', 'old%S', '%s_bak', '%sV1', '%s_2017'] as const;

/** Names for the global bag every file shares, in order of preference. */
export const BAGS = ['G', 'GG', 'gData', 'GLOBAL_DATA', 'common', '$G', 'g_all'] as const;
