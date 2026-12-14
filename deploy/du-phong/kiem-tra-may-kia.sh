#!/usr/bin/env bash
# ExecStartPre của máy chính. Máy dự phòng đang nhận việc thì máy này khởi động ở trạng thái chờ,
# để script trên máy dự phòng trả dữ liệu về trước. Hỏi tối đa 60 s (mạng Tailscale lên chậm sau khi bật máy);
# không hỏi được thì chạy bình thường.
C=${C:-$HOME/coredesk}
. "$C/du-phong.env"
PEER_URL=${PEER_URL:-http://$APP_PEER_ADDRESS:47800}
while [ "$SECONDS" -lt 60 ]; do
  if h=$(curl -sf -m 5 "$PEER_URL/api/health"); then
    if python3 -c 'import sys,json; sys.exit(0 if json.loads(sys.argv[1]).get("standby") is False else 1)' "$h"; then
      touch "$C/data-standby"
      echo "Máy dự phòng đang nhận việc: máy này chờ nhận lại dữ liệu"
    else
      rm -f "$C/data-standby"
    fi
    exit 0
  fi
  sleep 5
done
rm -f "$C/data-standby"
echo "Không hỏi được máy dự phòng: chạy bình thường"
