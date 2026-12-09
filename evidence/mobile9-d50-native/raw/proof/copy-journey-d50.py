# Adapted from ion-lion/mobile evidence commit 3feb075dafa95f21ae253de5d9143c7087c6ea95.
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
args = p.parse_args()
out = args.output.resolve()
out.mkdir(parents=True, exist_ok=True)
sim = os.environ['EXACT_SIM']
os.environ["AGENT_DEVICE_HEADLESS"] = "1"
assert sim == '032E400E-A0D2-479F-9D3F-A3ABB3B5991F', f'Not Ion Seed Exact (slot 1): {sim}'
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

head = run('git', 'rev-parse', 'HEAD').strip()
assert head == run('git', 'rev-parse', args.sha + '^{commit}').strip(), 'Wrong checkout'
assert not run('git', 'status', '--porcelain'), 'Checkout is not clean'
container = Path(ctl('get_app_container', sim, app, 'app').strip())
exe = run('/usr/libexec/PlistBuddy', '-c', 'Print CFBundleExecutable', str(container / 'Info.plist')).strip()
exact = Path(os.environ.get('EXACT2', str(Path.home() / 'Code/exact')))
identity = (f'Source commit: {head}\nExact checkout: {run("git", "-C", str(exact), "rev-parse", "HEAD").strip()}\n'
            f'Exact pin: {Path("exact.rev").read_text().strip()}\n'
            f'Installed executable SHA-256: {run("shasum", "-a", "256", str(container / exe))}'
            f'Simulator: {sim}\n')
(out / 'identity.txt').write_text(identity, encoding='utf-8')
print(identity, flush=True)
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

#!/usr/bin/env python3
import shutil, sys, traceback
from pathlib import Path
from hashlib import sha256
case=os.environ['CASE']; assert case in ('bare-star','https-details')
uid='z6MkuBbsB1HbSNXLvJCRCrPhimY6g7tzhr4qvcYKPuSZzhno'; title='Mobile: full Seed URL and read fidelity'; bare=case=='bare-star'; passage='Mobile' if bare else 'obile'; start=0 if bare else 1
suffix=f"/i/mobile-every-seed-address?v=bafyreihz35ovqpimzth2l2pbqzclhnvlvsqsnia2ntedawqsmutyi6b2su&tag=a%2Fb&tag=c%26d&tag=a'b&tag=a%27b#Qrxw_QGI[{start}:6]"
raw=('hyper.media/%68m/'+uid if bare else 'https://hyper.media/hm/%7A'+uid[1:])+suffix
canonical='hm://'+uid+suffix
assert head=='d50b7b62d6a511140c3919523f712fd3b394f5fe'
expected_lengths = {'before': 207 if bare else 215, 'after': 195}
assert len(raw.encode()) == expected_lengths['before']
assert len(canonical.encode()) == expected_lengths['after']

def sim_pasteboard():
    return subprocess.run(['xcrun', 'simctl', 'pbpaste', sim], check=True,
                          stdout=subprocess.PIPE, timeout=30).stdout
def note(s): print(s,flush=True)
def read_passage(n):
    dev('wait','text',passage,'30000',check=False); tree=snapshot(n); shot(n)
    assert '[text] "'+title+'"' in tree and '[other] "block-0"' in tree and '[other] "block-1"' not in tree and '[text] "'+passage+'"' in tree and '[button] "Retry"' not in tree,tree
    note(n+': selected '+passage)
def copy_xy(im):
    tsv=run('tesseract',str(im),'stdout','--psm','11','tsv'); im.with_suffix('.tsv').write_text(tsv); rows=[r.split('\t') for r in tsv.splitlines() if r.endswith('\tCopy')]; rows=[r for r in rows if int(r[7])>1311]; assert len(rows)==1, rows
    x,y,w,h=map(int,rows[0][6:10]); return [str(int((x+w/2)/3)),str(int((y+h/2)/3)-20)]
def copy(n,expected):
    wanted = expected.encode('utf-8')
    (out / (n+'-expected.bin')).write_bytes(wanted)
    press('role=button label="Share"'); ok=False
    for i in range(10):
        time.sleep(1)
        if '[cell] "Copy"' in snapshot(n+'-share'): ok=True; break
    assert ok, 'share sheet never showed Copy'; time.sleep(1.2); im=shot(n+'-share'); xy=copy_xy(im); assert len(xy)==2 and all(v.isdigit() for v in xy),xy
    dev('press', *xy, '--settle', log=n+'-copy-action.txt')
    press('role=button label="Open site"')
    pre = json.loads(dev('get', 'text', 'role=text-field', '--json', log=n+'-empty.json'))
    value = pre['data']['node'].get('value', '')
    assert not value or value == 'https://hyper.media', value
    pasted = paste_field(n+'-paste').encode('utf-8')
    (out / (n+'-ui-paste.bin')).write_bytes(pasted)
    (out / (n+'-actual.bin')).write_bytes(pasted)
    note(f'{n}: native Paste UTF-8 {len(pasted)} bytes sha256={sha256(pasted).hexdigest()} match={pasted == wanted}')
    assert len(pasted) == expected_lengths[n] and pasted == wanted, (n, expected_lengths[n], pasted)
    press('role=button label="Cancel"')
def press_match(tree,pattern,first=False):
    rows=re.findall(r'^(@e\d+) '+pattern,tree,re.M); assert rows and (first or len(rows)==1),(rows,pattern,tree); press(rows[0]);
def shelf_tap(tree):
    try:
        press_match(tree,r'\[(?:button|cell)\] "'+re.escape(title)+r', Document',True); return
    except subprocess.CalledProcessError:
        note('shelf row button reported covered by its own subtitle; tapping its title text by OCR')
    im=shot('shelf-ocr'); tsv=run('tesseract',str(im),'stdout','--psm','11','tsv'); im.with_suffix('.tsv').write_text(tsv)
    rows=[r.split('\t') for r in tsv.splitlines() if r.endswith('\tfidelity')]; assert len(rows)==1, rows
    x,y,w,h=map(int,rows[0][6:10]); dev('press',str(int((x+w/2)/3)),str(int((y+h/2)/3)),'--settle',log='shelf-tap.txt')
video=None
try:
    assert shutil.disk_usage(out).free>300*1024**2,'Low disk before recorder'; v=out/(case+'.mp4'); assert not v.exists(), 'Use a fresh output directory'
    with (out/'record-video.log').open('wb') as f: video=subprocess.Popen(['xcrun','simctl','io',sim,'recordVideo','--codec=h264',str(v)],stdout=f,stderr=f)
    time.sleep(1)
    assert video.poll() is None, 'Recorder exited before the journey; see record-video.log'
    launch('/'); time.sleep(3); tree=snapshot('start'); press('role=button label="Open site"'); dev('fill','role=text-field',raw,'--settle'); row=json.loads(dev('get','text','role=text-field','--json',log='input.json')); assert row['data']['node']['value']==raw,row; shot('input'); press('role=cell label="Open"'); read_passage('before-reader'); copy('before',raw); tree=snapshot('before-save');
    if bare: press('role=button label="Bookmark"')
    else:
        press('role=button label="Page details"'); tree=snapshot('details'); shot('details'); matches=re.findall(r'^(@e\d+) \[(?:button|cell)\] "Bookmark"$',tree,re.M); assert matches and '[collection]' in tree and '"Remove bookmark"' not in tree,tree; press(matches[-1])
    tree=snapshot('saved'); shot('saved'); press('role=button label="Back"'); tree=snapshot('back-to-start'); launch('/'); time.sleep(3); tree=snapshot('relaunched');
    for i in range(12):
        if '"All bookmarks"' in tree or not re.search(r'\[button\] "Back"$',tree,re.M): break
        press('role=button label="Back"'); time.sleep(0.6); tree=snapshot('restored-back-'+str(i))
    if '"All bookmarks"' not in tree:
        press_match(tree,r'\[button\] "Tabs,'); t=snapshot('tabs'); press_match(t,r'\[(?:button|cell)\] "New tab"'); tree=snapshot('new-tab')
    press_match(tree,r'\[(?:button|cell|text)\] "All bookmarks"',True); tree=snapshot('shelf'); shot('shelf'); shelf_tap(tree); read_passage('reopened-reader'); copy('after',canonical)
except BaseException:
    traceback.print_exc()
    for capture in (snapshot, shot):
        try:
            capture('failure')
        except Exception:
            traceback.print_exc()
    raise
finally:
    try:
        if video and video.poll() is None:
            video.send_signal(signal.SIGINT)
            try:
                video.wait(timeout=25)
            except subprocess.TimeoutExpired:
                video.kill()
                video.wait()
                raise
    finally:
        dev('close',check=False)
assert v.is_file() and v.stat().st_size > 0, f'Missing recording: {v}'
with v.open('rb') as f:
    assert f.read(8)[4:] == b'ftyp', f'Invalid MP4 header: {v}'
note('Recording: '+str(v))
note('PASS: '+case)
