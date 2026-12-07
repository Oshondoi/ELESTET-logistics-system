#!/bin/bash
set -eu
sed -i 's/\r$//' /tmp/forward.py /tmp/elestet-courier.service /tmp/nginx-courier.conf /tmp/install-courier.sh || true
sudo apt-get update -qq
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y nginx certbot
sudo mkdir -p /opt/elestet-courier /var/www/html
sudo cp /tmp/forward.py /opt/elestet-courier/forward.py
sudo cp /tmp/elestet-courier.service /etc/systemd/system/elestet-courier.service
if [ ! -f /etc/elestet-courier.env ]; then
  umask 077
  printf 'COURIER_SECRET=%s\nCOURIER_PORT=8787\n' "$(openssl rand -hex 32)" | sudo tee /etc/elestet-courier.env >/dev/null
  sudo chmod 600 /etc/elestet-courier.env
fi
sudo systemctl daemon-reload
sudo systemctl enable --now elestet-courier
sudo tee /etc/nginx/sites-available/elestet-courier >/dev/null <<'EOF'
server {
    listen 80;
    server_name 195.38.164.247.sslip.io;
    location /.well-known/acme-challenge/ { root /var/www/html; }
    location / { return 404; }
}
EOF
sudo ln -sfn /etc/nginx/sites-available/elestet-courier /etc/nginx/sites-enabled/elestet-courier
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t
sudo systemctl reload nginx
sudo certbot certonly --webroot -w /var/www/html -d 195.38.164.247.sslip.io --non-interactive --agree-tos -m sydykovsam@gmail.com
sudo cp /tmp/nginx-courier.conf /etc/nginx/sites-available/elestet-courier
sudo nginx -t
sudo systemctl reload nginx
secret=$(sudo awk -F= '/^COURIER_SECRET=/{print $2}' /etc/elestet-courier.env)
health=$(curl -sS -o /dev/null -w '%{http_code}' https://195.38.164.247.sslip.io/health)
forward=$(curl -sS -o /dev/null -w '%{http_code}' -X POST https://195.38.164.247.sslip.io/forward -H "x-courier-secret: ${secret}" -H 'Content-Type: application/json' -d '{"url":"https://label.teksher.kg","method":"GET","headers":{},"body":null}')
echo "HEALTH:${health}"
echo "FORWARD:${forward}"
echo "SERVICE:$(systemctl is-active elestet-courier)"
