"""Infrastructure probe only. No Docker, foreign PID, signal or cleanup API."""
import hashlib
import ipaddress
import json
import os
import stat
import subprocess
import sys
import tempfile
import resource
import re
from types import SimpleNamespace

KEYS = ("flock", "fdInheritance", "processGroups", "startIdentity", "procFd", "pidfd")
SCRATCH = "/home/tester/hoi4-release-scratch"
APPROVAL = "/etc/hoi4-release-acceptance/host.json"


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()).hexdigest()


def protected_path(file, uid, private=False):
    assert os.path.abspath(file) == file and os.path.realpath(file) == file
    current = "/"
    for part in [""] + file.lstrip("/").split("/"):
        if part:
            current = os.path.join(current, part)
        info = os.lstat(current)
        assert not stat.S_ISLNK(info.st_mode) and info.st_uid in (0, uid)
        assert info.st_mode & 0o022 == 0
    if private:
        assert info.st_mode & 0o077 == 0 and stat.S_ISDIR(info.st_mode)
    return info


def validate_policy(host):
    # Schema 2 has only the historical baseline meaning. Schema 3 explicitly
    # selects a reviewed profile; never infer one from an Engine/API version.
    def exact(value, keys):
        assert type(value) is dict and set(value) == set(keys.split())

    def sha(value):
        return type(value) is str and re.fullmatch(r"[a-f0-9]{64}", value) is not None

    def executable(value):
        return type(value) is str and value.startswith("/usr/") and "\\" not in value and not re.search(r"[\x00\r\n]", value) and all(p not in ("", ".", "..") for p in value[1:].split("/"))

    exact(host, "schemaVersion disposable identity acceptanceRoot inputRoot docker linux")
    assert type(host["schemaVersion"]) is int and host["schemaVersion"] in (2, 3) and host["disposable"] is True
    assert host["acceptanceRoot"] == "/home/tester/hoi4-release-acceptance" and host["inputRoot"] == "/home/tester/acceptance-inputs"
    identity, docker, linux = host["identity"], host["docker"], host["linux"]
    exact(identity, "platform architecture user uid machineIdSha256 dmiProductUuid rootDevice")
    assert identity["platform"] == "linux" and identity["architecture"] == "x64" and identity["user"] == "tester"
    assert type(identity["uid"]) is int and identity["uid"] == os.getuid() > 0 and sha(identity["machineIdSha256"])
    assert identity["dmiProductUuid"] is None or type(identity["dmiProductUuid"]) is str and re.fullmatch(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}", identity["dmiProductUuid"])
    assert type(identity["rootDevice"]) is str and re.fullmatch(r"[0-9]{1,32}", identity["rootDevice"])
    extra = " compatibilityProfile daemonId" if host["schemaVersion"] == 3 else ""
    exact(docker, "context endpoint socket executable executableSha256 composeExecutable composeSha256 nodeExecutable nodeSha256 configDirectory engineVersion" + extra)
    selected = docker["compatibilityProfile"] if host["schemaVersion"] == 3 else "engine-29.9.1-compose-5.6.0"
    profiles = {"engine-29.9.1-compose-5.6.0": "29.9.1", "ubuntu-engine-29.1.3-compose-2.40.3": "29.1.3"}
    assert type(selected) is str and selected in profiles and docker["engineVersion"] == profiles[selected]
    assert docker["composeExecutable"] == "/usr/libexec/docker/cli-plugins/docker-compose"
    if selected == "ubuntu-engine-29.1.3-compose-2.40.3":
        assert docker["composeSha256"] == "93226cc2ea191353641921350ad87d96cb942e29a21c7c68c430adfd9954af34"
    if host["schemaVersion"] == 3:
        assert type(docker["daemonId"]) is str and re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9:-]{5,127}", docker["daemonId"])
    assert docker["context"] == "default" and docker["endpoint"] == "unix:///var/run/docker.sock"
    assert docker["configDirectory"] == "/home/tester/acceptance-inputs/docker-config"
    for key, checksum in (("executable", "executableSha256"), ("composeExecutable", "composeSha256"), ("nodeExecutable", "nodeSha256")):
        assert executable(docker[key]) and sha(docker[checksum])
    exact(docker["socket"], "path dev ino uid gid mode")
    socket = docker["socket"]
    assert socket["path"] == "/run/docker.sock" and type(socket["uid"]) is int and socket["uid"] == 0
    assert type(socket["gid"]) is int and socket["gid"] >= 0 and type(socket["mode"]) is int and 0 <= socket["mode"] <= 0o777 and socket["mode"] & 7 == 0
    assert all(type(socket[k]) is str and re.fullmatch(r"[0-9]{1,32}", socket[k]) for k in ("dev", "ino"))
    exact(linux, "repository evidenceRoot scratchRoot os mounts tools networkPool proposedSubnets disposableAttestation")
    assert linux["scratchRoot"] == SCRATCH and linux["repository"] == "/home/tester/save-tracker" and linux["evidenceRoot"] == "/home/tester/hoi4-release-evidence"
    exact(linux["os"], "id versionId kernelRelease")
    assert linux["os"]["id"] == "ubuntu" and type(linux["os"]["versionId"]) is str and re.fullmatch(r"[0-9]{2}\.[0-9]{2}", linux["os"]["versionId"])
    assert type(linux["os"]["kernelRelease"]) is str and re.fullmatch(r"[a-zA-Z0-9._+-]{1,128}", linux["os"]["kernelRelease"])
    assert type(linux["mounts"]) is list and 0 < len(linux["mounts"]) <= 16
    points = set()
    for mount in linux["mounts"]:
        exact(mount, "point id device root fsType sourceSha256 statDevice")
        point = mount["point"]
        assert type(point) is str and point.startswith("/") and "\\" not in point and not re.search(r"[\x00\r\n]", point)
        assert point == "/" or all(p not in ("", ".", "..") for p in point[1:].split("/"))
        assert point not in points and mount["root"] == "/" and mount["fsType"] in ("ext4", "xfs", "btrfs") and sha(mount["sourceSha256"])
        assert all(type(mount[k]) is str and re.fullmatch(r"[0-9]{1,32}", mount[k]) for k in ("id", "statDevice"))
        assert type(mount["device"]) is str and re.fullmatch(r"[0-9]+:[0-9]+", mount["device"])
        points.add(point)
    pool = ipaddress.ip_network(linux["networkPool"], strict=True)
    assert pool.version == 4 and any(pool.subnet_of(ipaddress.ip_network(p)) for p in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"))
    assert type(linux["proposedSubnets"]) is list and len(linux["proposedSubnets"]) == 3
    subnets = [ipaddress.ip_network(p, strict=True) for p in linux["proposedSubnets"]]
    assert all(p.version == 4 and 24 <= p.prefixlen <= 28 and p.subnet_of(pool) and all(not p.overlaps(q) for q in subnets[:i]) for i, p in enumerate(subnets))
    exact(linux["tools"], "python ip flock helperSha256")
    for key in ("python", "ip", "flock"):
        exact(linux["tools"][key], "path sha256")
        assert executable(linux["tools"][key]["path"]) and sha(linux["tools"][key]["sha256"])
    assert sha(linux["tools"]["helperSha256"])
    exact(linux["disposableAttestation"], "asserted recordSha256")
    assert linux["disposableAttestation"]["asserted"] is True and sha(linux["disposableAttestation"]["recordSha256"])


def read_approval(expected):
    before = protected_path(APPROVAL, 0)
    assert stat.S_ISREG(before.st_mode) and before.st_nlink == 1 and before.st_size <= 1048576
    fd = os.open(APPROVAL, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        opened = os.fstat(fd)
        assert (before.st_dev, before.st_ino) == (opened.st_dev, opened.st_ino)
        with os.fdopen(os.dup(fd), "rb") as stream:
            raw = stream.read(1048577)
        assert len(raw) <= 1048576
        after = os.stat(APPROVAL, follow_symlinks=False)
        final = os.fstat(fd)
        assert (after.st_dev, after.st_ino) == (opened.st_dev, opened.st_ino)
        assert (final.st_size, final.st_mtime_ns, final.st_ctime_ns) == (opened.st_size, opened.st_mtime_ns, opened.st_ctime_ns)
        host = json.loads(raw)
        assert digest(host) == expected
        validate_policy(host)
        return host
    finally:
        os.close(fd)


# Fixed child program, no caller-supplied code, PID, path or signal. It receives
# only the inherited descriptor of the newly created probe file.
FD_CHILD = r'''
import fcntl,json,os,sys
spec=json.load(sys.stdin)
fd=spec["fd"]
s=os.fstat(fd)
assert [s.st_dev,s.st_ino]==spec["identity"]
fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
assert "flags:" in open("/proc/self/fdinfo/"+str(fd)).read(16384)
# The live parent is this probe's own launcher, blocked waiting for this child.
# No arbitrary PID is supplied or adopted, and its inherited FD is still held.
parent="/proc/"+str(os.getppid())
parent_fd=os.stat(parent+"/fd/"+str(fd))
assert [parent_fd.st_dev,parent_fd.st_ino]==spec["identity"]
assert "flags:" in open(parent+"/fdinfo/"+str(fd)).read(16384)
print(json.dumps({"fd":True,"pgid":os.getpgrp()==os.getpid(),"sid":os.getsid(0)==os.getpid()}))
'''


def run_probe(expected):
    assert sys.platform == "linux" and len(expected) == 64 and all(c in "0123456789abcdef" for c in expected)
    host = read_approval(expected)
    root = protected_path(SCRATCH, os.getuid(), True)
    assert root.st_uid == os.getuid()
    tools = host["linux"]["tools"]
    for executable in (tools["python"], tools["flock"]):
        info = protected_path(executable["path"], 0)
        assert stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_size <= 134217728
        with open(executable["path"], "rb") as stream:
            assert hashlib.sha256(stream.read(134217729)).hexdigest() == executable["sha256"]
    assert os.path.realpath(sys.executable) == tools["python"]["path"]
    # No deletion, including on failure: these private artifacts stay for review.
    run = tempfile.mkdtemp(prefix="p2b-probe-", dir=SCRATCH)
    assert protected_path(run, os.getuid(), True).st_dev == root.st_dev
    os.chdir(run)
    lock = os.path.join(run, "probe.lock")
    fd = os.open(lock, os.O_RDWR | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    caps = dict.fromkeys(KEYS, "UNSUPPORTED")
    env = {"PATH": "/usr/bin:/bin", "HOME": "/nonexistent", "LANG": "C", "LC_ALL": "C"}

    command_count = 0

    def command(args, pass_fds=(), data=None, session=False):
        nonlocal command_count
        command_count += 1
        # File size limits apply to this new child only, never to the host or
        # release processes. Captured output cannot grow without a bound.
        def limit_output():
            resource.setrlimit(resource.RLIMIT_FSIZE, (16384, 16384))
        out_path = os.path.join(run, str(command_count) + ".stdout")
        err_path = os.path.join(run, str(command_count) + ".stderr")
        out_fd = os.open(out_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        err_fd = os.open(err_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        with os.fdopen(out_fd, "w") as out, os.fdopen(err_fd, "w") as err:
            completed = subprocess.run(args, input=data, encoding="utf-8", stdout=out, stderr=err,
                                       pass_fds=pass_fds, start_new_session=session, timeout=2,
                                       preexec_fn=limit_output, env=env, cwd=run, check=False)
        with open(out_path) as out, open(err_path) as err:
            stdout, stderr = out.read(16385), err.read(16385)
        assert len(stdout) <= 16384 and len(stderr) <= 16384
        return SimpleNamespace(returncode=completed.returncode, stdout=stdout, stderr=stderr)

    try:
        import fcntl
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        same = command([tools["flock"]["path"], "-n", "-E", "73", str(fd)], (fd,))
        other = os.open(lock, os.O_RDWR | os.O_NOFOLLOW)
        try:
            contended = command([tools["flock"]["path"], "-n", "-E", "73", str(other)], (other,))
        finally:
            os.close(other)
        assert same.returncode == 0 and contended.returncode == 73 and not same.stderr and not contended.stderr
        assert not same.stdout and not contended.stdout
        caps["flock"] = "SUPPORTED"
        identity = os.fstat(fd)
        child = command([tools["python"]["path"], "-I", "-S", "-c", FD_CHILD], (fd,),
                        json.dumps({"fd": fd, "identity": [identity.st_dev, identity.st_ino]}), True)
        assert child.returncode == 0 and not child.stderr and len(child.stdout) < 1024
        result = json.loads(child.stdout)
        caps["fdInheritance"] = "SUPPORTED" if result["fd"] is True else "UNSUPPORTED"
        caps["processGroups"] = "SUPPORTED" if result["pgid"] is True and result["sid"] is True else "UNSUPPORTED"
        raw = open("/proc/self/stat").read(16384)
        fields = raw[raw.rfind(")") + 1:].split()
        assert int(fields[19]) > 0 and raw.startswith(str(os.getpid()) + " (")
        caps["startIdentity"] = "SUPPORTED"
        assert str(fd) in os.listdir("/proc/self/fd") and "flags:" in open("/proc/self/fdinfo/" + str(fd)).read(16384)
        caps["procFd"] = "SUPPORTED"
        if hasattr(os, "pidfd_open"):
            try:
                pidfd = os.pidfd_open(os.getpid(), 0)
                os.close(pidfd)
                caps["pidfd"] = "SUPPORTED"  # open-self only; no signal permission claim
            except OSError:
                pass
    finally:
        os.close(fd)  # close only this probe's descriptor; no unlock of product FDs
    # Demonstrate that the own original inode is reusable after the last owner.
    reopened = os.open(lock, os.O_RDWR | os.O_NOFOLLOW)
    try:
        assert os.fstat(reopened).st_ino == identity.st_ino
        assert command([tools["flock"]["path"], "-n", "-E", "73", str(reopened)], (reopened,)).returncode == 0
    finally:
        os.close(reopened)
    return {"complete": True, "capabilities": caps}


if __name__ == "__main__":
    try:
        assert len(sys.argv) == 3 and sys.argv[1] == "--probe"
        output = run_probe(sys.argv[2])
    except Exception:
        output = {"complete": False, "capabilities": dict.fromkeys(KEYS, "UNSUPPORTED")}
    print(json.dumps(output, separators=(",", ":")))
