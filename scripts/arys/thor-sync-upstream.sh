#!/bin/bash
# Merges upstream/main into a new arys/sync-<date> branch off arys-daily and checks it.
#
#   scripts/arys/thor-sync-upstream.sh
#
# The merge runs in a temporary worktree. It never pushes and never moves arys-daily.
# On a conflict it stops and keeps the worktree. On a clean merge it runs
# check-changed and the "THOR Agent" rename guard tests, then removes the worktree
# and prints the command to fast-forward arys-daily.
set -euo pipefail

MAIN="$(cd "$(git -C "$(dirname "$0")" rev-parse --path-format=absolute --git-common-dir)/.." && pwd)"
BASE=arys-daily
DATE="$(date +%Y%m%d)"
BRANCH="arys/sync-$DATE"
TMP="${TMPDIR:-/tmp}"
WT="${TMP%/}/thor-sync-$DATE"

git -C "$MAIN" rev-parse --verify -q "refs/heads/$BRANCH" >/dev/null &&
  { echo "branch $BRANCH exists. Delete it or merge it first." >&2; exit 1; }
[ ! -e "$WT" ] || { echo "$WT exists. Remove it first: git -C $MAIN worktree remove --force $WT" >&2; exit 1; }

echo "==> fetch upstream"
git -C "$MAIN" fetch -q upstream main --tags
COUNT="$(git -C "$MAIN" rev-list --count "$BASE..upstream/main")"
TAG="$(git -C "$MAIN" describe --tags --abbrev=0 upstream/main 2>/dev/null || echo none)"
echo "$BASE is $COUNT commits behind upstream/main (newest upstream tag: $TAG)"
[ "$COUNT" -gt 0 ] || { echo "==> nothing to merge"; exit 0; }

echo "==> merge upstream/main into $BRANCH at $WT"
git -C "$MAIN" worktree add -q -b "$BRANCH" "$WT" "$BASE"
cd "$WT"
# The check below replaces the commit hooks, which need node_modules this worktree lacks.
if ! git merge -q --no-ff --no-verify -m "[Arys] - merge upstream/main ($TAG)" upstream/main; then
  CONFLICTS="$(git diff --name-only --diff-filter=U)"
  [ -n "$CONFLICTS" ] || { echo "==> merge failed without conflicts. Worktree kept: $WT" >&2; exit 1; }
  echo "==> CONFLICT. Conflicted files:" >&2
  echo "$CONFLICTS" >&2
  echo "Next: resolve in $WT, then git commit (or git merge --abort and remove the worktree)." >&2
  exit 1
fi

export PATH="$WT/node_modules/.bin:$PATH"
if git diff --quiet "$BASE" HEAD -- pnpm-lock.yaml; then
  echo "==> install deps (lockfile unchanged: offline)"
  fnm exec --using=26.14.0 -- pnpm install -s --frozen-lockfile --offline
else
  echo "==> install deps (lockfile changed)"
  fnm exec --using=26.14.0 -- pnpm install -s --frozen-lockfile
fi

CHECK=pass
echo "==> check-changed against $BASE"
fnm exec --using=26.14.0 -- node scripts/check-changed.ts "$BASE" --compact || CHECK=FAIL
echo "==> rename guard tests"
(cd apps/web && fnm exec --using=26.14.0 -- vp test run --project unit src/i18n/productName.test.ts) || CHECK=FAIL
(cd apps/desktop && fnm exec --using=26.14.0 -- vp test run src/i18n/productName.test.ts) || CHECK=FAIL
(cd apps/server && fnm exec --using=26.14.0 -- vp test run src/cli/productName.test.ts) || CHECK=FAIL

echo
echo "==> summary"
echo "merged:  $COUNT upstream commits ($TAG) into $BRANCH ($(git rev-parse --short HEAD))"
echo "checks:  $CHECK"
if [ "$CHECK" = pass ]; then
  cd "$MAIN"
  git worktree remove --force "$WT"
  echo "next:    git -C $MAIN merge --ff-only $BRANCH"
else
  echo "next:    fix the failures in $WT, then: git -C $MAIN merge --ff-only $BRANCH"
  exit 1
fi
