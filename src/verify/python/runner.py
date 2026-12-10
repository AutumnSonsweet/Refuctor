"""Runs Python code under a verification plan and reports what every call did.

Refuctor runs the original code and each new version of it the same way and compares the
reports. The command line starts this file as a process: main() reads one request per line from
stdin and writes each message to stdout on a line of its own that starts with a record separator
and "refuctor:", so whatever else reaches stdout is ignored. The host keeps stdin open for as long
as it wants answers: the process ends when stdin does, even in the middle of a run, and requests
still waiting are dropped. A host that embeds Python, as the page does in Pyodide, calls embed()
once and then run() itself.

A run loads the code as the module `snippet` and calls its functions with the arguments the plan
gives. If the code has an `if __name__ == "__main__":` block, it then runs the module once more
as `__main__` and reports that as one more call. A run of a project's module instead names it,
with the project's import roots, and imports it from there as the project's own code would.

Everything that would differ from one run to the next is held still: the clock, random numbers,
the process id, standard input and the event loop's time. Each run starts from the state the
first one found, so one run cannot leak into the next. A module this file imported and Python
did not load to start, which the code's own folder or import roots have one of in its place, is
set aside for the run, and the code imports its own. Then so are the other modules this file
loaded from Python files, which import the code's own when loaded anew, with every submodule of
the packages among them. What this file sets up for every run stays, with all it imported (see
_KEPT): the code finds those as this file loaded them, where a run of the code itself would load
some of them anew and so import a module of the code's own.

Values are written down canonically: as a string that two runs give exactly when they returned
equal things. Names a rename may change and memory addresses are left out, and so are exception
messages, which quote the code.
"""

import sys

# What Python loaded to start, before this file imported anything: code finds these loaded
# wherever it runs, and a module of its own by one of their names never stands in for them.
_STARTUP = frozenset(sys.modules)

# What this file sets up for every run, the clock, random numbers, the event loop and how warnings
# are shown, lives in these modules and in what they import, which none of them is loaded anew
# for: they go on using the standard library's modules where a run of the code itself would have
# them import the code's own by the name. The code still imports its own by the name itself.
import asyncio
import datetime as _datetime
import random
import warnings

_KEPT = frozenset(sys.modules) - _STARTUP

import _thread
import ast
import atexit
import builtins
import collections.abc
import enum
import functools
import gc
import importlib
import io
import json
import logging
import math
import os
import queue
import re
import runpy
import time
import tokenize
import types

MODULE_NAME = 'snippet'
FILE_NAME = 'snippet.py'
MESSAGE_PREFIX = '\x1erefuctor:'

# 2017-03-15 09:00 UTC, and what monotonic clocks say, in every run.
FIXED_TIME = 1489568400.0
FIXED_UPTIME = 1000.0
FIXED_PID = 4242

MAX_DEPTH = 24
MAX_ITEMS = 2000
# Larger integers are written in hex: Python refuses to print very long ones in decimal.
MAX_PLAIN_INT = 2**63

# Taken now, before any code under test runs, so code that replaces them cannot change how its
# own results are written down.
_dumps = json.dumps
_loads = json.loads
_repr = repr
_object_repr = object.__repr__
_real_time = {name: getattr(time, name) for name in (
    'localtime', 'gmtime', 'ctime', 'asctime', 'strftime')}
_real_seed = random.Random.seed
_real_showwarning = warnings.showwarning


def canonical(value):
    """The value written down as a string that only an equal value would also give."""
    return _text(_encoded(value))


def _text(encoded):
    return _dumps(encoded, ensure_ascii=False, separators=(',', ':'), allow_nan=False)


def _encoded(value):
    """The value as plain JSON data. Code that breaks while being looked at, a property that
    throws for one, is written down as how it broke."""
    try:
        return _encode(value, {}, 0)
    except BaseException as error:
        return {'unwritable': error_name(error)}


# What a call may return that is a function, which is called in turn; a class is not.
_FUNCTIONS = (types.FunctionType, types.BuiltinFunctionType, types.MethodType, functools.partial)

# How many times a function a call returns is called in turn, with the call's arguments, as a
# function a function returns is, and so on.
RETURNED_CALLS = 2


def _encode(value, seen, depth):
    if value is None or isinstance(value, (bool, str)):
        return value
    member = _enum_member(value)
    if member is not None:
        return {'enum': member[0], 'value': _encode(member[1], seen, depth + 1)}
    if isinstance(value, int):
        return int(value) if -MAX_PLAIN_INT <= value < MAX_PLAIN_INT else {'int': hex(value)}
    if isinstance(value, float):
        return _number(value)
    if isinstance(value, complex):
        return {'complex': [_number(value.real), _number(value.imag)]}
    if isinstance(value, (bytes, bytearray)):
        return {'bytes': bytes(value).hex(), 'mutable': isinstance(value, bytearray)}
    if isinstance(value, type):
        return {'type': 1}
    if isinstance(value, _FUNCTIONS):
        return {'fn': 1}
    if isinstance(value, types.ModuleType):
        return {'module': value.__name__}
    if isinstance(value, BaseException):
        return {'err': error_name(value)}
    if isinstance(value, types.CoroutineType):
        return {'coroutine': 1}
    if isinstance(value, types.AsyncGeneratorType):
        return {'asyncgen': 1}
    if id(value) in seen:
        return {'ref': seen[id(value)]}
    if depth >= MAX_DEPTH:
        return {'deep': 1}

    def inner(item):
        return _encode(item, seen, depth + 1)

    # Tuples and frozensets cannot change, so whether two places share one is not something
    # code can see.
    if isinstance(value, tuple):
        return {'tuple': [inner(item) for item in value[:MAX_ITEMS]], 'len': len(value)}
    if isinstance(value, frozenset):
        return {'frozenset': _sorted(value, inner), 'len': len(value)}
    seen[id(value)] = len(seen)
    if isinstance(value, list):
        return {'list': [inner(item) for item in value[:MAX_ITEMS]], 'len': len(value)}
    if isinstance(value, dict):
        items = list(value.items())[:MAX_ITEMS]
        return {'dict': [[inner(k), inner(v)] for k, v in items], 'len': len(value)}
    if isinstance(value, set):
        return {'set': _sorted(value, inner), 'len': len(value)}
    if isinstance(value, range):
        return {'range': [value.start, value.stop, value.step]}
    if isinstance(value, collections.abc.Iterator) and not hasattr(value, '__dict__'):
        return {'iter': _drain(value, inner)}
    cls = type(value)
    if cls.__module__ in (MODULE_NAME, '__main__') or cls.__repr__ is _object_repr:
        return {'obj': _fields(value, inner)}
    return {'repr': masked(_repr(value))}


# The classes of Enum classes: a copy of the standard library's enum module loaded anew for the
# code makes classes of its own by these names.
_ENUM_TYPES = ('EnumType', 'EnumMeta')


def _enum_member(value):
    """The name and value of a member of an Enum, of a copy of the enum module loaded anew too;
    None for anything else, a class of the code's own module named enum among them, whose fields
    are written down instead."""
    if isinstance(value, enum.Enum):
        return value.name, value.value
    meta = type(type(value))
    if meta.__module__ != 'enum' or not any(cls.__name__ in _ENUM_TYPES for cls in meta.__mro__):
        return None
    try:
        return value._name_, value._value_
    except Exception:
        return None


def _number(value):
    if math.isnan(value):
        return {'n': 'NaN'}
    if math.isinf(value):
        return {'n': 'Infinity' if value > 0 else '-Infinity'}
    if value == 0 and math.copysign(1, value) < 0:
        return {'n': '-0'}
    return float(value)


def _sorted(items, inner):
    """A set's items in an order of their own: hash order differs from one run to the next."""
    return sorted((inner(item) for item in list(items)[:MAX_ITEMS]),
                  key=lambda item: _dumps(item, sort_keys=True))


def _drain(iterator, inner):
    """What a generator or another iterator yields, up to MAX_ITEMS, and how it ended."""
    items = []
    try:
        for item in iterator:
            items.append(inner(item))
            if len(items) >= MAX_ITEMS:
                return {'items': items, 'more': True}
    except BaseException as error:
        return {'items': items, 'threw': error_name(error)}
    return {'items': items}


def _fields(value, inner):
    """An object's own attributes in the order they were set, then its slots. Not its class's
    name, which a rename may change."""
    fields = [[key, inner(item)] for key, item in
              list(getattr(value, '__dict__', {}).items())[:MAX_ITEMS]]
    for cls in type(value).__mro__:
        slots = cls.__dict__.get('__slots__', ())
        for slot in [slots] if isinstance(slots, str) else slots:
            if slot in ('__dict__', '__weakref__'):
                continue
            try:
                fields.append([slot, inner(getattr(value, slot))])
            except AttributeError:
                pass
    return fields


# What printed text shows that a new version may change, or the next run of the same version:
# memory addresses, line numbers, the names of functions and of the numbered tasks of asyncio.
# A class defined in a function shows the function's name, `make.<locals>.Point`, which stays:
# the renames put it back or leave the function alone.
_VOLATILE = (
    (re.compile(r' at 0x[0-9a-fA-F]+'), ' at 0x?'),
    (re.compile(r'<(function|bound method|coroutine object|generator object|'
                r'async_generator object) [^ >]+'), r'<\1 ?'),
    (re.compile(re.escape(FILE_NAME) + r':\d+'), FILE_NAME),
    (re.compile(r'\bTask-\d+'), 'Task-?'),
)


def masked(text):
    """Printed text with what may change between versions or runs blanked out."""
    return _as_runner(_mask, text)


def _mask(text):
    for pattern, replacement in _VOLATILE:
        text = pattern.sub(replacement, text)
    return text


def error_name(error):
    """The class of an exception, which survives renames; its message may not. An exit keeps
    its code, which is part of what a program does."""
    name = type(error).__name__
    if isinstance(error, SystemExit):
        return name + ':' + canonical(error.code)
    return name


def _outcome(call, args=None, depth=0):
    """What a call returned or threw. A coroutine is run to its end first, as `await` would.
    A function it returns is called with `args` in turn, when it has them, up to RETURNED_CALLS
    deep, and what that did is written down too."""
    try:
        value = call()
        if isinstance(value, types.CoroutineType):
            value = _run_coroutine(value)
    except BaseException as error:
        return {'threw': error_name(error)}
    if args is None or depth == RETURNED_CALLS or not isinstance(value, _FUNCTIONS):
        return {'ok': _encoded(value)}
    return {'ok': _encoded(value), 'called': _outcome(lambda: value(*args), args, depth + 1)}


# Time ------------------------------------------------------------------------------------------


class _Clock:
    """The time every run sees. Sleeping moves it on at once instead of waiting."""

    def __init__(self):
        self.reset()

    def reset(self):
        self.now = FIXED_TIME
        self.uptime = FIXED_UPTIME

    def sleep(self, seconds):
        if seconds < 0:
            raise ValueError('sleep length must be non-negative')
        self.now += seconds
        self.uptime += seconds


_clock = _Clock()


def _at(secs):
    return _clock.now if secs is None else secs


def _install_clock():
    time.time = lambda: _clock.now
    time.time_ns = lambda: int(_clock.now * 1e9)
    for name in ('monotonic', 'perf_counter', 'process_time'):
        setattr(time, name, lambda: _clock.uptime)
        setattr(time, name + '_ns', lambda: int(_clock.uptime * 1e9))
    time.sleep = _clock.sleep
    time.localtime = lambda secs=None: _real_time['localtime'](_at(secs))
    time.gmtime = lambda secs=None: _real_time['gmtime'](_at(secs))
    time.ctime = lambda secs=None: _real_time['ctime'](_at(secs))
    time.asctime = lambda t=None: _real_time['asctime'](t or time.localtime())
    time.strftime = lambda fmt, t=None: _real_time['strftime'](fmt, t or time.localtime())
    _datetime.datetime = FrozenDateTime
    _datetime.date = FrozenDate


class FrozenDateTime(_datetime.datetime):
    """datetime, with now() and the like reading the run's clock."""

    @classmethod
    def now(cls, tz=None):
        return cls.fromtimestamp(_clock.now, tz)

    @classmethod
    def utcnow(cls):
        return cls.fromtimestamp(_clock.now, _datetime.timezone.utc).replace(tzinfo=None)

    @classmethod
    def today(cls):
        return cls.now()


class FrozenDate(_datetime.date):
    """date, with today() reading the run's clock."""

    @classmethod
    def today(cls):
        return cls.fromtimestamp(_clock.now)


# Printed and pickled under the names of the classes they stand in for.
for _cls, _name in ((FrozenDateTime, 'datetime'), (FrozenDate, 'date')):
    _cls.__name__ = _cls.__qualname__ = _name
    _cls.__module__ = 'datetime'


class _NoSelector:
    """Nothing to wait for: the virtual loop has no files or sockets."""

    def select(self, timeout=None):
        return []

    def close(self):
        pass


class Deadlock(Exception):
    """A coroutine waits for something that can never happen, so the run would hang."""


class VirtualTimeLoop(asyncio.BaseEventLoop):
    """An event loop on its own clock, which jumps to the next timer whenever nothing else is
    ready: asyncio.sleep(3600) finishes at once, and timers still fire in order."""

    def __init__(self):
        super().__init__()
        self._selector = _NoSelector()
        self._virtual = 0.0

    def time(self):
        return self._virtual

    def _process_events(self, event_list):
        pass

    def _write_to_self(self):
        pass

    def _run_once(self):
        if not self._ready and not self._stopping:
            pending = [handle._when for handle in self._scheduled if not handle._cancelled]
            if not pending:
                raise Deadlock()
            self._virtual = max(self._virtual, min(pending))
        super()._run_once()


def _new_policy():
    """An event loop policy whose loops run on virtual time. Fresh for every run, so a loop one
    run left behind is not the next run's current loop."""

    class VirtualPolicy(asyncio.DefaultEventLoopPolicy):
        def new_event_loop(self):
            return VirtualTimeLoop()

    return VirtualPolicy()


def _run_coroutine(coroutine):
    loop = VirtualTimeLoop()
    try:
        return loop.run_until_complete(coroutine)
    finally:
        loop.close()


# Randomness ------------------------------------------------------------------------------------


class _Chance:
    """Random numbers for the run: the plan's seed for the random module, and seeded bytes for
    os.urandom and for every new Random() that is not given a seed."""

    def __init__(self):
        self.reset(0)

    def reset(self, seed):
        self.bytes = random.Random(seed ^ 0x5EED)
        self.seeds = random.Random(seed ^ 0xC0DE)
        random.seed(seed)

    def urandom(self, size):
        return self.bytes.randbytes(size)


_chance = _Chance()


def _seeded(self, a=None, version=2):
    if a is None:
        a = _chance.seeds.getrandbits(64)
    return _real_seed(self, a, version)


def _install_chance(seed):
    random.Random.seed = _seeded
    os.urandom = _chance.urandom
    random._urandom = _chance.urandom
    os.getpid = lambda: FIXED_PID
    _chance.reset(seed)


# Output ----------------------------------------------------------------------------------------


class _Log:
    """Everything printed, warned and logged during a call, in order."""

    def __init__(self):
        self.parts = []

    def write(self, stream, text):
        # Joined, so code that prints a line in pieces logs the same as code that prints it whole.
        if self.parts and self.parts[-1][0] == stream:
            self.parts[-1][1] += text
        else:
            self.parts.append([stream, text])

    def warn(self, category):
        self.parts.append(['warn', category])

    def drain(self):
        lines = []
        for stream, text in self.parts:
            if stream == 'warn':
                lines.append('warn:' + text)
                continue
            rows = text.split('\n')
            if rows[-1] == '':
                rows.pop()
            lines.extend(stream + ':' + masked(row) for row in _hide_frames(rows))
        self.parts = []
        return lines


_FRAME = re.compile(r'^(\s*)File "' + re.escape(FILE_NAME) + r'", line \d+, in .*$')


def _hide_frames(rows):
    """Traceback frames in the code under test give its line numbers and function names and
    quote its source, all of which a new version may change. Each such frame is cut down to the
    file's name."""
    out = []
    indent = None
    for row in rows:
        if indent is not None and row.startswith(indent + ' '):
            continue
        indent = None
        match = _FRAME.match(row)
        if match:
            indent = match.group(1)
            out.append(indent + 'File "' + FILE_NAME + '"')
        else:
            out.append(row)
    return out


class _Stream(io.TextIOBase):
    """Stands in for stdout or stderr and writes into the log."""

    def __init__(self, log, name):
        super().__init__()
        self._log = log
        self._name = name
        self.buffer = _Bytes(self)

    @property
    def encoding(self):
        return 'utf-8'

    def writable(self):
        return True

    def isatty(self):
        return False

    def write(self, text):
        if not isinstance(text, str):
            raise TypeError('write() argument must be str, not ' + type(text).__name__)
        self._log.write(self._name, text)
        return len(text)


class _Bytes:
    """The binary side of a stream: bytes are written as UTF-8 text."""

    def __init__(self, stream):
        self._stream = stream

    def write(self, data):
        self._stream.write(bytes(data).decode('utf-8', 'replace'))
        return len(data)

    def flush(self):
        pass


def _install_output(log):
    sys.stdout = _Stream(log, 'out')
    sys.stderr = _Stream(log, 'err')
    sys.stdin = io.StringIO('')
    warnings.resetwarnings()
    # Every time, not once per place: a new version may move a warning to another line.
    warnings.simplefilter('always')
    warnings.showwarning = lambda message, category, *rest, **named: log.warn(category.__name__)


# State between runs ----------------------------------------------------------------------------


class _Baseline:
    """The state the first run found, put back before each run."""

    def __init__(self):
        self.modules = set(sys.modules)
        self.builtins = dict(builtins.__dict__)
        self.path = list(sys.path)
        self.environ = dict(os.environ)
        self.cwd = os.getcwd()
        self.recursion = sys.getrecursionlimit()
        self.logger_names = dict(logging.Logger.manager.loggerDict)
        self.loggers = [(logger, _logger_state(logger)) for logger in _loggers()]
        self.streams = (sys.stdout, sys.stderr, sys.stdin)

    def restore(self):
        for name in list(sys.modules):
            if name not in self.modules:
                del sys.modules[name]
        _match(builtins.__dict__, self.builtins)
        _match(os.environ, self.environ)
        sys.path[:] = self.path
        sys.argv = [FILE_NAME]
        os.chdir(self.cwd)
        sys.setrecursionlimit(self.recursion)
        sys.settrace(None)
        sys.setprofile(None)
        atexit._clear()
        self._restore_logging()
        with warnings.catch_warnings():
            # Policies are deprecated from Python 3.14, but still how asyncio.run finds a loop.
            warnings.simplefilter('ignore', DeprecationWarning)
            asyncio.set_event_loop_policy(_new_policy())

    def _restore_logging(self):
        manager = logging.Logger.manager
        _match(manager.loggerDict, self.logger_names)
        for logger, state in self.loggers:
            level, logger.parent, logger.propagate, logger.disabled, handlers, filters = state
            logger.level = level
            logger.handlers[:] = handlers
            logger.filters[:] = filters
        logging.disable(logging.NOTSET)
        logging.setLoggerClass(logging.Logger)
        logging.setLogRecordFactory(logging.LogRecord)
        manager._clear_cache()

    def release(self):
        sys.stdout, sys.stderr, sys.stdin = self.streams
        warnings.showwarning = _real_showwarning


def _loggers():
    """The root logger and every named one, without the placeholders between them."""
    named = logging.Logger.manager.loggerDict.values()
    return [logging.root] + [logger for logger in named if isinstance(logger, logging.Logger)]


def _logger_state(logger):
    return (logger.level, logger.parent, logger.propagate, logger.disabled,
            list(logger.handlers), list(logger.filters))


def _match(current, saved):
    """Makes a mapping equal to a saved copy, touching only what changed."""
    for key in [key for key in current if key not in saved]:
        del current[key]
    for key, value in saved.items():
        if key not in current or current[key] is not value:
            current[key] = value


_baseline = None
# The folder the code runs in, when the host names one.
_folder = None
# The modules this file imported that are set aside while the code runs, by name.
_aside = {}


def _as_runner(work, *args):
    """Runs this file's own code in the middle of a run, with the modules it imported in their
    places and the code's own set aside: some of it imports by name, as a regular expression
    with a template does, and must not find a module of the code's."""
    if not _aside:
        return work(*args)
    code = {name: sys.modules[name] for name in _aside if name in sys.modules}
    sys.modules.update(_aside)
    try:
        return work(*args)
    finally:
        for name in _aside:
            if name in code:
                sys.modules[name] = code[name]
            else:
                del sys.modules[name]


def _shadowed(request):
    """The modules this file loaded that the code's own would stand in for, with their submodules:
    those Python did not load to start, which a module or package of the code's folder or import
    roots goes by the name of."""
    roots = [os.path.abspath(root or os.curdir) for root in request.get('roots', ())]
    folders = ([_folder] if _folder else []) + roots
    if not folders:
        return {}
    from importlib.machinery import PathFinder

    found = {}
    for name in [name for name in sys.modules if '.' not in name and name not in _STARTUP]:
        spec = PathFinder.find_spec(name, folders)
        # A folder with no __init__.py would only be a namespace package, which any module of
        # that name further along sys.path wins over.
        if spec is None or spec.origin is None:
            continue
        for loaded in [loaded for loaded in sys.modules if loaded.split('.')[0] == name]:
            found[loaded] = sys.modules[loaded]
    return found


# Python code, from source or compiled, in a folder or a zip: a run of the code loads it anew.
# Built-in, frozen and extension modules are loaded once for the process.
_PYTHON_FILES = ('.py', '.pyc')


def _set_aside(request):
    """The modules the code must not find loaded. When its folder or import roots stand in for
    some, a run of the code itself would also load every other module this file loaded anew, and
    those then import the code's own in place of the standard library's: so all of them, but for
    the ones Python loaded to start, those this file sets up for every run and what they imported
    (_KEPT), and the ones that are no Python file. A package set aside takes all its submodules
    along, whatever they are, as the package loaded anew has none of them."""
    aside = _shadowed(request)
    if not aside:
        return aside
    for name, module in list(sys.modules.items()):
        origin = getattr(getattr(module, '__spec__', None), 'origin', None)
        kept = name in _STARTUP or name in _KEPT or name.partition('.')[0] in _KEPT
        if not kept and isinstance(origin, str) and origin.endswith(_PYTHON_FILES):
            aside.setdefault(name, module)
    for name, module in list(sys.modules.items()):
        parts = name.split('.')
        if any('.'.join(parts[:end]) in aside for end in range(1, len(parts))):
            aside.setdefault(name, module)
    return aside


# Running ---------------------------------------------------------------------------------------


def _decode(value):
    """An argument from its JSON form: plain JSON, or a tagged value JSON cannot hold."""
    if isinstance(value, list):
        return [_decode(item) for item in value]
    if not isinstance(value, dict):
        return value
    tag = value['$']
    if tag == 'nan':
        return float('nan')
    if tag == 'fn':
        return lambda *args, **kwargs: args[0] if args else None
    if tag == 'tuple':
        return tuple(_decode(item) for item in value['items'])
    if tag == 'dict':
        return {key: _decode(item) for key, item in value['items']}
    if tag == 'ns':
        return types.SimpleNamespace(**{key: _decode(item) for key, item in value['items']})
    raise ValueError('unknown tag ' + tag)


def has_main_block(code):
    """Whether the module has an `if __name__ == "__main__":` block at its top level."""
    for statement in ast.parse(code).body:
        test = statement.test if isinstance(statement, ast.If) else None
        if not isinstance(test, ast.Compare) or len(test.ops) != 1:
            continue
        sides = [test.left, *test.comparators]
        names = [side.id for side in sides if isinstance(side, ast.Name)]
        texts = [side.value for side in sides if isinstance(side, ast.Constant)]
        if isinstance(test.ops[0], ast.Eq) and names == ['__name__'] and texts == ['__main__']:
            return True
    return False


def _module(name):
    module = types.ModuleType(name)
    module.__file__ = FILE_NAME
    module.__builtins__ = builtins
    return module


def run(request, send):
    """Runs one request, {code, seed, calls: [{entry, args}]} or {module, roots, seed, calls},
    and sends what happened: loaded, then called for each call, then done."""
    global _baseline
    if _baseline is None:
        _baseline = _Baseline()
    _baseline.restore()
    log = _Log()
    _clock.reset()
    _install_clock()
    _install_chance(request['seed'])
    # What the last run left in cycles is finalized now, before its output would count.
    gc.collect()
    _install_output(log)
    # From here, objects in cycles are collected after loading and after every call instead of
    # whenever, so a __del__ prints at the same point in every run. Everything such a collection
    # can free is new since the last, so the young generation is all it has to look at.
    gc.disable()
    # Pyodide's own event loop counts as running for as long as the page is open. The code's
    # coroutines and its own asyncio.run need a loop of their own, so that one is set aside.
    host_loop = asyncio.events._get_running_loop()
    asyncio.events._set_running_loop(None)
    # Put back by hand after the run: the baseline keeps their names, which the code's own
    # modules may then hold.
    _aside.update(_set_aside(request))
    for name in _aside:
        del sys.modules[name]
    try:
        _run(request, lambda message: _as_runner(send, message), log)
    finally:
        sys.modules.update(_aside)
        _aside.clear()
        asyncio.events._set_running_loop(host_loop)
        gc.enable()
        _baseline.release()
    send({'type': 'done'})


def _run(request, send, log):
    if 'module' in request:
        _run_module(request, send, log)
        return
    code = request['code']
    module = _module(MODULE_NAME)
    sys.modules[MODULE_NAME] = module
    load_error = None
    try:
        compiled = compile(code, FILE_NAME, 'exec', dont_inherit=True)
        exec(compiled, module.__dict__)
    except BaseException as error:
        load_error = error_name(error)
    gc.collect(0)
    send({'type': 'loaded', 'loadLogs': log.drain(), 'loadError': load_error})
    if load_error is not None:
        return
    _call_all(module, request['calls'], send, log)
    if has_main_block(code):
        _run_as_main(compiled, send, log)


def _call_all(module, calls, send, log):
    for call in calls:
        args = [_decode(arg) for arg in call['args']]
        before = canonical(args)
        fn = getattr(module, call['entry'], None)
        earlier = _refusals
        if callable(fn):
            result = _text(_outcome(lambda: fn(*args), args))
        else:
            result = canonical({'missing': call['entry']})
        gc.collect(0)
        _report(send, call['entry'], before, result, log, canonical(args), earlier)


def _run_module(request, send, log):
    """Imports a module of a project by its dotted name, with the project's import roots first
    on sys.path, and calls its functions. A module that is no package and has a main block then
    runs once more as `python -m` would run it."""
    name = request['module']
    for root in reversed(request['roots']):
        sys.path.insert(0, os.path.abspath(root or os.curdir))
    module = None
    load_error = None
    try:
        module = importlib.import_module(name)
    except BaseException as error:
        load_error = error_name(error)
    gc.collect(0)
    send({'type': 'loaded', 'loadLogs': log.drain(), 'loadError': load_error})
    if module is None:
        return
    _call_all(module, request['calls'], send, log)
    origin = getattr(module.__spec__, 'origin', None)
    if hasattr(module, '__path__') or not origin or not _as_runner(_file_has_main_block, origin):
        return

    def as_main():
        # As `python -m` finds it: not imported yet, so runpy has nothing to warn about.
        imported = sys.modules.pop(name, None)
        try:
            runpy.run_module(name, run_name='__main__', alter_sys=True)
        finally:
            if imported is not None:
                sys.modules[name] = imported

    earlier = _refusals
    result = _text(_outcome(as_main))
    gc.collect(0)
    _report(send, '__main__', canonical([]), result, log, canonical([]), earlier)


def _file_has_main_block(path):
    with tokenize.open(path) as file:
        return has_main_block(file.read())


def _run_as_main(compiled, send, log):
    main = _module('__main__')
    saved = sys.modules.get('__main__')
    sys.modules['__main__'] = main
    earlier = _refusals
    try:
        result = _text(_outcome(lambda: exec(compiled, main.__dict__)))
    finally:
        sys.modules['__main__'] = saved
    gc.collect(0)
    _report(send, '__main__', canonical([]), result, log, canonical([]), earlier)


def _report(send, entry, args, result, log, after, earlier):
    """Sends what a call did. `earlier`: how many refusals there were before it, so a call that
    was refused something is marked, as what it did is not what it would do."""
    call = {'entry': entry, 'args': args, 'result': result, 'logs': log.drain(), 'after': after}
    if _refusals > earlier:
        call['refused'] = True
    send({'type': 'called', 'calls': [call]})


# A host that embeds Python ---------------------------------------------------------------------

# The modules through which code in Pyodide reaches the browser. CPython has none of them, so code
# that imports one fails the same way on the page as on the command line.
_HOST_MODULES = frozenset(('js', 'pyodide', 'pyodide_js', '_pyodide', 'micropip'))


def _host_module(name):
    return name.partition('.')[0] in _HOST_MODULES


def embed():
    """Readies this interpreter for a host that calls run() itself, as the page's worker does:
    the audit hook main() installs, and code that imports the host's own modules finds them
    missing, while the host's modules still import one another. This keeps code written for
    Pyodide from passing on the page and failing on the command line; it is not a wall, as
    importlib and sys.modules still reach them."""
    real_import = builtins.__import__

    def guarded_import(name, globals=None, locals=None, fromlist=(), level=0):
        importer = (globals or {}).get('__name__') or ''
        if level == 0 and _host_module(name) and not _host_module(importer):
            raise ModuleNotFoundError(f"No module named '{name}'", name=name)
        return real_import(name, globals, locals, fromlist, level)

    builtins.__import__ = guarded_import
    # Pyodide's asyncio.run runs coroutines on its own loop when one is running. run() sets that
    # loop aside, so CPython's is the one that runs, and with it the same frames in a traceback.
    asyncio.run = asyncio.runners.run
    sys.dont_write_bytecode = True
    _refuse_processes()
    sys.addaudithook(_audit)


# The command line ------------------------------------------------------------------------------

# Opening for writing, as the flags of an `open` audit event show it.
_WRITE_FLAGS = os.O_WRONLY | os.O_RDWR | os.O_APPEND | os.O_CREAT | os.O_TRUNC
# Audit events that change files, start processes or threads, reach the network or load native
# code. Each is a prefix: 'os.exec' covers every os.exec* function, 'os.kill' os.killpg too,
# 'shutil.' every shutil event, '_thread.start_' both ways threads start, and 'ctypes.' all of
# ctypes, which cannot even be imported without the native code the hook refuses.
_BLOCKED = ('os.remove', 'os.unlink', 'os.rename', 'os.rmdir', 'os.mkdir', 'os.symlink',
            'os.link', 'os.truncate', 'os.chmod', 'os.chown', 'os.utime', 'os.system',
            'os.kill', 'os.fork', 'os.forkpty', 'os.exec', 'os.spawn', 'os.posix_spawn',
            'os.startfile', 'shutil.', 'subprocess.Popen', '_thread.start_',
            'socket.connect', 'socket.bind', 'socket.sendto', 'socket.sendmsg',
            'socket.getaddrinfo', 'socket.gethostbyname', 'socket.gethostbyaddr',
            'socket.getnameinfo', 'ctypes.', '_winapi.CreateProcess', '_winapi.OpenProcess',
            '_winapi.TerminateProcess', '_winapi.CreateJunction', '_winapi.CopyFile2')
# What _winapi.CreateFile may ask for and still only read: an existing file, with no access
# that writes, deletes or changes it (GENERIC_READ and the rights FILE_GENERIC_READ is made of).
_OPEN_EXISTING = 3
_READ_ACCESS = 0x80000000 | 0x00120089
# The modules that start processes underneath subprocess. _winapi raises audit events of its
# own; _posixsubprocess does not, so its call is replaced (_refuse_processes). Importing either
# again is refused, though importlib can still make a new copy of one without an import.
_PROCESS_MODULES = ('_posixsubprocess', '_winapi')
# Where Linux shows any process's environment, the host's included, which a run does not get.
_ENVIRON = re.compile(r'/proc/.+/environ')


# How many times the code was refused something, which it may catch: a call that was is not
# compared (see _report).
_refusals = 0


def _refusal(what):
    global _refusals
    _refusals += 1
    return PermissionError('Refuctor does not let the code it checks ' + what)


def _refuse_processes():
    """Loads the modules that start processes, before the audit hook refuses that, and puts a
    refusal in the place of the call of _posixsubprocess that starts one, which code could make
    without going through subprocess and its audit event: in the module, and in subprocess,
    which takes it as it loads."""
    for name in _PROCESS_MODULES:
        try:
            importlib.import_module(name)
        except ImportError:
            pass
    posix = sys.modules.get('_posixsubprocess')
    if posix is not None:
        def fork_exec(*args, **kwargs):
            raise _refusal('call fork_exec')

        posix.fork_exec = fork_exec
        if 'subprocess' in sys.modules:
            sys.modules['subprocess']._fork_exec = fork_exec


def _audit(event, args):
    """Refuses what could change the machine: writing files, starting processes or threads,
    the network. A seat belt for code called with made-up arguments, which may happen to do any
    of these, not a sandbox: code written to get past it can."""
    if event == 'open':
        mode = args[1] if len(args) > 1 and isinstance(args[1], str) else ''
        flags = args[2] if len(args) > 2 and isinstance(args[2], int) else 0
        if any(c in mode for c in 'wax+') or flags & _WRITE_FLAGS:
            raise _refusal('write files')
        path = args[0]
        if isinstance(path, (str, bytes, os.PathLike)) and _ENVIRON.fullmatch(
                os.path.abspath(os.fsdecode(path))):
            raise _refusal('read environments')
    elif event == '_winapi.CreateFile':
        access, disposition = args[1], args[3]
        if access & ~_READ_ACCESS or disposition != _OPEN_EXISTING:
            raise _refusal('write files')
    elif event == 'sqlite3.connect':
        if args[0] != ':memory:':
            raise _refusal('open databases')
    elif event == 'import' and args[0] in _PROCESS_MODULES:
        raise _refusal('load ' + args[0])
    elif event.startswith(_BLOCKED):
        raise _refusal('call ' + event)


def _read_requests(stream, requests):
    """Hands each line from the host to the main thread, and ends the process when the stream
    ends, even in the middle of a run that would never finish: the host closed the pipe or died,
    and nobody waits for anything this process could still say. A dead host need not take its
    children with it, and a kill may reach only a launcher in front of Python, so the end of the
    pipe is the one sign that always comes."""
    try:
        for line in stream:
            requests.put(line)
    finally:
        os._exit(0)


def main():
    global _folder
    out = sys.stdout.buffer

    def send(message):
        # A line of its own even when the code wrote half a line to the real stdout.
        line = '\n' + MESSAGE_PREFIX + _dumps(message, ensure_ascii=True) + '\n'
        out.write(line.encode('ascii'))
        out.flush()

    # This file's folder is not the code's: nothing in it should be importable. The code's own
    # folder, when the host names one, is, as it is for `python file.py`, and is where it runs.
    sys.path.pop(0)
    if len(sys.argv) > 1:
        _folder = os.path.abspath(sys.argv[1])
        os.chdir(_folder)
        sys.path.insert(0, _folder)
    sys.dont_write_bytecode = True
    requests = queue.SimpleQueue()
    # A bare thread, which the threading module does not count, started before the audit hook
    # that refuses threads.
    _thread.start_new_thread(_read_requests, (sys.stdin.buffer, requests))
    _refuse_processes()
    sys.addaudithook(_audit)
    send({'type': 'ready'})
    while True:
        line = requests.get()
        if line.strip():
            run(_loads(line), send)


if __name__ == '__main__':
    main()
