#!/bin/sh
set -e
# 既存ボリュームがroot所有でも動くように権限を揃えてから、非rootで起動する
chown -R node:node /app/data
exec su-exec node "$@"
