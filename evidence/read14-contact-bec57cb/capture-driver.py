import fcntl, hashlib, json, os, re, signal, subprocess as sp, time, traceback, urllib.request
from pathlib import Path
sim='032E400E-A0D2-479F-9D3F-A3ABB3B5991F'
app='media.hyper.seed'
sha='bec57cbffc2a0a06920f8016c56e0c879bbfbb1e'
mobile=Path.home()/'Code/r14-selected-slot1/mobile'
out=Path.home()/'Code/r14-selected-slot1/evidence-bec57cb-final/native'
out.mkdir(parents=True,exist_ok=False)
os.chdir(mobile)
os.environ['AGENT_DEVICE_HEADLESS']='1'
def log(*x): print(*x,flush=True)
def run(*cmd, check=True): return sp.run(cmd,stdout=sp.PIPE,check=check,timeout=60).stdout.decode('utf-8')
def ctl(*cmd,check=True): return run('xcrun','simctl',*cmd,check=check)
def dev(*cmd): return run('agent-device',*cmd,'--platform','ios','--udid',sim,'--session','seed-exact')
def snap(name):
    x=dev('snapshot','-i'); (out/(name+'.ax.txt')).write_text(x); return x
def press(*cmd): return dev('press',*cmd,'--settle')
def shot(name):
    f=out/(name+'.png'); ctl('io',sim,'screenshot',str(f)); return f
def field(name):
    s=dev('get','text','role=text-field','--json'); (out/(name+'.json')).write_text(s); j=json.loads(s)
    assert j['success'] and j['data']['node']['identifier']=='site-url',j
    return j['data']['node'].get('value','')
def wait_snapshot(name,pred):
    for _ in range(12):
        t=snap(name)
        if pred(t): return t
        time.sleep(.5)
    raise AssertionError(t)
def ref(tree,role,label):
    x=re.search(r'^(@e\d+) \['+role+r'\] "'+re.escape(label)+r'"$',tree,re.M); assert x,(role,label,tree); return x[1]
def entry():
    tree=snap('before-entry')
    if '[button] "Search or enter address"' not in tree:
        press(ref(tree,'button','Back')); tree=snap('after-back')
    press(ref(tree,'button','Search or enter address'))
def open_url(url,name,expected):
    entry(); dev('fill','role=text-field',url,'--settle'); assert field(name+'-input')==url
    press(ref(snap(name+'-picker'),'cell','Open '+url)); t=wait_snapshot(name,lambda t: expected in t)
    shot(name); log(name+' verified:',expected); return t
def fixture(path, body):
    req=urllib.request.Request('http://127.0.0.1:4790/read14-contact/'+path,data=json.dumps(body).encode(),headers={'Content-Type':'application/json'},method='POST')
    with urllib.request.urlopen(req,timeout=5) as r:
        result=r.read().decode(); log('Fixture',path,r.status,result); assert r.status==200
    return result
def share(raw):
    sentinel=b'clipper-slot-1-before-selected-contact-share-copy'
    cb=['xcrun','simctl']
    def pb(): return sp.check_output(cb+['pbpaste',sim],timeout=8)
    try:
        sp.run(cb+['pbcopy',sim],input=sentinel,check=True,timeout=8)
        assert pb()==sentinel
        log('Simulator pasteboard sentinel verified before Share')
    except (sp.SubprocessError,AssertionError) as exc: log('Simulator pasteboard sentinel preflight unavailable:',exc)
    press(ref(snap('before-share'),'button','Share'))
    t=wait_snapshot('share',lambda t:'[cell] "Copy"' in t); time.sleep(.7); im=shot('share')
    tsv=run('tesseract',str(im),'stdout','--psm','11','tsv'); (out/'share-ocr.tsv').write_text(tsv)
    rows=[r.split('\t') for r in tsv.splitlines() if r.endswith('\tCopy') and int(r.split('\t')[7])>1311]
    assert len(rows)==1,rows
    x,y,w,h=map(int,rows[0][6:10]); xy=[str(int((x+w/2)/3)),str(int((y+h/2)/3)-20)]
    log('Tap native Copy at',xy); (out/'copy-action.txt').write_text(press(*xy))
    try:
        value=pb(); (out/'simctl-pasteboard.bin').write_bytes(value)
        log('Direct pasteboard bytes, exact:',len(value),value==raw.encode())
    except sp.SubprocessError as exc: log('Direct pasteboard unavailable:',exc)
    entry(); assert field('paste-field-before') in ('','https://hyper.media')
    dev('longpress','role=text-field','--settle')
    if 'Paste' not in snap('paste-edit-menu'):
        press('role=text-field'); dev('longpress','role=text-field','--settle'); snap('paste-edit-menu-retry')
    press('role=menu-item label="Paste"')
    actual=field('paste-field-after').encode(); (out/'pasted-url.bin').write_bytes(actual); shot('paste-field-after')
    log('Native pasted field:',len(actual),'UTF-8 bytes; sha256',hashlib.sha256(actual).hexdigest(),'exact match:',actual==raw.encode())
    assert actual==raw.encode(),actual
    press('role=button label="Cancel"')
assert run('git','rev-parse','HEAD').strip()==sha
assert not run('git','status','--porcelain')
assert (mobile/'.exact/simulator').read_text().strip()==sim
contract=Path('direct-contact.test.contract'); raw,latest,canonical,*_=re.findall(r'type "site-url" "([^"\n]+)"',contract.read_text())
(out/'expected-url.bin').write_bytes(raw.encode())
with open('/Users/Shared/clipper-sim-ports.lock','a+') as lock:
    fcntl.flock(lock,fcntl.LOCK_EX); lock.seek(0); lock.truncate(); lock.write('US-READ-14 bec57cb slot 1 native evidence'); lock.flush()
    with (out/'fixture.log').open('wb') as fl, (out/'record-video.log').open('wb') as vl:
        server=sp.Popen(['bun','tools/test-server/index.ts'],env=dict(os.environ,PORT='4790'),start_new_session=True,stdout=fl,stderr=sp.STDOUT)
        video=None
        try:
            time.sleep(.7); assert server.poll() is None
            fixture('reset',{})
            bundle,=Path('target/clients').glob('**/standalone/Seed.app')
            ctl('uninstall',sim,app,check=False); ctl('install',sim,str(bundle.resolve()))
            container=Path(ctl('get_app_container',sim,app,'app').strip()); exe=run('/usr/libexec/PlistBuddy','-c','Print CFBundleExecutable',str(container/'Info.plist')).strip()
            identity=(f'Product commit: {sha}\nExact pin: {Path("exact.rev").read_text().strip()}\nInstalled app executable SHA-256: {run("shasum","-a","256",str(container/exe)).split()[0]}\nSimulator: {sim}\nContract SHA-256: {hashlib.sha256(contract.read_bytes()).hexdigest()}\n')
            (out/'identity.txt').write_text(identity); log(identity)
            v=out/'native-original.mp4'; video=sp.Popen(['xcrun','simctl','io',sim,'recordVideo','--codec=h264',str(v)],stdout=vl,stderr=vl)
            time.sleep(.6); assert video.poll() is None
            ctl('launch',sim,app); dev('open',app,'--foreground'); time.sleep(1.2); snap('start')
            t=open_url(raw,'selected-historical','Read14 historical contact'); assert 'Read14 current contact' not in t
            share(raw)
            open_url(latest,'selected-current','Read14 current contact')
            open_url(canonical,'selected-historical-reopened','Read14 historical contact')
            fixture('assert',{'pins':[raw.split('?%76=')[1].split('&')[0],None,canonical.split('?v=')[1]]})
            log('Native journey complete')
        except BaseException:
            traceback.print_exc()
            try: snap('failure'); shot('failure')
            except Exception: traceback.print_exc()
            raise
        finally:
            try:
                if video and video.poll() is None: video.send_signal(signal.SIGINT); video.wait(timeout=25)
            finally:
                if server.poll() is None: os.killpg(server.pid,signal.SIGTERM); server.wait(timeout=10)
