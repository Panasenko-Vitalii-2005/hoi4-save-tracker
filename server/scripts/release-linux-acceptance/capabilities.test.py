"""Offline tests of the real approval reader; no host files, probes or subprocesses."""
import copy
import importlib.util
import io
import json
import pathlib
import stat
import sys
import types
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("capabilities", pathlib.Path(__file__).with_name("capabilities.py"))
# The Linux-only resource module is never used by read_approval. Model its import
# on Windows while exercising the complete real reader, not extracted AST code.
with patch.dict(sys.modules, {"resource": types.ModuleType("resource")}):
    helper = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(helper)
BASE = json.load(sys.stdin)


def read(host, *, wrong_hash=False):
    raw = json.dumps(host).encode()
    regular = types.SimpleNamespace(st_mode=stat.S_IFREG | 0o644, st_uid=0, st_nlink=1,
                                    st_size=len(raw), st_dev=1, st_ino=2, st_mtime_ns=1, st_ctime_ns=1)
    directory = types.SimpleNamespace(**{**vars(regular), "st_mode": stat.S_IFDIR | 0o755})
    fake = types.SimpleNamespace(path=types.SimpleNamespace(abspath=lambda p: p, realpath=lambda p: p, join=lambda *p: "/".join(p).replace("//", "/")),
        O_RDONLY=0, O_NOFOLLOW=0, lstat=lambda p: regular if p == helper.APPROVAL else directory,
        open=lambda *a: 7, fstat=lambda *a: regular, fdopen=lambda *a: io.BytesIO(raw), dup=lambda fd: fd,
        stat=lambda *a, **k: regular, close=lambda *a: None, getuid=lambda: 1000)
    with patch.object(helper, "os", fake):
        return helper.read_approval("0" * 64 if wrong_hash else helper.digest(host))


class ReaderTests(unittest.TestCase):
    def test_baseline_schema_2(self):
        host = copy.deepcopy(BASE)
        host["schemaVersion"] = 2
        host["docker"].pop("compatibilityProfile")
        host["docker"].pop("daemonId")
        self.assertEqual(read(host), host)

    def test_recovery_schema_3(self):
        host = copy.deepcopy(BASE)
        host["docker"].update(compatibilityProfile="ubuntu-engine-29.1.3-compose-2.40.3", engineVersion="29.1.3",
            composeSha256="93226cc2ea191353641921350ad87d96cb942e29a21c7c68c430adfd9954af34")
        self.assertEqual(read(host), host)

    def test_baseline_schema_3(self):
        self.assertEqual(read(BASE), BASE)

    def test_invalid_inputs(self):
        cases = [lambda h: h.update(schemaVersion=4), lambda h: h.pop("schemaVersion"),
            lambda h: h.update(schemaVersion="3"), lambda h: h.update(schemaVersion=True),
            lambda h: h["docker"].pop("daemonId"), lambda h: h["docker"].update(compatibilityProfile="unknown"),
            lambda h: h["docker"].update(engineVersion="29.1.3"), lambda h: h["identity"].update(uid=0),
            lambda h: h["identity"].update(user="root"), lambda h: h["linux"].pop("tools"),
            lambda h: h["linux"].update(scratchRoot="/tmp"), lambda h: h["linux"]["disposableAttestation"].update(asserted=False),
            lambda h: h["docker"].update(composeExecutable="/tmp/docker-compose"),
            lambda h: h["identity"].pop("machineIdSha256"), lambda h: h["docker"].update(composeSha256="malformed"),
            lambda h: h["docker"]["socket"].update(uid=False),
            lambda h: h["linux"]["os"].pop("versionId"), lambda h: h["linux"]["mounts"][0].update(fsType="nfs"),
            lambda h: h["linux"].update(proposedSubnets=["172.29.1.0/24"] * 3),
            lambda h: h["docker"].update(compatibilityProfile="ubuntu-engine-29.1.3-compose-2.40.3", engineVersion="29.1.3")]
        for change in cases:
            host = copy.deepcopy(BASE)
            change(host)
            with self.subTest(policy=host):
                with self.assertRaises((AssertionError, KeyError, TypeError, ValueError)):
                    read(host)

    def test_schema_2_cannot_select_recovery(self):
        host = copy.deepcopy(BASE)
        host["schemaVersion"] = 2
        host["docker"].pop("compatibilityProfile")
        host["docker"].pop("daemonId")
        host["docker"]["engineVersion"] = "29.1.3"
        with self.assertRaises(AssertionError):
            read(host)

    def test_wrong_fingerprint(self):
        with self.assertRaises(AssertionError):
            read(BASE, wrong_hash=True)


unittest.main(argv=[__file__], verbosity=2)
