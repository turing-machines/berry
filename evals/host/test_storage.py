import copy
from datetime import datetime, timezone
import os
from pathlib import Path
import tempfile
import unittest

from settings import LIMITS
from storage import image_candidates, retain_reports


class StorageTests(unittest.TestCase):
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
