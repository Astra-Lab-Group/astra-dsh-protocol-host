#!/bin/sh
# Put the organisation's Guix channel on disk at the commit this repository pins.
#
# Why a checkout rather than `guix time-machine -C .guix/channels.scm`: the release
# workflow does not run time-machine at all. The pinned commit has no substitute on
# the official servers, so time-machine compiles Guix from source and spends half an
# hour failing inside the executor image; the image already carries a Guix built
# from that same commit, so the pin is honoured by the image instead. The job still
# has to be able to *read* the package definitions, and reading them needs the
# source on the load path - which is what this script produces.
#
# `.guix/channel-pin` holds the commit, so a bump is a reviewed edit to one file
# rather than a branch head resolved at build time. The checkout is ignored by git:
# it is fetched input, not repository content, and committing it would mean a
# second copy of the channel's history living here.
set -eu

here=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
pin_file="$here/.guix/channel-pin"
dest="$here/.guix/channel"
url="https://github.com/Astra-Lab-Group/astra-guix"

if [ ! -f "$pin_file" ]; then
    echo "fetch-channel: $pin_file is missing; it names the commit to consume" >&2
    exit 1
fi

pin=$(tr -d '[:space:]' <"$pin_file")

# An existing checkout at the right commit costs one command; anything else is
# re-cloned rather than fetched-and-pinned, because a partial fetch can leave a
# commit that is present locally and absent from the remote the next job needs.
if [ -d "$dest/.git" ] && [ "$(git -C "$dest" rev-parse HEAD 2>/dev/null)" = "$pin" ]; then
    exit 0
fi

rm -rf "$dest"
git clone -q "$url" "$dest"
git -C "$dest" checkout -q --detach "$pin"
echo "fetch-channel: $(git -C "$dest" rev-parse HEAD) at $dest"
