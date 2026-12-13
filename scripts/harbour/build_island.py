"""Offline island build. Only publish may replace repository assets."""
import argparse
from collections import Counter
import fcntl
import hashlib
import json
import math
import os
import platform
import struct
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[2]
BUILDS = ROOT / 'outputs/island-builds'
BLENDER = Path('scripts/harbour/blender')
ISLAND = BLENDER / 'island'
WALKWAYS = Path('src/harbour/life/tools/export_walkways.py')
CIVIC = Path('public/harbour/civic/manifest.json')
SEED_BUILD = Path('scripts/harbour/build-sim-seeds.mjs')
SEEDS = Path('src/harbour/data/sim-seeds.json')
QUAY = ISLAND / 'quay.json'
INPUTS = [
    CIVIC, WALKWAYS, SEED_BUILD, QUAY, ISLAND / 'capacity.json', ISLAND / 'reserve-anchorage.json',
    Path('package-lock.json'), Path('scripts/harbour/meshopt.mjs'),
    Path('scripts/harbour/compress-assets.mjs'), Path('scripts/harbour/build_island.py'), Path('scripts/harbour/check-island-models.mjs'),
    *(ISLAND / f'{name}.py' for name in (
        'compose', 'waterfront', 'check_waterfront', 'build_island', 'geom', 'terrain', 'bake_sdf', 'bake_terrain',
        'nl_common', 'nl_classical', 'nl_kit', 'hb_groundcover', 'hb_cliffs',
        'hb_land', 'hb_town', 'hb_dress', 'hb_export')),
    *(BLENDER / f'{name}.py' for name in (
        'hulls/hb_lib', 'hulls/hb_hulls', 'hulls/hb_ancient', 'civic/cv_lib',
        'wrecks/export', 'wrecks/wk_lib', 'wrecks/wk_props', 'wrecks/wk_wrecks',
        'vegetation/export', 'vegetation/veg_prototypes')),
]
PUB = Path('public/harbour')
ASSETS = Path('assets/harbour')
SCRATCH = Path('outputs/harbour/island')
LAYOUT = Path('src/harbour/data/layout.json')


MAPS = {'sea-sdf': 2048, 'terrain-splat': 1024, 'terrain-topo': 512}
OUTPUTS = [
    *(ASSETS / f'{name}.png' for name in MAPS),
    *(PUB / f'{name}.webp' for name in MAPS),
    *(PUB / name for name in ('island.glb', 'island.glb.gz', 'walkways.json',
                              'flora/vegetation.glb', 'flora/vegetation.glb.gz',
                              'flora/vegetation-instances.bin', 'groundcover.bin')),
    LAYOUT,
]
MANIFEST = ASSETS / 'island-manifest.json'
# Ship and restore the simulation cache with the layout. Its transitive source digest lives
# inside the seed, so a separate simulator update never demands a new Blender bake.
TARGETS = [*OUTPUTS, SEEDS, MANIFEST]


def require(condition, message):
    if not condition:
        raise ValueError(message)


def read(path):
    return json.loads(path.read_text(), parse_constant=lambda token: require(False, f'Invalid {token} in {path}'))


def inventory(root, paths, optional=False):
    result = {}
    for path in paths:
        file = root / path
        require(file.resolve() == file, f'Symlink refused: {file}')
        if optional and not file.exists():
            result[str(path)] = None
            continue
        require(file.is_file() and file.stat().st_size, f'Missing or empty: {file}')
        result[str(path)] = dict(bytes=file.stat().st_size, sha256=hashlib.sha256(file.read_bytes()).hexdigest())
    return result


def toolchain():
    import numpy, scipy, PIL

    def version(*cmd):
        return subprocess.check_output(cmd, text=True).splitlines()[0]

    packages = read(ROOT / 'package-lock.json')['packages']
    versions = {}
    for name in ('@gltf-transform/core', '@gltf-transform/extensions', '@gltf-transform/functions', 'meshoptimizer', 'three', 'esbuild', 'sharp'):
        path = 'node_modules/' + name
        versions[name] = read(ROOT / path / 'package.json')['version']
        require(versions[name] == packages[path]['version'], f'Run npm ci to install the locked {name}')
    return dict(python=platform.python_version(), numpy=numpy.__version__, scipy=scipy.__version__,
                pillow=PIL.__version__, blender=version('blender', '--version'), node=version('node', '--version'),
                gzip=version('gzip', '--version'), webp=version('cwebp', '-version'), packages=versions)


def validate_instances(root):
    data = (root / PUB / 'flora/vegetation-instances.bin').read_bytes()
    magic, version, prototypes, count, flags = struct.unpack_from('<4sHHII', data)
    require((magic, version, prototypes, flags) == (b'HBVG', 1, 18, 0) and count and len(data) == 16 + count * 20,
            'Invalid HBVG v1 instances')
    for x, y, z, pid in struct.iter_unpack('<3f4xB3x', data[16:]):
        require(pid < prototypes and all(map(math.isfinite, (x, y, z))), 'Invalid vegetation record')
    return count


def validate_groundcover(root):
    data = (root / PUB / 'groundcover.bin').read_bytes()
    magic, version, kinds, *bounds = struct.unpack_from('<4sHH6f', data)
    require((magic, version, kinds) == (b'HBGC', 1, 7) and all(map(math.isfinite, bounds))
            and min(bounds[3:]) > 0, 'Invalid HBGC v1 header')
    total = 0
    for a, b, c, d in struct.iter_unpack('<4H', data[32:88]):
        require(a <= b <= c <= d, 'Invalid groundcover strata')
        total += d
    require(total and len(data) == 88 + 12 * total, 'Invalid groundcover length')
    return total


def check_navigation(stage):
    # Changes to scenery can invalidate the seed key, but not reroute the fleet or carts.
    for path, fields in (
        (LAYOUT, ('piers', 'moorings', 'lanes', 'zones', 'labels', 'civic')),
        (SEEDS, ('legs', 'outings')),
        (PUB / 'walkways.json', ('paths', 'causeway', 'cartway')),
    ):
        if (ROOT / path).exists():
            before, after = read(ROOT / path), read(stage / path)
            for field in fields:
                require(before[field] == after[field], f'Navigation changed: {path} {field}')


def validate(root):
    from PIL import Image

    for stem, size in MAPS.items():
        with Image.open(root / ASSETS / f'{stem}.png') as png, Image.open(root / PUB / f'{stem}.webp') as webp:
            require(png.size == webp.size == (size, size) and png.mode == 'RGBA'
                    and png.tobytes() == webp.convert('RGBA').tobytes(), f'Invalid {stem} transport')
    subprocess.run(['node', ROOT / SEED_BUILD, '--data-root', root, '--check'], check=True)
    models = json.loads(subprocess.check_output(['node', ROOT / 'scripts/harbour/check-island-models.mjs', root]))
    layout = read(root / LAYOUT)
    walks = read(root / PUB / 'walkways.json')
    require(layout['version'] == 2 and walks['version'] == 1, 'Invalid layout or walkway version')
    require(layout['sea']['sdf'] == '/harbour/sea-sdf.webp', 'Invalid sea transport')
    reserve = read(ROOT / ISLAND / 'reserve-anchorage.json')
    slots = reserve.pop('slots')
    require(reserve in layout['seaZones'] and layout['zones']['reserveAnchorage'] ==
            dict(slots=slots, polygon=reserve['polygon']), 'Reserve Anchorage changed')
    capacity = read(ROOT / ISLAND / 'capacity.json')
    far = Counter(m['class'] for m in layout['moorings'] if m['id'].startswith('far/'))
    require(far == Counter(capacity.pop('far')), 'Far Ports capacity changed')
    require(set(capacity) == {p['id'] for p in layout['piers']}, 'Invalid pier list')
    for pid, classes in capacity.items():
        for cls, count in classes.items():
            actual = layout['capacity'][pid].get(cls, dict(need=0, have=0))
            require(actual['need'] == count <= actual['have'], f'Short capacity: {pid} {cls}')
    lights = Counter(light['kind'] for light in layout['lights'])
    require(lights['window'] and lights['harbourlight'] and lights['lamp'] and len(layout['lights']) <= 400,
            'Incomplete layout lights')
    for key in ('paths', 'chimneys', 'benches', 'spots', 'causeway', 'cartway'):
        require(walks[key], f'Empty walkway collection: {key}')
    require(all(len(path['pts']) >= 2 for path in walks['paths']), 'Invalid walkway path')
    return dict(models=models, lights=dict(lights), moorings=len(layout['moorings']),
                berths=sum(len(p['berths']) for p in layout['piers']), reserveSlots=len(slots),
                walkways={k: len(v) for k, v in walks.items() if isinstance(v, list)},
                vegetation=validate_instances(root), groundcover=validate_groundcover(root))


def intermediates(stage):
    composition = read(stage / SCRATCH / 'compose.json')
    wreck = composition['wreck']
    require(len(wreck['slots']) == 88 and wreck['props'] and composition['lots'], 'Incomplete composition')
    kits = sorted({prop['kit'] for prop in wreck['props']})
    require(all(k.startswith('wreck_cove_') and k.isidentifier() for k in kits), 'Invalid wreck kit')
    paths = [SCRATCH / f for f in ('compose.json', 'island.raw.glb', 'window_lights.json',
                                   'export-stats.json', 'outcrops_placed.json')]
    paths += [Path('outputs/harbour/wrecks/raw') / f'{kit}.glb' for kit in kits]
    paths += [Path('outputs/terrain-veg-overhaul') / f for f in ('vegetation.raw.glb', 'vegetation-stats.json')]
    layout = read(stage / LAYOUT)
    check_navigation(stage)
    reserved = {f"{lot['style']}_{lot['seed']:03d}" for lot in composition['lots'] if 'street' in lot}
    require(len(reserved) == 12 and not any(l.get('building') in reserved for l in layout['lights']),
            'Quay parcel count or baked windows changed')
    quay = read(stage / QUAY)
    walks = read(stage / PUB / 'walkways.json')
    for chimney in quay['chimneys']:
        require(any(math.dist(chimney, p) < 0.01 for p in walks['chimneys']), 'Missing quay chimney')
    require(layout['sea']['bounds'] == composition['sea_bounds'], 'Sea bounds drift')
    require([l for l in layout['lights'] if l['kind'] != 'harbourlight'] == read(stage / SCRATCH / 'window_lights.json'),
            'Window lights do not match Blender export')
    return dict(files=inventory(stage, paths), lots=len(composition['lots']), wreckProps=len(wreck['props']),
                wreckSlots=len(wreck['slots']), outcrops=len(read(stage / SCRATCH / 'outcrops_placed.json')))


def generate(stage, threads):
    dependencies = toolchain()
    sources = inventory(ROOT, INPUTS)
    baseline = inventory(ROOT, TARGETS, optional=True)
    for path in INPUTS:
        (stage / path).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(ROOT / path, stage / path)
    for path in (ASSETS, LAYOUT.parent):
        (stage / path).mkdir(parents=True, exist_ok=True)

    env = dict(os.environ, PYTHONUNBUFFERED='1', PYTHONDONTWRITEBYTECODE='1', PYTHONHASHSEED='0', PYTHONOPTIMIZE='0',
               OMP_NUM_THREADS=str(threads), OPENBLAS_NUM_THREADS=str(threads),
               TMPDIR=str(stage), npm_config_offline='true')

    def run(*cmd):
        print('+', *cmd, flush=True)
        subprocess.run(cmd, cwd=stage, env=env, check=True)

    def blender(script, *args):
        run('blender', '-b', '-t', str(threads), '--factory-startup', '--python-exit-code', '1',
            '-P', script, '--', *args)

    run(sys.executable, ISLAND / 'compose.py', '--approved')
    run(sys.executable, ISLAND / 'check_waterfront.py', SCRATCH / 'compose.json')
    station, = [p for p in read(stage / SCRATCH / 'compose.json')['wreck']['props']
                if p['kit'] == 'wreck_cove_lifeboat_station']
    require(station['scale'] == 1 and station['z'] > 1.5, 'Check lifeboat station scale and grade')
    blender(BLENDER / 'wrecks/export.py', '--no-compress', '--cape-z', str(station['z']))
    blender(WALKWAYS, '--stages', 'land,town,dress', '--verify-contacts', '--export')
    validate_instances(stage)
    require(read(stage / SCRATCH / 'outcrops_placed.json'), 'Missing placed outcrops')
    layout = read(stage / LAYOUT)
    layout['lights'] = read(stage / SCRATCH / 'window_lights.json') + [
        light for light in layout['lights'] if light['kind'] == 'harbourlight']
    (stage / LAYOUT).write_text(json.dumps(layout, separators=(',', ':'), allow_nan=False))
    blender(BLENDER / 'vegetation/export.py')
    run(sys.executable, ISLAND / 'hb_groundcover.py', '--strict')
    blender(ISLAND / 'bake_terrain.py', '--strict', '--glb', SCRATCH / 'island.raw.glb')
    run(sys.executable, ISLAND / 'bake_sdf.py')
    run('node', 'scripts/harbour/compress-assets.mjs')
    run('node', ROOT / SEED_BUILD, '--data-root', stage)
    require(inventory(stage, INPUTS) == sources == inventory(ROOT, INPUTS), 'Build inputs changed while generating')
    require(baseline == inventory(ROOT, TARGETS, optional=True), 'Shipping assets changed while generating')
    manifest = dict(version=1, dependencies=dependencies, threads=threads, inputs=sources,
                    intermediate=intermediates(stage), outputs=inventory(stage, OUTPUTS), counts=validate(stage))
    (stage / 'baseline.json').write_text(json.dumps(baseline))
    (stage / MANIFEST).write_text(json.dumps(manifest, indent=2, sort_keys=True) + '\n')
    print(json.dumps(manifest['counts'], indent=2))


def check(root):
    manifest = read(root / MANIFEST)
    require(manifest['version'] == 1 and manifest['dependencies'], 'Invalid island manifest')
    require(inventory(ROOT, INPUTS) == manifest['inputs'], 'Stale island inputs')
    require(inventory(root, OUTPUTS) == manifest['outputs'], 'Output hash mismatch')
    if root != ROOT:
        require(inventory(root, INPUTS) == manifest['inputs'], 'Staged inputs changed')
        require(intermediates(root) == manifest['intermediate'], 'Staged dependencies changed')
    require(validate(root) == manifest['counts'], 'Island counts changed')


def replace_set(source, destination, before, after, backup):
    """Preflight all copies, then rename each file atomically. Restore on any failed step."""
    require(inventory(destination, TARGETS, optional=True) == before, 'Shipping files changed since preview')
    backup.mkdir()
    with tempfile.TemporaryDirectory(dir=backup) as tmp:
        ready = Path(tmp)
        for path in TARGETS:
            if before[str(path)] is not None:
                (backup / path).parent.mkdir(exist_ok=True, parents=True)
                shutil.copy2(destination / path, backup / path)
            if after[str(path)] is not None:
                (ready / path).parent.mkdir(exist_ok=True, parents=True)
                shutil.copy2(source / path, ready / path)
        require(inventory(backup, TARGETS, optional=True) == before, 'Backup mismatch')
        require(inventory(ready, TARGETS, optional=True) == after, 'Publication copy mismatch')
        # Finish the rollback record before touching a single shipping file.
        (backup / 'published.json').write_text(json.dumps(after))
        changed = []
        try:
            for path in TARGETS:
                if after[str(path)] == before[str(path)]:
                    continue
                if after[str(path)] is None:
                    (destination / path).unlink()
                else:
                    os.replace(ready / path, destination / path)
                changed.append(path)
            require(inventory(destination, TARGETS, optional=True) == after, 'Publication verification failed')
        except BaseException:
            for path in reversed(changed):
                if before[str(path)] is None:
                    (destination / path).unlink(missing_ok=True)
                else:
                    os.replace(backup / path, destination / path)
            raise


def publish(stage, rollback=False):
    with (BUILDS / 'publish.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        previous = stage / 'previous'
        baseline = read(stage / 'baseline.json')
        if rollback:
            published = read(previous / 'published.json')
            replace_set(previous, ROOT, published, baseline, stage / 'rolled-back')
        else:
            after = inventory(stage, TARGETS)
            check(stage)
            replace_set(stage, ROOT, baseline, after, previous)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--threads', type=int, default=2)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--publish', metavar='BUILD')
    mode.add_argument('--rollback', metavar='BUILD')
    mode.add_argument('--check', nargs='?', const='shipping', metavar='BUILD')
    args = parser.parse_args()
    require(args.threads > 0, 'Expected positive thread count')
    require(BUILDS.resolve() == BUILDS, 'Refusing symlinked build directory')
    BUILDS.mkdir(parents=True, exist_ok=True)
    name = args.publish or args.rollback or args.check
    if name is None:
        stage = Path(tempfile.mkdtemp(dir=BUILDS, prefix='build-'))
        print(f'Building in {stage}', flush=True)
        generate(stage, args.threads)
        print(f'Preview ready: {stage.name}')
    elif args.check == 'shipping':
        check(ROOT)
        print('Shipping island verified')
    else:
        stage = BUILDS / name
        require(name.startswith('build-') and Path(name).name == name and stage.resolve() == stage and stage.is_dir(),
                'Expected an isolated build name from outputs/island-builds')
        if args.check:
            check(stage)
        else:
            publish(stage, bool(args.rollback))
        print(f'{"Verified" if args.check else "Published" if args.publish else "Rolled back"} {name}')


if __name__ == '__main__':
    main()
