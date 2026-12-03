#!/bin/sh
# Applies pending database migrations, then starts the app. Set RUN_MIGRATIONS=false to skip the migration step
# (for example when a separate deploy job already ran `prisma migrate deploy`).
set -e

if [ "${RUN_MIGRATIONS:-true}" = "true" ]; then
  echo "Applying database migrations..."
  ./node_modules/.bin/prisma migrate deploy
fi

exec "$@"
