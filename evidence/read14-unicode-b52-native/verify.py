"""Verify the four native pasted values independently of the driver; requires ffprobe."""
import hashlib
import json
from pathlib import Path
import subprocess

root = Path(__file__).resolve().parent
uid = 'hm://z6MkiuuZ37z7NE6RKUMCUHVV3sVLw4A8s5ZUZwuEgMvZED53'
source = 'b52cee3383aa8cde6801e01e94b33c5045535794'
outputs = {}
for case, suffix, size in [('literal', '/café', 59), ('encoded', '/caf%C3%A9', 63)]:
    d = root / case
    expected = (uid + suffix).encode('utf-8')
    def record(name):
        return json.loads((d / name).read_text())
    assert f'Source commit: {source}\n' in (d / 'identity.txt').read_text()
    assert record('input.json')['data']['node']['value'].encode() == expected
    for stage in ['before', 'after']:
        actual = (d / f'{stage}-actual.bin').read_bytes()
        node = record(f'{stage}-paste.ax.json')['data']['node']
        assert node['identifier'] == 'site-url' and node['value'].encode() == actual
        assert (d / f'{stage}-ui-paste.bin').read_bytes() == actual
        assert (d / f'{stage}-expected.bin').read_bytes() == expected == actual
        assert len(actual) == size
        assert any(f.endswith('/Manifest.plist') for f, _ in record(f'{stage}-fresh-manifest.json')['fresh_files'])
        print(f'{case} {stage}: {size} bytes, exact, sha256 {hashlib.sha256(actual).hexdigest()}')
        outputs[case, stage] = actual
    for ext in ['mp4', 'gif']:
        f = d / f'{case}.{ext}'
        meta = json.loads(subprocess.check_output(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_streams', '-show_format', '-of', 'json', str(f)]))
        s = meta['streams'][0]; duration = float(meta['format']['duration']); assert duration > 10
        assert ext != 'gif' or (s['width'] == 390 and f.stat().st_size < 10_000_000)
        print(f'{case}.{ext}: {s["width"]}×{s["height"]}, {duration:.2f} s, {f.stat().st_size} bytes')
assert outputs['literal', 'after'] != outputs['encoded', 'after']
