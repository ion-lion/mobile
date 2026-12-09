#!/usr/bin/env bash
set -euo pipefail
[[ $# == 1 && $1 == --reviewed ]] || { echo 'Review the GIFs, logs, scripts, and manifest; then pass --reviewed.' >&2; exit 2; }
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/mobile"
base=d50b7b62d6a511140c3919523f712fd3b394f5fe
branch=evidence/mobile9-d50-native
pkg=evidence/mobile9-d50-native
[[ $(git branch --show-current) == "$branch" && $(git rev-parse HEAD) == "$base" ]] || {
  echo 'Not the uncommitted pinned evidence branch' >&2; exit 3;
}
git diff --quiet && git diff --cached --quiet || { echo 'Checkout has tracked or staged changes' >&2; exit 3; }
# Check the curated package before staging; raw files must match Clipper's manifest.
(cd "$pkg/raw" && sha256sum --strict -c CLIPPER.SHA256)
python3 - "$pkg" <<'PY'
import hashlib, json, sys
from pathlib import Path
pkg = Path(sys.argv[1])
m = json.loads((pkg / 'manifest.json').read_text())
def digest(p):
    with p.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()
if digest(pkg / 'raw/CLIPPER.SHA256') != m['source_manifest_sha256']:
    raise SystemExit('Original Clipper manifest mismatch')
allowed = {'README.md', 'manifest.json', 'curate.py', 'fetch-on-enuc.sh', 'commit-local.sh',
           'raw/CLIPPER.SHA256'}
for name in m['sources']:
    allowed.add('raw/' + name)
for case in ('before', 'after', 'bare-star', 'https-details'):
    name = case + '.gif'
    allowed.add(name)
    p = pkg / name
    info = m['clips'][case]
    if not 0 < p.stat().st_size == info['gif']['bytes'] < 10_000_000 or digest(p) != info['gif_sha256']:
        raise SystemExit(f'GIF manifest mismatch: {name}')
files = {p.relative_to(pkg).as_posix() for p in pkg.rglob('*') if p.is_file() and not p.is_symlink()}
if files != allowed or any(p.is_symlink() for p in pkg.rglob('*')):
    raise SystemExit('Missing/extra files or symlinks in evidence package')
PY
git -c core.autocrlf=false add -f -- "$pkg"
# Confirm that no Git clean filter or attribute changed a file in the index.
while IFS= read -r -d '' file; do
  if [[ $(git hash-object --no-filters -- "$file") != $(git rev-parse ":$file") ]]; then
    echo "Staged blob differs from reviewed file: $file" >&2
    git reset --quiet HEAD -- "$pkg"
    exit 4
  fi
done < <(git ls-files -z -- "$pkg")
git -c core.hooksPath=/dev/null -c commit.gpgsign=false commit -m 'Archive native d50b7b62 evidence for mobile #9'
git log -1 --format='%h %s'
