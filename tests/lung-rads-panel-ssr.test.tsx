/** Yalnız yapılandırılmış skor panelinin statik başlangıç renderı. */
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import StructuredScorePanel from "../src/components/StructuredScorePanel";

const html = renderToStaticMarkup(<StructuredScorePanel modality="CT" bodyPart="TORAKS" onApply={() => { throw new Error("render rapor yazmamalı"); }} onCreateTask={() => { throw new Error("render görev oluşturmamalı"); }} />);
assert.match(html, /Otomatik Lung-RADS sınıflaması güvenlik incelemesi nedeniyle kapalıdır/);
assert.doesNotMatch(html, /Rapor metnine ekle|Takip görevi oluştur|Biyopsi\/takip görevi oluştur/);
assert.doesNotMatch(html, /Solid nodül çapı|Kalsifikasyon/);
console.log("Yapılandırılmış Lung-RADS paneli kapalı: PASS (statik render)");
