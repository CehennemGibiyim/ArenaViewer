import { chromium as pw } from "playwright-core";
const b = await pw.launch({ executablePath: "/tmp/chromium", args: ["--no-sandbox","--disable-dev-shm-usage","--single-process"] });
const p = await b.newPage({ viewport: { width: 400, height: 300 } });
await p.setContent("<h1 style='font:40px sans-serif'>ATIKVIEWER</h1>");
await p.screenshot({ path: "/tmp/test.png" });
await b.close();
console.log("OK");
