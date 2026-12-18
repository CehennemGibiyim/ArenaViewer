/* Yalnız entegrasyon testinin ayrı Next sürecinde yüklenir; üretim kodu değildir. */
const original = globalThis.setTimeout;
globalThis.setTimeout = function (callback, delay, ...args) {
  if (delay === 900_000) console.error("KNEE_TEST_TIMER_HIT");
  return original(callback, delay === 900_000 ? 500 : delay, ...args);
};
