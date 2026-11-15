#!/usr/bin/env bash
# TC-REL-001: follow the README quickstart verbatim in a fresh Node LTS container and time it.
# The clone URL is pointed at a git bundle of HEAD so unpushed work is what gets tested.
# Usage: scripts/quickstart-container.sh [image]   (default node:22; needs Docker and network)
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
image=${1:-node:22}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# The first ```sh block under "## Quickstart", exactly as a reader would copy it.
awk '/^## Quickstart/{q=1; next} q && /^## /{exit} q && /^```sh/{b=1; next} b && /^```/{exit} b' \
  "$repo/README.md" > "$work/quickstart.sh"
[ -s "$work/quickstart.sh" ] || { echo "No \`\`\`sh block under ## Quickstart in README.md" >&2; exit 1; }
echo "README quickstart:"; sed 's/^/  $ /' "$work/quickstart.sh"

git -C "$repo" bundle create "$work/repo.bundle" HEAD 2>/dev/null
# The last command starts the app and never exits; it runs in the background while we probe.
# (sed '$d' drops the last line; BSD head has no negative counts.)
sed '$d' "$work/quickstart.sh" |
  sed -E 's#https://github.com/[^ ]*rag-pipeline-inspector(\.git)?#/work/repo.bundle rag-pipeline-inspector#' > "$work/setup.sh"
tail -n 1 "$work/quickstart.sh" > "$work/start.sh"

cat > "$work/run.sh" <<'EOF'
set -euo pipefail
start=$(date +%s)
cd /home/node
bash -euo pipefail /work/setup.sh
cd rag-pipeline-inspector
(bash /work/start.sh > /tmp/app.log 2>&1 &)
for _ in $(seq 1 120); do
  curl -sf http://127.0.0.1:3333/health > /dev/null && curl -sf http://localhost:5173/ > /dev/null && break
  sleep 1
done
curl -sf http://localhost:5173/ | grep -q '<div id="root">' || { echo "UI did not start"; cat /tmp/app.log; exit 1; }
curl -sf -X POST http://127.0.0.1:3333/query -H 'content-type: application/json' \
  -d '{"query":"How do I calibrate the spectrograph?","adapterId":"sample"}' | grep -q '"retrievedChunks":\[{' \
  || { echo "sample query failed"; cat /tmp/app.log; exit 1; }
elapsed=$(( $(date +%s) - start ))
echo "first inspection after ${elapsed}s (budget 300s)"
[ "$elapsed" -lt 300 ]
EOF

echo "Running in a fresh $image container…"
docker run --rm -v "$work:/work:ro" -w /home/node "$image" bash /work/run.sh
