import os,sys,fcntl,subprocess
from pathlib import Path
r=Path.home()/'wt/read14-d50'
with open('/Users/Shared/clipper-sim-ports.lock','a+') as f:
 fcntl.flock(f,fcntl.LOCK_EX); f.seek(0); f.truncate(); f.write('read14 d50 native Copy\n'); f.flush()
 sys.exit(subprocess.call(['bash',str(r/'copies.sh'),*sys.argv[1:]]))
