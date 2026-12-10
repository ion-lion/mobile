import fcntl,subprocess as s,os,time,sys,signal
from pathlib import Path
r=Path.home()/'wt/read14-8384'; os.chdir(r/'mobile'); p=r/'proof'/sys.argv[1];p.mkdir(exist_ok=True); sim=os.environ['EXACT_SIM']; ctl=lambda *args:s.check_output(['xcrun','simctl',*args],text=True).strip();
with open('/Users/Shared/clipper-sim-ports.lock','a+') as f:
 fcntl.flock(f,fcntl.LOCK_EX); f.seek(0);f.truncate();f.write('READ14 native evidence');f.flush()
 old=ctl('ui',sim,'content_size'); log=(p/'activation-requests.jsonl').open('a'); server=s.Popen(['bun',str(r/'observed.ts')],start_new_session=True,stdout=log,stderr=log); time.sleep(1); assert server.poll() is None
 try:
  ctl('ui',sim,'content_size','accessibility-extra-extra-extra-large'); assert ctl('ui',sim,'content_size')=='accessibility-extra-extra-extra-large'; import re,urllib.parse
  raw=next(u for u in re.findall(r'type "site-url" "([^"\n]+)"',Path('read-fidelity.test.contract').read_text()) if '/rich-reading?' in u)
  s.call(['xcrun','simctl','terminate',sim,'media.hyper.seed']); env=dict(os.environ,SIMCTL_CHILD_EXACT_LAUNCH_URL='/d/'+urllib.parse.quote(raw,safe='')); s.check_call(['xcrun','simctl','launch',sim,'media.hyper.seed'],env=env);time.sleep(3)
  video=s.Popen(['xcrun','simctl','io',sim,'recordVideo','--codec=h264',str(p/'activation.mp4')],stdout=s.DEVNULL,stderr=s.DEVNULL);
  with (p/'activation-run.log').open('w') as l: rc=s.call(['bash',str(r/'activation/run.sh')],env=dict(os.environ,EXACT_STEPS='95'),stdout=l,stderr=s.STDOUT);(p/'activation-run.exit').write_text(str(rc))
 finally:
  if 'video' in locals(): video.send_signal(signal.SIGINT);video.wait(timeout=25)
  ctl('ui',sim,'content_size',old); os.killpg(server.pid,signal.SIGTERM);server.wait(timeout=10)
