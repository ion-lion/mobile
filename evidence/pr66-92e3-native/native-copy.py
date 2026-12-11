#!/usr/bin/env python3
"""PR #66 system Share -> Copy -> Paste, with real iOS UI and unmodified fixture data."""
import json, os, re, signal, subprocess, sys, time, traceback
from hashlib import sha256
from pathlib import Path

SIM = '032E400E-A0D2-479F-9D3F-A3ABB3B5991F'
assert os.environ['EXACT_SIM'] == SIM
APP = 'media.hyper.seed'
HEAD = '92e3c66cdce5c70ac44cf95beab4bbc20692606a'
PUB = 'https://hyper.media/hm/z6MkpVa5nMUR5ZaUEyV1SE48KTNbwTuHRd83RwLgMKc4nGU3/z6KmsxQDfzDCeW'
ROOT_TEXT = 'Can we add the river crossing to the field guide?'
REPLY_TEXT = 'Try the detour past Café 雪 until the bridge reopens.'
BASE = 'http://127.0.0.1:4792/hm/z6MkpjsgA1Dy1iAAgJ3wdthseA2iWdiryFW3FKAY4JemirkW/'
CASES = {'encoded-root': (BASE+'z6ABmKhdwALusN?%76=%62afyreibaioatetxhyzrrjvhfln4f7ryzksfug3kz7xmhdfnxfugepadvoq','Comment',ROOT_TEXT,154),
         'unicode-reply': (BASE+'z6ABmTkV6Yx2pH?%76=%62afyreibdz7edxvixu4ilkrtcy6zdjux3mvtxxo4dcvvb4tcmn6tmugw6ry&label=café%20雪','Reply',REPLY_TEXT,172)}
case, name = sys.argv[1:3]
mode = sys.argv[3] if len(sys.argv) > 3 else 'toolbar'
out = Path(name).resolve(); out.mkdir(parents=True, exist_ok=False)
os.environ['AGENT_DEVICE_HEADLESS'] = '1'

def run(*cmd, check=True, env=None):
    return subprocess.run(cmd, stdout=subprocess.PIPE, timeout=90, check=check, env=env).stdout

def ctl(*cmd, **kw):
    return run('xcrun','simctl',*cmd,**kw).decode().strip()

def dev(*cmd, log=None, check=True):
    s = run('agent-device',*cmd,'--platform','ios','--udid',SIM,'--session','seed-exact',check=check).decode()
    if log: (out/log).write_text(s,encoding='utf8')
    return s

def snapshot(name): return dev('snapshot','-i',log=name+'.ax.txt')
def press(selector): return dev('press',selector,'--settle')
def shot(name):
    p=out/(name+'.png'); ctl('io',SIM,'screenshot',str(p)); return p

def node(name):
    j=json.loads(dev('get','text','role=text-field','--json',log=name+'.ax.json'))
    n=j['data']['node']; assert j['success'] and n['identifier']=='site-url',j
    return n.get('value','')

def read(raw,title,body):
    press('role=button label="Search, paste a link, or ask"')
    dev('fill','role=text-field',raw,'--settle')
    assert node('input') == raw, 'Open Site did not receive the exact input bytes'
    shot('input')
    snapshot('input'); press('label="Open '+raw+'"')
    tree=''
    for _ in range(16):
        tree=snapshot('reader')
        if body in tree and re.search(r'\[(?:text|other)\] "'+title+r'"$',tree,re.M): break
        time.sleep(.45)
    shot('reader')
    assert body in tree and re.search(r'\[(?:text|other)\] "'+title+r'"$',tree,re.M) and '"Share"' in tree and '"Retry"' not in tree,tree
    if case=='unicode-reply': assert ROOT_TEXT in tree,tree
    print('Reader:',title,body,flush=True)
    time.sleep(1.0)
    return tree

def copy(raw, count, tree):
    expected=raw.encode('utf8'); assert len(expected)==count
    (out/'expected.bin').write_bytes(expected)
    sentinel=f'pr66-{case}-{time.time_ns()}'
    dev('clipboard','write',sentinel)
    (out/'sentinel.txt').write_text(sentinel)
    if mode=='details':
        press('role=button label^="Address:"')
        snapshot('details'); shot('details')
    press('role=button label="Share"')
    time.sleep(1.6)
    snapshot('share')  # share sheet AX may omit the remote Copy control
    im=shot('share')
    tsv=run('tesseract',str(im),'stdout','--psm','11','tsv').decode()
    (out/'share.tsv').write_text(tsv)
    rows=[r.split('\t') for r in tsv.splitlines() if r.endswith('\tCopy') and int(r.split('\t')[7])>1311]
    assert len(rows)==1,rows
    x,y,w,h=map(int,rows[0][6:10]); xy=[str(int((x+w/2)/3)),str(int((y+h/2)/3)-20)]
    assert len(xy)==2 and all(n.isdigit() for n in xy),xy
    print('Actual Copy hit coordinates:',xy,flush=True)
    start=time.time()
    dev('press',*xy,'--settle',log='copy-action.txt')
    pbdir=Path.home()/'Library/Developer/CoreSimulator/Devices'/SIM/'data/Library/Caches/com.apple.Pasteboard'
    fresh=[str(p.relative_to(pbdir)) for p in pbdir.rglob('*') if p.is_file() and p.stat().st_mtime>=start]
    (out/'pasteboard-fresh.json').write_text(json.dumps(fresh,indent=2))
    if mode=='details': press('role=button label="Done"')
    after=snapshot('after-copy')
    if '[button] "Search, paste a link, or ask"' not in after:
        press('role=button label="Back"')
        dev('wait','text','Search, paste a link, or ask','10000',check=False)
    press('role=button label="Search, paste a link, or ask"')
    assert node('before-paste') in ('','https://hyper.media'), 'Paste field did not start empty'
    dev('longpress','role=text-field','--settle')
    if 'Paste' not in snapshot('edit-menu'):
        press('role=text-field'); dev('longpress','role=text-field','--settle'); snapshot('edit-menu-retry')
    press('role=menu-item label="Paste"')
    got=node('paste').encode('utf8'); (out/'pasted.bin').write_bytes(got); shot('paste')
    print(f'Native UI Paste: {len(got)} bytes SHA-256 {sha256(got).hexdigest()} match={got==expected}',flush=True)
    assert got!=sentinel.encode() and got==expected,(got,expected)
    time.sleep(1.25)

assert run('git','rev-parse','HEAD').decode().strip()==HEAD
assert not run('git','status','--porcelain')
exact=run('git','-C','../exact','rev-parse','HEAD').decode().strip(); assert exact==Path('exact.rev').read_text().strip()
container=Path(ctl('get_app_container',SIM,APP,'app'))
exe=run('/usr/libexec/PlistBuddy','-c','Print CFBundleExecutable',str(container/'Info.plist')).decode().strip()
identity=f'Source: {HEAD}\nExact: {exact}\nInstalled executable: {sha256((container/exe).read_bytes()).hexdigest()}\nSimulator: {SIM}\n'
(out/'identity.txt').write_text(identity); print(identity,flush=True)
video=None
try:
    ctl('terminate',SIM,APP,check=False)
    env=os.environ.copy(); env['SIMCTL_CHILD_EXACT_LAUNCH_URL']='/'
    env['SIMCTL_CHILD_EXACT_AGENT_STORAGE']='pr66-native-'+case+'-'+str(time.time_ns())
    env['SIMCTL_CHILD_EXACT_AGENT_STORAGE_FRESH']='1'
    ctl('launch',SIM,APP,env=env)
    dev('open',APP,'--foreground')
    time.sleep(0.75)
    start=snapshot('launch')
    for i in range(4):
        back=re.search(r'^(@e\d+) \[button\] "Back"$',start,re.M)
        if 'Search, paste a link, or ask' in start or not back: break
        press(back[1]); time.sleep(.5); start=snapshot('launch-back-'+str(i))
    if 'Search, paste a link, or ask' not in start:
        tabs=re.search(r'^(@e\d+) \[button\] "Tabs,',start,re.M); assert tabs,start
        press(tabs[1]); tab_sheet=snapshot('tabs')
        new=re.search(r'^(@e\d+) \[(?:button|cell)\] "New tab"',tab_sheet,re.M); assert new,tab_sheet
        press(new[1]); time.sleep(1.0)
    start=snapshot('start'); assert '[button] "Search, paste a link, or ask"' in start,start
    with (out/'record-video.log').open('wb') as f:
        video=subprocess.Popen(['xcrun','simctl','io',SIM,'recordVideo','--codec=h264',str(out/(case+'.mp4'))],stdout=f,stderr=f)
    time.sleep(1)
    assert video.poll() is None
    if case=='public':
        tree=read(PUB,'Comment','first build a typed URL fixture matrix')
        assert '"Reply"' not in tree and '"Post"' not in tree, tree
        print('Public link: selected comment rendered read-only',flush=True)
    else:
        raw,title,body,count=CASES[case]
        tree=read(raw,title,body); copy(raw,count,tree)
except BaseException:
    traceback.print_exc()
    try: snapshot('failure'); shot('failure')
    except Exception: traceback.print_exc()
    raise
finally:
    try:
        if video and video.poll() is None: video.send_signal(signal.SIGINT); video.wait(timeout=25)
    finally: dev('close',check=False)
