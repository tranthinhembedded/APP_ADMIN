#!/usr/bin/env bash
# Chạy trên máy dự phòng mỗi phút (coredesk-dong-bo.timer). Xem README.md cùng thư mục.
#  - Máy chính sống, máy này chờ: kéo DB + file từ máy chính khi máy chính có thay đổi (cách nhau ít nhất 5 phút),
#    và ít nhất 1 giờ một lần.
#  - Máy chính mất FAIL_LIMIT lần liên tiếp: máy này nhận việc (xoá file chờ).
#  - Máy chính sống lại ở trạng thái chờ: trả DB + file về máy chính, máy này chờ lại.
#  - Cả hai cùng nhận việc: máy này chờ lại; đã có người ghi vào máy này thì cất DB của nó vào du-phong/xung-dot.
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
DIRS="files data-repos data-google data-push data-updates"
S=$C/du-phong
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
  for d in $DIRS; do src+=("$PRIMARY_RSYNC/$d"); done
  rsync -a --delete --ignore-missing-args "${src[@]}" "$C/" || { log "LỖI chép file từ máy chính"; return 1; }
  "$C/bin/nap-db.sh" "$S/nhan.tar.gz" || { log "LỖI nạp DB máy chính"; return 1; }
}

push() {
  touch "$C/data-standby"
  sleep 3 # server kiểm file chờ mỗi 2 s
  local src=() d
  for d in $DIRS; do [ -d "$C/$d" ] && src+=("$C/$d"); done
  if dump "$LOCAL_URL" "$S/tra.tar.gz" \
    && rsync -a --delete "${src[@]}" "$PRIMARY_RSYNC/" \
    && rsync -a "$S/tra.tar.gz" "$PRIMARY_RSYNC/du-phong-nhan.tar.gz" \
    && $PRIMARY_RSH "$PRIMARY_C/bin/nap-db.sh $PRIMARY_C/du-phong-nhan.tar.gz"; then
    return 0
  fi
  rm -f "$C/data-standby" # trả chưa xong: máy này nhận việc tiếp, lần sau thử lại
  log "LỖI trả dữ liệu về máy chính, máy này vẫn nhận việc"
  return 1
}

mine=$(health "$LOCAL_URL") || { log "Server máy này chưa chạy"; exit 0; }
me_standby=$(get "$mine" standby)
[ "$me_standby" = False ] && [ "$(get "$mine" lastChangeAt)" != None ] && touch "$S/co-ghi"

if big=$(health "$PRIMARY_URL"); then
  echo 0 > "$S/mat"
  big_standby=$(get "$big" standby)
  if [ "$me_standby" = True ]; then
    if [ "$big_standby" = True ]; then
      log "Cả hai đang chờ: bật lại máy chính"
      $PRIMARY_RSH "rm -f $PRIMARY_C/data-standby"
    else
      sig="$(get "$big" startedAt)|$(get "$big" lastChangeAt)"
      age=$(( $(date +%s) - $(stat -c %Y "$S/da-keo" 2>/dev/null || echo 0) ))
      if { [ "$sig" != "$(cat "$S/da-keo" 2>/dev/null)" ] && [ "$age" -ge "$SYNC_EVERY" ]; } || [ "$age" -ge 3600 ]; then
        pull && echo "$sig" > "$S/da-keo" && log "Đã kéo dữ liệu máy chính"
      fi
    fi
  elif [ "$big_standby" = True ]; then
    log "Máy chính sống lại: trả dữ liệu về"
    push && rm -f "$S/co-ghi" "$S/da-keo" && log "Đã trả dữ liệu, máy này chờ lại"
  else
    touch "$C/data-standby"
    rm -f "$S/da-keo"
    if [ -e "$S/co-ghi" ]; then
      sleep 3
      d=$S/xung-dot/$(date +%Y%m%d-%H%M%S)
      mkdir -p "$d"
      dump "$LOCAL_URL" "$d/db.tar.gz"
      rm -f "$S/co-ghi"
      log "XUNG ĐỘT: cả hai cùng nhận việc và máy này đã có người ghi. DB của máy này cất ở $d"
    else
      log "Cả hai cùng nhận việc, máy này chưa có ai ghi: chờ lại"
    fi
  fi
else
  n=$(( $(cat "$S/mat" 2>/dev/null || echo 0) + 1 ))
  echo "$n" > "$S/mat"
  if [ "$me_standby" = True ] && [ "$n" -ge "$FAIL_LIMIT" ]; then
    rm -f "$C/data-standby" "$S/co-ghi"
    log "Máy chính mất $n lần liên tiếp: máy này nhận việc"
  fi
fi
