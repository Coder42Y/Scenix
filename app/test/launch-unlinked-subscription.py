#!/usr/bin/python3 -I
"""Linux-only Electron test launcher. Never fall back to unisolated execution."""
import ctypes as c
import errno
import os
from pathlib import Path
import platform
import socket
import sys


# Native syscall IDs on the supported 64-bit Linux test architectures.
LANDLOCK_CREATE_RULESET = 444
LANDLOCK_RESTRICT_SELF = 446
LANDLOCK_CREATE_RULESET_VERSION = 1
LANDLOCK_ACCESS_NET_CONNECT_TCP = 1 << 1
PR_SET_NO_NEW_PRIVS = 38


def restrict_egress():
    if platform.machine() not in ('aarch64', 'x86_64'):
        raise RuntimeError('network isolation requires Linux arm64 or x64')
    libc = c.CDLL(None, use_errno=True)
    abi = libc.syscall(LANDLOCK_CREATE_RULESET, None, 0, LANDLOCK_CREATE_RULESET_VERSION)
    if abi < 4:
        raise RuntimeError('Landlock ABI 4 or later is required to deny TCP connect')
    # ABI v4 ruleset attributes: handled filesystem rights, handled network rights.
    attributes = (c.c_uint64 * 2)(0, LANDLOCK_ACCESS_NET_CONNECT_TCP)
    fd = libc.syscall(LANDLOCK_CREATE_RULESET, c.byref(attributes), c.sizeof(attributes), 0)
    if fd < 0:
        raise OSError(c.get_errno(), 'Landlock ruleset creation failed')
    try:
        if libc.prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) != 0:
            raise OSError(c.get_errno(), 'no_new_privs failed')
        if libc.syscall(LANDLOCK_RESTRICT_SELF, fd, 0) != 0:
            raise OSError(c.get_errno(), 'Landlock TCP egress restriction failed')
    finally:
        os.close(fd)

    # Playwright requires two inbound loopback TCP listeners. Allow stream
    # sockets for them, but do not allow UDP, raw sockets, or alternative IP APIs.
    class Compare(c.Structure):
        _fields_ = [('arg', c.c_uint), ('op', c.c_int), ('a', c.c_uint64), ('b', c.c_uint64)]

    ne, eq, gt, masked_eq = 1, 4, 6, 7  # scmp_compare values from seccomp.h
    seccomp = c.CDLL('libseccomp.so.2')
    seccomp.seccomp_init.argtypes = [c.c_uint32]
    seccomp.seccomp_init.restype = c.c_void_p
    seccomp.seccomp_syscall_resolve_name.argtypes = [c.c_char_p]
    seccomp.seccomp_rule_add_array.argtypes = [c.c_void_p, c.c_uint32, c.c_int, c.c_uint, c.POINTER(Compare)]
    seccomp.seccomp_load.argtypes = [c.c_void_p]
    seccomp.seccomp_release.argtypes = [c.c_void_p]
    ctx = seccomp.seccomp_init(0x7fff0000)  # SCMP_ACT_ALLOW
    if not ctx:
        raise RuntimeError('seccomp initialization failed')

    def deny(name, *comparisons):
        syscall = seccomp.seccomp_syscall_resolve_name(name.encode())
        args = (Compare * len(comparisons))(*comparisons)
        if syscall < 0 or seccomp.seccomp_rule_add_array(ctx, 0x00050000 | errno.EPERM, syscall, len(args), args) != 0:
            raise RuntimeError(f'cannot install seccomp rule: {name}')

    try:
        # Keep only AF_UNIX=1, AF_INET=2 and AF_INET6=10.
        deny('socket', Compare(0, gt, socket.AF_INET6, 0))
        for family in (0, *range(3, 10)):
            deny('socket', Compare(0, eq, family, 0))
        deny('socketpair', Compare(0, ne, socket.AF_UNIX, 0))
        for family in (socket.AF_INET, socket.AF_INET6):
            for kind in range(16):
                if kind != socket.SOCK_STREAM:
                    deny('socket', Compare(0, eq, family, 0), Compare(1, masked_eq, 0xf, kind))
            # Default TCP (0) and explicit TCP (6) are the only permitted IP protocols.
            deny('socket', Compare(0, eq, family, 0), Compare(2, gt, socket.IPPROTO_TCP, 0))
            for protocol in range(1, socket.IPPROTO_TCP):
                deny('socket', Compare(0, eq, family, 0), Compare(2, eq, protocol, 0))
        deny('io_uring_setup')
        for name, arg in [('sendto', 3), ('sendmsg', 2), ('sendmmsg', 3)]:
            deny(name, Compare(arg, masked_eq, socket.MSG_FASTOPEN, socket.MSG_FASTOPEN))
        if seccomp.seccomp_load(ctx) != 0:
            raise RuntimeError('seccomp load failed')
    finally:
        seccomp.seccomp_release(ctx)


def launch():
    profile = Path(os.environ['SCENIX_SUBSCRIPTION_PROFILE'])
    if (not profile.is_absolute() or profile.is_symlink() or profile.stat().st_uid != os.getuid()
            or profile.stat().st_mode & 0o077 or any(profile.iterdir())):
        raise RuntimeError('fresh empty profile (0700) required')
    executable = Path(os.environ['SCENIX_SUBSCRIPTION_ELECTRON'])
    if not executable.is_absolute():
        raise RuntimeError('absolute path to a raw Electron binary required')
    with executable.open('rb') as binary:
        if binary.read(4) != b'\x7fELF':
            raise RuntimeError('raw Electron ELF binary required, not the fixture launcher')

    env = {key: os.environ[key] for key in ('DISPLAY', 'XAUTHORITY') if key in os.environ}
    env.update(PATH='/usr/bin:/bin', LANG='C.UTF-8', SCENIX_UNATTENDED_TEST='1',
               SCENIX_PROVIDER='openai-codex', SCENIX_MODEL='gpt-5.6-luna',
               DBUS_SESSION_BUS_ADDRESS='unix:path=/dev/null', DBUS_SYSTEM_BUS_ADDRESS='unix:path=/dev/null')
    for key in ('HOME', 'PI_CODING_AGENT_DIR', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME',
                'XDG_CACHE_HOME', 'XDG_STATE_HOME', 'XDG_RUNTIME_DIR', 'TMPDIR'):
        directory = profile / key.lower()
        directory.mkdir(mode=0o700)
        env[key] = str(directory)
    restrict_egress()
    os.execve(executable, [str(executable), *sys.argv[1:]], env)


if __name__ == '__main__':
    try:
        launch()
    except (KeyError, OSError, RuntimeError) as error:
        print(f'Scenix unlinked subscription launcher refused to start: {error}', file=sys.stderr)
        sys.exit(2)
