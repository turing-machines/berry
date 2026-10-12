import copy
from datetime import datetime, timezone
import os
from pathlib import Path
import tempfile
import unittest
import json
import shutil
import time

from settings import LIMITS
from storage import image_candidates, retain_reports
from snapshot_cache import maintain_snapshots, fences


class StorageTests(unittest.TestCase):
    def captured(self, root, declared=()):
        source = root/'qualification/source'
        source.mkdir(parents=True)
        inputs = {'original.ts': 'captured'}
        inputs.update({name: 'captured' for name in declared})
        (source/'original.ts').write_text('original source')
        (source/'snapshot.json').write_text(json.dumps({'directory':str(source), 'files':inputs}))
        (source.parent/'failure.log').write_text('original failure')
        for name in ['clients/desktop/release', 'clients/desktop/runtime', 'clients/app/dist']:
            output = source/name; output.mkdir(parents=True)
            (output/'built.bin').write_text('reproducible output')
        for directory, children, files in os.walk(root):
            for name in [*children, *files]:
                os.utime(Path(directory)/name, (time.time()-86400,)*2)
        return source

    def test_snapshot_cleanup_preserves_inputs_failures_and_external_symlink_targets(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory); source=self.captured(root)
            external=root/'user-data'; external.mkdir(); (external/'history').write_text('keep')
            (source/'clients/desktop/release/link').symlink_to(external, target_is_directory=True)
            os.utime(source/'clients/desktop/release',(time.time()-86400,)*2)
            preview=maintain_snapshots([root], LIMITS['storage'], processes=[])
            self.assertEqual(len(preview['eligible']),3)
            self.assertTrue((source/'clients/desktop/release').exists())
            result=maintain_snapshots([root], LIMITS['storage'], True, processes=[])
            self.assertEqual(len(result['deleted']),3); self.assertFalse(result['errors'])
            self.assertEqual((source/'original.ts').read_text(),'original source')
            self.assertEqual((source.parent/'failure.log').read_text(),'original failure')
            self.assertEqual((external/'history').read_text(),'keep')
            self.assertTrue((source/'snapshot.json').exists())

    def test_authored_outputs_recent_builds_and_top_level_links_are_not_disposable(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory); source=self.captured(root, ['clients/desktop/runtime/built.bin'])
            os.utime(source/'clients/app/dist',None)
            shutil.rmtree(source/'clients/desktop/release')
            (source/'clients/desktop/release').symlink_to(root, target_is_directory=True)
            self.assertEqual(maintain_snapshots([root], LIMITS['storage'], True, processes=[])['deleted'],[])

    def test_active_capture_and_qualification_lease_win_over_retention(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory); source=self.captured(root)
            for process in [(source,False),(source.parent,True)]:
                result=maintain_snapshots([root],LIMITS['storage'],True,processes=[process])
                self.assertEqual(result['deleted'],[]); self.assertEqual(result['skippedActive'],1)
            with fences(source):
                result=maintain_snapshots([root],LIMITS['storage'],True,processes=[])
                self.assertEqual(result['deleted'],[]); self.assertEqual(result['skippedActive'],1)
            self.assertFalse(list((source/'.build-cache').glob('berry-eval-lease-*')))

    def test_unknown_or_moved_capture_is_not_deleted(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory); source=self.captured(root)
            (source/'snapshot.json').write_text(json.dumps({'directory':'/somewhere/else','files':{'a':'b'}}))
            self.assertEqual(maintain_snapshots([root],LIMITS['storage'],True,processes=[])['deleted'],[])

    def test_old_downloads_expire_only_when_not_captured_or_active(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory); source=self.captured(root)
            downloads=source/'clients/desktop/.downloads'; downloads.mkdir()
            (downloads/'node.zip').write_text('downloaded archive')
            os.utime(downloads,(time.time()-86400,)*2)
            result=maintain_snapshots([root],LIMITS['storage'],True,processes=[(downloads,False)])
            self.assertEqual(result['deleted'],[])
            marker=source/'snapshot.json'; captured=json.loads(marker.read_text())
            captured['files']['clients/desktop/.downloads/node.zip']='captured'
            marker.write_text(json.dumps(captured)); os.utime(marker,(time.time()-86400,)*2)
            result=maintain_snapshots([root],LIMITS['storage'],True,processes=[])
            self.assertTrue(downloads.exists())
            del captured['files']['clients/desktop/.downloads/node.zip']
            marker.write_text(json.dumps(captured)); os.utime(marker,(time.time()-86400,)*2)
            result=maintain_snapshots([root],LIMITS['storage'],True,processes=[])
            self.assertEqual(result['deleted'],[str(downloads)])

    def test_maintenance_project_argument_does_not_reserve_every_old_capture(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory); self.captured(root)
            result=maintain_snapshots([root],LIMITS['storage'],True,processes=[(root,True)])
            self.assertEqual(len(result['deleted']),3)

    def test_linked_cache_root_does_not_enroll_an_external_capture(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory); source=self.captured(root/'external')
            link=root/'cache'; link.symlink_to(root/'external',target_is_directory=True)
            self.assertEqual(maintain_snapshots([link],LIMITS['storage'],True,processes=[])['deleted'],[])
            self.assertTrue((source/'clients/desktop/release').exists())

    def test_only_unreferenced_old_immutable_berry_generations_are_selected(self):
        limits = copy.deepcopy(LIMITS['storage'])
        def entry(day, repository='berry-example', tag=None):
            return {'Id': str(day), 'Created': f'2026-10-{day:02}T00:00:00Z',
                    'RepoTags': [repository+':'+(tag or str(day)*40)][:1]}
        # Fixed 40-byte names independent of one/two digit dates.
        images = [entry(day, tag=hex(day)[2:]*40) for day in range(1, 10)]
        images += [entry(1, 'other-project', 'a'*40), entry(1, tag='latest'),
                   entry(1, tag='a'*42), {'Id':'dangling','Created':images[0]['Created'],'RepoTags':None}]
        now = datetime(2026, 10, 15, tzinfo=timezone.utc).timestamp()
        selected = image_candidates(images, {'1', '2'}, limits, now)
        self.assertEqual({item['id'] for item in selected}, {'3','4','5','6','7'})
        self.assertTrue(all(item['tag'].startswith('berry-example:') for item in selected))

    def test_registry_generation_and_every_container_state_are_protected_by_id(self):
        images = [{'Id': str(i), 'Created':f'2026-09-{i:02}T00:00:00Z',
                   'RepoTags':['ghcr.io/turing-machines/berry-next-worker:'+str(i)*64]} for i in range(1,5)]
        now = datetime(2026,10,15,tzinfo=timezone.utc).timestamp()
        self.assertEqual(image_candidates(images, {'1','2','3','4'}, LIMITS['storage'], now), [])
        self.assertEqual(len(image_candidates(images, set(), LIMITS['storage'], now)), 2)
        images[0]['Created']='2026-09-01T00:00:00.078197479+03:00'
        self.assertEqual(len(image_candidates(images, set(), LIMITS['storage'], now)), 2)

    def test_report_retention_bounds_bytes_and_age_without_touching_other_evidence(self):
        with tempfile.TemporaryDirectory() as root:
            directory=Path(root); limits={**LIMITS['storage'], 'reportBytes':20,'reportDays':1}
            now=200000
            for name, age in [('storage-a.json',1),('storage-b.json',2),('storage-c.json',3),('storage-d.json',90000),('crash.log',90000)]:
                p=directory/name;p.write_text('x'*10);os.utime(p,(now-age,now-age))
            retain_reports(directory,limits,now)
            self.assertEqual({p.name for p in directory.iterdir()}, {'storage-a.json','storage-b.json','crash.log'})


if __name__ == '__main__': unittest.main()
