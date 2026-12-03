#!/usr/bin/env bash
# =====================================================================
#  Mobilya MES — Ubuntu sunucuya tek komutla kurulum
#  Kullanım (root olarak):
#     bash kurulum.sh mes.siteniz.com "Firma Adı Mobilya"
#  Yaptıkları: Node.js 22, uygulama (GitHub'dan), systemd servisi,
#  nginx + ücretsiz SSL (Let's Encrypt), güvenlik duvarı, günlük yedek.
#  Tekrar çalıştırılabilir (idempotent); mevcut veriler silinmez.
# =====================================================================
set -euo pipefail

DOMAIN="${1:-}"
FIRMA="${2:-[FABRİKA ADI]}"
REPO="${MES_REPO:-bagaxhome/mobilya-mes}"
APP_DIR=/opt/mobilya-mes
DATA_DIR=/var/lib/mobilya-mes
BACKUP_DIR=/var/backups/mobilya-mes
TOKEN_FILE=/etc/mobilya-mes/github-token

renk() { printf '\n\033[1;34m==> %s\033[0m\n' "$1"; }
hata() { printf '\n\033[1;31mHATA: %s\033[0m\n' "$1" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || hata "Bu betik root olarak çalıştırılmalı (sudo bash kurulum.sh ...)."
[ -n "$DOMAIN" ] || hata "Alan adı eksik. Örnek: bash kurulum.sh mes.siteniz.com \"Firma Adı\""
grep -qi ubuntu /etc/os-release || echo "UYARI: Bu betik Ubuntu 22.04/24.04 için hazırlandı."

renk "1/7 Sistem paketleri kuruluyor"
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y ca-certificates curl git nginx certbot python3-certbot-nginx ufw sqlite3

renk "2/7 Node.js 22 kuruluyor"
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 22 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi
node -e 'const [a,b]=process.versions.node.split(".").map(Number); if(a<22||(a===22&&b<13)){console.error("Node 22.13+ gerekli");process.exit(1)}'
echo "Node.js $(node -v)"

renk "3/7 Uygulama GitHub'dan indiriliyor ($REPO)"
mkdir -p /etc/mobilya-mes && chmod 700 /etc/mobilya-mes
if [ ! -s "$TOKEN_FILE" ]; then
  echo "Depo özel (private) olduğu için GitHub erişim anahtarı (token) gerekiyor."
  echo "Yalnızca bu depoya 'Contents: Read-only' izinli fine-grained token yapıştırın (ekranda görünmez):"
  read -r -s GH_TOKEN; echo
  [ -n "$GH_TOKEN" ] || hata "Token girilmedi."
  printf '%s' "$GH_TOKEN" > "$TOKEN_FILE"; chmod 600 "$TOKEN_FILE"
fi
GH_TOKEN="$(cat "$TOKEN_FILE")"
AUTH="Authorization: Basic $(printf 'x-access-token:%s' "$GH_TOKEN" | base64 -w0)"
if [ -d "$APP_DIR/.git" ]; then
  git -C "$APP_DIR" -c http.extraHeader="$AUTH" pull --ff-only
else
  git -c http.extraHeader="$AUTH" clone "https://github.com/$REPO.git" "$APP_DIR" \
    || { rm -f "$TOKEN_FILE"; hata "Depo indirilemedi. Token'ı ve depo erişim iznini kontrol edip betiği tekrar çalıştırın."; }
fi

renk "4/7 Bağımlılıklar kuruluyor"
id mes >/dev/null 2>&1 || useradd --system --home "$DATA_DIR" --shell /usr/sbin/nologin mes
mkdir -p "$DATA_DIR" "$BACKUP_DIR"
chown -R mes:mes "$DATA_DIR"
cd "$APP_DIR"
npm ci --omit=dev --no-audit --no-fund

renk "5/7 Servis oluşturuluyor (mobilya-mes)"
cat > /etc/systemd/system/mobilya-mes.service <<EOF
[Unit]
Description=Mobilya MES
After=network.target

[Service]
User=mes
WorkingDirectory=$APP_DIR
Environment=NODE_ENV=production
Environment=PORT=3000
Environment=DB_FILE=$DATA_DIR/mes.db
Environment="FABRIKA_ADI=$FIRMA"
ExecStart=/usr/bin/node app.js
Restart=always
RestartSec=3
NoNewPrivileges=true
ProtectSystem=full
ReadWritePaths=$DATA_DIR

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable mobilya-mes >/dev/null
systemctl restart mobilya-mes
sleep 2
curl -fsS -o /dev/null http://127.0.0.1:3000/ || { journalctl -u mobilya-mes -n 30 --no-pager; hata "Uygulama başlamadı (yukarıdaki kayıtlara bakın)."; }

renk "6/7 Web sunucusu (nginx) ve güvenlik duvarı"
cat > /etc/nginx/sites-available/mobilya-mes <<EOF
server {
    listen 80;
    server_name $DOMAIN;
    client_max_body_size 12m;
    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host \$host;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_read_timeout 120s;
    }
}
EOF
ln -sf /etc/nginx/sites-available/mobilya-mes /etc/nginx/sites-enabled/mobilya-mes
rm -f /etc/nginx/sites-enabled/default
nginx -t && systemctl reload nginx
ufw allow OpenSSH >/dev/null; ufw allow 'Nginx Full' >/dev/null; ufw --force enable >/dev/null

renk "7/7 SSL sertifikası ve günlük yedek"
PROTO=http
SERVER_IP="$(curl -fsS https://api.ipify.org || true)"
DNS_IP="$(getent ahostsv4 "$DOMAIN" | awk 'NR==1{print $1}' || true)"
if [ -n "$SERVER_IP" ] && [ "$SERVER_IP" = "$DNS_IP" ]; then
  certbot --nginx -d "$DOMAIN" --non-interactive --agree-tos --register-unsafely-without-email --redirect \
    && PROTO=https || echo "UYARI: SSL alınamadı; DNS yayıldıktan sonra betiği tekrar çalıştırın."
else
  echo "UYARI: $DOMAIN henüz bu sunucuyu ($SERVER_IP) göstermiyor (DNS: ${DNS_IP:-yok})."
  echo "       Natro'da A kaydını ekleyip birkaç dakika sonra betiği tekrar çalıştırın; SSL o zaman kurulur."
fi
cat > /etc/cron.daily/mobilya-mes-yedek <<EOF
#!/bin/sh
# Mobilya MES günlük veritabanı yedeği (30 gün saklanır)
[ -f $DATA_DIR/mes.db ] || exit 0
sqlite3 $DATA_DIR/mes.db ".backup '$BACKUP_DIR/mes-\$(date +%F).db'"
find $BACKUP_DIR -name 'mes-*.db' -mtime +30 -delete
EOF
chmod 755 /etc/cron.daily/mobilya-mes-yedek

printf '\n\033[1;32m✔ Kurulum tamamlandı.\033[0m\n'
echo "   Adres : $PROTO://$DOMAIN"
echo "   Giriş : admin / admin123  (ilk girişte şifreyi değiştirin; yeni kurulumsa)"
echo "   Veri  : $DATA_DIR/mes.db   Yedekler: $BACKUP_DIR (her gece, 30 gün)"
echo "   Güncelleme: sudo bash $APP_DIR/deploy/guncelle.sh"
