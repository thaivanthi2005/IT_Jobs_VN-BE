#!/usr/bin/env bash
# =====================================================================
# deploy.sh — Cập nhật code mới trên VPS rồi restart container.
#
# Vì sao cần script này: sửa code + push GitHub KHÔNG tự làm server đổi.
# Server chỉ chạy code mới sau khi pull + build lại image + restart.
# Đây chính là lý do "code đúng mà vẫn lỗi" — production còn chạy commit cũ.
#
# Cách dùng (chạy TRÊN VPS, tại thư mục chứa docker-compose.yml):
#   bash deploy.sh            # deploy cả BE và FE
#   bash deploy.sh be         # chỉ BE
#   bash deploy.sh fe         # chỉ FE
# =====================================================================
set -euo pipefail

BE_DIR="${BE_DIR:-$HOME/itjobs/Product_JOB_BE_JS}"
FE_DIR="${FE_DIR:-$HOME/itjobs/Product_JOB_FE_NEW_UI_UX}"
BRANCH="${BRANCH:-main}"
TARGET="${1:-all}"

log() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
fail() { printf '\n\033[1;31m!! %s\033[0m\n' "$*" >&2; exit 1; }

pull() {
  local dir="$1" name="$2"
  [ -d "$dir" ] || fail "Không thấy thư mục $name: $dir (đặt biến BE_DIR/FE_DIR)"
  log "$name: git fetch + pull ($BRANCH)"
  git -C "$dir" fetch origin --quiet
  git -C "$dir" checkout "$BRANCH" --quiet
  git -C "$dir" pull --ff-only origin "$BRANCH"
  git -C "$dir" --no-pager log --oneline -1
}

check_env() {
  local dir="$1" name="$2"
  if [ ! -f "$dir/.env" ] && [ ! -f "$dir/.env.local" ]; then
    fail "$name thiếu .env / .env.local — tạo trước khi deploy (xem .env.example)"
  fi
  log "$name: kiểm tra biến môi trường bắt buộc"
  local f="$dir/.env"; [ -f "$f" ] || f="$dir/.env.local"
  grep -q '^JWT_SECRET=.\+' "$f" || fail "$name: thiếu JWT_SECRET trong $f"
  if [ "$name" = "BE" ]; then
    grep -q '^DATABASE=.\+' "$f" || fail "BE: thiếu DATABASE trong $f"
    grep -q '^EMAIL_USER=.\+' "$f" || fail "BE: thiếu EMAIL_USER (không gửi được OTP)"
    grep -q '^EMAIL_PASS=.\+' "$f" || fail "BE: thiếu EMAIL_PASS (không gửi được OTP)"
    grep -q '^TURNSTILE_SECRET_KEY=.\+' "$f" || fail "BE: thiếu TURNSTILE_SECRET_KEY"
  fi
}

# JWT_SECRET của FE (middleware verify cookie) PHẢI trùng BE.
check_secret_match() {
  local be_secret fe_secret
  be_secret=$(grep -m1 '^JWT_SECRET=' "$BE_DIR/.env" | cut -d= -f2-)
  fe_secret=$(grep -m1 '^JWT_SECRET=' "$FE_DIR/.env.local" 2>/dev/null | cut -d= -f2- || true)
  [ -n "$fe_secret" ] || fe_secret=$(grep -m1 '^JWT_SECRET=' "$FE_DIR/.env" 2>/dev/null | cut -d= -f2- || true)
  if [ "$be_secret" != "$fe_secret" ]; then
    fail "JWT_SECRET FE và BE KHÔNG khớp — mọi trang quản lý sẽ redirect về login. FE='${fe_secret}'"
  fi
  log "JWT_SECRET FE/BE khớp nhau ✔"
}

deploy_be() {
  pull "$BE_DIR" "BE"
  check_env "$BE_DIR" "BE"
  log "BE: build lại image + restart"
  ( cd "$BE_DIR" && docker compose up -d --build api )
  log "BE: chờ healthy"
  for i in $(seq 1 30); do
    if curl -fsS -o /dev/null "http://127.0.0.1:${API_PORT:-4000}/auth/check"; then break; fi
    sleep 2
    [ "$i" -eq 30 ] && fail "BE không phản hồi sau 60s — xem: docker logs itjobs-be --tail 100"
  done
  log "BE: OK — kiểm tra nhanh endpoint mới"
  local body
  body=$(curl -s -X POST "http://127.0.0.1:${API_PORT:-4000}/user/login" \
    -H 'Content-Type: application/json' \
    -d '{"email":"deploy.probe@example.com","password":"x"}')
  echo "   $body"
  case "$body" in
    *pendingToken*) fail "BE trả pendingToken cho email không tồn tại — sai logic" ;;
  esac
}

deploy_fe() {
  pull "$FE_DIR" "FE"
  check_env "$FE_DIR" "FE"
  check_secret_match
  log "FE: build lại (NEXT_PUBLIC_* được nhúng cứng lúc build)"
  ( cd "$FE_DIR" && docker compose up -d --build web )
  log "FE: chờ healthy"
  for i in $(seq 1 30); do
    if curl -fsS -o /dev/null "http://127.0.0.1:${PORT:-3000}/user/login"; then break; fi
    sleep 2
    [ "$i" -eq 30 ] && fail "FE không phản hồi sau 60s — xem: docker logs itjobs-fe --tail 100"
  done
  log "FE: OK"
}

verify_migration() {
  log "Xác minh migration pendingToken đã lên production"
  local base="${PUBLIC_API:-https://api.devjobs.click}"
  local body
  body=$(curl -s -X POST "$base/user/login" -H 'Content-Type: application/json' \
    -d '{"email":"migration.probe@example.com","password":"x"}' || true)
  echo "   $body"
  if printf '%s' "$body" | grep -q '"Phiên xác minh'; then
    fail "API công khai vẫn trả message cũ — chưa deploy hoặc còn container cũ"
  fi
  log "Migration OK"
}

case "$TARGET" in
  be) deploy_be ;;
  fe) deploy_fe ;;
  all) deploy_be; deploy_fe; verify_migration ;;
  *) fail "Tham số không hợp lệ: $TARGET (dùng: be | fe | all)" ;;
esac

log "Hoàn tất. Mở trình duyệt (hard reload Ctrl+Shift+R) và thử đăng nhập."
