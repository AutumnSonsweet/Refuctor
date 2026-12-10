/**
 * The top-level modules of Python's standard library, for telling code that needs nothing
 * installed from code that does: the union of `sys.stdlib_module_names` of CPython 3.12 and 3.13,
 * and the modules 3.10 and 3.11 had that 3.12 removed.
 */
const NAMES = `
__future__ _abc _aix_support _android_support _apple_support _ast _asyncio _bisect _blake2 _bz2
_codecs _codecs_cn _codecs_hk _codecs_iso2022 _codecs_jp _codecs_kr _codecs_tw _collections
_collections_abc _colorize _compat_pickle _compression _contextvars _crypt _csv _ctypes _curses
_curses_panel _datetime _dbm _decimal _elementtree _frozen_importlib _frozen_importlib_external
_functools _gdbm _hashlib _heapq _imp _interpchannels _interpqueues _interpreters _io
_ios_support _json _locale _lsprof _lzma _markupbase _md5 _msi _multibytecodec _multiprocessing
_opcode _opcode_metadata _operator _osx_support _overlapped _pickle _posixshmem _posixsubprocess
_py_abc _pydatetime _pydecimal _pyio _pylong _pyrepl _queue _random _scproxy _sha1 _sha2 _sha3
_signal _sitebuiltins _socket _sqlite3 _sre _ssl _stat _statistics _string _strptime _struct
_suggestions _symtable _sysconfig _thread _threading_local _tkinter _tokenize _tracemalloc
_typing _uuid _warnings _weakref _weakrefset _winapi _wmi _zoneinfo abc aifc antigravity
argparse array ast asynchat asyncio asyncore atexit audioop base64 bdb binascii binhex bisect
builtins bz2 cProfile calendar cgi cgitb chunk cmath cmd code codecs codeop collections colorsys
compileall concurrent configparser contextlib contextvars copy copyreg crypt csv ctypes curses
dataclasses datetime dbm decimal difflib dis distutils doctest email encodings ensurepip enum
errno faulthandler fcntl filecmp fileinput fnmatch fractions ftplib functools gc genericpath
getopt getpass gettext glob graphlib grp gzip hashlib heapq hmac html http idlelib imaplib
imghdr imp importlib inspect io ipaddress itertools json keyword lib2to3 linecache locale
logging lzma mailbox mailcap marshal math mimetypes mmap modulefinder msilib msvcrt
multiprocessing netrc nis nntplib nt ntpath nturl2path numbers opcode operator optparse os
ossaudiodev pathlib pdb pickle pickletools pipes pkgutil platform plistlib poplib posix
posixpath pprint profile pstats pty pwd py_compile pyclbr pydoc pydoc_data pyexpat queue quopri
random re readline reprlib resource rlcompleter runpy sched secrets select selectors shelve
shlex shutil signal site smtpd smtplib sndhdr socket socketserver spwd sqlite3 sre_compile
sre_constants sre_parse ssl stat statistics string stringprep struct subprocess sunau symtable
sys sysconfig syslog tabnanny tarfile telnetlib tempfile termios textwrap this threading time
timeit tkinter token tokenize tomllib trace traceback tracemalloc tty turtle turtledemo types
typing unicodedata unittest urllib uu uuid venv warnings wave weakref webbrowser winreg winsound
wsgiref xdrlib xml xmlrpc zipapp zipfile zipimport zlib zoneinfo
`;

export const STDLIB_MODULES: ReadonlySet<string> = new Set(NAMES.split(/\s+/).filter(Boolean));

/**
 * The top-level modules `import json`, `import copy` and `import threading` may load, the module
 * itself included: a module of the program's own named like any of them would be found in its
 * place, from the folder Python runs a script in or another folder before the standard library
 * on `sys.path`. Measured on CPython 3.12 and 3.13, with site and without, which leaves more
 * for the import to load, on Windows (`ntpath`) and for POSIX (`posixpath`), with what 3.10 (the
 * `sre_` modules) and 3.14 (`_contextvars`, and `_py_warnings`, which warnings loads) load
 * besides, read from their source rather than measured. Left out: the modules built into the
 * interpreter on every platform, `_collections`, `_functools`, `_operator`, `_sre`, `_stat` and
 * `itertools`, and `_winapi`, built in where it exists, which no file stands in for.
 */
const LOADS = new Map<string, readonly string[]>(
  Object.entries({
    json: `json _collections_abc _json collections copyreg enum functools keyword operator re
      reprlib sre_compile sre_constants sre_parse types`,
    copy: 'copy _collections_abc _weakrefset copyreg types weakref',
    threading: `threading _collections_abc _contextvars _py_warnings _weakrefset collections
      functools genericpath keyword ntpath operator os posixpath reprlib stat types warnings`,
  }).map(([module, names]) => [module, names.split(/\s+/)]),
);

/** The top-level modules `import module` may load (see `LOADS`): only itself, for one not listed. */
export function loadedBy(module: string): readonly string[] {
  return LOADS.get(module) ?? [module];
}
