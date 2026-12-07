#!/usr/bin/env python3
"""US-READ-14: pinned literal range via Open Site, real native Copy + Paste, and reopen."""
from hashlib import sha256
# Reuse the existing device interaction and SHA recording helpers, but not the bare fixtures.
base = __import__('pathlib').Path(__file__).with_name('native-copy.py')
exec(compile(base.read_text().split('video = None\n', 1)[0], str(base), 'exec'))
address = ('https://hyper.media/hm/z6MkuBbsB1HbSNXLvJCRCrPhimY6g7tzhr4qvcYKPuSZzhno/i/mobile-every-seed-address'
           '?v=bafyreihz35ovqpimzth2l2pbqzclhnvlvsqsnia2ntedawqsmutyi6b2su#Qrxw_QGI[0:6]')
video = None
saved = False

def paste_field(name):
    dev('longpress', 'role=text-field', '--settle')
    menu = snapshot(name + '-edit-menu')
    if '[menu item] "Paste"' not in menu and 'Paste' not in menu:
        dev('press', 'role=text-field', '--settle')
        dev('longpress', 'role=text-field', '--settle')
        snapshot(name + '-edit-menu-retry')
    press('role=menu-item label="Paste"')
    row = json.loads(dev('get', 'text', 'role=text-field', '--json', log=name + '.ax.json'))
    assert row['success'] and row['data']['node']['identifier'] == 'site-url', row
    shot(name)
    return row['data']['node']['value']

def read_range(name):
    dev('wait', 'text', 'Page details', '30000')
    tree = snapshot(name)
    assert '[button] "Retry"' not in tree and '[button] "Share"' in tree, tree
    assert 'Seed · hyper.media' in tree, tree
    shot(name)
    return tree

try:
    with (out / 'record-video.log').open('wb') as log:
        video = subprocess.Popen(['xcrun', 'simctl', 'io', sim, 'recordVideo', '--codec=h264', '--force', str(out / 'native-story.mp4')], stdout=log, stderr=log)
    launch('/d/' + quote('https://hyper.media/protocol/urls', safe=''))
    dev('wait', 'text', 'URLs', '30000')
    press('role=button label="Open site"')
    dev('fill', 'role=text-field', address, '--settle')
    row = json.loads(dev('get', 'text', 'role=text-field', '--json', log='range-input.ax.json'))
    assert row['data']['node']['value'] == address, row
    shot('range-input')
    press('role=cell label="Open"')
    initial = read_range('range-reader')
    print(initial, flush=True)
    press('role=button label="Page details"')
    details = snapshot('range-details')
    print(details, flush=True)
    shot('range-details')
    if '[button] "Done"' in details:
        press('role=button label="Done"')
    else:
        dev('press', '200', '85', '--settle')
    sentinel = 'us-read-14-sentinel-' + str(time.time_ns())
    dev('clipboard', 'write', sentinel)
    press('role=button label="Share"')
    assert '[cell] "Copy"' in snapshot('range-share')
    im = shot('range-share')
    time.sleep(1.2)
    xy = run('swift', str(base.with_name('CopyPosition.swift')), str(im)).strip().split()
    assert len(xy) == 2 and all(v.isdigit() for v in xy), xy
    dev('press', *xy, '--settle', log='range-copy-action.txt')
    press('role=button label="Open site"')
    got = paste_field('range-copied')
    (out / 'range-copied.bin').write_bytes(got.encode('utf-8'))
    (out / 'range-expected.bin').write_bytes(address.encode('utf-8'))
    assert got != sentinel and got == address, got
    print(f'PASS: US-READ-14 pinned range native Copy {len(got.encode())} bytes sha256={sha256(got.encode()).hexdigest()}', flush=True)
    # Opening the exact copied address via the actual Open Site field provides a separate read visit.
    press('role=cell label="Open"')
    reopened = read_range('range-reopened')
    source = [line.strip() for line in initial.splitlines() if '[text]' in line]
    target = [line.strip() for line in reopened.splitlines() if '[text]' in line]
    assert source and source == target, (source, target)
    print('PASS: reopening the pasted address renders the same pinned range', flush=True)
    time.sleep(2)
finally:
    if video and video.poll() is None:
        video.send_signal(signal.SIGINT)
        video.wait(timeout=15)
    dev('close', check=False)
