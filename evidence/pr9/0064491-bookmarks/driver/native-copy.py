#!/usr/bin/env python3
"""Native Seed Exact iOS regression; run from the owned checkout on Clipper.

After `SEED_EXACT_APP=$PWD seed-exact build`, run:
  source ~/.zshenv
  /usr/bin/python3 ../pr9-bare-native/native-copy.py 6a2fe96 ../pr9-bare-native/baseline --expect https-prefix
Use --expect literal for a build intended to keep the bare spelling. Run `seed-exact release` at the end of the slot.
The two routed documents are read-only public pages on hyper.media.
"""
import argparse
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import time
from urllib.parse import quote

p = argparse.ArgumentParser(description=__doc__)
p.add_argument('sha')
p.add_argument('output', type=Path)
p.add_argument('--expect', choices=['https-prefix', 'literal'], required=True)
p.add_argument('--no-video', action='store_true')
args = p.parse_args()
out = args.output.resolve()
out.mkdir(parents=True, exist_ok=True)
sim = os.environ['EXACT_SIM']
os.environ["AGENT_DEVICE_HEADLESS"] = "1"
assert sim == '032E400E-A0D2-479F-9D3F-A3ABB3B5991F', f'Not the owned Clipper simulator: {sim}'
app = 'media.hyper.seed'
session = 'seed-exact'

def run(*cmd, env=None, check=True):
    result = subprocess.run(cmd, stdout=subprocess.PIPE, check=check, timeout=90, env=env)
    return result.stdout.decode('utf-8')

def ctl(*cmd, **kwargs):
    return run('xcrun', 'simctl', *cmd, **kwargs)

def dev(*cmd, log=None, check=True):
    result = run('agent-device', *cmd, '--platform', 'ios', '--udid', sim, '--session', session, check=check)
    if log:
        (out / log).write_text(result, encoding='utf-8')
    return result

def press(selector):
    dev('press', selector, '--settle')

def launch(route=None):
    ctl('terminate', sim, app, check=False)
    env = os.environ.copy()
    env.pop('SIMCTL_CHILD_EXACT_LAUNCH_URL', None)
    if route:
        env['SIMCTL_CHILD_EXACT_LAUNCH_URL'] = route
    ctl('launch', sim, app, env=env)
    dev('open', app, '--foreground')

def snapshot(name):
    return dev('snapshot', '-i', log=name + '.ax.txt')

def shot(name):
    path = out / (name + '.png')
    ctl('io', sim, 'screenshot', str(path))
    return path

def copy_roundtrip(case, raw, title):
    dev('wait', 'text', title, '30000')
    tree = snapshot(case + '-reader')
    assert re.search(r'\[text\] "' + re.escape(title) + r'"$', tree, re.M), tree
    assert f'Address: {title}, Seed · hyper.media' in tree and '[button] "Retry"' not in tree, tree
    assert re.search(r'\[button\] "Share"$', tree, re.M), tree
    shot(case + '-reader')
    sentinel = 'pr9-sentinel-' + case + '-' + str(time.time_ns())
    dev('clipboard', 'write', sentinel)
    (out / (case + '-sentinel.txt')).write_text(sentinel, encoding='ascii')
    press('role=button label="Share"')
    assert '[cell] "Copy"' in snapshot(case + '-share')
    im = shot(case + '-share')
    # iOS 27's remote Share sheet AX cell reports coordinates relative to its own
    # window. Use the visible Copy label to locate the actual on-screen control.
    xy = run('swift', str(Path(__file__).with_name('CopyPosition.swift')), str(im)).strip().split()
    assert len(xy) == 2 and all(v.isdigit() for v in xy), f'Cannot locate Copy in {im}: {xy}'
    print(f'{case}: native Copy at {xy}', flush=True)
    dev('press', *xy, '--settle', log=case + '-copy-action.txt')
    press('role=button label="Open site"')
    dev('longpress', 'role=text-field', '--settle')
    press('role=menu-item label="Paste"')
    row = json.loads(dev('get', 'text', 'role=text-field', '--json', log=case + '-paste.ax.json'))
    assert row['success'] and row['data']['node']['identifier'] == 'site-url', row
    got = row['data']['node']['value'].encode('utf-8')
    (out / (case + '-copied.bin')).write_bytes(got)
    shot(case + '-paste')
    expected = (('https://' if args.expect == 'https-prefix' else '') + raw).encode('utf-8')
    (out / (case + '-expected.bin')).write_bytes(expected)
    print(f'{case}: got {got!r} ({len(got)} bytes); expected {expected!r}', flush=True)
    assert got != sentinel.encode('ascii'), 'Copy did not replace sentinel'
    assert got == expected, 'Copy did not match expected bytes'

head = run('git', 'rev-parse', 'HEAD').strip()
assert head == run('git', 'rev-parse', args.sha + '^{commit}').strip(), 'Wrong checkout'
assert not run('git', 'status', '--porcelain'), 'Checkout is not clean'
container = Path(ctl('get_app_container', sim, app, 'app').strip())
exe = run('/usr/libexec/PlistBuddy', '-c', 'Print CFBundleExecutable', str(container / 'Info.plist')).strip()
exact = Path(os.environ.get('EXACT2', str(Path.home() / 'Code/exact')))
identity = (f'Source commit: {head}\nExact checkout: {run("git", "-C", str(exact), "rev-parse", "HEAD").strip()}\n'
            f'Exact pin: {Path("exact.rev").read_text().strip()}\n'
            f'Installed executable SHA-256: {run("shasum", "-a", "256", str(container / exe))}'
            f'Simulator: {sim}\n{ctl("list", "devices", "booted")}')
(out / 'identity.txt').write_text(identity, encoding='utf-8')
print(identity, flush=True)
video = None
errors = []
try:
    if not args.no_video:
        with (out / 'record-video.log').open('wb') as log:
            video = subprocess.Popen(['xcrun', 'simctl', 'io', sim, 'recordVideo', '--codec=h264', '--force', str(out / 'native-copy.mp4')], stdout=log, stderr=log)
    for case, raw, title in [('open-site', 'hyper.media/protocol/documents', 'Documents'),
                             ('legacy', 'hyper.media/protocol/urls', 'URLs')]:
        try:
            if case == 'open-site':
                launch('/d/' + quote('https://hyper.media/protocol/urls', safe=''))
                dev('wait', 'text', 'URLs', '30000')
                snapshot('open-site-before')
                press('role=button label="Open site"')
                dev('fill', 'role=text-field', raw, '--settle')
                snapshot(case + '-input')
                shot(case + '-input')
                press('role=cell label="Open"')
            else:
                route = '/d/' + quote('@site:' + raw, safe='')
                (out / 'legacy-route.txt').write_text(route, encoding='ascii')
                launch(route)
            copy_roundtrip(case, raw, title)
        except (AssertionError, subprocess.SubprocessError, ValueError) as e:
            errors.append(f'{case}: {e}')
            print(errors[-1], flush=True)
finally:
    if video and video.poll() is None:
        video.send_signal(signal.SIGINT)
        video.wait(timeout=15)
    dev('close', check=False)
if errors:
    raise SystemExit(1)
