#!/usr/bin/env bash
# Stage everything, commit and push in one go.
#
#   ./scripts/push.sh                  commits as "new notes"
#   ./scripts/push.sh fix typo in now  commits as "fix typo in now"

set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

message="${*:-new notes}"

git add -A

if git diff --cached --quiet; then
  echo "Nothing new to commit."
else
  git commit -m "$message"
fi

# Also sends commits left over from an earlier push that failed.
git push
