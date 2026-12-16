import hashlib
import json
from pathlib import Path
import runpy
import subprocess
import unittest
from unittest.mock import patch


class PublishTests(unittest.TestCase):
    def test_windows_reuse_checks_actual_bytes_and_registered_task_without_elevation(self):
        source = Path(__file__).parent
        current = runpy.run_path(str(source/'apply-policy.py'))['windows_current']
        installed = {'policySha256': 'policy', 'taskMatches': True,
                     'collectorSha256': hashlib.sha256((source/'windows-telemetry.ps1').read_bytes()).hexdigest()}
        config = {'powershell': 'powershell.exe', 'windowsPath': 'C:\\Diagnostics'}
        def probe(command, **options):
            self.assertNotIn('RunAs', command)
            return subprocess.CompletedProcess(command, 0, json.dumps(installed), '')
        with patch('subprocess.check_output', return_value='C:\\source\\windows-task.ps1'), patch('subprocess.run', side_effect=probe):
            self.assertTrue(current(source, config, 'policy', True)['reused'])
            installed['taskMatches'] = False
            self.assertIsNone(current(source, config, 'policy', True))
            installed['taskMatches'] = True
            self.assertIsNone(current(source, config, 'changed-policy', True))
            installed['collectorSha256'] = 'changed-collector'
            self.assertIsNone(current(source, config, 'policy', True))
            self.assertTrue(current(source, config, 'policy', False)['reused'])
