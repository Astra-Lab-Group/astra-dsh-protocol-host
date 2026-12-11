#!/usr/bin/env bash
# Prepare the executor image's Guix for use: start the daemon, then authorise the
# substitute servers it ships.
#
# Both steps exist because of measured failures, and both belong here rather than
# repeated in each workflow:
#
#   * The daemon is started by hand because the image does not run one, and
#     `--substitute-urls` is passed explicitly rather than inherited.
#   * The ACL is authorised because the image ships Guix without one, so every
#     substitute is rejected as unauthenticated and the job silently compiles
#     instead. That failure reads as a slow build, not a configuration fault.
#
# The mirror list matters more than it looks. This project's package manager comes
# from the organisation's channel, which the official servers cannot substitute; it
# is the mirror first in this list that carries it. Narrowing the list to
# `ci.guix.gnu.org` makes pnpm build from source, which fills the runner's disk and
# fails with `No space left on device` far from the cause - measured on this repo.
#
# Idempotent: an existing socket is reused, and authorising a key twice is a no-op.
set -euo pipefail

SUBS="https://mirrors.sjtug.sjtu.edu.cn/guix https://mirror.sjtu.edu.cn/guix/ https://substitutes.nonguix.org https://hydra-guix-129.guix.gnu.org https://bordeaux.guix.gnu.org https://ci.guix.gnu.org https://mirrors.sjtug.sjtu.edu.cn/guix-bordeaux"

if [ ! -S /var/guix/daemon-socket/socket ]; then
    guix-daemon --build-users-group=guixbuild --substitute-urls="$SUBS" \
        >/tmp/guix-daemon.log 2>&1 < /dev/null &
fi

for _ in $(seq 1 30); do
    [ -S /var/guix/daemon-socket/socket ] && break
    sleep 1
done

if [ ! -S /var/guix/daemon-socket/socket ]; then
    echo "the Guix daemon did not create its socket" >&2
    tail -20 /tmp/guix-daemon.log >&2 || true
    exit 1
fi

for key in /gnu/store/*-guix-[0-9]*/share/guix/*.pub; do
    [ -f "$key" ] || continue
    guix archive --authorize < "$key"
done
