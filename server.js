/*
 * 区图书馆接待排班工作台 —— 本机零依赖服务
 * 启动: node server.js  (默认 127.0.0.1:4173，可用 PORT 覆盖)
 * 数据: data/workbench.json（原子写入，重开可查每次领取与到席依据）
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT, 'public');
const SOURCE_DIR = path.join(ROOT, 'source');
const DATA_DIR = path.join(ROOT, 'data');
const DB_FILE = process.env.DB_FILE || path.join(DATA_DIR, 'workbench.json');
const PORT = Number(process.env.PORT || 4173);
const HOST = process.env.HOST || '127.0.0.1';

const OPERATOR_LIBRARIAN = '馆员·林岚';
const OPERATOR_RECEPTION = '接待值班台';

const TEAMS = [
  { id: 'T1', name: '接待一组', zone: '东门接待区' },
  { id: 'T2', name: '接待二组', zone: '少儿阅览区' },
  { id: 'T3', name: '接待三组', zone: '二层综合区' },
];

// ---------------- 持久化 ----------------
function freshDb() {
  return {
    schema: 1,
    createdAt: new Date().toISOString(),
    teams: TEAMS,
    versions: [],
    distributions: [],
    arrivals: {},
    events: [],
    seq: { event: 0 },
  };
}

let db;
function loadDb() {
  try {
    const raw = fs.readFileSync(DB_FILE, 'utf8');
    db = JSON.parse(raw);
    db.arrivals ||= {};
    db.events ||= [];
    db.versions ||= [];
    db.distributions ||= [];
    db.seq ||= { event: 0 };
    return;
  } catch {
    db = freshDb();
    saveDb();
  }
}
let saveTimer = null;
function saveDb() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${DB_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2), 'utf8');
  fs.renameSync(tmp, DB_FILE);
}
function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveDb, 80);
}
function logEvent(type, message, meta = {}) {
  db.seq.event += 1;
  db.events.push({ id: `EV-${String(db.seq.event).padStart(4, '0')}`, at: new Date().toISOString(), type, message, meta });
  if (db.events.length > 1000) db.events.splice(0, db.events.length - 1000);
  scheduleSave();
}

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const nowText = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};
const iso = () => new Date().toISOString();

// 事项获准字段的稳定指纹（私有/外站/内嵌根本不进入此结构）
function itemHash(it) {
  const approved = {
    code: it.code, teamId: it.teamId, date: it.date, slotSeq: it.slotSeq,
    timeLabel: it.timeLabel, sectionTitle: it.sectionTitle, name: it.name,
    emphasis: !!it.emphasis, service: it.service, venue: it.venue,
    sameStationText: it.sameStationText,
  };
  return sha256(JSON.stringify(approved));
}
function receiptFingerprint(items) {
  return sha256(items.map((i) => `${i.code}:${i.hash}`).join('|'));
}

function publicVersion(v) {
  const { rawHtml, ...rest } = v;
  return rest;
}
function safeReceipt(r) {
  // 回执本身只含获准快照字段；显式剔除任何意外私有键
  return {
    id: r.id, code: r.code, teamId: r.teamId, teamName: r.teamName, zone: r.zone,
    scheduleId: r.scheduleId, date: r.date, versionId: r.versionId, versionSeq: r.versionSeq,
    versionLabel: r.versionLabel, filename: r.filename, createdAt: r.createdAt,
    createdAtText: r.createdAtText, operator: r.operator, itemCodes: r.itemCodes,
    items: r.items, fingerprint: r.fingerprint, printCount: r.printCount || 0,
    copyCount: r.copyCount || 0, lastPrintAt: r.lastPrintAt || null, lastCopyAt: r.lastCopyAt || null,
  };
}

function findReceipt(code) {
  const norm = String(code || '').trim().toUpperCase();
  return db.distributions.find((r) => r.code.toUpperCase() === norm) || null;
}
function latestVersion(scheduleId) {
  return db.versions
    .filter((v) => (v.scheduleId || v.meta?.scheduleId) === scheduleId)
    .sort((a, b) => (b.seq - a.seq) || (b.importedAt.localeCompare(a.importedAt)))[0] || null;
}

// ---------------- HTTP 工具 ----------------
function sendJson(res, status, obj, headers = {}) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...headers,
  });
  res.end(body);
}
function sendError(res, status, code, message, extra = {}) {
  sendJson(res, status, { error: { code, message, ...extra } });
}
function readBody(req, limit = 8 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('BODY_TOO_LARGE')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch (e) { reject(new Error('BAD_JSON')); }
    });
    req.on('error', reject);
  });
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.pdf': 'application/pdf', '.txt': 'text/plain; charset=utf-8',
  '.ico': 'image/x-icon',
};
function serveStatic(res, baseDir, relPath, { cache = 'no-cache' } = {}) {
  const resolvedBase = path.resolve(baseDir);
  const target = path.resolve(resolvedBase, relPath);
  if (!target.startsWith(resolvedBase + path.sep) && target !== resolvedBase) {
    sendError(res, 403, 'FORBIDDEN', '路径越界'); return;
  }
  fs.readFile(target, (err, data) => {
    if (err) { sendError(res, 404, 'NOT_FOUND', `文件不存在: ${relPath}`); return; }
    res.writeHead(200, {
      'content-type': MIME[path.extname(target).toLowerCase()] || 'application/octet-stream',
      'cache-control': cache, 'x-content-type-options': 'nosniff',
    });
    res.end(data);
  });
}

// ---------------- 业务处理 ----------------
function handleImport(body) {
  const { filename = '部门日程.html', rawHtml, parsed } = body || {};
  if (!rawHtml || typeof rawHtml !== 'string') throw Object.assign(new Error('缺少 rawHtml'), { status: 400, code: 'NO_RAW' });
  if (!parsed || !Array.isArray(parsed.items) || parsed.items.length === 0) {
    throw Object.assign(new Error('解析结果为空：未识别到日程事项'), { status: 400, code: 'PARSE_EMPTY' });
  }
  const meta = parsed.meta || {};
  const seq = Number.parseInt(String(meta.version || 'v1').replace(/\D/g, ''), 10) || db.versions.length + 1;
  const items = parsed.items.map((it) => ({ ...it, hash: itemHash(it) }));
  const version = {
    id: `VER-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`,
    scheduleId: meta.scheduleId || 'SCH-UNKNOWN',
    date: meta.date || '',
    seq,
    version: meta.version || `v${seq}`,
    label: seq >= 2 ? `第${['一', '二', '三', '四', '五'][seq - 1] || seq}版` : '第一版',
    filename,
    importedAt: iso(),
    importedAtText: nowText(),
    operator: OPERATOR_LIBRARIAN,
    sourceHash: sha256(rawHtml),
    rawHtml,
    parsed: {
      meta, teams: parsed.teams || TEAMS, sections: parsed.sections || [],
      warnings: parsed.warnings || [], bandTitlesSkipped: parsed.bandTitlesSkipped || 0,
      itemCount: items.length,
    },
    items,
  };
  db.versions.push(version);
  logEvent('import', `导入日程原稿《${filename}》：识别 ${items.length} 条事项、${(parsed.teams || TEAMS).length} 个班组、跳过 ${version.parsed.bandTitlesSkipped} 个合并标题行`, {
    versionId: version.id, seq, itemCount: items.length, filename, sourceHash: version.sourceHash.slice(0, 12),
  });
  saveDb();
  return { version: publicVersion(version) };
}

function handleDistribute(body) {
  const { versionId, teamId, operator = OPERATOR_LIBRARIAN } = body || {};
  const version = db.versions.find((v) => v.id === versionId);
  if (!version) throw Object.assign(new Error('版本不存在'), { status: 404, code: 'VERSION_NOT_FOUND' });
  const team = db.teams.find((t) => t.id === teamId);
  if (!team) throw Object.assign(new Error('班组不存在'), { status: 400, code: 'TEAM_NOT_FOUND' });
  const items = version.items.filter((i) => i.teamId === teamId);
  if (items.length === 0) throw Object.assign(new Error(`该版本中没有 ${team.name} 的事项`), { status: 400, code: 'NO_TEAM_ITEMS' });

  const dateCompact = (version.date || '').replaceAll('-', '') || 'NODATE';
  const code = `HB-${dateCompact}-${teamId}-V${version.seq}`;
  const existing = db.distributions.find((r) => r.code === code);
  if (existing) return { receipt: safeReceipt(existing), duplicated: true };

  const receipt = {
    id: `RCP-${crypto.randomBytes(6).toString('hex')}`,
    code,
    teamId: team.id, teamName: team.name, zone: team.zone,
    scheduleId: version.scheduleId, date: version.date,
    versionId: version.id, versionSeq: version.seq, versionLabel: version.label,
    filename: version.filename,
    createdAt: iso(), createdAtText: nowText(), operator,
    itemCodes: items.map((i) => i.code),
    items: items.map(({ hash, ...rest }) => ({ ...rest, hash })),
    fingerprint: receiptFingerprint(items),
    printCount: 0, copyCount: 0, lastPrintAt: null, lastCopyAt: null,
  };
  db.distributions.push(receipt);
  logEvent('distribute', `向${team.name}发放 ${version.label}（${version.filename}）：回执 ${code}，共 ${items.length} 条事项`, {
    receiptCode: code, teamId, versionId: version.id, itemCount: items.length, fingerprint: receipt.fingerprint.slice(0, 12),
  });
  saveDb();
  return { receipt: safeReceipt(receipt), duplicated: false };
}

function diffItem(snap, cur) {
  const fields = ['timeLabel', 'sectionTitle', 'name', 'service', 'venue', 'sameStationText'];
  const changes = {};
  for (const f of fields) if ((snap[f] || '') !== (cur[f] || '')) changes[f] = { from: snap[f] || '', to: cur[f] || '' };
  return changes;
}

function handleVerify(code) {
  const receipt = findReceipt(code);
  if (!receipt) throw Object.assign(new Error('回执不存在或材料未经发放'), { status: 404, code: 'RECEIPT_NOT_FOUND' });
  const latest = latestVersion(receipt.scheduleId);
  const items = receipt.items.map((snap) => {
    const cur = latest ? latest.items.find((i) => i.code === snap.code) : null;
    let status = 'same';
    let changes = {};
    if (!cur) status = 'missing';
    else if (cur.hash !== snap.hash) { status = 'changed'; changes = diffItem(snap, cur); }
    return {
      code: snap.code, teamId: snap.teamId, name: snap.name, timeLabel: snap.timeLabel,
      sectionTitle: snap.sectionTitle, snapshotVenue: snap.venue, currentVenue: cur ? cur.venue : null,
      status, changes,
      arrived: !!db.arrivals[snap.code],
      arrivalReceiptCode: db.arrivals[snap.code]?.receiptCode || null,
    };
  });
  const summary = { same: 0, changed: 0, missing: 0, arrived: 0 };
  for (const i of items) { summary[i.status] += 1; if (i.arrived) summary.arrived += 1; }
  const latestReceipt = latest
    ? db.distributions.filter((r) => r.teamId === receipt.teamId && r.versionId === latest.id)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] || null
    : null;
  logEvent('verify', `核对回执 ${receipt.code}：仍有效 ${summary.same}，已更正 ${summary.changed}，缺失 ${summary.missing}`, {
    receiptCode: receipt.code, summary,
  });
  saveDb();
  return {
    receipt: safeReceipt(receipt),
    latestVersion: latest ? publicVersion(latest) : null,
    latestReceiptCode: latestReceipt ? latestReceipt.code : null,
    items, summary,
    verifiedAt: iso(), verifiedAtText: nowText(),
  };
}

function handleArrivals(body) {
  const { teamId, receiptCode, itemCodes, operator = OPERATOR_RECEPTION } = body || {};
  const receipt = findReceipt(receiptCode);
  if (!receipt) {
    throw Object.assign(new Error('回执号无效：该材料未经工作台发放，不能办理到席'), { status: 404, code: 'RECEIPT_NOT_FOUND' });
  }
  if (!teamId || receipt.teamId !== teamId) {
    throw Object.assign(new Error(`跨组办理被拒绝：回执 ${receipt.code} 属于${receipt.teamName}，当前接待台为${db.teams.find((t) => t.id === teamId)?.name || '未知班组'}`), {
      status: 403, code: 'TEAM_MISMATCH',
      detail: { receiptTeamId: receipt.teamId, receiptTeamName: receipt.teamName, currentTeamId: teamId || null },
    });
  }
  const latest = latestVersion(receipt.scheduleId);
  const targets = Array.isArray(itemCodes) && itemCodes.length
    ? receipt.items.filter((i) => itemCodes.includes(i.code))
    : receipt.items;
  if (Array.isArray(itemCodes) && itemCodes.length && targets.length !== itemCodes.length) {
    throw Object.assign(new Error('部分事项不在该回执快照中'), { status: 400, code: 'ITEM_NOT_IN_RECEIPT' });
  }

  const result = { newlyArrived: [], alreadyArrived: [], blockedChanged: [], blockedMissing: [] };
  for (const snap of targets) {
    const cur = latest ? latest.items.find((i) => i.code === snap.code) : null;
    if (!cur) { result.blockedMissing.push({ code: snap.code, name: snap.name }); continue; }
    if (cur.hash !== snap.hash) {
      const changes = diffItem(snap, cur);
      const newReceipt = db.distributions.filter((r) => r.teamId === receipt.teamId && r.versionId === latest.id)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
      result.blockedChanged.push({
        code: snap.code, name: snap.name, oldVenue: snap.venue, newVenue: cur.venue,
        changes, latestReceiptCode: newReceipt ? newReceipt.code : null,
      });
      continue;
    }
    const existing = db.arrivals[snap.code];
    if (existing) { result.alreadyArrived.push({ code: snap.code, arrival: existing }); continue; }
    const rec = {
      code: snap.code, teamId: receipt.teamId, teamName: receipt.teamName, name: snap.name,
      venueAtArrival: snap.venue, timeLabel: snap.timeLabel, sectionTitle: snap.sectionTitle,
      arrivedAt: iso(), arrivedAtText: nowText(),
      receiptCode: receipt.code, receiptId: receipt.id, versionSeq: receipt.versionSeq,
      operator,
    };
    db.arrivals[snap.code] = rec;
    result.newlyArrived.push(rec);
  }

  const totalArrived = Object.keys(db.arrivals).length;
  const countNew = result.newlyArrived.length;
  if (countNew > 0) {
    logEvent('arrival', `凭回执 ${receipt.code} 办理到席：新增 ${countNew} 条（重复 ${result.alreadyArrived.length}，位置已更正拦截 ${result.blockedChanged.length}）`, {
      receiptCode: receipt.code, teamId, newly: countNew, already: result.alreadyArrived.length,
      blocked: result.blockedChanged.map((b) => b.code),
    });
  } else {
    logEvent('arrival-duplicate', `重复使用回执 ${receipt.code} 尝试办理：未新增到席（已到席 ${result.alreadyArrived.length}，拦截 ${result.blockedChanged.length}）`, {
      receiptCode: receipt.code, teamId,
    });
  }
  saveDb();
  return {
    ok: true, receiptCode: receipt.code, teamId,
    newlyArrived: result.newlyArrived, alreadyArrived: result.alreadyArrived,
    blockedChanged: result.blockedChanged, blockedMissing: result.blockedMissing,
    counts: {
      newly: countNew, already: result.alreadyArrived.length,
      blockedChanged: result.blockedChanged.length, blockedMissing: result.blockedMissing.length,
      totalArrived, totalItems: db.versions.at(-1)?.items.length || 80,
    },
  };
}

function handleAction(code, kind) {
  const receipt = findReceipt(code);
  if (!receipt) throw Object.assign(new Error('回执不存在'), { status: 404, code: 'RECEIPT_NOT_FOUND' });
  if (kind === 'printed') { receipt.printCount += 1; receipt.lastPrintAt = iso(); logEvent('print', `打印回执 ${code}（第 ${receipt.printCount} 次）`, { receiptCode: code, printCount: receipt.printCount }); }
  else if (kind === 'copied') { receipt.copyCount += 1; receipt.lastCopyAt = iso(); logEvent('copy', `复制回执 ${code} 文本（第 ${receipt.copyCount} 次）`, { receiptCode: code, copyCount: receipt.copyCount }); }
  else throw Object.assign(new Error('未知动作'), { status: 400, code: 'BAD_ACTION' });
  saveDb();
  return { receipt: safeReceipt(receipt) };
}

// ---------------- 路由 ----------------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${HOST}:${PORT}`);
  const p = decodeURIComponent(url.pathname);
  const method = req.method;
  const query = url.searchParams;

  try {
    if (p === '/api/health' && method === 'GET') return sendJson(res, 200, { ok: true, time: iso(), db: DB_FILE });

    if (p === '/api/bootstrap' && method === 'GET') {
      return sendJson(res, 200, {
        teams: db.teams, serverTime: iso(),
        counts: { versions: db.versions.length, distributions: db.distributions.length, arrivals: Object.keys(db.arrivals).length },
      });
    }

    if (p === '/api/librarian/state' && method === 'GET') {
      return sendJson(res, 200, {
        teams: db.teams,
        versions: db.versions.map(publicVersion).sort((a, b) => b.importedAt.localeCompare(a.importedAt)),
        distributions: db.distributions.map(safeReceipt).sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
        events: [...db.events].reverse().slice(0, 200),
      });
    }

    const rawMatch = p.match(/^\/api\/versions\/([^/]+)\/raw$/);
    if (rawMatch && method === 'GET') {
      const v = db.versions.find((x) => x.id === rawMatch[1]);
      if (!v) return sendError(res, 404, 'VERSION_NOT_FOUND', '版本不存在');
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(JSON.stringify({ id: v.id, filename: v.filename, rawHtml: v.rawHtml }));
    }

    if (p === '/api/reception/state' && method === 'GET') {
      const teamId = query.get('teamId') || 'T1';
      const team = db.teams.find((t) => t.id === teamId);
      if (!team) return sendError(res, 400, 'TEAM_NOT_FOUND', '班组不存在');
      return sendJson(res, 200, {
        team, teams: db.teams,
        receipts: db.distributions.filter((r) => r.teamId === teamId).map(safeReceipt)
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
        arrivals: Object.fromEntries(Object.entries(db.arrivals).filter(([, a]) => a.teamId === teamId)),
        counts: { teamArrivals: Object.values(db.arrivals).filter((a) => a.teamId === teamId).length },
      });
    }

    const receiptMatch = p.match(/^\/api\/receipts\/([^/]+)$/);
    if (receiptMatch && method === 'GET') {
      const r = findReceipt(receiptMatch[1]);
      if (!r) return sendError(res, 404, 'RECEIPT_NOT_FOUND', '回执不存在或材料未经发放');
      const arrivals = {};
      for (const code of r.itemCodes) if (db.arrivals[code]) arrivals[code] = db.arrivals[code];
      return sendJson(res, 200, { receipt: safeReceipt(r), arrivals });
    }

    const verifyMatch = p.match(/^\/api\/receipts\/([^/]+)\/verify$/);
    if (verifyMatch && method === 'POST') {
      const body = await readBody(req);
      return sendJson(res, 200, handleVerify(verifyMatch[1], body));
    }

    const actionMatch = p.match(/^\/api\/receipts\/([^/]+)\/action$/);
    if (actionMatch && method === 'POST') {
      const body = await readBody(req);
      return sendJson(res, 200, handleAction(actionMatch[1], body.kind));
    }

    if (p === '/api/import' && method === 'POST') {
      const body = await readBody(req);
      return sendJson(res, 200, handleImport(body));
    }
    if (p === '/api/distribute' && method === 'POST') {
      const body = await readBody(req);
      return sendJson(res, 200, handleDistribute(body));
    }
    if (p === '/api/arrivals' && method === 'POST') {
      const body = await readBody(req);
      return sendJson(res, 200, handleArrivals(body));
    }
    if (p === '/api/ledger' && method === 'GET') {
      return sendJson(res, 200, {
        teams: db.teams,
        versions: db.versions.map(publicVersion).sort((a, b) => a.importedAt.localeCompare(b.importedAt)),
        distributions: db.distributions.map(safeReceipt).sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
        arrivals: Object.values(db.arrivals).sort((a, b) => a.arrivedAt.localeCompare(b.arrivedAt)),
        events: [...db.events].reverse().slice(0, 300),
        totalArrived: Object.keys(db.arrivals).length,
      });
    }
    if (p === '/api/reset' && method === 'POST') {
      db = freshDb(); saveDb();
      return sendJson(res, 200, { ok: true });
    }

    // ---- 静态资源 ----
    if (p === '/' || p === '/index.html') return serveStatic(res, PUBLIC_DIR, 'index.html');
    if (p.startsWith('/source/')) return serveStatic(res, SOURCE_DIR, p.slice('/source/'.length), { cache: 'no-cache' });
    if (p.startsWith('/')) return serveStatic(res, PUBLIC_DIR, p.slice(1));

    sendError(res, 404, 'NOT_FOUND', '未找到路径');
  } catch (e) {
    if (e.message === 'BODY_TOO_LARGE') return sendError(res, 413, 'BODY_TOO_LARGE', '请求体过大');
    if (e.message === 'BAD_JSON') return sendError(res, 400, 'BAD_JSON', '请求体不是合法 JSON');
    const status = e.status || 500;
    if (status >= 500) console.error('[server-error]', e);
    return sendError(res, status, e.code || 'INTERNAL', e.message || '服务器错误', e.detail || {});
  }
});

loadDb();
server.listen(PORT, HOST, () => {
  console.log(`[workbench] 区图书馆接待排班工作台已启动: http://${HOST}:${PORT}/`);
  console.log(`[workbench] 数据文件: ${DB_FILE}`);
});
