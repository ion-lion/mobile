#!/bin/bash
set -eu
d=$(cd "$(dirname "$0")" && pwd); source "$HOME/Code/pr9-be10/env"; export CASE=$1; dest=${2:-$d/$CASE}; mkdir "$dest"; df -h /tmp > "$dest/disk-before.txt"; rc=0
/usr/bin/python3 -u "$d/settled-journey.py" db1ae808159781c4a0529e30252b996cf3710bf3 "$dest" --expect literal > "$dest/journey.log" 2>&1 || rc=$?; echo "$rc" > "$dest/exit"; df -h /tmp > "$dest/disk-after.txt"; exit "$rc"
