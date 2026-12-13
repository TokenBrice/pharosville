"""Offline contract and transaction tests. All writes remain in outputs/."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import build_island as build


class IslandTest(unittest.TestCase):
    def setUp(self):
        outputs = build.ROOT / 'outputs'
        outputs.mkdir(exist_ok=True)
        work = tempfile.TemporaryDirectory(dir=outputs)
        self.addCleanup(work.cleanup)
        self.work = Path(work.name)
        self.stage = self.work / 'build-example'
        self.stage.mkdir()
        self.dest = self.work / 'target'

    def test_approved_inputs_and_runtime_contract(self):
        counts = build.validate(build.ROOT)
        self.assertEqual(counts['reserveSlots'], 20)
        self.assertGreater(counts['models']['island']['triangles'], 0)
        self.assertTrue(set(build.INPUTS).isdisjoint(build.OUTPUTS))
        self.assertFalse(any(p.parts[0] in ('agents', 'outputs') for p in build.INPUTS))

    def test_quay_footings_within_half_a_coast_texel(self):
        import numpy as np
        from PIL import Image
        from scipy.ndimage import map_coordinates

        x0, z0, x1, z1 = build.read(build.ROOT / build.LAYOUT)['sea']['bounds']
        with Image.open(build.ROOT / build.PUB / 'sea-sdf.webp') as sea:
            red = np.array(sea.getchannel('R'), dtype=float)
        points = np.concatenate(build.read(build.ROOT / build.QUAY)['footings'])
        # Same bilinear texel centres as coastDistance, with Blender y = -z.
        dx, dz = (x1 - x0) / sea.width, (z1 - z0) / sea.height
        rows, cols = (points[:, 1] + z1) / dz - 0.5, (points[:, 0] - x0) / dx - 0.5
        samples = map_coordinates(red, [rows, cols], order=1, cval=255)
        self.assertLessEqual((samples.max() / 255 - 0.5) * 128, dx / 2)

    def test_scenery_cannot_change_navigation(self):
        for path in (build.LAYOUT, build.SEEDS, build.PUB / 'walkways.json'):
            (self.stage / path).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(build.ROOT / path, self.stage / path)
        build.check_navigation(self.stage)
        for path, key in ((build.LAYOUT, 'piers'), (build.SEEDS, 'legs'), (build.PUB / 'walkways.json', 'cartway')):
            original = build.read(build.ROOT / path)
            original[key].pop()
            (self.stage / path).write_text(json.dumps(original))
            with self.assertRaisesRegex(ValueError, 'Navigation changed: .* ' + key):
                build.check_navigation(self.stage)
            shutil.copyfile(build.ROOT / path, self.stage / path)

    def test_staged_seed_matches_layout_without_touching_the_installed_cache(self):
        self.assertIn(build.SEEDS, build.TARGETS)
        original = build.inventory(build.ROOT, [build.SEEDS])
        for path in (build.LAYOUT, build.PUB / 'sea-sdf.webp'):
            (self.stage / path).parent.mkdir(exist_ok=True, parents=True)
            shutil.copyfile(build.ROOT / path, self.stage / path)
        command = ['node', build.ROOT / build.SEED_BUILD, '--data-root', self.stage]
        subprocess.run(command, cwd=self.stage, check=True)
        self.assertEqual(build.inventory(self.stage, [build.SEEDS]), original)
        layout = build.read(self.stage / build.LAYOUT)
        layout['lights'][0]['position'][1] += 1
        (self.stage / build.LAYOUT).write_text(json.dumps(layout))
        failure = subprocess.run([*command, '--check'], cwd=self.stage, capture_output=True, text=True)
        self.assertNotEqual(failure.returncode, 0)
        self.assertIn('Stale simulation seeds', failure.stderr)
        self.assertEqual(build.inventory(self.stage, [build.SEEDS]), original)
        self.assertEqual(build.inventory(build.ROOT, [build.SEEDS]), original)

    def test_missing_source_fails_before_generation(self):
        with patch.object(build, 'ROOT', self.work), patch.object(build, 'toolchain'), patch.object(build.subprocess, 'run') as run:
            with self.assertRaisesRegex(ValueError, 'public/harbour/civic/manifest.json'):
                build.generate(self.stage, 2)
            run.assert_not_called()

    def test_truncated_or_unknown_binary_records(self):
        for name, validate in (('flora/vegetation-instances.bin', build.validate_instances),
                               ('groundcover.bin', build.validate_groundcover)):
            file = self.stage / build.PUB / name
            file.parent.mkdir(parents=True, exist_ok=True)
            data = (build.ROOT / build.PUB / name).read_bytes()
            for invalid in (data[:-1], data[:4] + b'\xff\xff' + data[6:]):
                file.write_bytes(invalid)
                with self.assertRaises(ValueError):
                    validate(self.stage)

    def test_no_reused_outputs_or_source_writes_on_error(self):
        baseline = build.inventory(build.ROOT, build.TARGETS, optional=True)

        def fail(cmd, *, cwd, **kwargs):
            self.assertEqual(cwd, self.stage)
            self.assertIn('--approved', cmd)
            self.assertFalse(any((cwd / path).exists() for path in build.TARGETS))
            self.assertEqual(build.inventory(cwd, build.INPUTS), build.inventory(build.ROOT, build.INPUTS))
            raise RuntimeError('stop at composition')

        with patch.object(build, 'toolchain'), patch.object(build.subprocess, 'run', side_effect=fail):
            with self.assertRaisesRegex(RuntimeError, 'stop at composition'):
                build.generate(self.stage, 2)
        self.assertEqual(baseline, build.inventory(build.ROOT, build.TARGETS, optional=True))
        self.assertFalse((self.stage / build.MANIFEST).exists())

    def prepare(self):
        for path in build.TARGETS:
            for root in (self.stage, self.dest):
                (root / path).parent.mkdir(parents=True, exist_ok=True)
                if root == self.stage or path != build.MANIFEST:
                    (root / path).write_text(str(root / path))
        self.old = build.inventory(self.dest, build.TARGETS, optional=True)
        self.new = build.inventory(self.stage, build.TARGETS)
        (self.stage / 'baseline.json').write_text(json.dumps(self.old))

    def test_publish_and_rollback_allowlisted_files(self):
        self.prepare()
        unrelated = self.dest / build.PUB / 'lighthouse.glb'
        unrelated.write_text('untouched')
        with patch.object(build, 'ROOT', self.dest), patch.object(build, 'BUILDS', self.work), patch.object(build, 'check') as guard:
            build.publish(self.stage)
            guard.assert_called_once_with(self.stage)
            self.assertEqual(build.inventory(self.dest, build.TARGETS), self.new)
            build.publish(self.stage, rollback=True)
            self.assertEqual(build.inventory(self.dest, build.TARGETS, optional=True), self.old)
        self.assertEqual(unrelated.read_text(), 'untouched')

    def test_failed_rename_restores_prior_set(self):
        self.prepare()
        replace = os.replace

        def fail_on_layout(src, dest):
            if dest == self.dest / build.LAYOUT:
                raise OSError('simulated write error')
            replace(src, dest)
        with patch.object(os, 'replace', side_effect=fail_on_layout):
            with self.assertRaisesRegex(OSError, 'simulated write error'):
                build.replace_set(self.stage, self.dest, self.old, self.new, self.stage / 'backup')
        self.assertEqual(build.inventory(self.dest, build.TARGETS, optional=True), self.old)

    def test_unwritable_rollback_record_aborts_before_install(self):
        self.prepare()
        with patch.object(Path, 'write_text', side_effect=OSError('disk full')):
            with self.assertRaisesRegex(OSError, 'disk full'):
                build.replace_set(self.stage, self.dest, self.old, self.new, self.stage / 'backup')
        self.assertEqual(build.inventory(self.dest, build.TARGETS, optional=True), self.old)

    def test_refuse_changed_target_or_staged_copy(self):
        self.prepare()
        (self.stage / build.LAYOUT).write_text('unexpected data')
        with self.assertRaisesRegex(ValueError, 'copy mismatch'):
            build.replace_set(self.stage, self.dest, self.old, self.new, self.stage / 'backup')
        self.assertEqual(build.inventory(self.dest, build.TARGETS, optional=True), self.old)
        (self.dest / build.LAYOUT).write_text('operator edit')
        with self.assertRaisesRegex(ValueError, 'Shipping files changed'):
            build.replace_set(self.stage, self.dest, self.old, self.new, self.stage / 'backup2')
        self.assertEqual((self.dest / build.LAYOUT).read_text(), 'operator edit')

    def test_rollback_protects_subsequent_edits(self):
        self.prepare()
        with patch.object(build, 'ROOT', self.dest), patch.object(build, 'BUILDS', self.work), patch.object(build, 'check'):
            build.publish(self.stage)
            (self.dest / build.LAYOUT).write_text('new layout edit')
            with self.assertRaisesRegex(ValueError, 'Shipping files changed'):
                build.publish(self.stage, rollback=True)
        self.assertEqual((self.dest / build.LAYOUT).read_text(), 'new layout edit')

    def test_guard_refuses_symlinked_output(self):
        self.prepare()
        (self.stage / build.LAYOUT).unlink()
        (self.stage / build.LAYOUT).symlink_to(self.dest / build.LAYOUT)
        with self.assertRaisesRegex(ValueError, 'Symlink refused'):
            build.inventory(self.stage, build.TARGETS)

    def test_guard_rejects_stale_sources_and_corrupted_transport(self):
        for path in [*build.INPUTS, *build.OUTPUTS]:
            (self.stage / path).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(build.ROOT / path, self.stage / path)
        manifest = dict(version=1, dependencies={'test': True}, inputs=build.inventory(self.stage, build.INPUTS),
                        outputs=build.inventory(self.stage, build.OUTPUTS))
        (self.stage / build.MANIFEST).write_text(json.dumps(manifest))
        (self.stage / build.ISLAND / 'capacity.json').write_text('{}')
        with self.assertRaisesRegex(ValueError, 'Staged inputs changed'):
            build.check(self.stage)
        (self.stage / build.PUB / 'island.glb.gz').write_bytes(b'corrupt')
        with self.assertRaisesRegex(ValueError, 'Output hash mismatch'):
            build.check(self.stage)


if __name__ == '__main__':
    unittest.main()
