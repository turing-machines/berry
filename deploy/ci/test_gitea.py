import configparser
import hashlib
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import gitea


class PortableInstallation(unittest.TestCase):
    def test_relocation_preserves_native_gitea_secrets_and_durable_data(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            binary = b'qualified server'
            identity = hashlib.sha256(binary).hexdigest()
            (root / 'inputs.json').write_text(json.dumps({'gitea': {'sha256': identity}}))
            original = root / 'original'
            with patch.object(gitea, 'HERE', root), patch.object(gitea, 'download', side_effect=lambda _, path: path.write_bytes(binary)) as download:
                gitea.prepare(original, 'http://127.0.0.1:3000', 3000)
                configuration = original / 'app.ini'
                # Gitea persists application keys outside any section and adds
                # its own installation secrets. Relocation must keep those bytes.
                self.assertTrue(configuration.read_text().startswith('APP_NAME ='))
                configuration.write_text(configuration.read_text() + '\n[oauth2]\nJWT_SECRET = retained-native-secret\n')
                data = original / 'data/repositories/team/project.git'
                data.mkdir(parents=True)
                (data / 'HEAD').write_text('ref: refs/heads/main\n')
                before = configparser.ConfigParser(interpolation=None)
                before.read_string('[DEFAULT]\n' + configuration.read_text())
                moved = root / 'relocated'
                original.rename(moved)
                result = gitea.prepare(moved, 'https://forge.example.test', 3001)
                after = configparser.ConfigParser(interpolation=None)
                after.read_string('[DEFAULT]\n' + Path(result['configuration']).read_text())
                self.assertEqual(dict(after['security']), dict(before['security']))
                self.assertEqual(after['oauth2']['JWT_SECRET'], 'retained-native-secret')
                self.assertEqual(after['server']['ROOT_URL'], 'https://forge.example.test/')
                self.assertEqual(after['server']['HTTP_PORT'], '3001')
                self.assertEqual(after['repository']['ROOT'], str(moved / 'data/repositories'))
                self.assertEqual((moved / data.relative_to(original) / 'HEAD').read_text(), 'ref: refs/heads/main\n')
                download.assert_called_once()


if __name__ == '__main__':
    unittest.main()
