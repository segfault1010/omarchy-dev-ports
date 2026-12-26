import importlib.util
import io
import json
import os
import signal
import subprocess
import unittest
from contextlib import redirect_stdout

MODULE_PATH = os.path.join(os.path.dirname(__file__), "..", "port-ctl.py")
SPEC = importlib.util.spec_from_file_location("port_ctl", MODULE_PATH)
port_ctl = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(port_ctl)


class FakeCompletedProcess:
    def __init__(self, returncode=0, stdout=""):
        self.returncode = returncode
        self.stdout = stdout


class PortCtlTests(unittest.TestCase):
    def test_parse_proc_stat_handles_spaces_and_parens_in_comm(self):
        # Field 1=pid, 2=(comm), 3=state (tail[0]), ..., 22=starttime (tail[19])
        tail = ["S"] + ["0"] * 18 + ["987654321", "100"]
        text = "1234 (my (weird) proc) " + " ".join(tail)
        parsed = port_ctl.parse_proc_stat_text(text)
        self.assertEqual(parsed, ("my (weird) proc", "987654321"))

    def test_pid_listening_on_port_exact_match(self):
        ss = (
            'LISTEN 0 512 127.0.0.1:3000 0.0.0.0:* users:(("node",pid=4242,fd=19))\n'
            'LISTEN 0 512 127.0.0.1:30000 0.0.0.0:* users:(("node",pid=42420,fd=19))\n'
        )
        self.assertTrue(port_ctl.pid_listening_on_port(ss, 4242, 3000))
        self.assertFalse(port_ctl.pid_listening_on_port(ss, 42420, 3000))
        self.assertFalse(port_ctl.pid_listening_on_port(ss, 4242, 30000))

    def test_stop_verified_sends_sigterm_via_pidfd_when_identity_and_port_match(self):
        events = []
        buf = io.StringIO()
        with redirect_stdout(buf):
            code = port_ctl.stop_verified(
                4242,
                3000,
                "123456",
                "node",
                pidfd_open_fn=lambda pid, flags: (events.append(("open", pid, flags)) or 99),
                read_identity_fn=lambda pid: (events.append(("stat", pid)) or ("node", "123456", 1024)),
                run_ss_fn=lambda port: (
                    events.append(("ss", port))
                    or FakeCompletedProcess(0, 'LISTEN 0 512 127.0.0.1:3000 0.0.0.0:* users:(("node",pid=4242,fd=10))\n')
                ),
                pidfd_send_signal_fn=lambda fd, sig: events.append(("signal", fd, sig)),
                close_fn=lambda fd: events.append(("close", fd)),
            )
        self.assertEqual(code, 0)
        self.assertEqual(json.loads(buf.getvalue())["ok"], True)
        self.assertEqual(
            events,
            [
                ("open", 4242, 0),
                ("stat", 4242),
                ("ss", 3000),
                ("signal", 99, signal.SIGTERM),
                ("close", 99),
            ],
        )

    def test_stop_verified_aborts_on_pid_reuse_starttime_mismatch(self):
        signaled = []
        closed = []
        buf = io.StringIO()
        with redirect_stdout(buf):
            code = port_ctl.stop_verified(
                4242,
                3000,
                "123456",
                "node",
                pidfd_open_fn=lambda pid, flags: 77,
                read_identity_fn=lambda pid: ("node", "999999", 1024),
                run_ss_fn=lambda port: FakeCompletedProcess(0, ""),
                pidfd_send_signal_fn=lambda fd, sig: signaled.append((fd, sig)),
                close_fn=lambda fd: closed.append(fd),
            )
        self.assertEqual(code, 3)
        self.assertEqual(json.loads(buf.getvalue())["reason"], "pid_reused")
        self.assertEqual(signaled, [])
        self.assertEqual(closed, [77])

    def test_stop_verified_aborts_on_comm_mismatch(self):
        signaled = []
        buf = io.StringIO()
        with redirect_stdout(buf):
            code = port_ctl.stop_verified(
                4242,
                3000,
                "123456",
                "node",
                pidfd_open_fn=lambda pid, flags: 77,
                read_identity_fn=lambda pid: ("postgres", "123456", 1024),
                run_ss_fn=lambda port: FakeCompletedProcess(0, ""),
                pidfd_send_signal_fn=lambda fd, sig: signaled.append((fd, sig)),
                close_fn=lambda fd: None,
            )
        self.assertEqual(code, 3)
        self.assertEqual(json.loads(buf.getvalue())["reason"], "pid_reused")
        self.assertEqual(signaled, [])

    def test_stop_verified_aborts_when_port_no_longer_bound_by_pid(self):
        signaled = []
        buf = io.StringIO()
        with redirect_stdout(buf):
            code = port_ctl.stop_verified(
                4242,
                3000,
                "123456",
                "node",
                pidfd_open_fn=lambda pid, flags: 77,
                read_identity_fn=lambda pid: ("node", "123456", 1024),
                run_ss_fn=lambda port: FakeCompletedProcess(
                    0, 'LISTEN 0 512 127.0.0.1:3000 0.0.0.0:* users:(("node",pid=8888,fd=10))\n'
                ),
                pidfd_send_signal_fn=lambda fd, sig: signaled.append((fd, sig)),
                close_fn=lambda fd: None,
            )
        self.assertEqual(code, 4)
        self.assertEqual(json.loads(buf.getvalue())["reason"], "port_changed")
        self.assertEqual(signaled, [])

    def test_stop_rejects_invalid_arguments(self):
        for bad_args in (
            ["abc", "3000", "123"],
            ["4242", "99999", "123"],
            ["4242", "3000", "not-ticks"],
            ["0", "3000", "123"],
        ):
            buf = io.StringIO()
            with redirect_stdout(buf):
                code = port_ctl.cmd_stop(bad_args)
            self.assertEqual(code, 1)
            self.assertEqual(json.loads(buf.getvalue())["reason"], "invalid_args")

    def test_scan_returns_valid_json(self):
        buf = io.StringIO()
        with redirect_stdout(buf):
            code = port_ctl.cmd_scan()
        self.assertEqual(code, 0)
        data = json.loads(buf.getvalue())
        self.assertTrue(data["ok"])
        self.assertIsInstance(data["entries"], list)

    def test_stop_real_pid_reuse_refuses_to_signal_subprocess(self):
        proc = subprocess.Popen(["sleep", "30"])
        try:
            comm, real_start, _ = port_ctl.read_proc_identity(proc.pid)
            self.assertIsNotNone(real_start)
            wrong_start = str(int(real_start) + 1)
            buf = io.StringIO()
            with redirect_stdout(buf):
                code = port_ctl.stop_verified(proc.pid, 3000, wrong_start, comm)
            self.assertEqual(code, 3)
            self.assertEqual(json.loads(buf.getvalue())["reason"], "pid_reused")
            self.assertIsNone(proc.poll(), "process must remain alive when startTime mismatches")
        finally:
            proc.terminate()
            proc.wait(timeout=5)


if __name__ == "__main__":
    unittest.main()
