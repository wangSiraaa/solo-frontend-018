// 区图书馆工作台 · Chrome(Playwright Chromium) 全流程走查与证据采集
// 前置: 服务已在 BASE_URL 运行 (npm start)。脚本开头会调用 /api/reset 清空本机台账。
// 产物: artifacts/metrics.json、artifacts/old-receipt-verification.json、
//       artifacts/print/*.pdf、artifacts/copy/*.txt、artifacts/screenshots/*.png、artifacts/pdf-check.json
import { chromium } from 'playwright';
import { execSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.BASE_URL || 'http://127.0.0.1:4173';
const ART = path.join(ROOT, 'artifacts');
const DIR_PRINT = path.join(ART, 'print');
const DIR_COPY = path.join(ART, 'copy');
const DIR_SHOT = path.join(ART, 'screenshots');
for (const d of [ART, DIR_PRINT, DIR_COPY, DIR_SHOT, path.join(ART, 'pdf-pages')]) fs.mkdirSync(d, { recursive: true });

const V1_FILE = path.join(ROOT, 'source', '部门日程_2026-12-09_v1.html');
const V2_FILE = path.join(ROOT, 'source', '部门日程_2026-12-09_v2_更正T2-13.html');
const V2_VENUE = '一层 多功能报告厅·实验操作区（器材组临时调整）';
const LIB_PATH = '/tmp/chrome-libs/usr/lib/aarch64-linux-gnu:/tmp/chrome-libs/lib/aarch64-linux-gnu';
const PY = [path.join(ROOT, '.venv/bin/python'), '/tmp/pyvenv/bin/python', 'python3'].find((p) => fs.existsSync(p)) || 'python3';
const TOKENS = ['LEAKCHECK_PRIVATE_9F3A', 'LEAKCHECK_EXTERNAL_7C21', 'LEAKCHECK_EMBED_4D88', 'ext.example-lib.test', 'embed.example-lib.test'];
const leakHits = (s) => TOKENS.filter((t) => String(s || '').includes(t));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const checks = [];
const failures = [];
function check(name, cond, detail = {}) {
  checks.push({ name, ok: !!cond, detail });
  console.log(`${cond ? 'PASS' : 'FAIL'} · ${name}${cond ? '' : '  ::  ' + JSON.stringify(detail).slice(0, 400)}`);
  if (!cond) failures.push(name);
}
async function apiJson(url, opts = {}) {
  const res = await fetch(url, { headers: { 'content-type': 'application/json' }, ...opts });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch {}
  return { status: res.status, json, text };
}
async function waitHealth(timeoutMs = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try { const r = await fetch(`${BASE}/api/health`); if (r.ok) return true; } catch {}
    await sleep(300);
  }
  throw new Error('server not healthy');
}

const metrics = { startedAt: new Date().toISOString(), base: BASE, checks, failures };

async function launchBrowser() {
  return chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--force-color-profile=srgb', '--lang=zh-CN'],
    env: { ...process.env, LD_LIBRARY_PATH: LIB_PATH, PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS: '1', LANG: 'C.UTF-8' },
  });
}

let browser;
let browser2 = null;
try {
  await waitHealth();
  await apiJson(`${BASE}/api/reset`, { method: 'POST' });

  browser = await launchBrowser();
  const browserVersion = await browser.version();
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1024 }, locale: 'zh-CN',
    permissions: ['clipboard-read', 'clipboard-write'],
  });
  const page = await context.newPage();

  // ---- 首次打开：采集脚本响应体 ----
  const scriptBodies = [];
  const apiBodies = [];
  const inflight = [];
  page.on('response', (resp) => {
    const u = resp.url();
    const rt = resp.request().resourceType();
    if (rt === 'script' && u.startsWith(BASE)) {
      inflight.push((async () => {
        try { const buf = await resp.body(); scriptBodies.push({ url: u.replace(BASE, ''), status: resp.status(), bytes: buf.length, contentLength: Number(resp.headers()['content-length'] || 0) }); } catch {}
      })());
    }
    if (u.includes('/api/') && ['/reception/state', '/api/receipts/', '/api/import', '/api/distribute', '/api/arrivals', '/api/ledger', '/verify'].some((k) => u.includes(k))) {
      inflight.push((async () => {
        try { const buf = await resp.body(); apiBodies.push({ url: u.replace(BASE, ''), method: resp.request().method(), status: resp.status(), bytes: buf.length, text: buf.toString('utf8') }); } catch {}
      })());
    }
  });

  const firstLoadT0 = Date.now();
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  const firstLoadMs = Date.now() - firstLoadT0;
  await page.waitForSelector('#conn-dot.ok', { timeout: 10000 }).catch(() => {});
  await Promise.allSettled(inflight);
  const maxScript = Math.max(0, ...scriptBodies.map((s) => s.bytes));
  metrics.firstLoad = { firstLoadMs, scriptResponses: scriptBodies, maxScriptBodyBytes: maxScript, limitBytes: 200 * 1024, scriptLimitPass: maxScript <= 200 * 1024, totalScriptBytes: scriptBodies.reduce((a, s) => a + s.bytes, 0) };
  check('首次打开脚本响应体 ≤ 200 KiB', maxScript <= 200 * 1024, metrics.firstLoad);

  // ---- 解析器合并标题/同名/跨行网格自测（Chrome 内真实 DOMParser） ----
  const selftest = await page.evaluate(() => {
    const html = `<!doctype html><html><body><table id="daily-schedule" data-schedule-id="T" data-date="2026-12-09" data-version="v1">
      <thead><tr><th rowspan="2">日期</th><th rowspan="2">时间刻度</th><th colspan="2" data-team="T1">接待一组</th><th colspan="2" data-team="T2">接待二组</th></tr>
      <tr><th data-field="activity">活动事项</th><th data-field="venue">到席位置</th><th data-field="activity">活动事项</th><th data-field="venue">到席位置</th></tr></thead>
      <tbody>
        <tr class="band-row"><th colspan="6" class="band-title">▍相邻合并标题 A</th></tr>
        <tr class="band-row"><th colspan="6" class="band-title">▍相邻合并标题 B（不是事项）</th></tr>
        <tr class="slot-row"><td class="date-cell" rowspan="2">2026-12-09</td><td class="time-cell">09:00</td>
          <td class="activity-cell"><article class="act" data-code="X-1" data-team="T1"><h4 class="act-name">跨组同名活动</h4><p class="act-service">说明一</p><a class="same-station-link" href="#st-X-1">同站说明</a></article></td><td class="venue-cell"><span class="venue-text" data-code="X-1">位置甲</span></td>
          <td class="activity-cell"><article class="act" data-code="Y-1" data-team="T2"><h4 class="act-name">跨组同名活动</h4><p class="act-service">说明二</p><a class="same-station-link" href="#st-Y-1">同站说明</a></article></td><td class="venue-cell"><span class="venue-text" data-code="Y-1">位置乙</span></td></tr>
        <tr class="slot-row"><td class="time-cell">09:30</td>
          <td class="activity-cell"><article class="act" data-code="X-2" data-team="T1"><h4 class="act-name">第二事项</h4><p class="act-service">说明三</p><a class="same-station-link" href="#st-X-2">同站说明</a></article></td><td class="venue-cell"><span class="venue-text" data-code="X-2">位置丙</span></td>
          <td class="activity-cell"><span class="empty-mark">—</span></td><td class="venue-cell"><span class="empty-mark">—</span></td></tr>
      </tbody></table>
      <section class="station-notes"><div class="station-note" id="st-X-1"><p>同站 X1 文本</p></div><div class="station-note" id="st-Y-1"><p>同站 Y1 文本</p></div><div class="station-note" id="st-X-2"><p>同站 X2 文本</p></div></section>
      <div data-private="editor-only">PRIVATE_SELFTEST_9F3A</div>
      <a href="https://ext.example-lib.test/x">EXT_SELFTEST_7C21</a><iframe src="https://embed.example-lib.test/y"></iframe>
      </body></html>`;
    const p = window.ScheduleParser.parseScheduleHtml(html);
    const text = JSON.stringify(p);
    return {
      itemCount: p.items.length, codes: p.items.map((i) => i.code), bandsSkipped: p.bandTitlesSkipped,
      sameNameTwoCodes: p.items.filter((i) => i.name === '跨组同名活动').length,
      dateForSpannedRow: p.items.find((i) => i.code === 'X-2')?.date,
      stationResolved: p.items.map((i) => [i.code, i.sameStationText]),
      projectionLeakHits: window.ScheduleParser.findLeak(text),
      receiptTextHasCode: window.ScheduleParser.buildReceiptText({ code: 'R-TEST', teamName: '测试组', items: p.items, itemCodes: p.items.map((i) => i.code) }).includes('R-TEST'),
    };
  });
  metrics.parserSelfTest = selftest;
  check('解析器: 相邻合并标题不产生事项且不串并', selftest.itemCount === 3 && selftest.bandsSkipped === 2 && JSON.stringify(selftest.codes) === JSON.stringify(['X-1', 'Y-1', 'X-2']), selftest);
  check('解析器: 跨组同名按码区分为两条', selftest.sameNameTwoCodes === 2 && new Set(selftest.codes).size === 3);
  check('解析器: 跨行日期映射到被合并覆盖的行', selftest.dateForSpannedRow === '2026-12-09');
  check('解析器: 同站说明锚点解析为正文', selftest.stationResolved[0][1].includes('同站 X1'));
  check('解析器: 接待投影不含私有/外站/内嵌特征', selftest.projectionLeakHits.length === 0, selftest.projectionLeakHits);

  // ---- ① 导入 V1（真实文件选择） ----
  await page.goto(`${BASE}/#/librarian`, { waitUntil: 'networkidle' });
  await page.waitForSelector('#import-file', { state: 'attached', timeout: 10000 });
  await sleep(200);
  const import1P = page.waitForResponse((r) => r.url().endsWith('/api/import') && r.request().method() === 'POST', { timeout: 20000 });
  await page.setInputFiles('#import-file', V1_FILE);
  const import1 = await (await import1P).json();
  const v1 = import1.version;
  await page.waitForSelector(`#dist-team-${v1.id}`, { timeout: 10000 });
  metrics.importV1 = { id: v1.id, filename: v1.filename, itemCount: v1.parsed.itemCount, bandTitlesSkipped: v1.parsed.bandTitlesSkipped, sourceBytes: fs.statSync(V1_FILE).size, warnings: v1.parsed.warnings };
  check('Chrome 导入 V1：识别 80 条 / 跳过 5 个合并标题行', v1.parsed.itemCount === 80 && v1.parsed.bandTitlesSkipped === 5, metrics.importV1);

  // 馆员预览原稿：私有备注在馆员视图可见（允许）
  await page.click(`[data-act="preview-raw"][data-id="${v1.id}"]`);
  await page.waitForSelector('.modal-body iframe', { timeout: 8000 });
  const srcFrame = page.frames().find((f) => f.url() === 'about:srcdoc');
  await srcFrame.waitForFunction(() => document.body.innerText.includes('LEAKCHECK_PRIVATE_9F3A'), { timeout: 10000 });
  const rawPreviewText = await srcFrame.evaluate(() => document.body.innerText);
  check('馆员可预览原稿且可见私有改稿备注', rawPreviewText.includes('馆员改稿备注') && rawPreviewText.includes('LEAKCHECK_PRIVATE_9F3A'));
  await page.screenshot({ path: path.join(DIR_SHOT, 'librarian-raw-preview.png'), fullPage: false });
  await page.click('.modal-head button[data-act="close-modal"]');
  await page.waitForSelector('.modal-mask', { state: 'detached', timeout: 5000 });
  await sleep(200);

  // ---- ② 三个班组依次发放 -> 立即打开打印视图 -> 三次连续 PDF ----
  const dists = [];
  const prints = [];
  for (const teamId of ['T1', 'T2', 'T3']) {
    const sel = `#dist-team-${v1.id}`;
    await page.goto(`${BASE}/#/librarian`, { waitUntil: 'networkidle' });
    await page.waitForSelector(sel, { timeout: 10000 });
    await page.selectOption(sel, teamId);
    const clickAt = Date.now();
    const stateP = page.waitForResponse((r) => r.url().includes('/api/librarian/state'), { timeout: 15000 }).catch(() => null);
    const [distResp] = await Promise.all([
      page.waitForResponse((r) => r.url().includes('/api/distribute') && r.request().method() === 'POST', { timeout: 20000 }),
      page.click(`[data-act="distribute"][data-version="${v1.id}"]`),
    ]);
    const distJson = await distResp.json();
    await stateP;
    await sleep(120);
    const d = { teamId, code: distJson.receipt.code, duplicated: distJson.duplicated, itemCount: distJson.receipt.itemCodes.length, clickAt, createdAt: distJson.receipt.createdAt };
    dists.push(d);
    check(`发放 ${teamId} -> 回执 ${d.code}（${d.itemCount} 条）`, !distJson.duplicated && d.itemCount === ({ T1: 27, T2: 27, T3: 26 }[teamId]), d);

    // 发放后立即进入打印可用视图并出 PDF（三次连续打印）
    const pdfPath = path.join(DIR_PRINT, `打印回执-${teamId}-${d.code}.pdf`);
    const routeT0 = Date.now();
    await page.goto(`${BASE}/#/print/${d.code}`, { waitUntil: 'networkidle' });
    await page.waitForSelector('[data-print-ready="1"]', { timeout: 15000 });
    const readyAt = Date.now();
    await page.pdf({ path: pdfPath, format: 'A4', landscape: true, printBackground: true, margin: { top: '10mm', bottom: '10mm', left: '9mm', right: '9mm' } });
    await apiJson(`${BASE}/api/receipts/${d.code}/action`, { method: 'POST', body: JSON.stringify({ kind: 'printed' }) });
    const rec = {
      teamId, code: d.code, file: path.relative(ROOT, pdfPath), bytes: fs.statSync(pdfPath).size,
      routeReadyMs: readyAt - routeT0, distributionToPrintReadyMs: readyAt - clickAt,
    };
    prints.push(rec);
    check(`第 ${prints.length} 次打印 ${teamId} PDF ≤ 2MiB`, rec.bytes <= 2 * 1024 * 1024 && rec.bytes > 10000, rec);
  }
  metrics.distributionsV1 = dists;
  metrics.prints = prints;
  metrics.timing = {
    distributionToPrintReadyMs: Object.fromEntries(prints.map((p) => [p.teamId, p.distributionToPrintReadyMs])),
    printRouteRenderMs: Object.fromEntries(prints.map((p) => [p.teamId, p.routeReadyMs])),
  };

  // ---- ③ T1 浏览器复制结果（真实剪贴板） ----
  const t1 = dists[0];
  await page.goto(`${BASE}/#/reception?code=${t1.code}`, { waitUntil: 'networkidle' });
  await page.waitForSelector(`[data-receipt-code="${t1.code}"]`, { timeout: 10000 });
  await sleep(300);
  const [copyActionResp] = await Promise.all([
    page.waitForResponse((r) => r.url().includes('/action') && r.request().method() === 'POST', { timeout: 15000 }),
    page.click(`[data-act="copy"][data-code="${t1.code}"]`),
  ]);
  await copyActionResp.json().catch(() => null);
  await sleep(500);
  let clipboard = '';
  try { clipboard = await page.evaluate(() => navigator.clipboard.readText()); } catch (e) { check('读取浏览器剪贴板', false, String(e)); }
  const expectedCopy = await page.evaluate(async (code) => {
    const j = await fetch(`/api/receipts/${encodeURIComponent(code)}`).then((r) => r.json());
    return window.ScheduleParser.buildReceiptText(j.receipt);
  }, t1.code);
  const copyPath = path.join(DIR_COPY, `浏览器复制结果-接待一组-${t1.code}.txt`);
  fs.writeFileSync(copyPath, clipboard, 'utf8');
  const copyLeaks = leakHits(clipboard);
  metrics.copy = { file: path.relative(ROOT, copyPath), bytes: Buffer.byteLength(clipboard, 'utf8'), chars: clipboard.length, matchesBuilder: clipboard === expectedCopy, leakHits: copyLeaks, hasReceiptCode: clipboard.includes(t1.code), itemLines: (clipboard.match(/^\[\d+\] 事项码/gm) || []).length };
  check('浏览器复制结果与回执文本构建器完全一致', clipboard === expectedCopy, { clipboardLen: clipboard.length, expectedLen: expectedCopy.length });
  check('复制文本含回执号与 27 条事项', metrics.copy.hasReceiptCode && metrics.copy.itemLines === 27, metrics.copy);
  check('复制文本无私有/外站/内嵌泄漏', copyLeaks.length === 0, copyLeaks);
  await page.screenshot({ path: path.join(DIR_SHOT, 'reception-T1-copy.png'), fullPage: true });

  // ---- ④ 导入 V2 更正稿：差异仅 T2-13 到席位置 ----
  await page.goto(`${BASE}/#/librarian`, { waitUntil: 'networkidle' });
  await page.waitForSelector('#import-file', { state: 'attached' });
  await sleep(200);
  const import2P = page.waitForResponse((r) => r.url().endsWith('/api/import') && r.request().method() === 'POST', { timeout: 20000 });
  await page.setInputFiles('#import-file', V2_FILE);
  const import2 = await (await import2P).json();
  const v2 = import2.version;
  await page.waitForSelector(`#dist-team-${v2.id}`, { timeout: 10000 });
  const libState = await apiJson(`${BASE}/api/librarian/state`);
  const v1Stored = libState.json.versions.find((x) => x.id === v1.id);
  const v2Stored = libState.json.versions.find((x) => x.id === v2.id);
  const diffs = [];
  for (const a of v1Stored.items) {
    const b = v2Stored.items.find((x) => x.code === a.code);
    if (!b) { diffs.push({ code: a.code, kind: 'missing-in-v2' }); continue; }
    if (a.hash !== b.hash) diffs.push({ code: a.code, name: a.name, venueFrom: a.venue, venueTo: b.venue });
  }
  metrics.importV2 = { id: v2.id, filename: v2.filename, itemCount: v2.parsed.itemCount, sourceBytes: fs.statSync(V2_FILE).size, diffs };
  check('V2 仍为 80 条', v2.parsed.itemCount === 80);
  check('V1→V2 仅 T2-13 一条事项指纹变化且为到席位置更正', diffs.length === 1 && diffs[0].code === 'T2-13' && diffs[0].venueTo === V2_VENUE, diffs);

  // 发放 V2 给 T2
  await page.selectOption(`#dist-team-${v2.id}`, 'T2');
  const d2ClickAt = Date.now();
  const state2P = page.waitForResponse((r) => r.url().includes('/api/librarian/state'), { timeout: 15000 }).catch(() => null);
  const [dist2Resp] = await Promise.all([
    page.waitForResponse((r) => r.url().includes('/api/distribute') && r.request().method() === 'POST', { timeout: 20000 }),
    page.click(`[data-act="distribute"][data-version="${v2.id}"]`),
  ]);
  const d2 = await dist2Resp.json();
  await state2P; await sleep(120);
  const codeT2V2 = d2.receipt.code;
  const codeT2V1 = dists.find((d) => d.teamId === 'T2').code;
  const codeT1 = dists[0].code;
  const codeT3 = dists[2].code;
  metrics.distributionV2 = { code: codeT2V2, clickAt: d2ClickAt, itemCount: d2.receipt.itemCodes.length };
  check('V2 仅发放给 T2，回执号 HB-...-T2-V2', codeT2V2 === 'HB-20261209-T2-V2' && d2.receipt.itemCodes.length === 27, codeT2V2);

  // ---- ⑤ 未经发放材料 / 跨组回执拒绝（Chrome 内 + API） ----
  await page.goto(`${BASE}/#/reception`, { waitUntil: 'networkidle' });
  await page.waitForSelector('.team-btn[data-team="T2"]');
  await page.click('.team-btn[data-team="T2"]');
  await page.waitForSelector('#receipt-code-input');
  await page.fill('#receipt-code-input', 'SCH-20261209-LIB-V2');
  await page.click('#receipt-lookup-form button[type="submit"]');
  await page.waitForSelector('#lookup-error .banner-err', { timeout: 8000 });
  const undistributedUi = await page.$eval('#lookup-error .banner-err', (el) => el.textContent);
  check('UI 调阅未经发放材料被拒', /未经发放|不存在/.test(undistributedUi), undistributedUi.slice(0, 120));

  const fakeArrival = await apiJson(`${BASE}/api/arrivals`, { method: 'POST', body: JSON.stringify({ teamId: 'T2', receiptCode: 'HB-20261209-T9-V1' }) });
  check('API 对未发放回执办席返回 404 RECEIPT_NOT_FOUND', fakeArrival.status === 404 && fakeArrival.json.error.code === 'RECEIPT_NOT_FOUND', fakeArrival.json?.error);

  const cross = await page.evaluate(async () => {
    const r = await fetch('/api/arrivals', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ teamId: 'T1', receiptCode: 'HB-20261209-T2-V1' }) });
    return { status: r.status, body: await r.json() };
  });
  check('Chrome 页面内跨组办席返回 403 TEAM_MISMATCH', cross.status === 403 && cross.body.error.code === 'TEAM_MISMATCH', cross.body?.error);

  // UI 跨组调阅：可见身份但办理按钮禁用
  await page.click('.team-btn[data-team="T1"]');
  await page.waitForSelector('#receipt-code-input');
  await page.fill('#receipt-code-input', codeT2V1);
  await page.click('#receipt-lookup-form button[type="submit"]');
  await page.waitForSelector(`[data-receipt-code="${codeT2V1}"]`, { timeout: 8000 });
  const foreignText = await page.$eval('#receipt-panel .banner-err', (el) => el.textContent).catch(() => '');
  const foreignDisabled = await page.$eval(`[data-act="arrive-all"][data-code="${codeT2V1}"]`, (b) => b.disabled).catch(() => true);
  check('接待台切到 T1 后调阅 T2 旧回执：跨组警示且办理禁用', /属于\s*接待二组/.test(foreignText) && foreignDisabled === true, { foreignText: foreignText.slice(0, 100), foreignDisabled });

  // ---- ⑥ 旧回执核对：26 仍有效 / 1 已更正；记录核对响应体大小 ----
  await page.click('.team-btn[data-team="T2"]');
  await page.waitForSelector('#receipt-code-input');
  await page.fill('#receipt-code-input', codeT2V1);
  await page.click('#receipt-lookup-form button[type="submit"]');
  await page.waitForSelector(`[data-receipt-code="${codeT2V1}"]`, { timeout: 8000 });
  await sleep(200);
  const [verifyResp] = await Promise.all([
    page.waitForResponse((r) => r.url().includes('/verify') && r.request().method() === 'POST', { timeout: 15000 }),
    page.click(`[data-act="verify"][data-code="${codeT2V1}"]`),
  ]);
  const verifyBuf = await verifyResp.body();
  const verifyBytes = verifyBuf.length;
  const verifyJson = JSON.parse(verifyBuf.toString('utf8'));
  fs.writeFileSync(path.join(ART, 'old-receipt-verification.json'), JSON.stringify(verifyJson, null, 2), 'utf8');
  metrics.oldReceiptVerify = { code: codeT2V1, responseBytes: verifyBytes, summary: verifyJson.summary, latestReceiptCode: verifyJson.latestReceiptCode };
  const t213 = verifyJson.items.find((i) => i.code === 'T2-13');
  check('旧回执核对：26 条仍有效、1 条到席位置已更正', verifyJson.summary.same === 26 && verifyJson.summary.changed === 1, verifyJson.summary);
  check('核对结果定位 T2-13 旧→新位置且指向 V2 回执', t213.status === 'changed' && t213.currentVenue === V2_VENUE && verifyJson.latestReceiptCode === codeT2V2, { t213, latest: verifyJson.latestReceiptCode });
  check('记录旧回执核对所读材料响应体大小', verifyBytes > 0, { verifyBytes });
  await page.waitForSelector('#verify-panel', { timeout: 5000 });
  await page.screenshot({ path: path.join(DIR_SHOT, 'reception-T2-old-receipt-verify.png'), fullPage: true });

  // ---- ⑦ 旧回执一次性办未变 26 条；更正条被拦截 ----
  const [arr1Resp] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/api/arrivals') && r.request().method() === 'POST', { timeout: 15000 }),
    page.click(`[data-act="arrive-all"][data-code="${codeT2V1}"]`),
  ]);
  const arr1 = await arr1Resp.json();
  metrics.arrivalT2Old = arr1;
  check('旧回执一次性到席：新增 26、拦截更正 1（T2-13）', arr1.counts.newly === 26 && arr1.counts.blockedChanged === 1 && arr1.blockedChanged[0].code === 'T2-13' && arr1.counts.totalArrived === 26, arr1.counts);

  // ---- ⑧ 新版 V2 回执办理更正条（其余 26 跳过） ----
  await page.click('#verify-panel [data-act="use-new-receipt"]');
  await page.waitForSelector(`[data-receipt-code="${codeT2V2}"]`, { timeout: 8000 });
  await sleep(200);
  const [arr2Resp] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/api/arrivals') && r.request().method() === 'POST', { timeout: 15000 }),
    page.click(`[data-act="arrive-all"][data-code="${codeT2V2}"]`),
  ]);
  const arr2 = await arr2Resp.json();
  metrics.arrivalT2New = arr2;
  check('新回执办理：T2-13 新增 1，26 条已到席跳过，T2 共 27', arr2.counts.newly === 1 && arr2.counts.already === 26 && arr2.counts.totalArrived === 27, arr2.counts);

  // ---- ⑨ T1、T3 全部到席 ----
  await page.click('.team-btn[data-team="T1"]');
  await page.waitForSelector(`[data-receipt-code="${codeT1}"]`, { timeout: 8000 });
  await sleep(150);
  const [arr3Resp] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/api/arrivals') && r.request().method() === 'POST', { timeout: 15000 }),
    page.click(`[data-act="arrive-all"][data-code="${codeT1}"]`),
  ]);
  const arr3 = await arr3Resp.json();
  metrics.arrivalT1 = arr3;
  check('T1 回执一次性到席 27 条，累计 54', arr3.counts.newly === 27 && arr3.counts.totalArrived === 54, arr3.counts);
  await page.screenshot({ path: path.join(DIR_SHOT, 'reception-T1-arrived.png'), fullPage: true });

  await page.click('.team-btn[data-team="T3"]');
  await page.waitForSelector(`[data-receipt-code="${codeT3}"]`, { timeout: 8000 });
  await sleep(150);
  const [arr4Resp] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/api/arrivals') && r.request().method() === 'POST', { timeout: 15000 }),
    page.click(`[data-act="arrive-all"][data-code="${codeT3}"]`),
  ]);
  const arr4 = await arr4Resp.json();
  metrics.arrivalT3 = arr4;
  check('T3 回执一次性到席 26 条，累计 80', arr4.counts.newly === 26 && arr4.counts.totalArrived === 80, arr4.counts);

  // ---- ⑩ 重复使用同一回执：不重复增加 ----
  await page.click('.team-btn[data-team="T1"]');
  await page.waitForSelector(`[data-receipt-code="${codeT1}"]`);
  await sleep(150);
  const [arr5Resp] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/api/arrivals') && r.request().method() === 'POST', { timeout: 15000 }),
    page.click(`[data-act="arrive-all"][data-code="${codeT1}"]`),
  ]);
  const arr5 = await arr5Resp.json();
  metrics.reuseT1 = arr5;
  check('重复使用 T1 回执：新增 0、27 条已到席、总数仍 80', arr5.counts.newly === 0 && arr5.counts.already === 27 && arr5.counts.totalArrived === 80, arr5.counts);

  // 旧 T2 回执再用一次：26 已到 + 1 仍拦截
  await page.click('.team-btn[data-team="T2"]');
  await page.waitForSelector('#receipt-code-input');
  await page.fill('#receipt-code-input', codeT2V1);
  await page.click('#receipt-lookup-form button[type="submit"]');
  await page.waitForSelector(`[data-receipt-code="${codeT2V1}"]`);
  await sleep(150);
  const [arr6Resp] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/api/arrivals') && r.request().method() === 'POST', { timeout: 15000 }),
    page.click(`[data-act="arrive-all"][data-code="${codeT2V1}"]`),
  ]);
  const arr6 = await arr6Resp.json();
  metrics.reuseT2Old = arr6;
  check('再次使用旧 T2 回执：仍不重复计数且更正条继续拦截', arr6.counts.newly === 0 && arr6.counts.already === 26 && arr6.counts.blockedChanged === 1 && arr6.counts.totalArrived === 80, arr6.counts);

  // ---- 台账（当前浏览器） ----
  await page.goto(`${BASE}/#/ledger`, { waitUntil: 'networkidle' });
  await page.waitForSelector('#ledger-stats', { timeout: 10000 });
  await sleep(300);
  const ledgerText = await page.$eval('#ledger-stats', (el) => el.innerText);
  await page.screenshot({ path: path.join(DIR_SHOT, 'ledger-final.png'), fullPage: true });
  check('台账页显示 80/80 到席', ledgerText.includes('80/80'), ledgerText);
  const ledgerBeforeRestart = await apiJson(`${BASE}/api/ledger`);
  check('台账 API：80 条唯一到席依据、4 张回执', ledgerBeforeRestart.json.totalArrived === 80 && ledgerBeforeRestart.json.distributions.length === 4 && ledgerBeforeRestart.json.arrivals.length === 80, { total: ledgerBeforeRestart.json.totalArrived, dist: ledgerBeforeRestart.json.distributions.length });

  // API 响应体泄漏总扫
  await Promise.allSettled(inflight);
  const apiLeaks = [];
  for (const b of apiBodies) { const h = leakHits(b.text); if (h.length) apiLeaks.push({ url: b.url, hits: h }); }
  metrics.apiLeakScan = { scannedBodies: apiBodies.length, leaks: apiLeaks };
  check('接待/回执/导入/到席 API 响应体无敏感特征', apiLeaks.length === 0, apiLeaks.slice(0, 5));

  await browser.close();
  browser = null;

  // ---- ⑪ 重启本机服务 + 全新浏览器上下文：重开仍可查 ----
  // 括号正则 server[.]js 可匹配目标 `server.js`，但不会匹配本命令行里的 `server[.]js` 字面量
  execSync(`pkill -f 'server[.]js' || true`);
  await sleep(1000);
  execSync(`nohup node ${ROOT}/server.js > ${ROOT}/logs/server-restart.log 2>&1 &`, { shell: '/bin/bash' });
  await waitHealth(20000);
  const ledgerAfter = await apiJson(`${BASE}/api/ledger`);
  check('服务重启后数据仍在：80 到席 / 4 回执 / 审计事件留存', ledgerAfter.json.totalArrived === 80 && ledgerAfter.json.distributions.length === 4 && ledgerAfter.json.events.length >= 15, { total: ledgerAfter.json.totalArrived, events: ledgerAfter.json.events.length });
  const oldReceiptAfter = await apiJson(`${BASE}/api/receipts/${codeT2V1}`);
  check('重启后旧回执仍可查实际领取版本(V1)与 27 条事项', oldReceiptAfter.status === 200 && oldReceiptAfter.json.receipt.versionSeq === 1 && oldReceiptAfter.json.receipt.itemCodes.length === 27);

  let browser2 = await launchBrowser();
  const ctx2 = await browser2.newContext({ viewport: { width: 1440, height: 1024 }, locale: 'zh-CN' });
  const page2 = await ctx2.newPage();
  await page2.goto(`${BASE}/#/ledger`, { waitUntil: 'networkidle' });
  await page2.waitForSelector('#ledger-stats', { timeout: 10000 });
  const reopenText = await page2.$eval('#ledger-stats', (el) => el.innerText);
  await page2.screenshot({ path: path.join(DIR_SHOT, 'ledger-reopen-after-restart.png'), fullPage: true });
  check('全新 Chrome 会话重开工作台可查领取与到席依据（80/80）', reopenText.includes('80/80'), reopenText);
  // 接待页重开后 T2 旧回执核对仍可用
  await page2.goto(`${BASE}/#/reception?code=${codeT2V1}`, { waitUntil: 'networkidle' });
  await page2.waitForSelector(`[data-receipt-code="${codeT2V1}"]`, { timeout: 10000 });
  check('重开后接待页可直接打开旧回执', await page2.$eval(`[data-receipt-code="${codeT2V1}"]`, (el, code) => el.textContent.includes(code), codeT2V1));
  await browser2.close();
  browser2 = null;

  // ---- PDF 检查（跨页表头/中文/泄漏/尺寸/渲染图） ----
  const pdfAbs = prints.map((p) => path.join(ROOT, p.file));
  try {
    execFileSync(PY, ['scripts/check_pdf.py', 'artifacts/pdf-check.json', ...pdfAbs], { cwd: ROOT, stdio: 'inherit' });
    metrics.pdfCheck = JSON.parse(fs.readFileSync(path.join(ART, 'pdf-check.json'), 'utf8'));
    check('三份打印 PDF 均 ≤2MiB', metrics.pdfCheck.allUnder2MiB);
    check('三份 PDF 跨页重复列标题且可读', metrics.pdfCheck.allHeadersRepeated && metrics.pdfCheck.allCjkReadable, metrics.pdfCheck.pdfs.map((p) => ({ name: p.name, pages: p.pageCount, header: p.headerRepeatedEveryPage })));
    check('三份 PDF 无敏感内容泄漏', metrics.pdfCheck.allLeakClean, metrics.pdfCheck.pdfs.flatMap((p) => p.leakHits));
  } catch (e) {
    check('PDF 检查脚本执行', false, String(e));
  }

  metrics.finishedAt = new Date().toISOString();
  metrics.failureCount = failures.length;
  fs.writeFileSync(path.join(ART, 'metrics.json'), JSON.stringify(metrics, null, 2), 'utf8');
  console.log('\n===== 走查完成 =====');
  console.log(`检查 ${checks.length} 项，失败 ${failures.length} 项`);
  if (failures.length) { console.log('失败项:', failures); process.exitCode = 1; }
} catch (e) {
  console.error('WALKTHROUGH_FATAL:', e);
  metrics.fatal = String(e && e.stack || e);
  metrics.finishedAt = new Date().toISOString();
  metrics.failureCount = failures.length + 1;
  fs.writeFileSync(path.join(ART, 'metrics.json'), JSON.stringify(metrics, null, 2), 'utf8');
  process.exitCode = 1;
} finally {
  if (browser2) await browser2.close().catch(() => {});
  if (browser) await browser.close().catch(() => {});
}
