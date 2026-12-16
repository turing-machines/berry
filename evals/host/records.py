"""Retire finished evaluation records (explicit user decisions: qualifications
2026-10-19, experiments 2026-10-27).

Experiments and qualifications live directly in <project>/.tmp/<kind>
(evals/runner.ts recordHome); their build outputs expire earlier through
snapshot_cache. A whole record directory is deleted once nothing in it has
changed for the evaluation retention period (trialDays), no process of this
account names it and no continuation holds its captured source. A running build,
trial or continuation is a named process, so the captured source's own build
leases are not taken: they live inside the directory being deleted."""
import shutil
import time

from snapshot_cache import fences

KINDS = ('experiments', 'qualifications')


def quiet_since(directory):
    """Every step rewrites experiment.json or qualification.json; a new trial or attempt adds an entry."""
    return max([directory.lstat().st_mtime, *(entry.lstat().st_mtime for entry in directory.iterdir())])


def retire_records(homes, limits, apply=False, processes=(), now=None):
    now = time.time() if now is None else now
    started = time.monotonic()
    result = {'eligible': [], 'retired': [], 'kept': {}, 'errors': []}
    def keep(reason):
        result['kept'][reason] = result['kept'].get(reason, 0) + 1
    for home in homes:
        if any(path.is_symlink() for path in [home, *home.parents]) or not home.is_dir():
            continue
        for directory in sorted(home.iterdir()):
            if time.monotonic() - started >= limits['windowsCacheSeconds']:
                result['bounded'] = True
                return result
            try:
                if directory.is_symlink() or not directory.is_dir():
                    continue
                if any(named.is_relative_to(directory) for named, _ in processes):
                    keep('active'); continue
                if now - quiet_since(directory) < limits['trialDays'] * 86400:
                    keep('recent'); continue
                result['eligible'].append(str(directory))
                if not apply:
                    continue
                with fences(directory/'source'):
                    if now - quiet_since(directory) < limits['trialDays'] * 86400:
                        keep('recent'); continue
                    # rmtree unlinks interior symlinks (dependency and download
                    # junctions) without following them.
                    shutil.rmtree(directory)
                result['retired'].append(str(directory))
            except FileExistsError:
                keep('continued')
            except (OSError, ValueError, RuntimeError) as error:
                result['errors'].append({'path': str(directory), 'message': str(error)})
    return result
