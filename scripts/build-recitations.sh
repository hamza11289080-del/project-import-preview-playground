#!/usr/bin/env bash
# Rebuilds the bundled murattal recitations as Ogg Opus from the 128 kbps source.
# Usage: scripts/build-recitations.sh [work dir]   (needs curl and ffmpeg with libopus)
# Output: <work dir>/out/<surah>.ogg, or <surah>.part<i> byte chunks for files over 8 MiB,
# ready to replace public/audio/murattal. Keep SPLIT_MURATTAL in offline-audio.ts in step.
set -euo pipefail
WORK="${1:-/tmp/recitations}"
BITRATE="${BITRATE:-12k}"
SOURCE="https://server10.mp3quran.net/minsh"
mkdir -p "$WORK/src" "$WORK/ogg" "$WORK/out"
export WORK BITRATE SOURCE
one() {
  n="$1"; p=$(printf '%03d' "$n")
  src="$WORK/src/$p.mp3"; ogg="$WORK/ogg/$n.ogg"
  [ -s "$ogg" ] && return 0
  curl -sfL --retry 5 --retry-delay 2 -o "$src.tmp" "$SOURCE/$p.mp3" && mv "$src.tmp" "$src"
  ffmpeg -v error -y -i "$src" -vn -map_metadata -1 -ac 1 -c:a libopus -b:a "$BITRATE" -vbr on \
    -compression_level 10 -application audio -f ogg "$ogg.tmp" && mv "$ogg.tmp" "$ogg"
  rm -f "$src"
}
export -f one
seq 1 114 | xargs -P 4 -I{} bash -c 'one {}'
rm -f "$WORK"/out/*
for n in $(seq 1 114); do
  f="$WORK/ogg/$n.ogg"
  if [ "$(stat -c %s "$f")" -gt 8388608 ]; then split -b 8388608 -d -a 1 "$f" "$WORK/out/$n.part"
  else cp "$f" "$WORK/out/$n.ogg"; fi
done
ls "$WORK/out" | wc -l; du -sh "$WORK/out"
