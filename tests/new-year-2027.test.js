import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { previewNewYear2027Greeting, buildNewYear2027Greeting } from "../utils/newYear2027Greeting.js";

const html = fs.readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
const source = fs.readFileSync(new URL("../public/js/new-year-2027.js", import.meta.url), "utf8");
const css = fs.readFileSync(new URL("../public/css/new-year-2027.css", import.meta.url), "utf8");
function runAt(date, data = new Map(), storageFails = false) {
  let close;
  const banner = { hidden: true, querySelector: () => ({ addEventListener: (_, fn) => { close = fn; } }) };
  vm.runInNewContext(source, {
    document: { getElementById: () => banner },
    Date: { parse: Date.parse, now: () => Date.parse(date) },
    sessionStorage: { getItem: key => { if(storageFails) throw Error(); return data.get(key); }, setItem: (key, value) => { if(storageFails) throw Error(); data.set(key, value); } }
  });
  return { banner, close };
}

test("banner is hidden by default, closeable, and does not replace the search", () => {
  assert.match(html, /id="hc24-new-year"[^>]+hidden/);
  assert.match(html, /aria-label="Cerrar felicitación"/);
  assert.ok(html.indexOf('id="hc24-new-year"') < html.indexOf('id="busqueda"'));
  assert.match(css, /prefers-reduced-motion: reduce/);
  assert.match(css, /\[hidden\]\s*\{ display: none !important;/);
});
test("banner starts and ends at the correct Spanish time", () => {
  assert.equal(runAt("2026-12-29T22:59:59Z").banner.hidden, true);
  assert.equal(runAt("2026-12-29T23:00:00Z").banner.hidden, false);
  assert.equal(runAt("2027-01-07T22:59:59Z").banner.hidden, false);
  assert.equal(runAt("2027-01-07T23:00:00Z").banner.hidden, true);
});
test("dismissal lasts for the session, including storage unavailable", () => {
  const date = "2027-01-01T10:00:00Z";
  const data = new Map();
  const first = runAt(date, data);
  first.close();
  assert.equal(first.banner.hidden, true);
  assert.equal(runAt(date, data).banner.hidden, true);
  const blocked = runAt(date, data, true);
  assert.equal(blocked.banner.hidden, false);
  blocked.close();
  assert.equal(blocked.banner.hidden, true);
});
test("email greeting is escaped, includes a public GIF and remains readable without images", () => {
  const preview = previewNewYear2027Greeting("Ángel Merino");
  assert.match(preview, /Hola, Ángel:/);
  assert.match(preview, /Un año lleno de puertas por abrir/);
  assert.match(preview, /https:\/\/www.homeclick24.com\/img\/promociones\/ano-nuevo-2027-brindis.gif/);
  assert.match(preview, /alt="Brindis con copas/);
  assert.doesNotMatch(previewNewYear2027Greeting("<script>alert(1)</script>"), /<script>/);
  assert.match(buildNewYear2027Greeting("").content, /¡Hola!/);
});

test("festive greeting GIF exists and is a GIF file", () => { const asset = fs.readFileSync(new URL("../public/img/promociones/ano-nuevo-2027-brindis.gif", import.meta.url)); assert.match(asset.subarray(0,6).toString("ascii"), /^GIF8[79]a$/); assert.ok(asset.length < 2 * 1024 * 1024); });
