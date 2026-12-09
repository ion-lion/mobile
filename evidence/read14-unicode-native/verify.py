from pathlib import Path
import hashlib,json,subprocess
base=Path(__file__).parent
pfx='hm://z6MkiuuZ37z7NE6RKUMCUHVV3sVLw4A8s5ZUZwuEgMvZED53/'
for c,s in [('literal','café'),('encoded','caf%C3%A9')]:
 d=base/c
 assert json.loads((d/'input.json').read_text())['data']['node']['value']==pfx+s
 for n in ['before','after']:
  want=(pfx+s).encode(); actual=(d/(n+'-actual.bin')).read_bytes(); paste=json.loads((d/(n+'-paste.ax.json')).read_text())['data']['node']; assert paste['identifier']=='site-url' and actual==paste['value'].encode()==(d/(n+'-ui-paste.bin')).read_bytes(); assert want==(d/(n+'-expected.bin')).read_bytes(); assert actual==((pfx+'caf%C3%A9').encode() if n=='after' else want); assert any(x[0].endswith('/Manifest.plist') for x in json.loads((d/(n+'-fresh-manifest.json')).read_text())['fresh_files']); print(c,n,len(want),len(actual),actual==want,hashlib.sha256(actual).hexdigest())
 assert (d/(c+'.gif')).stat().st_size<10_000_000
 for ext in ['mp4','gif']:
  f=d/(c+'.'+ext); out=json.loads(subprocess.check_output(['ffprobe','-v','error','-select_streams','v:0','-show_streams','-show_format','-of','json',str(f)])); stream=out['streams'][0]; assert float(out['format']['duration'])>10; assert ext!='gif' or stream['width']==390; print(c,ext,stream['width'],stream['height'],out['format']['duration'],f.stat().st_size)
