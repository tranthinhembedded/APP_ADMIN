#!/usr/bin/env bash
# Thay DB của máy này bằng bản trong file .tar.gz (lấy từ /api/replica/db): nạp sẵn vào data.new,
# dừng server, đổi thư mục, chạy lại. Bản cũ giữ ở data.prev. Nạp lỗi thì không đụng gì.
set -euo pipefail
C=${C:-$HOME/coredesk}
SVC=${SVC:-systemctl --user}
UNIT=${UNIT:-coredesk.service}
rm -rf "$C/data.new"
"$C/node/bin/node" "$C/bin/nap-db.mjs" "$1" "$C/data.new"
$SVC stop "$UNIT"
rm -rf "$C/data.prev"
mv "$C/data" "$C/data.prev"
mv "$C/data.new" "$C/data"
$SVC start "$UNIT"
