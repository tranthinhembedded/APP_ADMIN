#!/usr/bin/env bash
# Chạy trên máy dự phòng mỗi phút (coredesk-dong-bo.timer). Xem README.md cùng thư mục.
#  - Máy chính sống, máy này chờ: kéo DB + file từ máy chính khi máy chính có thay đổi (cách nhau ít nhất 5 phút),
#    và ít nhất 1 giờ một lần.
#  - Máy chính mất FAIL_LIMIT lần liên tiếp: máy này nhận việc.
#  - Máy này đã nhận việc (có file chua-tra) mà máy chính sống lại, dù đang chờ hay đang phục vụ: gộp dữ liệu hai máy,
#    đưa bản gộp về cả hai, máy chính phục vụ tiếp.
set -uo pipefail
C=${C:-$HOME/coredesk}
. "$C/du-phong.env"
LOCAL_URL=${LOCAL_URL:-http://127.0.0.1:47800}
PRIMARY_URL=${PRIMARY_URL:-http://$APP_PEER_ADDRESS:47800}
PRIMARY_RSH=${PRIMARY_RSH:-ssh -o BatchMode=yes -o ConnectTimeout=10 $PRIMARY_SSH}
PRIMARY_RSYNC=${PRIMARY_RSYNC:-$PRIMARY_SSH:coredesk}
PRIMARY_C=${PRIMARY_C:-coredesk}
FAIL_LIMIT=${FAIL_LIMIT:-3}
SYNC_EVERY=${SYNC_EVERY:-300}
DIRS="files data-google data-push data-updates"
GOP_LAI=${GOP_LAI:-15} # gộp lỗi thì chừng này phút sau mới thử lại
S=$C/du-phong
#   $S/goc.tar.gz  DB lần cuối hai máy giống nhau, làm gốc để gộp
#   $S/chua-tra    máy này đã nhận việc, có thể có dữ liệu máy chính chưa có
mkdir -p "$S"
export C

exec 9>"$S/lock"
flock -n 9 || exit 0

log() { echo "$(date '+%F %T') $*"; }
health() { curl -sf -m 5 "$1/api/health"; }
get() { python3 -c 'import sys,json; print(json.loads(sys.argv[1]).get(sys.argv[2]))' "$1" "$2"; }
dump() { curl -sf -m 600 -H "x-replica-token: $APP_REPLICA_TOKEN" "$1/api/replica/db" -o "$2.tmp" && mv "$2.tmp" "$2"; }

pull() {
  dump "$PRIMARY_URL" "$S/nhan.tar.gz" || { log "LỖI lấy DB máy chính"; return 1; }
  local src=() d
  for d in $DIRS data-repos; do src+=("$PRIMARY_RSYNC/$d"); done
  rsync -a --delete --ignore-missing-args "${src[@]}" "$C/" || { log "LỖI chép file từ máy chính"; return 1; }
  "$C/bin/nap-db.sh" "$S/nhan.tar.gz" || { log "LỖI nạp DB máy chính"; return 1; }
  mv "$S/nhan.tar.gz" "$S/goc.tar.gz"
}

# Hai máy giữ file của cả hai bên, trùng tên thì lấy bản mới hơn. Không xóa gì.
gop_file() {
  local d tu ra src=()
  while IFS=$'\t' read -r tu ra; do
    $PRIMARY_RSH "cd $PRIMARY_C/files && [ ! -d '$tu' ] || [ -e '$ra' ] || cp -a '$tu' '$ra'" < /dev/null || return 1
  done < "$1"
  for d in $DIRS; do src+=("$PRIMARY_RSYNC/$d"); done
  rsync -au --ignore-missing-args "${src[@]}" "$C/" || return 1
  src=()
  for d in $DIRS; do [ -d "$C/$d" ] && src+=("$C/$d"); done
  [ ${#src[@]} = 0 ] || rsync -au "${src[@]}" "$PRIMARY_RSYNC/" || return 1
  [ -d "$C/data-repos" ] || return 0
  rsync -a --delete "$C/data-repos/" "$PRIMARY_RSYNC/du-phong-repos/" || return 1
  $PRIMARY_RSH "$PRIMARY_C/bin/gop-repo.sh" || return 1
  rsync -a --delete "$PRIMARY_RSYNC/data-repos/" "$C/data-repos/"
}

# Cho cả hai máy chờ, gộp, nạp bản gộp vào máy chính (máy chính phục vụ lại) rồi vào máy này.
# Lỗi ở bước nào thì máy này phục vụ tiếp bằng dữ liệu của mình, máy chính vẫn chờ, không mất gì.
gop() {
  local G=$S/dang-gop
  rm -rf "$G"; mkdir -p "$G"
  touch "$C/data-standby"
  if $PRIMARY_RSH "touch $PRIMARY_C/data-standby" \
    && sleep 3 `# server kiểm file chờ mỗi 2 s` \
    && dump "$LOCAL_URL" "$G/mini.tar.gz" && dump "$PRIMARY_URL" "$G/chinh.tar.gz" \
    && "$C/node/bin/node" "$C/bin/gop-db.mjs" "$S/goc.tar.gz" "$G/mini.tar.gz" "$G/chinh.tar.gz" "$G/gop.tar.gz" "$G/chep.tsv" \
    && gop_file "$G/chep.tsv" \
    && rsync -a "$G/gop.tar.gz" "$PRIMARY_RSYNC/du-phong-nhan.tar.gz" \
    && $PRIMARY_RSH "$PRIMARY_C/bin/nap-db.sh $PRIMARY_C/du-phong-nhan.tar.gz"; then
    cp "$G/gop.tar.gz" "$S/goc.tar.gz"
    rm -f "$S/chua-tra" "$S/da-keo" "$S/gop-loi"
    mkdir -p "$S/da-gop"
    mv "$G" "$S/da-gop/$(date +%Y%m%d-%H%M%S)" # giữ hai bản trước khi gộp của 10 lần gần nhất
    ls -d "$S"/da-gop/*/ | head -n -10 | xargs -r rm -rf
    "$C/bin/nap-db.sh" "$S/goc.tar.gz" || log "LỖI nạp bản gộp vào máy này, lần kéo sau sẽ nạp lại"
    return 0
  fi
  rm -f "$C/data-standby"
  touch "$S/gop-loi"
  log "LỖI gộp dữ liệu: máy này vẫn phục vụ, thử lại sau $GOP_LAI phút"
  return 1
}

mine=$(health "$LOCAL_URL") || { log "Server máy này chưa chạy"; exit 0; }
me_standby=$(get "$mine" standby)
[ "$me_standby" = False ] && touch "$S/chua-tra"

if big=$(health "$PRIMARY_URL"); then
  echo 0 > "$S/mat"
  if [ -e "$S/chua-tra" ]; then
    [ -n "$(find "$S/gop-loi" -mmin "-$GOP_LAI" 2>/dev/null)" ] && exit 0
    log "Máy chính sống lại: gộp dữ liệu hai máy"
    gop && log "Đã gộp, máy chính phục vụ, máy này chờ"
  elif [ "$(get "$big" standby)" = True ]; then
    log "Cả hai đang chờ: bật lại máy chính"
    $PRIMARY_RSH "rm -f $PRIMARY_C/data-standby"
  else
    sig="$(get "$big" startedAt)|$(get "$big" lastChangeAt)"
    age=$(( $(date +%s) - $(stat -c %Y "$S/da-keo" 2>/dev/null || echo 0) ))
    if { [ "$sig" != "$(cat "$S/da-keo" 2>/dev/null)" ] && [ "$age" -ge "$SYNC_EVERY" ]; } || [ "$age" -ge 3600 ]; then
      pull && echo "$sig" > "$S/da-keo" && log "Đã kéo dữ liệu máy chính"
    fi
  fi
else
  n=$(( $(cat "$S/mat" 2>/dev/null || echo 0) + 1 ))
  echo "$n" > "$S/mat"
  if [ "$me_standby" = True ] && [ "$n" -ge "$FAIL_LIMIT" ]; then
    touch "$S/chua-tra"
    rm -f "$C/data-standby"
    log "Máy chính mất $n lần liên tiếp: máy này nhận việc"
  fi
fi
exit 0 # lỗi đã ghi vào du-phong.log
