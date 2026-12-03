#!/usr/bin/env bash
# Mobilya MES — sunucudaki uygulamayı GitHub'daki son sürüme günceller (veriler korunur).
# Kullanım: sudo bash /opt/mobilya-mes/deploy/guncelle.sh
set -euo pipefail
APP_DIR=/opt/mobilya-mes
DATA_DIR=/var/lib/mobilya-mes
TOKEN_FILE=/etc/mobilya-mes/github-token
[ "$(id -u)" -eq 0 ] || { echo "root olarak çalıştırın: sudo bash $0" >&2; exit 1; }

echo "==> Güncelleme öncesi yedek alınıyor"
[ -f "$DATA_DIR/mes.db" ] && sqlite3 "$DATA_DIR/mes.db" ".backup '/var/backups/mobilya-mes/mes-guncelleme-$(date +%F-%H%M).db'"

echo "==> Son sürüm indiriliyor"
AUTH="Authorization: Basic $(printf 'x-access-token:%s' "$(cat "$TOKEN_FILE")" | base64 -w0)"
OLD="$(git -C "$APP_DIR" rev-parse --short HEAD)"
git -C "$APP_DIR" -c http.extraHeader="$AUTH" pull --ff-only
NEW="$(git -C "$APP_DIR" rev-parse --short HEAD)"
if [ "$OLD" = "$NEW" ]; then echo "Zaten güncel ($NEW)."; exit 0; fi

echo "==> Bağımlılıklar ve servis"
cd "$APP_DIR" && npm ci --omit=dev --no-audit --no-fund
systemctl restart mobilya-mes
sleep 2
curl -fsS -o /dev/null http://127.0.0.1:3000/ && echo "✔ Güncellendi: $OLD → $NEW" \
  || { journalctl -u mobilya-mes -n 30 --no-pager; echo "HATA: uygulama başlamadı" >&2; exit 1; }
git -C "$APP_DIR" log --oneline "$OLD..$NEW"
