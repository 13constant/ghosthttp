#!/usr/bin/env bash
set -euo pipefail

version=$1
[[ $version =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo 'Expected vMAJOR.MINOR.PATCH' >&2; exit 1; }
mkdir -p dist
if [[ -n "$(ls -A dist)" ]]; then
  echo 'Use an empty dist directory for a new release.' >&2
  exit 1
fi
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
for os in windows linux darwin; do
  for arch in amd64 arm64; do
    name="ghosthttp-${version}-${os}-${arch}"
    folder="$work/$name"
    mkdir -p "$folder/web" "$folder/scripts"
    cp -R README.md LICENSE NOTICE docs "$folder"
    cp web/insights.mjs web/diff.mjs "$folder/web/"
    cp scripts/check.mjs "$folder/scripts/"
    exe=ghosthttp
    if [[ $os == windows ]]; then exe=ghosthttp.exe; fi
    echo "Building $name"
    CGO_ENABLED=0 GOOS="$os" GOARCH="$arch" go build -trimpath -ldflags "-s -w -X main.version=$version" -o "$folder/$exe" .
    if [[ $os == windows ]]; then
      archive="$PWD/dist/$name.zip"
      (cd "$work" && zip -q -r "$archive" "$name")
    else
      tar -czf "dist/$name.tar.gz" -C "$work" "$name"
    fi
  done
done
(cd dist && sha256sum *.zip *.tar.gz > SHA256SUMS && sha256sum -c SHA256SUMS)
