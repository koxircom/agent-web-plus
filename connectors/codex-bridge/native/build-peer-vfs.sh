#!/bin/sh
# Build in an isolated staging directory; never overwrite an installed library.
set -eu
if [ "$#" -ne 1 ]; then
    echo "usage: $0 OUTPUT_FILE" >&2
    exit 2
fi
output=$1
if [ -e "$output" ] || [ -L "$output" ]; then
    echo "output already exists" >&2
    exit 1
fi
source_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
"${CC:-cc}" -std=c11 -O2 -fPIC -shared -Wall -Wextra -Werror \
    -o "$output" "$source_dir/peer_sqlite_vfs.c"
