/** Yalnız statik panel başlangıcı; klinik veya etkileşim testi değildir. */
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import StructuredScorePanel from "../src/components/StructuredScorePanel";
const html = renderToStaticMarkup(<StructuredScorePanel modality="US" bodyPart="TROID" onApply={() => { throw new Error("render rapor yazmamalı"); }} onCreateTask={() => { throw new Error("render görev oluşturmamalı"); }} />);
assert.match(html, /Otomatik TI-RADS sınıflaması güvenlik incelemesi nedeniyle kapalıdır/);
assert.doesNotMatch(html, /Rapor metnine ekle|Takip görevi oluştur|Biyopsi\/takip görevi oluştur/);
console.log("Yapılandırılmış TI-RADS paneli kapalı: PASS (statik render)");
