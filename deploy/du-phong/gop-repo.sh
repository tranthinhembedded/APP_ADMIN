#!/usr/bin/env bash
# Chạy trên máy chính khi gộp: đưa nhánh và tag ở du-phong-repos (chép từ máy dự phòng) vào data-repos.
# Nhánh lệch nhau thì giữ nhánh của máy chính, bản kia thành may-du-phong/<ngày giờ>/<nhánh> để người gộp tay.
set -euo pipefail
C=${C:-$HOME/coredesk}
GIT=${APP_GIT:-git}
AT=$(date +%Y%m%d-%H%M%S)
shopt -s nullglob
for src in "$C"/du-phong-repos/*/*.git; do
  rel=${src#"$C"/du-phong-repos/}
  dst=$C/data-repos/$rel
  if [ ! -d "$dst" ]; then
    mkdir -p "$(dirname "$dst")"
    cp -a "$src" "$dst"
    echo "  repo $rel chỉ có ở máy dự phòng: thêm vào"
    continue
  fi
  g() { "$GIT" --git-dir="$dst" "$@"; }
  while read -r sha ref; do
    cur=$(g rev-parse -q --verify "$ref" || true)
    [ "$sha" = "$cur" ] && continue
    g fetch -q --no-tags "$src" "$ref" # lấy commit về, chưa đổi nhánh nào
    if [ -z "$cur" ]; then g update-ref "$ref" "$sha"
    elif g merge-base --is-ancestor "$sha" "$cur" 2>/dev/null; then continue
    elif [[ $ref == refs/heads/* ]] && g merge-base --is-ancestor "$cur" "$sha"; then g update-ref "$ref" "$sha"
    else
      keep=${ref/#refs\/heads\//refs/heads/may-du-phong/$AT/}
      g update-ref "${keep/#refs\/tags\//refs/tags/may-du-phong/$AT/}" "$sha"
      echo "  repo $rel: ${ref#refs/*/} hai máy lệch nhau, bản của máy dự phòng ở may-du-phong/$AT/${ref#refs/*/}"
    fi
  done < <("$GIT" --git-dir="$src" for-each-ref --format='%(objectname) %(refname)' refs/heads refs/tags)
done
