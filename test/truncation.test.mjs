// 말없이 자르거나 거르던 것(2026-12-27 점검) 재발 방지. 자료는 SEC 실제 응답. 실행: npm test
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { collectFilings, coverageNote, form4XmlUrl, parseForm4, factValues, searchDates, normalizeForm } from "../lib/sec.ts";
const f = (n) => new URL(`./fixtures/${n}`, import.meta.url);
const R = JSON.parse(readFileSync(f("sec_real.json"), "utf8")), CIK = "0000320193";
const is10K = (r) => normalizeForm(r.form) === "10-K";
let calls = 0; const getOld = async () => (calls++, R.appleOld);

test("최근분으로 충분하면 옛 파일을 읽지 않고, 안 본 기간을 알린다", async () => {
  calls = 0; const c = await collectFilings(R.apple, CIK, getOld, { match: is10K, need: 3 });
  assert.equal(calls, 0); assert.ok(c.rows.length >= 3); assert.ok(c.notSearched.count > 1000);
  assert.match(coverageNote(c, 3, "공시"), /중 최신 3건 표시.*아직 찾아보지 않음/s);
});
test("모자라면 옛 파일까지 이어 찾는다", async () => {
  calls = 0; const c = await collectFilings(R.apple, CIK, getOld, { match: is10K, need: 20 });
  assert.equal(calls, 1); assert.ok(c.rows.some((r) => r.filingDate < "2010")); assert.equal(c.notSearched, null);
});
test("기간을 주면 그 기간의 옛 파일을 찾는다", async () => {
  const c = await collectFilings(R.apple, CIK, getOld, { match: is10K, need: 20, from: "2005-01-01", to: "2009-12-31" });
  assert.ok(c.rows.length >= 4); assert.ok(c.rows.every((r) => r.filingDate >= "2005" && r.filingDate < "2010"));
});
test("옛 파일을 못 받으면 '없음'이 아니라 못 찾아본 것으로", async () => {
  const c = await collectFilings(R.apple, CIK, async () => { throw new Error("503"); }, { match: () => false, need: 1 });
  assert.equal(c.rows.length, 0); assert.match(coverageNote(c, 0, "공시"), /SEC 응답 실패/);
});
test("Form 4의 모든 거래, 해마다 다른 화면용 폴더", () => {
  const x = readFileSync(f("form4_tsla_20261216.xml"), "utf8"), p = parseForm4(x);
  assert.equal(p.transactions.length, 4); assert.deepEqual(p.transactions.map((t) => t.transactionCode), ["M", "S", "S", "M"]);
  assert.equal(p.issuerCik, "0001318605"); assert.ok(p.transactions.every((t) => t.shares && t.transactionDate)); assert.ok(p.reportingOwner);
  for (const v of ["X03", "X05", "X06"]) assert.equal(form4XmlUrl(`https://a/b/xslF345${v}/f.xml`), "https://a/b/f.xml");
  assert.throws(() => parseForm4("<html></html>"));
});
test("해외기업 20-F 값과 중복 제거·기간 순", () => {
  const p = factValues(R.ponyNetIncome); assert.ok(p.length >= 3); assert.ok(p.every((v) => v.form === "20-F"));
  const a = factValues(R.appleNetIncome), k = a.map((v) => `${v.start}|${v.end}|${v.val}`);
  assert.equal(new Set(k).size, k.length); assert.ok(a.length < R.appleNetIncome.length);
  assert.deepEqual(a.map((v) => v.end), a.map((v) => v.end).sort());
});
test("검색 기간은 하나만 줘도 걸리게 둘 다 채운다", () => {
  assert.equal(searchDates("2026-12-01", undefined, "2026-12-27"), "&dateRange=custom&startdt=2026-12-01&enddt=2026-12-27");
  assert.match(searchDates(undefined, "2024-12-31"), /startdt=2001-01-01&enddt=2024-12-31/);
  assert.equal(searchDates(), ""); assert.throws(() => searchDates("20261201"));
});
