#!/usr/bin/env python3
"""Scan listening TCP ports with kernel process identity and safely stop them.

Subcommands:
  scan
      Outputs bounded JSON with active TCP LISTEN entries including each
      process's immutable /proc/<pid>/stat starttime and comm, plus VmRSS KB.

  stop <pid> <port> <start_time> [expected_comm]
      Opens a pidfd for <pid>, verifies its /proc/<pid>/stat starttime (and
      comm when provided) still matches, verifies <pid> is still listening on
      <port> via `ss`, and only then delivers SIGTERM via pidfd_send_signal.
      Holding the pidfd across verification and signal delivery prevents
      terminating an unrelated process after PID reuse.
"""

import json
import os
import re
import signal
import subprocess
import sys

MAX_PORTS = 64
MAX_PID = 4194304
MIN_PORT = 1
MAX_PORT = 65535
DIGITS_RE = re.compile(r"^\d+$")
PROC_USER_RE = re.compile(r'users:\(\("([^"]{1,64})",pid=(\d+)')
VMRSS_RE = re.compile(r"^VmRSS:\s+(\d+)\s+kB$", re.MULTILINE)


def parse_local_endpoint(endpoint):
    raw = str(endpoint or "").strip()
    idx = raw.rfind(":")
    if idx <= 0 or idx == len(raw) - 1:
        return None
    host = raw[:idx]
    port_str = raw[idx + 1 :]
    if not DIGITS_RE.match(port_str):
        return None
    port = int(port_str)
    if port < MIN_PORT or port > MAX_PORT:
        return None
    pct = host.find("%")
    if pct >= 0:
        host = host[:pct]
    if host.startswith("[") and host.endswith("]"):
        host = host[1:-1]
    return host[:64], port


def parse_proc_stat_text(text):
    """Return (comm, start_time) from /proc/<pid>/stat text, or None."""
    if not text:
        return None
    open_paren = text.find("(")
    close_paren = text.rfind(")")
    if open_paren < 0 or close_paren <= open_paren:
        return None
    comm = text[open_paren + 1 : close_paren]
    tail = text[close_paren + 1 :].strip().split()
    # Field 3 (state) is tail[0], so field 22 (starttime) is tail[19].
    if len(tail) <= 19:
        return None
    start_time = tail[19]
    if not DIGITS_RE.match(start_time):
        return None
    return comm, start_time


def read_proc_identity(pid):
    """Return (comm, start_time, rss_kb) for pid, or (None, None, 0)."""
    try:
        with open(f"/proc/{pid}/stat", "r", encoding="utf-8", errors="replace") as fh:
            stat_text = fh.read(4096)
    except OSError:
        return None, None, 0

    parsed = parse_proc_stat_text(stat_text)
    if not parsed:
        return None, None, 0
    comm, start_time = parsed

    rss_kb = 0
    try:
        with open(f"/proc/{pid}/status", "r", encoding="utf-8", errors="replace") as fh:
            status_text = fh.read(16384)
        m = VMRSS_RE.search(status_text)
        if m:
            rss_kb = int(m.group(1))
    except OSError:
        pass

    return comm, start_time, rss_kb


def run_ss(port=None):
    cmd = ["ss", "-tlnpH"]
    if port is not None:
        cmd.append(f"sport = :{port}")
    return subprocess.run(
        cmd,
        capture_output=True,
        text=True,
        timeout=5,
        check=False,
    )


def pid_listening_on_port(ss_output, pid, port):
    """Return True if ss_output shows pid actively LISTENing on port."""
    for raw_line in str(ss_output or "").splitlines():
        line = raw_line.strip()
        if not line.startswith("LISTEN"):
            continue
        parts = line.split()
        if len(parts) < 4:
            continue
        ep = parse_local_endpoint(parts[3])
        if not ep or ep[1] != port:
            continue
        for match in PROC_USER_RE.finditer(line):
            try:
                line_pid = int(match.group(2))
            except ValueError:
                continue
            if line_pid == pid:
                return True
    return False


def cmd_scan():
    try:
        proc = run_ss()
    except (OSError, subprocess.SubprocessError):
        print(json.dumps({"ok": False, "reason": "scan_failed", "entries": []}))
        return 1

    if proc.returncode != 0:
        print(json.dumps({"ok": False, "reason": "scan_failed", "entries": []}))
        return 1

    seen = set()
    ident_cache = {}
    entries = []

    for raw_line in proc.stdout.splitlines():
        line = raw_line.strip()
        if not line.startswith("LISTEN"):
            continue
        parts = line.split()
        if len(parts) < 4:
            continue
        ep = parse_local_endpoint(parts[3])
        if not ep:
            continue
        host, port = ep

        proc_name = ""
        pid = 0
        m = PROC_USER_RE.search(line)
        if m:
            proc_name = m.group(1)[:64]
            try:
                candidate_pid = int(m.group(2))
            except ValueError:
                candidate_pid = 0
            if 1 <= candidate_pid <= MAX_PID:
                pid = candidate_pid

        key = (port, pid)
        if key in seen:
            continue
        seen.add(key)

        comm = ""
        start_time = ""
        rss_kb = 0
        if pid > 0:
            if pid not in ident_cache:
                ident_cache[pid] = read_proc_identity(pid)
            c, st, rss = ident_cache[pid]
            if c is not None and st is not None:
                comm = c
                start_time = st
                rss_kb = rss
                if not proc_name:
                    proc_name = comm[:64]

        entries.append(
            {
                "port": port,
                "host": host,
                "process": proc_name,
                "pid": pid,
                "comm": comm,
                "startTime": start_time,
                "rssKb": rss_kb,
            }
        )
        if len(entries) >= MAX_PORTS:
            break

    print(json.dumps({"ok": True, "entries": entries}))
    return 0


def parse_positive_int(raw, low, high):
    s = str(raw or "").strip()
    if not DIGITS_RE.match(s):
        return None
    val = int(s)
    if val < low or val > high:
        return None
    return val


def emit_result(ok, reason, exit_code, **extra):
    payload = {"ok": ok, "reason": reason}
    payload.update(extra)
    print(json.dumps(payload))
    return exit_code


def stop_verified(
    pid,
    port,
    expected_start_time,
    expected_comm="",
    *,
    pidfd_open_fn=None,
    pidfd_send_signal_fn=None,
    read_identity_fn=None,
    run_ss_fn=None,
    close_fn=None,
):
    if pidfd_open_fn is None:
        if not hasattr(os, "pidfd_open"):
            return emit_result(False, "unsupported", 2)
        pidfd_open_fn = os.pidfd_open
    if pidfd_send_signal_fn is None:
        if not hasattr(signal, "pidfd_send_signal"):
            return emit_result(False, "unsupported", 2)
        pidfd_send_signal_fn = signal.pidfd_send_signal
    if read_identity_fn is None:
        read_identity_fn = read_proc_identity
    if run_ss_fn is None:
        run_ss_fn = run_ss
    if close_fn is None:
        close_fn = os.close

    try:
        pidfd = pidfd_open_fn(pid, 0)
    except ProcessLookupError:
        return emit_result(False, "exited", 5, pid=pid, port=port)
    except PermissionError:
        return emit_result(False, "permission_denied", 6, pid=pid, port=port)
    except OSError:
        return emit_result(False, "signal_failed", 7, pid=pid, port=port)

    try:
        actual_comm, actual_start_time, _ = read_identity_fn(pid)
        if actual_start_time is None or actual_start_time != expected_start_time:
            return emit_result(False, "pid_reused", 3, pid=pid, port=port)
        if expected_comm and actual_comm != expected_comm:
            return emit_result(False, "pid_reused", 3, pid=pid, port=port)

        try:
            ss_proc = run_ss_fn(port)
        except (OSError, subprocess.SubprocessError):
            return emit_result(False, "verify_failed", 4, pid=pid, port=port)

        if ss_proc.returncode != 0 or not pid_listening_on_port(ss_proc.stdout, pid, port):
            return emit_result(False, "port_changed", 4, pid=pid, port=port)

        try:
            pidfd_send_signal_fn(pidfd, signal.SIGTERM)
        except ProcessLookupError:
            return emit_result(False, "exited", 5, pid=pid, port=port)
        except PermissionError:
            return emit_result(False, "permission_denied", 6, pid=pid, port=port)
        except OSError:
            return emit_result(False, "signal_failed", 7, pid=pid, port=port)

        return emit_result(True, "stopped", 0, pid=pid, port=port)
    finally:
        close_fn(pidfd)


def cmd_stop(args):
    if len(args) < 3 or len(args) > 4:
        return emit_result(False, "invalid_args", 1)

    pid = parse_positive_int(args[0], 1, MAX_PID)
    port = parse_positive_int(args[1], MIN_PORT, MAX_PORT)
    expected_start_time = str(args[2] or "").strip()
    expected_comm = str(args[3]) if len(args) == 4 else ""

    if pid is None or port is None or not DIGITS_RE.match(expected_start_time):
        return emit_result(False, "invalid_args", 1)

    return stop_verified(pid, port, expected_start_time, expected_comm)


def main(argv):
    if len(argv) < 2:
        return emit_result(False, "invalid_args", 1)
    action = argv[1]
    if action == "scan" and len(argv) == 2:
        return cmd_scan()
    if action == "stop":
        return cmd_stop(argv[2:])
    return emit_result(False, "invalid_args", 1)


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
