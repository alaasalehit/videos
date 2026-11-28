#!/usr/bin/env bash
# Quick auth smoke test against the running stack. Reads the owner credentials from .env.
set -euo pipefail
cd "$(dirname "$0")/.."
BASE="${BASE:-http://127.0.0.1:8085}"
EMAIL=$(grep '^OWNER_EMAIL=' .env | cut -d= -f2-)
PASS=$(grep '^OWNER_PASSWORD=' .env | cut -d= -f2-)
JAR=$(mktemp)
trap 'rm -f "$JAR"' EXIT
code() { curl -s -o /dev/null -w '%{http_code}' "$@"; }

echo "me (anonymous)      -> $(code "$BASE/api/auth/me")  (expect 401)"
echo "bad password        -> $(code -H 'content-type: application/json' -d "{\"email\":\"$EMAIL\",\"password\":\"nope\"}" "$BASE/api/auth/login")  (expect 401)"
RES=$(curl -s -c "$JAR" -H 'content-type: application/json' -H "origin: $BASE" \
  -d "{\"email\":\"$EMAIL\",\"password\":\"$PASS\"}" "$BASE/api/auth/login")
CSRF=$(echo "$RES" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).csrfToken??""))')
echo "login               -> $([ -n "$CSRF" ] && echo ok || echo "FAILED: $RES")"
grep -q vr_session "$JAR" && echo "cookie flags        -> $(grep vr_session "$JAR" | awk '{print "httpOnly=" ($1 ~ /HttpOnly/ ? "yes" : "no")}')"
echo "me (logged in)      -> $(code -b "$JAR" "$BASE/api/auth/me")  (expect 200)"
echo "logout without csrf -> $(code -b "$JAR" -X POST "$BASE/api/auth/logout")  (expect 403)"
echo "logout, bad origin  -> $(code -b "$JAR" -X POST -H "x-csrf-token: $CSRF" -H 'origin: https://evil.example' "$BASE/api/auth/logout")  (expect 403)"
echo "logout              -> $(code -b "$JAR" -X POST -H "x-csrf-token: $CSRF" "$BASE/api/auth/logout")  (expect 200)"
echo "me after logout     -> $(code -b "$JAR" "$BASE/api/auth/me")  (expect 401)"
