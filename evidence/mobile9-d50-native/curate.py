#!/usr/bin/env python3
"""Build an offline, locally reviewable package from a completed Enuc snapshot."""
import argparse
import hashlib
import json
import math
from pathlib import Path, PurePosixPath
import re
import shutil
import subprocess as sp
import tempfile

HEAD = 'd50b7b62d6a511140c3919523f712fd3b394f5fe'
LIMIT = 10_000_000
CASES = {'before': 'proof/before.mp4', 'after': 'proof/after.mp4',
         **{c: f'proof/{c}/{c}.mp4' for c in ('bare-star', 'https-details')}}
COPY_COUNTS = {'bare-star': (207, 195), 'https-details': (215, 195)}
REQUIRED = {*CASES.values(), 'proof/before-test.log', 'proof/after-test.log',
            'proof/record-native-copy.sh'}
for case in COPY_COUNTS:
    REQUIRED.update(f'proof/{case}/{name}' for name in (
        'driver.log', 'identity.txt', 'before-actual.bin', 'before-expected.bin',
        'after-actual.bin', 'after-expected.bin'))


def read(cmd):
    return sp.check_output(cmd, text=True).strip()


def sha(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def sources(snapshot):
    pairs = {}
    for line in (snapshot / 'CLIPPER.SHA256').read_text().splitlines():
        m = re.fullmatch(r'([a-f0-9]{64}) [ *]([A-Za-z0-9_./-]+)', line)
        if not m:
            raise ValueError(f'Invalid checksum line: {line!r}')
        digest, name = m.groups()
        path = PurePosixPath(name)
        if (path.is_absolute() or '..' in path.parts or str(path) != name
                or name in pairs):
            raise ValueError(f'Unsafe or duplicate source path: {name}')
        pairs[name] = digest
    if REQUIRED - pairs.keys() or len(pairs.keys() - REQUIRED) < 2:
        raise ValueError('Snapshot lacks required recordings, byte evidence, test or driver scripts')
    return pairs


def probe(path):
    info = json.loads(read(['ffprobe', '-v', 'error', '-select_streams', 'v:0',
                            '-show_entries', 'format=duration:stream=width,height,codec_name',
                            '-of', 'json', str(path)]))
    stream = info['streams'][0]
    duration = float(info['format']['duration'])
    if not math.isfinite(duration) or duration <= 0:
        raise ValueError(f'Invalid duration: {path}')
    return dict(stream, duration=duration)


def gif(src, dest, start, end):
    # Preserve the reviewed time window; trade resolution, cadence and palette for size.
    pace = 5 if dest.stem in ('before', 'after') else 1
    for width, fps, colors in ((390, 10, 256), (390, 10, 192), (390, 10, 128),
                               (360, 8, 96), (320, 7, 64), (280, 6, 48)):
        filt = (f"setpts={pace}*(PTS-STARTPTS),fps={fps},scale=w='min(iw,{width})':h=-1:flags=lanczos,split[a][b];"
                f'[a]palettegen=max_colors={colors}:stats_mode=diff[p];'
                '[b][p]paletteuse=dither=bayer:bayer_scale=3:diff_mode=rectangle')
        sp.run(['ffmpeg', '-nostdin', '-hide_banner', '-loglevel', 'error', '-xerror',
                '-y', '-ss', str(start), '-t', str(end-start), '-i', str(src),
                '-filter_complex_threads', '1', '-filter_complex', '[0:v:0]' + filt,
                '-an', '-loop', '0', '-gifflags', '+transdiff+offsetting', str(dest)], check=True)
        size = dest.stat().st_size
        if 0 < size < LIMIT:
            meta = probe(dest)
            if meta['codec_name'] != 'gif' or abs(meta['duration'] - pace*(end-start)) > 1.5:
                raise ValueError(f'{dest.name}: GIF duration or format does not match the selected window')
            return dict(meta, bytes=size, fps=fps, palette_colors=colors, width_limit=width,
                        start_seconds=start, end_seconds=end, playback_speed=1/pace)
    raise ValueError(f'{dest.name}: still >= {LIMIT} bytes; select a shorter window preserving the outcome')


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('snapshot', type=Path)
    p.add_argument('--window', nargs=3, action='append', default=[], metavar=('CASE', 'START', 'END'))
    args = p.parse_args()
    windows = {}
    for case, start, end in args.window:
        if case not in CASES or case in windows:
            p.error(f'unknown or duplicate window: {case}')
        windows[case] = float(start), float(end)
    if not {'before', 'after'} <= windows.keys():
        p.error('both offline examples require explicit --window CASE START END to skip test startup')
    root = Path(__file__).resolve().parent
    repo = root / 'mobile'
    if (read(['git', '-C', str(repo), 'branch', '--show-current']) != 'evidence/mobile9-d50-native'
            or read(['git', '-C', str(repo), 'rev-parse', 'HEAD']) != HEAD
            or read(['git', '-C', str(repo), 'status', '--porcelain'])):
        raise ValueError('Expected clean evidence checkout at the pinned commit; will not overwrite work')
    dest = repo / 'evidence/mobile9-d50-native'
    if dest.exists() or dest.is_symlink():
        raise ValueError(f'{dest} already exists; review or move it aside before rebuilding')
    snapshot = args.snapshot.resolve(strict=True)
    hashes = sources(snapshot)
    with tempfile.TemporaryDirectory(prefix='.curating-', dir=root) as tmp:
        out = Path(tmp) / 'package'
        raw = out / 'raw'
        raw.mkdir(parents=True)
        shutil.copyfile(snapshot / 'CLIPPER.SHA256', raw / 'CLIPPER.SHA256')
        meta = {'mobile_head': HEAD, 'clipper_root': '~/wt/read14-d50',
                'source_manifest_sha256': sha(raw / 'CLIPPER.SHA256'),
                'ffmpeg': read(['ffmpeg', '-version']).splitlines()[0],
                'sources': {}, 'clips': {}, 'clipboard': {}}
        for name, digest in sorted(hashes.items()):
            src, copied = snapshot / name, raw / name
            if src.resolve(strict=True) != src or not src.is_file():
                raise ValueError(f'Nonregular source: {name}')
            copied.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(src, copied)
            if sha(copied) != digest:
                raise ValueError(f'Source hash mismatch: {name}')
            meta['sources'][name] = dict(sha256=digest, bytes=copied.stat().st_size)
        for case, counts in COPY_COUNTS.items():
            meta['clipboard'][case] = {}
            for phase, size in zip(('before', 'after'), counts):
                actual, expected = [(raw / 'proof' / case / f'{phase}-{suffix}.bin').read_bytes()
                                    for suffix in ('actual', 'expected')]
                if actual != expected or len(actual) != size:
                    raise ValueError(f'{case} {phase}: clipboard mismatch or wrong byte count')
                meta['clipboard'][case][phase] = {'bytes': size, 'match': True}
        for case, name in CASES.items():
            src = raw / name
            source = probe(src)
            start, end = windows.get(case, (0.0, source['duration']))
            if not 0 <= start < end <= source['duration'] or (case in ('before', 'after') and start == 0):
                raise ValueError(f'{case}: choose a valid window inside 0–{source["duration"]:.3f}s')
            image = out / f'{case}.gif'
            meta['clips'][case] = dict(source=source, source_path=f'raw/{name}',
                                       gif=gif(src, image, start, end), gif_sha256=sha(image))
        (out / 'manifest.json').write_text(json.dumps(meta, indent=2, sort_keys=True) + '\n')
        rows = ['# Mobile #9: native evidence', '', f'Head: `{HEAD}`.', '',
                'The MP4s, logs, clipboard bytes and scripts under `raw/` are unchanged from Clipper.',
                'The GIFs are presentation excerpts, not substitutes for the original evidence.', '',
                '| Recording | Full MP4 | GIF | Source window (s) | GIF bytes |',
                '| --- | --- | --- | --- | ---: |']
        for case, item in meta['clips'].items():
            g = item['gif']
            rows.append(f'| {case} | [MP4]({item["source_path"]}) | [GIF]({case}.gif) | '
                        f'{g["start_seconds"]}–{g["end_seconds"]} | {g["bytes"]} |')
        (out / 'README.md').write_text('\n'.join(rows) + '\n')
        for script in ('curate.py', 'fetch-on-enuc.sh', 'commit-local.sh'):
            shutil.copy2(root / script, out / script)
        dest.parent.mkdir(exist_ok=True)
        out.rename(dest)
    print(dest)


if __name__ == '__main__':
    main()
