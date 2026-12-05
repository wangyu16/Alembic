#!/usr/bin/env bash
# A stand-in for `docker` in the local round trip (run-local.sh) on a machine without Docker: the restore drill's only
# docker calls (run -d a postgres image, exec in it, rm -f) mapped onto a throwaway local Postgres cluster in a temp
# folder, listening on a unix socket only (as --network none). Never used against anything real.
set -euo pipefail
STATE="${FAKE_DOCKER_STATE:?}"
cmd="$1"; shift
case "$cmd" in
  run)
    name=""; while [[ $# -gt 0 ]]; do case "$1" in --name) name="$2"; shift 2 ;; -e) shift 2 ;; --network) shift 2 ;; -d|--rm) shift ;; *) shift ;; esac; done
    d="$STATE/$name"; mkdir -p "$d/sock"
    initdb -D "$d/data" -U postgres --auth=trust >/dev/null
    pg_ctl -D "$d/data" -o "-k $d/sock -c listen_addresses='' -p 5432" -l "$d/log" start >/dev/null
    echo "fake-$name" ;;
  exec)
    [[ "$1" == "-i" ]] && shift
    name="$1"; shift
    # 127.0.0.1 inside the container is the socket here.
    args=(); for a in "$@"; do [[ "$a" == "127.0.0.1" ]] && a="$STATE/$name/sock"; args+=("$a"); done
    PGHOST="$STATE/$name/sock" PGPORT=5432 exec "${args[@]}" ;;
  rm)
    [[ "$1" == "-f" ]] && shift
    d="$STATE/$1"; pg_ctl -D "$d/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$d"; echo "$1" ;;
  *) echo "fake-docker: $cmd not supported" >&2; exit 1 ;;
esac
