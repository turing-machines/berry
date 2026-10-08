"""Exercise actual OpenSSL refusals before any certificate publication."""
import importlib.util
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("turn_provision", Path(__file__).with_name("provision.py"))
provision = importlib.util.module_from_spec(spec)
spec.loader.exec_module(provision)


class CertificatePublication(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.source = self.root / "source"
        self.target = self.root / "target"
        self.source.mkdir()
        self.target.mkdir()
        self.name = "relay.example.invalid"
        self.generate(self.name, 2)
        self.profile = {"tls_hostname": self.name, "certificate_directory": str(self.source)}
        self.environment = patch.dict(os.environ, {"SSL_CERT_FILE": str(self.source / (self.name + ".crt")), "SSL_CERT_DIR": str(self.root / "absent")})
        self.environment.start()
        self.addCleanup(self.environment.stop)

    def generate(self, name, days):
        subprocess.run(["openssl", "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes",
                        "-keyout", str(self.source / (name + ".key")), "-out", str(self.source / (name + ".crt")),
                        "-days", str(days), "-subj", "/CN=" + name, "-addext", "subjectAltName=DNS:" + name],
                       check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=10)

    def refused(self, profile=None):
        with patch.object(provision, "write") as publish:
            with self.assertRaises((ValueError, subprocess.CalledProcessError)):
                provision.certificate(profile or self.profile, self.target)
            publish.assert_not_called()
        self.assertEqual(list(self.target.iterdir()), [])

    def test_hostname_mismatch_refuses_before_publication(self):
        other = "unrelated.invalid"
        for suffix in (".crt", ".key"):
            (self.source / (other + suffix)).write_bytes((self.source / (self.name + suffix)).read_bytes())
        self.refused({**self.profile, "tls_hostname": other})

    def test_untrusted_chain_refuses_before_publication(self):
        self.generate("untrusted.invalid", 2)
        with patch.dict(os.environ, {"SSL_CERT_FILE": str(self.source / "untrusted.invalid.crt")}):
            self.refused()

    def test_mismatched_key_refuses_before_publication(self):
        self.generate("another.invalid", 2)
        (self.source / (self.name + ".key")).write_bytes((self.source / "another.invalid.key").read_bytes())
        self.refused()

    def test_expiring_certificate_refuses_before_publication(self):
        self.generate(self.name, 1)
        self.refused()

    def test_valid_pair_is_published_once(self):
        with patch.object(provision, "write", side_effect=lambda path, value: path.write_bytes(value)) as publish:
            first = provision.certificate(self.profile, self.target)
            second = provision.certificate(self.profile, self.target)
            self.assertEqual(publish.call_count, 2)
        self.assertTrue(first[0])
        self.assertFalse(second[0])
        self.assertEqual(first[1], second[1])
        self.assertEqual((self.target / "certificate.pem").read_bytes(), (self.source / (self.name + ".crt")).read_bytes())


if __name__ == "__main__":
    unittest.main()
