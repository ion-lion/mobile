"""Paired iOS journey adapted from the historical US-READ-14 native proof."""
import argparse, hashlib, json, os, re, signal, subprocess as s, time, traceback
from pathlib import Path

p = argparse.ArgumentParser(description=__doc__)
p.add_argument('side', choices=('base', 'head'))
p.add_argument('mobile', type=Path)
p.add_argument('contract', type=Path)
p.add_argument('out', type=Path)
a = p.parse_args()
out = a.out.resolve(); out.mkdir(parents=True, exist_ok=True)
os.chdir(a.mobile)
sim = os.environ['EXACT_SIM']
assert sim == '032E400E-A0D2-479F-9D3F-A3ABB3B5991F'
os.environ['AGENT_DEVICE_HEADLESS'] = '1'
app = 'media.hyper.seed'
sha = dict(base='b334470c9d574882dd78335c2385e558962df958', head='59e9646ae6eb20510726110c61bb80396ecbbb82')[a.side]

def run(*cmd, check=True):
    return s.run(cmd, stdout=s.PIPE, check=check, timeout=90).stdout.decode('utf-8')
def ctl(*cmd, **kw): return run('xcrun','simctl',*cmd,**kw)
def dev(*cmd, log=None, check=True):
    v=run('agent-device',*cmd,'--platform','ios','--udid',sim,'--session','seed-exact',check=check)
    if log: (out/log).write_text(v)
    return v
def press(*sel, **kw): return dev('press', *sel, '--settle', **kw)
def snap(name): return dev('snapshot','-i',log=name+'.ax.txt')
def shot(name):
    img=out/(name+'.png'); ctl('io',sim,'screenshot',str(img)); return img
def field(name):
    row=json.loads(dev('get','text','role=text-field','--json',log=name+'.json'))
    assert row['success'] and row['data']['node']['identifier']=='site-url',row
    return row['data']['node'].get('value','')
def note(*v): print(*v,flush=True)
def open_entry():
    tree=snap('before-entry')
    if '[button] "Search or enter address"' not in tree:
        if '[button] "Back"\n' in tree:
            press('role=button label="Back"')
            tree=snap('after-back')
    ref=re.search(r'^(@e\d+) \[button\] "Search or enter address"$',tree,re.M)
    assert ref,tree
    press(ref.group(1))
def copy_share(raw):
    tree=snap('before-share')
    match=re.search(r'^(@e\d+) \[button\] "Share"\s*$',tree,re.M)
    if not match:
        note('Share→Copy→Paste unreachable: no Share button in the resulting screen')
        return None
    press(match.group(1))
    for _ in range(10):
        time.sleep(.6)
        if '[cell] "Copy"' in snap('share'): break
    else: raise AssertionError('iOS share sheet did not show Copy')
    time.sleep(.8); im=shot('share')
    tsv=run('tesseract',str(im),'stdout','--psm','11','tsv'); (out/'share-ocr.tsv').write_text(tsv)
    rows=[r.split('\t') for r in tsv.splitlines() if r.endswith('\tCopy') and int(r.split('\t')[7])>1311]
    assert len(rows)==1,rows
    x,y,w,h=map(int,rows[0][6:10]); xy=[str(int((x+w/2)/3)),str(int((y+h/2)/3)-20)]
    press(*xy,log='copy-action.txt')
    open_entry()
    assert field('paste-field-before') in ('','https://hyper.media')
    dev('longpress','role=text-field','--settle')
    if 'Paste' not in snap('paste-edit-menu'):
        press('role=text-field'); dev('longpress','role=text-field','--settle'); snap('paste-edit-menu-retry')
    press('role=menu-item label="Paste"')
    actual=field('paste-field-after').encode('utf-8'); shot('paste-field-after')
    (out/'history-ui-paste.bin').write_bytes(actual)
    note(f'Native Paste: {len(actual)} UTF-8 bytes sha256={hashlib.sha256(actual).hexdigest()} exact_match={raw.encode() == actual}')
    press('role=button label="Cancel"')
    return actual == raw.encode()
def open_url(url, label):
    open_entry()
    dev('fill','role=text-field',url,'--settle')
    assert field(label+'-input')==url
    choice = snap(label+'-picker')
    ref, = re.findall(r'^(@e\d+) \[cell\] "Open '+re.escape(url)+r'"$',choice,re.M)
    press(ref)
    time.sleep(1.5)
    tree=snap(label); shot(label); note(label+' accessibility:\n'+tree)
    return tree

assert run('git','rev-parse','HEAD').strip()==sha
assert not run('git','status','--porcelain'), 'Product checkout must be pristine for recording'
urls=re.findall(r'type "site-url" "([^"\n]+)"',a.contract.read_text())
raw,incomplete=urls
(out/'history-expected.bin').write_bytes(raw.encode())
bundle,=Path('target/clients').glob('**/standalone/Seed.app')
ctl('uninstall',sim,app,check=False)
ctl('install',sim,str(bundle.resolve()))
container=Path(ctl('get_app_container',sim,app,'app').strip()); exe=run('/usr/libexec/PlistBuddy','-c','Print CFBundleExecutable',str(container/'Info.plist')).strip()
identity=(f'Product commit: {sha}\nExact checkout: {run("git","-C",str(Path.home()/"Code/exact"),"rev-parse","HEAD").strip()}\nExact pin: {Path("exact.rev").read_text().strip()}\nInstalled app executable {run("shasum","-a","256",str(container/exe)).split()[0]}\nSimulator: {sim}\nContract SHA-256: {hashlib.sha256(a.contract.read_bytes()).hexdigest()}\n')
(out/'identity.txt').write_text(identity); note(identity)
video=None
try:
    v=out/'history.mp4'; assert not v.exists()
    with (out/'record-video.log').open('wb') as f:
        video=s.Popen(['xcrun','simctl','io',sim,'recordVideo','--codec=h264',str(v)],stdout=f,stderr=f)
    time.sleep(.6); assert video.poll() is None
    ctl('launch',sim,app); dev('open',app,'--foreground'); time.sleep(1.2); snap('start')
    tree=open_url(raw,'pinned-history')
    history=all(t in tree for t in ['Revision history','Archived observation','First observation',raw]) and all(t not in tree for t in ['Later correction','Archived body','Latest body'])
    note(f'Expected history and only pinned ancestors visible: {history}')
    copy=copy_share(raw)
    tree=open_url(incomplete,'missing-parent')
    expected='The server did not return a complete history for this version.'
    missing=expected in tree and incomplete in tree and 'Archived observation' not in tree
    note(f'Expected missing parent error at exact address: {missing}')
    press('role=button label="Retry"'); time.sleep(1.5); retry=snap('after-retry'); shot('after-retry'); note('after-retry accessibility:\n'+retry)
    retry_ok=expected in retry and incomplete in retry and 'Archived observation' not in retry
    note(f'Expected same missing parent error after Retry: {retry_ok}')
    if a.side=='head': assert history and copy is True and missing and retry_ok
    else: assert not history, 'Baseline unexpectedly supported the journey'
except BaseException:
    traceback.print_exc()
    try: snap('failure'); shot('failure')
    except Exception: traceback.print_exc()
    raise
finally:
    try:
        if video and video.poll() is None: video.send_signal(signal.SIGINT); video.wait(timeout=25)
    finally: dev('close',check=False)
with v.open('rb') as f: assert f.read(8)[4:]==b'ftyp',v
note('Native sequence complete:',a.side)
