#!/bin/sh
# Run one command inside the toolchain this repository declares.
#
# Every gate step goes through this script rather than repeating the `guix shell`
# chain, and it prepends the system profile to PATH itself: `$GITHUB_PATH` is
# written for the next step, but in a container job the entrypoint's own PATH wins
# and the addition is lost - measured, `which guix` says not found while
# /run/current-system/profile/bin/guix runs fine when called by path.
#
# The channel checkout is fetched input, not repository content, so it is fetched
# here if absent rather than assumed: a job that forgot the fetch step would
# otherwise fail inside Guix with a module error naming a package instead of the
# missing checkout.
#
# The daemon is left exactly as the image configured it. Overriding
# `--substitute-urls` looks harmless and is not: the image points at a mirror that
# carries this organisation's channel, so replacing that list with the official
# servers makes every package our channel provides build from source. That fills
# the runner's disk and fails with `No space left on device` a long way from the
# cause. Verified against the executor image this project's CI uses.
set -eu

# The profile goes on PATH before anything is resolved, not after: under a bare
# `sh` the image has no `dirname` and no `git`, so a script that resolved its own
# location before setting PATH failed on its own second line.
PATH="/run/current-system/profile/bin:$PATH"
export PATH

here=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
cd "$here"

# The daemon and its substitute ACL are prepared here rather than in each workflow:
# the image runs no daemon, and without the ACL every substitute is rejected as
# unauthenticated. Both are idempotent.
sh scripts/ci/prepare-guix.sh

if [ ! -d .guix/channel/.git ]; then
    sh scripts/ci/fetch-channel.sh
fi

# `guix` has to be reachable before the shell can resolve anything. On the executor
# image it lives in the system profile and this script puts it on PATH above; on a
# developer host it may come from wherever Guix was installed, so the check asks the
# question that matters - can this shell run guix at all - rather than whether a
# particular directory exists.
if ! command -v guix >/dev/null 2>&1; then
    echo "intoolchain: guix is not on PATH" >&2
    exit 1
fi

exec guix shell -L .guix -L .guix/channel -m .guix/manifest.scm -- "$@"
