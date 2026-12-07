#!/usr/bin/env bash
set -euo pipefail

staging_dir="${1:?Pass the staging directory}"
release_dir="${2:?Pass the release directory}"
current_release="$staging_dir/current-release"

# Image references come from the published bundle, even if the SSH shell has overrides.
unset EVENTOPS_EVENT_IMAGE EVENTOPS_TASK_IMAGE EVENTOPS_NOTIFICATION_IMAGE

compose() {
  local directory="$1"
  shift
  docker compose --project-name eventops-staging \
    --env-file "$staging_dir/.env" --env-file "$directory/release.env" \
    -f "$directory/compose.yaml" -f "$directory/compose.release.yaml" "$@"
}

start_and_check() {
  local directory="$1" gateway path
  compose "$directory" up --detach --no-build --pull never --wait --wait-timeout 120 || return
  gateway="$(compose "$directory" port nginx 8080)" || return
  for path in /health /api/events /api/tasks /api/notifications; do
    curl --fail --silent --show-error --max-time 10 "http://$gateway$path" >/dev/null || return
  done
}

tar -xzf "$release_dir/eventops-release.tar.gz" -C "$release_dir"
compose "$release_dir" config --quiet

previous_release=""
if [[ -f "$current_release" ]]; then
  previous_release="$(cat "$current_release")"
fi
if [[ -e "$current_release" && ! -f "$current_release" ]]; then
  echo "The staging release marker must be a file." >&2
  exit 1
fi
next_release="$(mktemp "$staging_dir/current-release.XXXXXXXX")"
trap 'rm -f -- "$next_release"' EXIT
printf '%s\n' "$release_dir" > "$next_release"

compose "$release_dir" pull --policy missing
if start_and_check "$release_dir" && mv -f -- "$next_release" "$current_release"; then
  printf 'Staging is healthy. Active release directory is %s\n' "$release_dir"
  exit 0
fi

if [[ -n "$previous_release" ]]; then
  echo "Staging verification failed. Restoring the previous release." >&2
  if ! compose "$previous_release" pull --policy missing || ! start_and_check "$previous_release"; then
    echo "The previous release could not be restored automatically." >&2
  fi
else
  echo "The first staging release failed. Stopping the partial stack." >&2
  compose "$release_dir" down || true
fi
exit 1
