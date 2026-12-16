import asyncio
import socket
import subprocess
import sys
import tempfile
import textwrap
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, Mock

from supervisor import Host


class CancellationTests(unittest.TestCase):
    def test_stalled_client_output_cannot_block_cancellation_or_other_output(self):
        async def check():
            sending, stalled = socket.socketpair()
            sending.setsockopt(socket.SOL_SOCKET, socket.SO_SNDBUF, 1024)
            _, writer = await asyncio.open_connection(sock=sending)
            try:
                writer.transport.set_write_buffer_limits(high=1024, low=0)
                writer.write(b'x' * 65536)
                self.assertGreater(writer.transport.get_write_buffer_size(), 1024)
                with tempfile.TemporaryDirectory() as root:
                    group = Path(root)
                    (group / 'cgroup.procs').write_text('')
                    host = Host.__new__(Host)
                    host.limits = {'lifecycle': {'requestSeconds': .01, 'cancelGraceSeconds': 0}}
                    host.changed = asyncio.Event()
                    host.record = Mock()
                    job = {'id': 'stalled', 'writer': writer, 'group': group, 'done': asyncio.Event(), 'cancel': False}
                    output = asyncio.create_task(host.send(job, type='stdout', data='retained output'))
                    await asyncio.wait_for(asyncio.gather(output, host.cancel(job, 'client-cancelled')), 1)
                    self.assertEqual((group / 'cgroup.kill').read_text(), '1')
                    self.assertTrue(job['cancel'])
                    self.assertTrue(host.changed.is_set())
                    self.assertTrue(writer.is_closing())
                    host.record.assert_any_call('client-output-timeout', job='stalled', timeoutSeconds=.01)
            finally:
                stalled.close()
                writer.close()
                await writer.wait_closed()
        asyncio.run(check())

    def test_zero_pid_cannot_signal_the_supervisor_process_group(self):
        # Isolate the witness itself so the original kill(0) defect cannot
        # interrupt the test runner or another accepted workload.
        script = textwrap.dedent('''
            import asyncio, signal, subprocess, sys, tempfile
            from pathlib import Path
            from unittest.mock import AsyncMock, Mock
            from supervisor import Host

            received = []
            signal.signal(signal.SIGTERM, lambda signum, frame: received.append(signum))
            child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(30)'])
            try:
                with tempfile.TemporaryDirectory() as root:
                    group = Path(root)
                    (group / 'cgroup.procs').write_text('0\\n' + str(child.pid) + '\\n')
                    host = Host.__new__(Host)
                    host.limits = {'lifecycle': {'cancelGraceSeconds': 0}}
                    host.record = Mock()
                    host.send = AsyncMock()
                    job = {'id': 'owned', 'group': group, 'done': asyncio.Event()}
                    asyncio.run(host.cancel(job, 'client-cancelled'))
                    assert child.wait(timeout=5) == -signal.SIGTERM
                    assert (group / 'cgroup.kill').read_text() == '1'
                    assert not received, 'Cancellation signalled the supervisor process group'
            finally:
                if child.poll() is None: child.kill()
                child.wait(timeout=5)
        ''')
        result = subprocess.run([sys.executable, '-c', script], cwd=Path(__file__).parent,
                                start_new_session=True, capture_output=True, text=True, timeout=15)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_completed_job_needs_no_second_cgroup_cancellation(self):
        async def check():
            with tempfile.TemporaryDirectory() as root:
                host = Host.__new__(Host)
                host.record = Mock()
                host.send = AsyncMock()
                done = asyncio.Event()
                done.set()
                job = {'id': 'finished', 'group': Path(root) / 'already-retired', 'done': done}
                await host.cancel(job, 'host-stopped')
                host.record.assert_not_called()
                host.send.assert_not_called()
        asyncio.run(check())
