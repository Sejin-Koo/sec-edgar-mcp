// 목록을 말없이 자르거나 거르지 않게 하는 부분(2026-12-27 점검). 네트워크는 인자로 받아 시험할 수 있게 둔다.
// 시험: npm test (test/fixtures는 SEC 실제 응답을 줄인 것)

export function normalizeForm(form: string): string {
  // SEC는 2025년경부터 일부 서식 표기를 바꿨다(예: "SC 13G/A" → "SCHEDULE 13G/A"). 같은 것으로 본다.
  return form.trim().toUpperCase().replace(/^SCHEDULE\s+/, "SC ").replace(/\s+/g, " ");
}

export interface FilingRow {
  form: string; filingDate: string; reportDate: string | null; accessionNumber: string;
  primaryDocument: string; reportUrl: string; indexUrl: string;
}

export function rowsOf(col: any, paddedCik: string): FilingRow[] {
  if (!col?.form) return [];
  const n = parseInt(paddedCik, 10);
  return col.form.map((form: string, i: number) => {
    const acc = col.accessionNumber[i], base = `https://www.sec.gov/Archives/edgar/data/${n}/${acc.replace(/-/g, "")}`;
    return {
      form, filingDate: col.filingDate[i],
      reportDate: col.reportDate?.[i] || null, // 제출일과 별개인 보고기준일(13F 분기말 등)
      accessionNumber: acc, primaryDocument: col.primaryDocument[i],
      reportUrl: `${base}/${col.primaryDocument[i]}`,
      indexUrl: `${base}/${acc}-index.htm`, // 본문+Exhibit 목록은 list_filing_documents로
    };
  });
}

const MAX_OLDER_FILES = 6;

/**
 * 조건에 맞는 공시를 최신순으로 모은다. SEC의 submissions 응답은 최근 1년분 또는 1,000건까지만 싣고 나머지는
 * 별도 파일에 둔다(대형 금융사는 최근분이 1년뿐이다). 찾는 건수를 못 채웠거나 기간이 더 거슬러 가면 그 파일도 읽고,
 * 어디까지 봤는지를 함께 돌려준다 — 전에는 최근분만 보고 '없음'·'최근 20건'으로 끝냈다.
 */
export async function collectFilings(
  data: any, paddedCik: string, getJson: (url: string) => Promise<any>,
  opt: { match?: (r: FilingRow) => boolean; need: number; from?: string; to?: string }
) {
  const inRange = (r: FilingRow) => (!opt.from || r.filingDate >= opt.from) && (!opt.to || r.filingDate <= opt.to);
  const ok = (r: FilingRow) => inRange(r) && (!opt.match || opt.match(r));
  const recent = rowsOf(data.filings?.recent, paddedCik);
  const older: any[] = [...(data.filings?.files || [])].sort((a, b) => (a.filingTo < b.filingTo ? 1 : -1));
  let rows = recent.filter(ok), seen = recent.filter(inRange);
  let oldest = recent.length ? recent[recent.length - 1].filingDate : null;
  let used = 0, failed = "";
  const left = [...older];
  while (left.length) {
    const f = left[0];
    if (opt.from && f.filingTo < opt.from) { left.length = 0; break; } // 더 옛 파일은 기간 밖
    if (!opt.from && rows.length >= opt.need) break;
    if (used >= MAX_OLDER_FILES) break;
    if (opt.to && f.filingFrom > opt.to) { left.shift(); oldest = f.filingFrom; continue; }
    try {
      const more = rowsOf(await getJson(`https://data.sec.gov/submissions/${f.name}`), paddedCik);
      rows = rows.concat(more.filter(ok)); seen = seen.concat(more.filter(inRange)); oldest = f.filingFrom; used++; left.shift();
    } catch (e) { failed = (e as Error).message; break; }
  }
  const notSearched = left.length
    ? { count: left.reduce((s, f) => s + (f.filingCount || 0), 0), filedFrom: left[left.length - 1].filingFrom, filedTo: left[0].filingTo }
    : null;
  return { rows, seen, oldest, notSearched, failed, capped: used >= MAX_OLDER_FILES };
}

/** 받은 목록이 전부인지 일부인지 한 줄로 밝힌다. */
export function coverageNote(c: { rows: FilingRow[]; oldest: string | null; notSearched: any; failed: string; capped: boolean }, returned: number, what: string): string {
  const p = [`조건에 맞는 ${what} ${c.rows.length}건${c.notSearched ? "(찾아본 기간 안에서)" : ""} 중 최신 ${returned}건 표시`];
  if (c.rows.length > returned) p.push("나머지는 limit을 늘리거나 startdt·enddt(제출일)로 좁혀 받으세요");
  if (c.notSearched) p.push(`${c.notSearched.filedTo} 이전 제출분 ${c.notSearched.count}건은 아직 찾아보지 않음(${c.failed ? "SEC 응답 실패" : c.rows.length >= returned && c.rows.length > 0 && !c.capped ? "요청 건수를 채워 멈춤" : "조회량 제한"}) — startdt·enddt를 주면 그 기간을 찾습니다. 여기서 안 보인다고 '없음'으로 쓰지 마세요`);
  return p.join(". ") + ".";
}

const tag = (xml: string, t: string): string | null => {
  const m = xml.match(new RegExp(`<${t}(?:\\s[^>]*)?>\\s*(?:<value>)?\\s*([^<]*)`, "i"));
  return m && m[1].trim() ? m[1].trim() : null;
};
const blocks = (xml: string, t: string) => xml.match(new RegExp(`<${t}>[\\s\\S]*?</${t}>`, "g")) || [];

/** Form 4 원본 XML 주소. 화면용 폴더 이름은 해마다 다르다(xslF345X03~X06) — X06만 지우던 때는 옛 보고가 전부 빈 값이었다. */
export const form4XmlUrl = (reportUrl: string) => reportUrl.replace(/\/xslF345X\d+\//, "/");

/** Form 4 한 건에는 거래가 여러 개 실린다(행사·매도가 한 보고서). 거래마다 한 줄씩 모두 돌려준다. */
export function parseForm4(xml: string) {
  if (!/<ownershipDocument>/.test(xml)) throw new Error("Form 4 원본 XML이 아닙니다");
  const one = (b: string, derivative: boolean) => ({
    kind: derivative ? "파생(옵션·RSU 등)" : "비파생(주식)",
    securityTitle: tag(b, "securityTitle"), transactionDate: tag(b, "transactionDate"), transactionCode: tag(b, "transactionCode"),
    acquiredOrDisposed: tag(b, "transactionAcquiredDisposedCode"),
    shares: tag(b, "transactionShares"), pricePerShare: tag(b, "transactionPricePerShare"),
    sharesOwnedAfter: tag(b, "sharesOwnedFollowingTransaction"), directOrIndirect: tag(b, "directOrIndirectOwnership"),
    ...(derivative ? { exercisePrice: tag(b, "conversionOrExercisePrice"), underlyingSecurity: tag(b, "underlyingSecurityTitle"), underlyingShares: tag(b, "underlyingSecurityShares") } : {}),
  });
  return {
    issuerCik: (tag(xml, "issuerCik") || "").padStart(10, "0"), issuer: tag(xml, "issuerName"),
    reportingOwner: blocks(xml, "reportingOwner").map((b) => tag(b, "rptOwnerName")).filter(Boolean).join("; ") || tag(xml, "rptOwnerName"),
    transactions: [
      ...blocks(xml, "nonDerivativeTransaction").map((b) => one(b, false)),
      ...blocks(xml, "derivativeTransaction").map((b) => one(b, true)),
    ],
  };
}

/** XBRL 항목 하나의 값을 정리: 정기보고서(10-K·10-Q·20-F·40-F·6-K와 정정)만, 같은 기간·값의 중복 게재는 하나로. */
export function factValues(raw: any[]) {
  const forms = /^(10-K|10-Q|10-KT|10-QT|20-F|40-F|6-K)(\/A)?$/;
  const map = new Map<string, any>();
  for (const v of raw) {
    if (!forms.test(v.form)) continue;
    const k = `${v.start || ""}|${v.end}|${v.val}`, p = map.get(k);
    if (!p || v.filed < p.filed) map.set(k, v); // 처음 보고된 것을 남긴다
  }
  return [...map.values()].sort((a, b) => a.end.localeCompare(b.end) || String(b.start || "").localeCompare(String(a.start || "")) || a.filed.localeCompare(b.filed));
}

/** EDGAR 전문검색은 시작일·종료일 중 하나만 주면 기간 조건을 통째로 무시한다(2026-12-27 실측 1,074건 → 27건). 빈 쪽을 채운다. */
export function searchDates(startdt?: string, enddt?: string, today = new Date().toISOString().slice(0, 10)) {
  for (const d of [startdt, enddt]) if (d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new Error(`날짜는 YYYY-MM-DD로 적으세요: ${d}`);
  if (!startdt && !enddt) return "";
  return `&dateRange=custom&startdt=${startdt || "2001-01-01"}&enddt=${enddt || today}`;
}
