#!/usr/bin/env bash
# Run on Enuc with bash bin/enuc-ssh; never writes to Clipper.
set -euo pipefail
umask 077
[[ ${1:-} == --captures-ready && $# -ge 3 ]] || {
  echo 'usage: fetch-on-enuc.sh --captures-ready TEST_PATH DRIVER_PATH [OTHER_EXACT_SCRIPT_PATH ...]' >&2; exit 2;
}
shift
share=/home/ion/dev/artifacts
files=(proof/{before,after}.mp4 proof/{before,after}-test.log proof/record-native-copy.sh)
for case in bare-star https-details; do
  for name in "$case.mp4" driver.log identity.txt {before,after}-{actual,expected}.bin; do
    files+=("proof/$case/$name")
  done
done
for p; do
  [[ $p =~ ^[A-Za-z0-9_./-]+$ && $p != /* && $p != -* && /$p/ != */../* && /$p/ != */./* && $p != 'CLIPPER.SHA256' ]] || { echo "Invalid source path: $p" >&2; exit 2; }
  [[ $p != */ && $p != *//* ]] || { echo "Noncanonical source path: $p" >&2; exit 2; }
  printf -v needle "\n%s\n" "$p"
  printf -v listed "\n%s" "${files[@]}"
  [[ $listed$'\n' == *"$needle"* ]] || files+=("$p")
done
# Strict path alphabet above makes the single SSH command argument unambiguous.
read_clip() {
  ssh -o BatchMode=yes -T clipper-seed-exact "bash -s -- $*" <<'REMOTE'
set -euo pipefail
cd "$HOME/wt/read14-d50"
mode=$1; shift
for p; do
  [[ -f $p && -s $p && ! -L $p ]] || { echo "Missing, empty or nonregular: $p" >&2; exit 3; }
done
case $mode in
  hash) shasum -a 256 -- "$@" ;;
  tar) COPYFILE_DISABLE=1 tar -cf - -- "$@" ;;
  *) exit 2 ;;
esac
REMOTE
}
work=$(mktemp -d "$share/.mobile9-d50-native.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
read_clip hash "${files[@]}" > "$work/CLIPPER.SHA256"
# Extract only after a complete stream; no simulator/test calls here.
read_clip tar "${files[@]}" > "$work/input.tar"
tar --extract --file="$work/input.tar" --directory="$work" --no-same-owner --no-same-permissions
rm -- "$work/input.tar"
read_clip hash "${files[@]}" > "$work/post.sha256"
cmp "$work/CLIPPER.SHA256" "$work/post.sha256" || { echo 'Source changed during transfer; wait for completion and retry' >&2; exit 4; }
rm -- "$work/post.sha256"
(cd "$work" && sha256sum --strict -c CLIPPER.SHA256 >&2)
id=$(sha256sum "$work/CLIPPER.SHA256" | cut -c1-64)
out="$share/mobile9-d50-native-$id"
# All temporary data stays private. Atomically expose only verified snapshots.
if ! mv -T --no-clobber "$work" "$out" || [[ -d $work ]]; then
  cmp "$work/CLIPPER.SHA256" "$out/CLIPPER.SHA256"
  (cd "$out" && sha256sum --strict -c CLIPPER.SHA256 >&2)
fi
printf '%s\n' "$out"
