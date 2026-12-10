import os,signal,subprocess as s,time,sys,json,re,urllib.parse,fcntl
from pathlib import Path
r=Path.home()/'wt/pr62-be4'; os.chdir(r/'mobile'); mode=sys.argv[1]; p=r/'proof'/mode; p.mkdir(exist_ok=True); sim=os.environ['EXACT_SIM'];ctl=lambda *a,**kw:s.check_output(['xcrun','simctl',*a],text=True,**kw);dev=lambda *a:s.check_output(['agent-device',*a,'--platform','ios','--udid',sim,'--session','seed-exact'],text=True);log=(p/'requests.jsonl').open('w'); server=None;v=None;changed=False
with open('/Users/Shared/clipper-sim-ports.lock','a+') as lock:
 fcntl.flock(lock,fcntl.LOCK_EX);old=ctl('ui',sim,'content_size').strip();size='accessibility-extra-extra-extra-large'
 try:
  if mode=='narrow':
   x=s.run(['xcrun','simctl','io',sim,'screenConfig','--display=primary','geometry','1125x2001@3'],text=True,capture_output=True);print(x.returncode,x.stderr,flush=True);changed=x.returncode==0
   if not changed:sys.exit(2)
  ctl('ui',sim,'content_size',size);server=s.Popen(['bun',str(r/'observed-alt.ts')],stdout=log,stderr=log);time.sleep(.8);assert server.poll() is None
  raw=re.findall(r'type "site-url" "([^"\n]+)"',Path('read-fidelity.test.contract').read_text())[-1].replace(':4790/',':4974/');s.run(['xcrun','simctl','terminate',sim,'media.hyper.seed']);ctl('launch',sim,'media.hyper.seed',env=dict(os.environ,SIMCTL_CHILD_EXACT_LAUNCH_URL='/d/'+urllib.parse.quote(raw,safe='')));dev('open','media.hyper.seed','--foreground');time.sleep(2);v=s.Popen(['xcrun','simctl','io',sim,'recordVideo','--codec=h264',str(p/'walk.mp4')],stderr=s.DEVNULL);time.sleep(1)
  for i in range(55):
   name=p/('screen-%02d'%i);ctl('io',sim,'screenshot',str(name)+'.png',stderr=s.DEVNULL);text=s.check_output(['tesseract',str(name)+'.png','stdout','--psm','11','tsv'],text=True,stderr=s.DEVNULL);rows=[a.split('\t') for a in text.splitlines()[1:] if len(a.split('\t'))==12 and a.split('\t')[-1].strip()];words=' '.join(a[-1] for a in rows);print(i,words,flush=True);name.with_suffix('.tsv').write_text(text);tree=dev('snapshot','-i');name.with_suffix('.ax.txt').write_text(tree)
   candidates=[a for a in rows if a[-1].strip(' ·,.').lower() in ('link','ink') and 360<int(a[7])<1640];
   if candidates and ('prose-marks' in tree or 'North ridge · link' in tree or 'Hypermedia' in words):
    a=candidates[0];x,y,w,h=map(int,a[6:10]); print('TAP',a,flush=True);dev('press',str(round((x+w*.5)/3)),str(round((y+h*.5)/3)),'--settle');time.sleep(2);after=dev('snapshot','-i');(p/'after.txt').write_text(after);ctl('io',sim,'screenshot',str(p/'after.png'));print(after,flush=True);break
   if i>=3 and all((p/('screen-%02d'%j)).with_suffix('.ax.txt').read_text()==tree for j in range(i-2,i)):break
   dev('gesture','pan','200','475','0','-145','650','--settle');time.sleep(.3)
 finally:
  if v:v.send_signal(signal.SIGINT);v.wait(timeout=25)
  if server:server.terminate();server.wait(timeout=10)
  try:dev('close')
  except:pass
  ctl('ui',sim,'content_size',old)
  if changed:ctl('io',sim,'screenConfig','--display=primary','geometry','1206x2622@3')
