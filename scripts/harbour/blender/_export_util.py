"""Shared Blender export staging, compression and transactional publication (no bpy dependency)."""
import contextlib
import fcntl
import gzip
import json
import os
import shutil
import struct
import subprocess
import tempfile

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..', '..'))
HARBOUR_OUTPUT = os.path.join(ROOT, 'outputs', 'harbour')


@contextlib.contextmanager
def export_dirs(output, compress=True, *, staged_path='staged'):
    """Private working files are cleaned on every exit. Raw-only runs keep their lineup inputs."""
    with (tempfile.TemporaryDirectory(dir=output) if compress else contextlib.nullcontext(output)) as work:
        raw = os.path.join(work, 'raw')
        staged = os.path.join(work, staged_path)
        os.makedirs(raw, exist_ok=True)
        if compress:
            os.makedirs(staged)
        yield work, raw, staged


def compress(src, dst, *, level='medium', timeout=None):
    cmd = ['node', os.path.join(ROOT, 'scripts', 'harbour', 'meshopt.mjs'), src, dst, level]
    r = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True, timeout=timeout)
    if r.returncode != 0:
        print('COMPRESS FAIL', dst, r.stderr[-800:])
        raise SystemExit(1)
    check_glb(dst)


def gzip_file(path, *, python_gzip=False):
    """Keep the lighthouse's existing Python byte stream and the other kits' gzip -9 -n."""
    with open(path + '.gz', 'wb') as out:
        if python_gzip:
            with open(path, 'rb') as src:
                out.write(gzip.compress(src.read(), 9, mtime=0))
        else:
            subprocess.run(['gzip', '-9', '-n', '-c', path], stdout=out, check=True)


def check_glb(path):
    """A staged GLB must be whole and meshopt-compressed before it may replace a shipped one."""
    with open(path, 'rb') as f:
        data = f.read()
    whole = len(data) >= 20 and struct.unpack_from('<4sII', data) == (b'glTF', 2, len(data))
    g = json.loads(data[20:20 + struct.unpack_from('<I', data, 12)[0]]) if whole else {}
    if 'EXT_meshopt_compression' not in g.get('extensionsUsed', []):
        raise SystemExit(f'{path}: not a complete meshopt GLB; nothing was published')


def install(pairs):
    """Stage the complete set beside its destinations, manifest last. Keep the old inodes until every swap succeeds."""
    temps, backups, done = [], {}, []
    try:
        for src, dst in pairs:
            tmp = f'{dst}.{os.getpid()}.tmp'
            temps.append((tmp, dst))
            shutil.copyfile(src, tmp)
            if os.path.exists(dst):
                backup = tmp + '.bak'
                os.link(dst, backup)
                backups[dst] = backup
        for tmp, dst in temps:
            os.replace(tmp, dst)
            done.append(dst)
    except BaseException:
        failed = []
        for dst in reversed(done):
            backup = backups.pop(dst, None)  # retain this backup if restoration itself fails
            try:
                if backup is None:
                    os.unlink(dst)
                else:
                    os.replace(backup, dst)
            except OSError as error:
                failed.append((dst, backup, str(error)))
        if failed:
            raise RuntimeError(f'Incomplete rollback (destination, backup, error): {failed}')
        raise
    finally:
        for tmp, _ in temps:
            if os.path.exists(tmp):
                os.unlink(tmp)
        for backup in backups.values():
            os.unlink(backup)


@contextlib.contextmanager
def manifest_lock(path=os.path.join(HARBOUR_OUTPUT, '.kit-manifest.lock')):
    """Serialize the entire read-merge-write. Build and compress outside the lock."""
    with open(path, 'w') as f:
        fcntl.flock(f, fcntl.LOCK_EX)    # released when the file closes, a crash included
        yield


def canonical(v):
    """Numbers as JSON.stringify writes them (3, not 3.0; never -0)."""
    if isinstance(v, dict):
        return {k: canonical(x) for k, x in v.items()}
    if isinstance(v, (list, tuple)):
        return [canonical(x) for x in v]
    return int(v) if isinstance(v, float) and v.is_integer() else v


def write_manifest(path, manifest, pairs=(), *, kit=True):
    """Prebuild the final file, then switch all targets together, manifest last."""
    tmp = f'{path}.{os.getpid()}.manifest.tmp'
    try:
        with open(tmp, 'w', encoding='utf-8', newline='\n') as f:
            if kit:
                f.write(json.dumps(canonical(manifest), indent=2, ensure_ascii=False) + '\n')
            else:
                # Civic and port reports use one space and no trailing newline.
                json.dump(manifest, f, indent=1)
        install([*pairs, (tmp, path)])
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)
