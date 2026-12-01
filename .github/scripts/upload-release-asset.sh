#!/usr/bin/env bash
set -euo pipefail

if [ "$#" -lt 2 ]; then
  echo "Usage: $0 <tag> <file>..." >&2
  exit 1
fi

TAG="$1"
shift

FILES=()
for candidate in "$@"; do
  if [ -f "$candidate" ] && [ -s "$candidate" ]; then
    FILES+=("$candidate")
  fi
done

if [ "${#FILES[@]}" -eq 0 ]; then
  echo "No non-empty release assets matched for tag ${TAG}." >&2
  exit 1
fi

echo "Uploading ${#FILES[@]} asset(s) immediately to release ${TAG}:"
for f in "${FILES[@]}"; do
  echo "  - $f"
done

MAX_ATTEMPTS=5
ATTEMPT=1
while [ "$ATTEMPT" -le "$MAX_ATTEMPTS" ]; do
  if gh release upload "$TAG" "${FILES[@]}" --clobber; then
    echo "Successfully uploaded asset(s) to ${TAG} on attempt ${ATTEMPT}."
    exit 0
  fi

  if [ "$ATTEMPT" -eq "$MAX_ATTEMPTS" ]; then
    echo "Failed to upload asset(s) to ${TAG} after ${MAX_ATTEMPTS} attempts." >&2
    exit 1
  fi

  DELAY=$((ATTEMPT * 4 + (RANDOM % 4)))
  echo "Upload collision or transient API error on attempt ${ATTEMPT}; retrying in ${DELAY}s..." >&2
  sleep "$DELAY"
  ATTEMPT=$((ATTEMPT + 1))
done
