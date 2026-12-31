#!/usr/bin/env bash
# Makes the README's pictures and its demo film in docs/media from what `pnpm demo:film` wrote to demo-output/.
# Needs ffmpeg and ImageMagick 7. Usage: scripts/readme-media.sh
set -euo pipefail
cd "$(dirname "$0")/.."
from=demo-output/pictures
to=docs/media
work=$(mktemp -d)
trap 'rm -rf -- "${work:?}"' EXIT
mkdir -p "$to"

# Desktop: a thin border, so that a white page has an edge on a white README.
for name in landing overview deposits deposit customer exceptions reconciliation webhook quick-start; do
  magick "$from/desktop-light-$name.png" -resize 1600x -bordercolor '#c9d3d1' -border 2 -quality 86 "$to/desktop-$name.webp"
done
for name in overview; do
  magick "$from/desktop-dark-$name.png" -resize 1600x -bordercolor '#2b3a3a' -border 2 -quality 86 "$to/desktop-$name-dark.webp"
done

# Phones: each screen in a plain frame, four in a row, on a transparent background.
row() { # row <file> <theme-page>...
  local file=$1 n=0 frames=()
  shift
  for screen in "$@"; do
    magick -size 600x1301 xc:none -fill white -draw 'roundrectangle 0,0 599,1300 56,56' "$work/mask.png"
    magick "$from/phone-$screen.png" -resize 600x1301! "$work/mask.png" -alpha off -compose CopyOpacity -composite "$work/screen.png"
    magick -size 632x1333 xc:none -fill '#101b1c' -draw 'roundrectangle 0,0 631,1332 70,70' \
      "$work/screen.png" -geometry +16+16 -compose Over -composite "$work/phone-$n.png"
    frames+=("$work/phone-$n.png")
    n=$((n + 1))
  done
  magick montage "${frames[@]}" -background none -tile x1 -geometry +28+10 "$work/row.png"
  magick "$work/row.png" -resize 1800x -quality 88 "$to/$file.webp"
}
row phones-light light-landing light-overview light-deposits light-deposit
row phones-dark dark-overview dark-customer dark-exceptions dark-reconciliation

# The film, small enough to be attached to a GitHub page (10 MB). Two passes, because the size is what matters.
for pass in 1 2; do
  [ "$pass" = 1 ] && out=(-an -f null /dev/null) || out=(-c:a aac -b:a 96k -movflags +faststart "$to/centrava-demo.mp4")
  ffmpeg -y -v error -i demo-output/centrava-film.mp4 -map 0:v -map '0:a?' -c:v libx264 -preset slow -tune animation \
    -b:v 285k -pass "$pass" -passlogfile "$work/pass" "${out[@]}"
done

# A short moving preview: a few seconds of seven scenes, found by their captions.
node -e '
  const { captions } = JSON.parse(require("node:fs").readFileSync("demo-output/film/timeline.json", "utf8"));
  const scenes = ["One customer, one deposit", "Found, checked", "Two sides", "Six customers", "No deposit and", "Everything matches", "It continues"];
  for (const start of scenes) {
    const caption = captions.find(({ text }) => text.startsWith(start));
    if (!caption) throw new Error(`no caption starts with "${start}"`);
    console.log((caption.at / 1000 + 2.4).toFixed(2));
  }
' > "$work/scenes.txt"
cut=""
join=""
n=0
while read -r at; do
  cut+="[0:v]trim=start=$at:duration=2.2,setpts=PTS-STARTPTS,fps=8,scale=960:-1:flags=lanczos[s$n];"
  join+="[s$n]"
  n=$((n + 1))
done < "$work/scenes.txt"
ffmpeg -y -v error -i demo-output/centrava-film.mp4 -filter_complex "$cut${join}concat=n=$n:v=1" -c:v libwebp_anim -quality 88 \
  -compression_level 5 -loop 0 "$to/demo-preview.webp"
du -ch "$to"/* | tail -20
