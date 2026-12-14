"""Seed public/ from the portable ZIP, including partially populated asset folders."""
import json
from shutil import copy2

if __package__:
    from .project import ROOT, assets, checked_files, ids, read
else:
    from project import ROOT, assets, checked_files, ids, read


def plan(dist, public):
    for src in checked_files(assets(dist)):
        dst = public / src.relative_to(dist)
        if dst.resolve() != dst:
            raise ValueError(f'Refusing linked destination: {dst}')
        if not dst.exists():
            yield src, dst, None
        elif src.name == 'index.json':
            existing = set(ids(dst))
            additions = [row for row in read(src) if row['id'] not in existing]
            if additions:
                yield src, dst, additions + read(dst)


def main():
    # Validate the entire set before copying. Keep existing user assets and index entries.
    changes = list(plan(ROOT / 'dist', ROOT / 'public'))
    for src, dst, merged in changes:
        dst.parent.mkdir(parents=True, exist_ok=True)
        if merged is None:
            copy2(src, dst)
        else:
            dst.write_text(json.dumps(merged, indent=2, ensure_ascii=False) + '\n', encoding='utf8')
    print('Restored or updated', len(changes), 'files under public/')


if __name__ == '__main__':
    main()
