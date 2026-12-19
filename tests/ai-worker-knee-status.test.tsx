/** Saf bileşenin sentetik renderı; gerçek worker veya model testi değildir. */
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { KneeCheckpointStatus } from "../src/components/AiWorkerStatus";

for (const [on, expected] of [[true, "VAR"], [false, "YOK"], [null, "?"]] as const) {
  const markup = renderToStaticMarkup(<KneeCheckpointStatus on={on} />);
  assert.match(markup, new RegExp(`Diz MR checkpoint dosyaları: ${expected === "?" ? "\\?" : expected}`));
  assert.doesNotMatch(markup, /HAZIR/);
  assert.match(markup, /yalnız worker’ın dosya kontrolüdür/i);
  assert.match(markup, /çıkarım uyumluluğu doğrulanmaz/i);
  assert.match(markup, /önceki aşama gerektiren cascade uyumluluğu doğrulanmadı/i);
}
console.log("AI worker diz dosya durumu: PASS (sentetik statik render)");
