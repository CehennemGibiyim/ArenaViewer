# ATIKVIEWER — Next.js (App Router) + PostgreSQL istemcisi, üretim imajı.
# Derleme:  docker build -t atikviewer .
# Çalıştırma: docker compose up --build -d   (önerilen; veritabanıyla birlikte)

FROM node:22-alpine AS deps
WORKDIR /app
RUN apk add --no-cache libc6-compat
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

FROM node:22-alpine AS builder
WORKDIR /app
RUN apk add --no-cache libc6-compat
COPY --from=deps /app/node_modules ./node_modules
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
# Derleme sırasında DB bağlantısı kurulmaz; ancak modül yükleme anındaki
# DATABASE_URL kontrolü için kukla değer gerekir.
ENV DATABASE_URL=postgresql://postgres:postgres@localhost:5432/app_db
RUN npm run build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0
RUN apk add --no-cache libc6-compat curl \
  && addgroup -S app && adduser -S app -G app
COPY --from=deps /app/node_modules ./node_modules
COPY --from=builder /app/.next ./.next
COPY --from=builder /app/public ./public
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/next.config.ts ./next.config.ts
# Şema uygulaması (drizzle-kit push) için gerekli dosyalar
COPY --from=builder /app/drizzle.config.ts ./drizzle.config.ts
COPY --from=builder /app/src/db/schema.ts ./src/db/schema.ts
# Kurulum/denetim betikleri (compose: rol kurulumu + şema denetimi + bütünlük + RLS).
# SQL metni uygulamayla ortak dosyalardan gelir — kopya metin yok.
COPY --from=builder /app/src/lib/tenantRlsSql.ts ./src/lib/tenantRlsSql.ts
COPY --from=builder /app/src/lib/ownerSchemaSql.ts ./src/lib/ownerSchemaSql.ts
COPY --from=builder /app/scripts/schema-check.ts ./scripts/schema-check.ts
COPY --from=builder /app/scripts/rls-setup.ts ./scripts/rls-setup.ts
COPY --from=builder /app/scripts/docker ./scripts/docker
RUN mkdir -p /app/.data && chown -R app:app /app
USER app
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD curl -fsS http://127.0.0.1:3000/api/health || exit 1
# Varsayılan CMD (Render gibi tek-konteyner dağıtımları): şemayı uygular, uygulandığını
# denetler, sonra uygulamayı başlatır (eksik şemayla açılmaz). Bu yol **sahip rolle** bağlanır — yani RLS atlanır; bu
# yüzden üretimde önerilen yol `docker compose`'dur (rol ayrımı + FORCE + RLS
# denetimi; `docker-compose.yml` → db-init / migrate / app).
CMD ["sh", "-c", "./node_modules/.bin/drizzle-kit push --config=drizzle.config.ts --force && ./node_modules/.bin/tsx scripts/schema-check.ts && npm start"]

# ── f-batch: toplu içe aktarma worker imajı ──────────────────────────────────
# Uygulama imajı (`runner`) yalnız `.next` taşır; worker `scripts/batch-worker.ts`
# ve `src/lib/**` içe aktardığı için ayrı hedef gerekir. Kullanım:
#   docker build --target worker -t atikviewer-worker .
#   docker run --rm -e DATABASE_URL=… -v /veri:/work atikviewer-worker \
#     --once --manifest=/work/manifest.json
# K8s Job/CronJob tanımları `ops/k8s/` altında; imaj etiketi oradaki
# `image:` alanıyla aynı olmalı (`tests/batch-worker-deploy.test.ts` denetler).
# Sınır: bu imaj Next.js sunucusu çalıştırmaz; yalnız kuyruk/worker betiklerini
# koşar. `tsx` geliştirme bağımlılığıdır ve `deps` katmanında kurulur.
FROM node:22-alpine AS worker
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1
RUN apk add --no-cache libc6-compat \
  && addgroup -S app && adduser -S app -G app
COPY --from=deps /app/node_modules ./node_modules
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/tsconfig.json ./tsconfig.json
COPY --from=builder /app/src ./src
COPY --from=builder /app/scripts ./scripts
# Kuyruk dosyaları (manifest + DICOM) salt okunur bir birimden gelir; çalışma
# dizini `/work` yazılabilir olmalı (CronJob initContainer manifesti buraya yazar).
RUN mkdir -p /work && chown -R app:app /app /work
USER app
WORKDIR /app
ENTRYPOINT ["./node_modules/.bin/tsx", "scripts/batch-worker.ts"]
