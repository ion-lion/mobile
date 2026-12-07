"""Verify the recorded US-READ-14 journey from its native iOS artifacts."""
import hashlib, json, re, sys
from pathlib import Path
p = Path(sys.argv[1])
a = (p / 'range-expected.bin').read_bytes()
b = (p / 'range-copied.bin').read_bytes()
assert a == b and len(b) == 175
assert b.endswith(b'?v=bafyreihz35ovqpimzth2l2pbqzclhnvlvsqsnia2ntedawqsmutyi6b2su#Qrxw_QGI[0:6]')
for file in ('range-input.ax.json', 'range-copied.ax.json'):
    o = json.loads((p / file).read_text())['data']['node']
    assert o['identifier'] == 'site-url' and o['value'].encode() == a
print(f'PASS: native Open Site input and post-Copy paste agree ({len(b)} bytes; SHA-256 {hashlib.sha256(b).hexdigest()})')
for file in ('range-reader.ax.txt', 'range-reopened.ax.txt'):
    tree = (p / file).read_text()
    assert '[button] "Retry"' not in tree
    assert '[button] "Address: Mobile: full Seed URL and read fidelity, Seed · hyper.media"' in tree
    m = re.search(r'\[(?:text|other)\] "Mobile"$', tree, re.M)
    assert m, tree
    print(f'PASS: {file}: expected title and selected six-character passage {m[0]}')
