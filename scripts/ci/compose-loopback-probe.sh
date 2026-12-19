#!/usr/bin/env bash
# Docker'lı, yalıtılmış Linux CI için sentetik ağ testi. Klinik/üretim testi değil.
set -euo pipefail
cd "$(dirname "$0")/../.."
project="composebind${GITHUB_RUN_ID:-local}$$"
# Docker'ın port çakışmasını yine denetlemesi gerekir; seçme/bağlama arası yarış vardır.
port="$(node -e 'const s=require("node:net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')"
compose=(docker compose -p "$project" -f docker-compose.yml -f tests/fixtures/compose-loopback-probe.yml)
cleanup() { "${compose[@]}" down --volumes --remove-orphans >/dev/null 2>&1 || true; }
trap cleanup EXIT
export APP_PORT="$port"
docker pull node:22-alpine >/dev/null

start_service() {
  APP_BIND_ADDRESS="$1" "${compose[@]}" up --no-deps --no-build --force-recreate -d app
  local actual
  actual="$(APP_BIND_ADDRESS="$1" "${compose[@]}" port app 3000)"
  if [ "$actual" != "${1}${port}" ]; then
    printf 'Beklenmeyen port eşlemesi: %s\n' "$actual" >&2
    exit 1
  fi
  local body
  body="$(curl --fail --silent --show-error --retry 20 --retry-connrefused --retry-delay 1 --max-time 2 "http://127.0.0.1:${port}/")"
  test "$body" = 'compose-bind-probe'
}

# Ayrı Docker bridge ağından host gateway'e aynı HTTP isteği. Pozitif kontrol
# ağ yolunun gerçekten çalıştığını kanıtlamadan negatif sonuç kabul edilmez.
probe_gateway() {
  docker run --rm --network bridge --add-host host.docker.internal:host-gateway node:22-alpine node -e '
    const http = require("node:http");
    const port = Number(process.argv[1]), mode = process.argv[2];
    const req = http.get({host:"host.docker.internal",port,path:"/",timeout:3000}, res => {
      let data=""; res.on("data", c => data += c); res.on("end", () => {
        const good = res.statusCode === 200 && data === "compose-bind-probe";
        if (mode === "allow" && good) process.exit(0);
        console.error("Beklenmeyen HTTP yanıtı", res.statusCode); process.exit(1);
      });
    });
    req.on("timeout", () => req.destroy(Object.assign(new Error("timeout"), {code:"ETIMEDOUT"})));
    req.on("error", err => {
      if (mode === "deny" && ["ECONNREFUSED", "ETIMEDOUT", "EHOSTUNREACH"].includes(err.code)) process.exit(0);
      console.error("Beklenmeyen ağ hatası", err.code); process.exit(1);
    });
  ' "$port" "$1"
}

start_service '0.0.0.0:'
probe_gateway allow
printf 'PASS bridge üzerinden genel port pozitif kontrolü\n'
start_service '127.0.0.1:'
probe_gateway deny
printf 'PASS host loopback erişilebilir; ayrı bridge üzerinden host gateway erişimi reddedildi\n'

# Host yayınının kısıtlanması Docker iç ağındaki doğrudan erişimi kısıtlamaz.
# Ayrı bir konteyner, Compose servis DNS adıyla gerçek konteyner portuna gider.
docker run --rm --network "${project}_default" node:22-alpine node -e '
  const http = require("node:http");
  const req = http.get({host:"app",port:3000,path:"/",timeout:3000}, res => {
    let data=""; res.on("data", c => data += c); res.on("end", () => {
      if (res.statusCode === 200 && data === "compose-bind-probe") process.exit(0);
      console.error("İç ağ yanıtı beklenenden farklı", res.statusCode); process.exit(1);
    });
  });
  req.on("timeout", () => req.destroy(new Error("timeout")));
  req.on("error", err => { console.error("İç ağ isteği başarısız", err.code); process.exit(1); });
'
printf 'PASS aynı Compose ağındaki ayrı konteyner uygulamaya doğrudan erişiyor (ağ izolasyonu değil)\n'
