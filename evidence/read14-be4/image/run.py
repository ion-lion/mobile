#!/usr/bin/env python3
"""Owner-only: drive the already installed exact-head native iOS build; never build or install."""
import fcntl
import hashlib
import json
import os
import re
import signal
import subprocess as sp
import tempfile
import time
from pathlib import Path
from urllib.parse import quote, urlsplit
from pixels import frame, match

HERE = Path(__file__).resolve().parent
MOBILE = HERE.parent / 'mobile'
SHA = 'be4f39b27c0b54985418e5c18f6c077d83b40547'
SIM = '032E400E-A0D2-479F-9D3F-A3ABB3B5991F'
APP = 'media.hyper.seed'
CAPTION = 'North ridge at sunrise'
ERROR = "Couldn't load this image."
RETRY = 'Retry image: Ridge photograph'
TITLE = 'Rich reading fixture'

def check(condition, message):
    if not condition:
        raise RuntimeError(message)

def run(*args, **kw):
    return sp.run(args, cwd=MOBILE, text=True, stdout=sp.PIPE, timeout=35, check=kw.pop('check', True), **kw).stdout.strip()

def stop(proc, sig, timeout):
    if proc is None or proc.poll() is not None:
        return
    proc.send_signal(sig)
    try:
        proc.wait(timeout)
    except sp.TimeoutExpired:
        proc.kill()
        proc.wait(5)
        raise

def interrupted(sig, _):
    raise KeyboardInterrupt(f'Signal {sig}')

def main():
    check(os.environ.get('EXACT_SIM') == SIM and os.environ.get('SEED_EXACT_SLOT','1') == '1', 'Not the assigned slot 1')
    check(run('git','rev-parse','HEAD') == SHA and not run('git','status','--porcelain'), 'Wrong or dirty mobile checkout')
    exact = Path(os.environ.get('EXACT2', str(Path.home()/'Code/exact')))
    pin = (MOBILE/'exact.rev').read_text().strip()
    check(run('git','-C',str(exact),'rev-parse','HEAD') == pin, 'Exact HEAD does not match pin')
    out = Path(tempfile.mkdtemp(prefix='run-', dir=HERE))
    print(f'Evidence: {out}', flush=True)
    session = 'seed-exact-image-' + out.name.removeprefix('run-')
    os.environ['AGENT_DEVICE_HEADLESS'] = '1'
    def ctl(*args, **kw): return run('xcrun','simctl',*args,**kw)
    def dev(*args): return run('agent-device',*args,'--platform','ios','--udid',SIM,'--session',session)
    def shot(name):
        p = out/f'{name}.png'
        ctl('io',SIM,'screenshot',str(p))
        return p
    def snap(name):
        text = dev('snapshot','-i')
        (out/f'{name}.ax.txt').write_text(text)
        return text
    def ocr(p):
        text = run('tesseract',str(p),'stdout','--psm','11',stderr=sp.DEVNULL)
        p.with_suffix('.ocr.txt').write_text(text)
        return re.sub(r'\s+', ' ', text).lower()
    def events():
        text = (out/'requests.jsonl').read_text()
        return [json.loads(s) for s in text.splitlines(keepends=True) if s.endswith('\n')]
    def counts(wanted):
        rows = events()
        imgs = [r for r in rows if r.get('image')]
        docs = [r for r in rows if r.get('document')]
        check(len(docs) == 1 and docs[0]['method'] == 'GET' and docs[0]['id'] == ready['documentId']
              and docs[0]['status'] == 200 and docs[0]['origin'] == origin, f'Document load count or identity changed: {docs}')
        check(all(r['target'] == ready['imagePath'] and r['origin'] == origin for r in imgs), f'Image URL changed: {imgs}')
        got = [(r['method'], r['status'], r['available']) for r in imgs]
        check(got == wanted, f'Image status sequence differs: {got} (expected {wanted})')
    video_path = out/'walk.mp4'
    before = [('GET',404,False)]
    after = before + [('GET',200,True)]
    png = MOBILE/'assets/icon-1024.png'
    template = frame(png,12,12)
    server = video = None
    old = None
    session_started = launched = False
    with open('/Users/Shared/clipper-sim-ports.lock','a+') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise SystemExit('Slot 1 is locked; rerun after the owning run releases it')
        signal.signal(signal.SIGTERM, interrupted)
        signal.signal(signal.SIGHUP, interrupted)
        try:
            with (out/'requests.jsonl').open('wb') as log, (out/'fixture.stderr').open('wb') as err:
                server = sp.Popen(['bun',str(HERE/'fixture.ts'),str(out/'armed')], cwd=MOBILE, stdout=log, stderr=err)
            for _ in range(50):
                check(server.poll() is None, 'Fixture exited; see fixture.stderr')
                rows = events()
                if rows and rows[0]['kind'] == 'ready':
                    ready = rows[0]
                    break
                time.sleep(.1)
            else:
                raise RuntimeError('No fixture readiness event')
            address = ready['address']
            origin = 'http://' + urlsplit(address).netloc
            container = Path(ctl('get_app_container',SIM,APP,'app'))
            exe = run('/usr/libexec/PlistBuddy','-c','Print CFBundleExecutable',str(container/'Info.plist'))
            identity = dict(source_sha=SHA, exact_sha=pin, simulator=SIM, bundle=APP,
                            installed_executable_sha256=hashlib.sha256((container/exe).read_bytes()).hexdigest(),
                            fixture_png_sha256=hashlib.sha256(png.read_bytes()).hexdigest(), address=address)
            (out/'identity.json').write_text(json.dumps(identity,indent=2)+'\n')
            saved = ctl('ui',SIM,'content_size')
            check(re.fullmatch(r'[a-z][a-z-]*',saved), f'Could not read restorable text size: {saved!r}')
            old = saved
            ctl('ui',SIM,'content_size','large')
            with (out/'record-video.log').open('wb') as log:
                video = sp.Popen(['xcrun','simctl','io',SIM,'recordVideo','--codec=h264',str(video_path)], stdout=log, stderr=log)
            time.sleep(1)
            check(video.poll() is None, 'Video recorder failed to start')
            ctl('terminate',SIM,APP,check=False)
            ctl('launch',SIM,APP,env=dict(os.environ,SIMCTL_CHILD_EXACT_LAUNCH_URL='/d/'+quote(address,safe='')))
            launched = True
            session_started = True
            dev('open',APP,'--foreground')
            deadline = time.monotonic()+30
            while time.monotonic() < deadline:
                tree = snap('reader')
                if TITLE in tree or any(r.get('document') and r['status']==200 for r in events()):
                    break
                time.sleep(.5)
            else:
                raise RuntimeError('Pinned fixture did not load')
            for i in range(12):
                tree = snap(f'seek-{i:02d}')
                if RETRY in tree and ERROR in tree and CAPTION in tree:
                    image = shot('before')
                    text = ocr(image)
                    if re.search(r'\bretry\b', text) and CAPTION.lower() in text:
                        check(match(image,template) is None, 'Fixture pixels already visible before Retry')
                        (out/'before.ax.txt').write_text(tree)
                        break
                dev('gesture','pan','200','520','0','-185','500','--settle')
            else:
                raise RuntimeError('Never saw image error, Retry, and caption together')
            counts(before)
            time.sleep(.8)  # Stable 404 while the failure is on screen.
            counts(before)
            (out/'armed').write_text('Serve original image PNG on next GET\n')
            dev('press',f'role=button label="{RETRY}"','--settle')
            for i in range(14):
                tree = snap(f'recovery-{i:02d}')
                if RETRY not in tree and ERROR not in tree:
                    image = shot(f'candidate-{i:02d}')
                    hit = match(image,template)
                    if hit and CAPTION.lower() in ocr(image):
                        image.rename(out/'after.png')
                        image.with_suffix('.ocr.txt').rename(out/'after.ocr.txt')
                        (out/'after.ax.txt').write_text(tree)
                        (out/'decoded-pixels.json').write_text(json.dumps(hit,indent=2)+'\n')
                        break
                    if i >= 4 and not hit:
                        dev('gesture','pan','200','520','0','-95','450','--settle')
                    elif i >= 4:
                        dev('gesture','pan','200','520','0','-55','450','--settle')
                time.sleep(.5)
            else:
                raise RuntimeError('No screenshot proves the fixture pixels and retained caption together')
            time.sleep(2)
            counts(after)
        except BaseException:
            if launched:
                try: shot('failure')
                except Exception as err: print(f'Failure screenshot: {err}', flush=True)
            raise
        finally:
            # Independently attempt each cleanup, even if another one fails.
            for sig in (signal.SIGTERM,signal.SIGHUP,signal.SIGINT):
                signal.signal(sig,signal.SIG_IGN)
            failures = []
            actions = [('video', lambda: stop(video,signal.SIGINT,25)),
                       ('owned session', lambda: dev('close') if session_started else None),
                       ('launched app', lambda: ctl('terminate',SIM,APP,check=False) if launched else None),
                       ('text size', lambda: ctl('ui',SIM,'content_size',old) if old is not None else None),
                       ('fixture', lambda: stop(server,signal.SIGTERM,8))]
            for what, action in actions:
                try: action()
                except Exception as err: failures.append(f'{what}: {err}')
            if failures:
                raise RuntimeError('Cleanup failed: ' + '; '.join(failures))
    with video_path.open('rb') as f:
        check(f.read(8)[4:]==b'ftyp','Invalid recording header')
    check(run('ffprobe','-v','error','-select_streams','v:0','-show_entries','stream=codec_name','-of','csv=p=0',str(video_path))=='h264','Recording has no H.264 video stream')
    message = 'PASS: same image GET 404 → Retry → GET 200; native screenshot matched fixture PNG; caption visible before and after; one pinned document GET.'
    (out/'PASS.txt').write_text(message+'\n')
    print(message,flush=True)

if __name__ == '__main__':
    main()
