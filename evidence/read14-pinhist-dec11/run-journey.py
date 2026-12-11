"""Serve the same pinned head fixture to the two unmodified simulator builds."""
import fcntl, os, signal, subprocess as s, sys, time, urllib.request, json, hashlib
from pathlib import Path
root=Path(__file__).resolve().parent.parent
out=root/'output'; side=sys.argv[1]; results=Path(sys.argv[2]) if len(sys.argv)>2 else out/side
results.mkdir(parents=True,exist_ok=True)
head=root/'head/mobile'; base=root/side/'mobile'
assert os.environ['EXACT_SIM']=='032E400E-A0D2-479F-9D3F-A3ABB3B5991F'
with open('/Users/Shared/clipper-sim-ports.lock','a+') as lock:
    fcntl.flock(lock,fcntl.LOCK_EX); lock.seek(0); lock.truncate(); lock.write('US-READ-14 paired native evidence '+side); lock.flush()
    port=4790
    env=dict(os.environ,PORT=str(port))
    with (results/'fixture.log').open('w') as log:
        server=s.Popen(['bun','tools/test-server/index.ts'],cwd=head,env=env,start_new_session=True,stdout=log,stderr=s.STDOUT)
        try:
            time.sleep(.6); assert server.poll() is None
            uid='z6MkiuuZ37z7NE6RKUMCUHVV3sVLw4A8s5ZUZwuEgMvZED53'
            pin='bafyreigdr56o6vhyt6wveb4bdnadzbfcs7hjymr4gsgbk6dpodkn7xk5ku'
            import urllib.parse
            with (results/'fixture-responses.log').open('w') as responses:
                for path in ('revision-fixture','revision-incomplete'):
                    target=f'hm://{uid}/{path}?v={pin}'
                    for endpoint,param in [('Resource','id'),('ListChanges','targetId')]:
                        url='http://localhost:4790/api/'+endpoint+'?'+urllib.parse.urlencode({param:target})
                        with urllib.request.urlopen(url,timeout=3) as r:
                            body=r.read(); assert r.status==200 and 'json' in json.loads(body)
                            print(url,r.status,hashlib.sha256(body).hexdigest(),body.decode(),file=responses)
            exit=s.call(['python3','-u',str(out/'journey.py'),side,str(base),str(head/'direct-history.test.contract'),str(results)])
        finally:
            if server.poll() is None: os.killpg(server.pid,signal.SIGTERM); server.wait(timeout=10)
sys.exit(exit)
