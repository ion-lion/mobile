#!/bin/bash
set -eu
d=$(cd "$(dirname "$0")" && pwd); source "$HOME/Code/pr9-be10/env"; export CASE=$1; dest=${2:-$d/$CASE}; mkdir "$dest"; df -h /tmp > "$dest/disk-before.txt"; rc=0
/usr/bin/python3 -u "$d/journey.py" 0064491a04efd7ababc1b82793908ebd17333d3c "$dest" --expect literal > "$dest/journey.log" 2>&1 || rc=$?; echo "$rc" > "$dest/exit"; df -h /tmp > "$dest/disk-after.txt"; exit "$rc"
