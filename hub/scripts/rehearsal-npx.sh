#!/bin/sh
# Stands in for "npx wrangler" when CI rehearses npm run setup, so nothing reaches Cloudflare.
shift
case "$*" in
  whoami) echo "You are logged in" ;;
  "d1 create openbaya") echo 'database_id = "00000000-0000-0000-0000-000000000000"' ;;
  "d1 migrations apply openbaya --remote") echo "Up to date" ;;
  deploy) echo "https://openbaya-hub.rehearsal.invalid.workers.dev" ;;
  "secret list") echo "[]" ;;
  "secret bulk "*) echo "Stored" ;;
  *) echo "Unexpected: $*"; exit 1 ;;
esac
