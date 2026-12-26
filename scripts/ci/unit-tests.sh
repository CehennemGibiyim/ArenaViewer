#!/usr/bin/env bash
# Yalnız son açıklanan npm test adını saklar; test çıktısını anotasyona kopyalamaz.
set -euo pipefail
export LC_ALL=C
last_file="$(mktemp "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/unit-test-name.XXXXXXXX")"
trap 'rm -f "$last_file"' EXIT

# Her iki süreç çıkışını ayrı denetle; hata/bozuk akış sessizce başarı olmasın.
set +e
npm test 2>&1 | awk -v last_file="$last_file" '
  {
    print
    fflush()
    if ($0 ~ /^> [^[:space:]]+ test:[A-Za-z0-9:_-]+$/ && length($3) <= 80) {
      print $3 > last_file
      close(last_file)
    }
  }
'
codes=("${PIPESTATUS[@]}")
set -e
if (( codes[0] != 0 || codes[1] != 0 )); then
  last="$(cat "$last_file")"
  # Dosya test çıktısına bağlıdır: anotasyon enjeksiyonunu önlemek için tekrar doğrula.
  if [[ ! "$last" =~ ^test:[A-Za-z0-9:_-]{1,75}$ ]]; then last="unknown"; fi
  printf '::error title=Unit test failure::Last announced npm test: %s; npm exit: %s; output relay exit: %s. Check the full job log for the cause.\n' "$last" "${codes[0]}" "${codes[1]}"
  if (( codes[0] != 0 )); then exit "${codes[0]}"; fi
  exit "${codes[1]}"
fi

# Mamografi sağ-sol karşılaştırma çekirdeği (ayna/blink/fark) testi.
npx tsx tests/mammo-compare.test.ts
