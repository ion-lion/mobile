#!/bin/bash
set -eu
source ~/.zshenv
cd /Users/ionexact/wt/ion-us-read14-pr66-92e3/mobile
out="$PWD/../evidence"
lock=/Users/Shared/clipper-sim-ports.lock
exec /usr/bin/python3 -c 'import fcntl,os,sys; f=open(sys.argv[1],"a+"); fcntl.flock(f,fcntl.LOCK_EX); f.seek(0); f.truncate(); f.write("PR66 92e3c66 native evidence\n"); f.flush(); os.set_inheritable(f.fileno(),True); os.execv(sys.argv[2],sys.argv[2:])' "$lock" /bin/bash -c '
set -eu
out=$1; run=$2; shift 2
bun tools/test-server/read15-serve.ts >"$out/fixture-$run.log" 2>&1 &
fixture=$!
trap '\''kill "$fixture" 2>/dev/null || true; wait "$fixture" 2>/dev/null || true'\'' EXIT
sleep 1
kill -0 "$fixture"
for case in "$@"; do
  set +e
  /usr/bin/python3 "$out/native-copy.py" "$case" "$out/$run/$case" >"$out/$run/$case.log" 2>&1
  printf "%s\n" "$?" >"$out/$run/$case.exit"
  set -e
 done' runner "$out" "$@"
