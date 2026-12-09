/* 区图书馆接待排班工作台 —— 前端 SPA（原生 JS，无构建、无依赖） */
(function () {
  'use strict';
  const Parser = window.ScheduleParser;
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

  const api = async (url, opts = {}) => {
    const res = await fetch(url, {
      headers: { 'content-type': 'application/json' },
      ...opts,
      body: opts.body,
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
    if (!res.ok) {
      const err = new Error(data?.error?.message || `请求失败（${res.status}）`);
      err.status = res.status; err.code = data?.error?.code; err.detail = data?.error?.detail; err.data = data;
      throw err;
    }
    return data;
  };

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const nl2br = (s) => esc(s).replace(/\n/g, '<br>');

  // ---------------- Toast / Modal ----------------
  function toast(message, type = 'info', ms = 3600) {
    const host = $('#toast-host');
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = message;
    host.appendChild(el);
    setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .25s'; setTimeout(() => el.remove(), 260); }, ms);
  }
  function openRawModal(filename, rawHtml) {
    const root = $('#modal-root');
    root.innerHTML = `<div class="modal-mask">
      <div class="modal" role="dialog" aria-label="原稿预览">
        <div class="modal-head">
          <h3>馆员预览原稿 · ${esc(filename)}（含改稿备注/外站/内嵌，仅馆员可见）</h3>
          <button class="btn btn-sm" data-act="close-modal">关闭</button>
        </div>
        <div class="modal-body"><iframe title="部门日程原稿预览" sandbox="allow-same-origin"></iframe></div>
        <div class="modal-note">提示：原稿中的私有备注、外站去向与内嵌内容不会进入接待台、打印回执或复制文本。</div>
      </div></div>`;
    const frame = $('.modal-body iframe', root);
    frame.srcdoc = rawHtml;
    document.addEventListener('keydown', escClose);
  }
  function escClose(e) { if (e.key === 'Escape') closeModal(); }
  function closeModal() { $('#modal-root').innerHTML = ''; document.removeEventListener('keydown', escClose); }

  // ---------------- 路由与全局状态 ----------------
  const state = {
    teamId: localStorage.getItem('lb.team') || 'T1',
    selectedCode: null,          // 接待台当前调阅的回执
    verify: {},                   // code -> verify 结果
    panelResult: {},              // code -> 最近一次到席结果
    busy: false,
  };

  function parseHash() {
    const h = location.hash.replace(/^#/, '') || '/reception';
    const [path, qs] = h.split('?');
    const parts = path.split('/').filter(Boolean);
    return { name: parts[0] || 'reception', arg: parts[1] || null, query: new URLSearchParams(qs || '') };
  }
  function go(hash) { location.hash = hash; }

  function setActiveTab(name) {
    $$('.role-tabs .tab').forEach((t) => t.classList.toggle('active', t.dataset.route === name || (name === 'print' && t.dataset.route === 'reception')));
  }

  // ---------------- 通用片段 ----------------
  function statusBadge(code) {
    const map = {
      RECEIPT_NOT_FOUND: ['badge-red', '未发放/不存在'], TEAM_MISMATCH: ['badge-red', '跨组拒绝'],
    };
    return map[code] || ['badge-gray', code || ''];
  }

  function receiptMetaGrid(r) {
    return `<div class="rh-meta">
      <div class="mi"><div class="k">班组 / 区域</div><div class="v">${esc(r.teamName)} · ${esc(r.zone || '')}</div></div>
      <div class="mi"><div class="k">日程日期</div><div class="v mono">${esc(r.date || '—')}</div></div>
      <div class="mi"><div class="k">依据版本</div><div class="v">${esc(r.versionLabel)} <span class="muted mono">V${r.versionSeq}</span></div></div>
      <div class="mi"><div class="k">事项条数</div><div class="v">${r.itemCodes.length} 条</div></div>
      <div class="mi" style="grid-column:span 2"><div class="k">来源文件（实际领取版本）</div><div class="v" style="font-weight:600">${esc(r.filename)}</div></div>
      <div class="mi"><div class="k">发放时间</div><div class="v mono" style="font-size:12px">${esc(r.createdAtText || r.createdAt || '')}</div></div>
      <div class="mi"><div class="k">内容指纹</div><div class="v mono" style="font-size:11.5px">sha256:${esc((r.fingerprint || '').slice(0, 16))}…</div></div>
    </div>`;
  }

  function itemTableHtml(receipt, arrivals = {}, verifyData = null, opts = {}) {
    const verifyMap = new Map((verifyData?.items || []).map((i) => [i.code, i]));
    const totalCols = 5 + (opts.withCheck ? 1 : 0) + (opts.withActions ? 1 : 0);
    let lastSection = null;
    const rows = receipt.items.map((it) => {
      const v = verifyMap.get(it.code);
      const arrived = arrivals[it.code];
      const classes = [];
      if (v?.status === 'changed') classes.push('row-changed');
      if (arrived) classes.push('row-arrived');
      let sectionRow = '';
      if (it.sectionTitle && it.sectionTitle !== lastSection) {
        lastSection = it.sectionTitle;
        sectionRow = `<tr class="section-band"><td colspan="${totalCols}">▍${esc(it.sectionTitle)}</td></tr>`;
      }
      let statusCell;
      if (v?.status === 'changed') {
        const ch = v.changes?.venue;
        statusCell = `<span class="badge badge-gold">位置已更正</span>
          <div style="margin-top:4px" class="venue-old">${esc(v.snapshotVenue)}</div>
          <div class="venue-new">→ ${esc(v.currentVenue)}</div>
          ${verifyData?.latestReceiptCode ? `<button class="btn-link" data-act="use-new-receipt" data-code="${esc(verifyData.latestReceiptCode)}">改用新版回执 ${esc(verifyData.latestReceiptCode)} →</button>` : ''}`;
      } else if (v?.status === 'same') {
        statusCell = `<span class="badge badge-green">仍有效</span>`;
      } else if (arrived) {
        statusCell = `<span class="badge badge-green">已到席 ${esc((arrived.arrivedAtText || '').slice(11))}</span>`;
      } else {
        statusCell = `<span class="badge badge-gray">未登记</span>`;
      }
      const check = opts.withCheck ? `<td class="checkbox-cell"><input type="checkbox" class="item-check" value="${esc(it.code)}" ${arrived ? 'disabled' : ''}></td>` : '';
      const action = opts.withActions
        ? `<td>${arrived
            ? `<span class="muted mono" style="font-size:11px">依据<br>${esc(arrived.receiptCode)}</span>`
            : `<button class="btn btn-sm btn-green" data-act="arrive-one" data-code="${esc(receipt.code)}" data-item="${esc(it.code)}">登记到席</button>`}</td>`
        : '';
      const stationDetail = `<tr class="station-detail" id="station-${esc(it.code)}" hidden><td colspan="${totalCols}" style="background:#f8fafc">同站说明：${esc(it.sameStationText || '（原稿未提供同站说明）')}</td></tr>`;
      return `${sectionRow}
      <tr data-code="${esc(it.code)}" class="${classes.join(' ')}">
        ${check}
        <td class="code-cell">${esc(it.code)}</td>
        <td class="time">${esc(it.timeLabel)}</td>
        <td><div class="act-name">${it.nameHtml ? it.nameHtml : esc(it.name)}</div>${it.emphasis ? '<div class="muted" style="font-size:11px">含原稿强调</div>' : ''}
          <div class="svc">${esc(it.service)}</div>
          <button class="station-link" data-act="toggle-station" data-target="station-${esc(it.code)}">同站说明</button>
        </td>
        <td class="venue">${esc(it.venue)}</td>
        <td>${statusCell}</td>
        ${action}
      </tr>${stationDetail}`;
    }).join('');
    return `<div class="table-wrap"><table class="data">
      <thead><tr>
        ${opts.withCheck ? '<th style="width:34px">选</th>' : ''}
        <th style="width:64px">事项码</th><th style="width:96px">时间刻度</th>
        <th>活动事项 / 服务说明</th><th style="width:190px">到席位置</th>
        <th style="width:230px">状态 / 核对</th>
        ${opts.withActions ? '<th style="width:120px">到席登记</th>' : ''}
      </tr></thead>
      <tbody>${rows}</tbody>
    </table></div>`;
  }

  // ================= 馆员工作台 =================
  async function renderLibrarian() {
    setActiveTab('librarian');
    const view = $('#view');
    view.innerHTML = `<div class="empty-state"><div class="spinner dark"></div><p>正在读取本机台账…</p></div>`;
    const data = await api('/api/librarian/state');
    const versions = data.versions;
    const dists = data.distributions;
    view.innerHTML = `
      <div class="stat-grid">
        <div class="stat"><div class="num">${versions.length}</div><div class="lbl">已导入日程版本</div></div>
        <div class="stat"><div class="num">${dists.length}</div><div class="lbl">已发放交班回执</div></div>
        <div class="stat"><div class="num">${versions.reduce((n, v) => n + (v.parsed?.itemCount || 0), 0)}</div><div class="lbl">累计识别事项（含各版本）</div></div>
        <div class="stat"><div class="num">${data.events.length}</div><div class="lbl">操作事件记录</div></div>
      </div>

      <section class="card">
        <h2>① 导入部门日程原稿</h2>
        <p class="sub">支持部门报送的 HTML 日程：自动识别跨行日期、跨列班组表头、时间刻度与相邻合并标题；私有改稿备注、外站去向、内嵌内容仅留存在馆员原稿预览中。</p>
        <div class="grid-2">
          <label class="import-drop" for="import-file">
            <div class="big">📄 点击选择部门日程文件（.html / .htm）</div>
            <div class="muted" style="margin-top:6px">或把文件拖到此处；导入后可在下方预览原稿并发放班组</div>
            <input id="import-file" type="file" accept=".html,.htm,text/html">
          </label>
          <div>
            <div class="field">
              <label>随包示例原稿（本机 source 目录，与走查使用同一文件）</label>
              <div class="row">
                <button class="btn" data-act="load-sample" data-file="部门日程_2026-12-09_v1.html">载入 V1 原稿（80 条）</button>
                <button class="btn btn-gold" data-act="load-sample" data-file="部门日程_2026-12-09_v2_更正T2-13.html">载入 V2 更正稿（仅 T2-13 位置变更）</button>
              </div>
            </div>
            <div class="banner banner-info" style="margin-top:14px">
              解析规则：每条事项以 <code>data-code</code> 为稳定身份；同名活动（如两组都有“亲子绘本共读”）按码区分；
              合并标题行只作分区，不会把相邻事项串到一起。
            </div>
          </div>
        </div>
      </section>

      <section class="card">
        <h2>② 日程版本与班组发放</h2>
        <p class="sub">发放即生成可核对的交班回执（含该班组在该版本下的全部事项快照与指纹）。同一班组同一版本重复发放返回同一回执。</p>
        ${versions.length === 0 ? `<div class="empty-state"><div class="ico">🗂️</div>尚未导入任何日程，请先导入 V1 原稿。</div>` :
          versions.map((v) => `
          <div class="version-card" data-version-card="${esc(v.id)}">
            <div class="vc-head">
              <span class="vc-title">${esc(v.label)} <span class="badge badge-navy mono">${esc(v.version)}</span></span>
              <span class="badge badge-gray">${v.parsed?.itemCount || 0} 条事项</span>
              <span class="badge badge-gray">合并标题跳过 ${v.parsed?.bandTitlesSkipped || 0} 行</span>
              <span class="muted mono" style="margin-left:auto">${esc(v.importedAtText)}</span>
              <button class="btn btn-sm" data-act="preview-raw" data-id="${esc(v.id)}">预览原稿（含私有备注）</button>
            </div>
            <div class="kv-line">文件：<code>${esc(v.filename)}</code>　日程：<span class="mono">${esc(v.meta?.scheduleId || v.scheduleId)}</span>　日期：<span class="mono">${esc(v.date)}</span>　指纹：<code>${esc((v.sourceHash || '').slice(0, 16))}</code></div>
            ${(v.parsed?.warnings || []).length ? `<div class="banner banner-warn" style="margin-top:8px;padding:8px 12px">解析提示：${v.parsed.warnings.map(esc).join('；')}</div>` : ''}
            <div class="row" style="margin-top:10px">
              <span class="muted">发放给：</span>
              <select class="input" id="dist-team-${esc(v.id)}">${data.teams.map((t) => `<option value="${t.id}">${t.name}（${t.zone}）</option>`).join('')}</select>
              <button class="btn btn-primary" data-act="distribute" data-version="${esc(v.id)}">生成交班回执并发放</button>
              <span class="muted">发放后接待台即可凭回执调阅、打印、复制与办席</span>
            </div>
          </div>`).join('')}
      </section>

      <section class="card">
        <h2>③ 发放记录（回执台账）</h2>
        ${dists.length === 0 ? `<div class="empty-state">暂无发放记录</div>` : `
        <div class="table-wrap"><table class="data">
          <thead><tr><th>回执号</th><th>班组</th><th>依据版本/文件</th><th>发放时间</th><th>事项</th><th>打印/复制</th><th>操作</th></tr></thead>
          <tbody>${dists.map((r) => `<tr>
            <td class="code-cell">${esc(r.code)}</td>
            <td>${esc(r.teamName)}</td>
            <td>${esc(r.versionLabel)} <span class="muted">${esc(r.filename)}</span></td>
            <td class="mono" style="font-size:12px">${esc(r.createdAtText)}</td>
            <td>${r.itemCodes.length}</td>
            <td><span class="badge badge-blue">打印 ${r.printCount}</span> <span class="badge badge-gray">复制 ${r.copyCount}</span></td>
            <td><button class="btn btn-sm" data-act="open-receipt" data-code="${esc(r.code)}">在接待台打开</button></td>
          </tr>`).join('')}</tbody>
        </table></div>`}
      </section>`;

    $('#import-file').addEventListener('change', onImportFile);
    bindViewActions();
  }

  async function onImportFile(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      await importScheduleText(file.name, text);
    } catch (err) { toast(`读取文件失败：${err.message}`, 'err'); }
    e.target.value = '';
  }
  async function importScheduleText(filename, text) {
    let parsed;
    try { parsed = Parser.parseScheduleHtml(text); }
    catch (e) { toast(`原稿解析失败：${e.message}`, 'err', 6000); return; }
    if (!parsed.items.length) { toast('未从原稿识别到任何事项，请确认是含日程表格的 HTML', 'err', 6000); return; }
    toast(`解析完成：${parsed.items.length} 条事项 / ${parsed.teams.length} 班组 / 跳过 ${parsed.bandTitlesSkipped} 个合并标题行，正在导入…`, 'info', 2600);
    try {
      const r = await api('/api/import', { method: 'POST', body: JSON.stringify({ filename, rawHtml: text, parsed }) });
      toast(`已导入 ${r.version.label}（${r.version.filename}）`, 'ok');
      await renderLibrarian();
    } catch (e) { toast(`导入失败：${e.message}`, 'err', 6000); }
  }

  // ================= 接待台 =================
  async function renderReception(initialCode) {
    setActiveTab('reception');
    const view = $('#view');
    view.innerHTML = `<div class="empty-state"><div class="spinner dark"></div><p>正在读取接待材料…</p></div>`;
    let data;
    try { data = await api(`/api/reception/state?teamId=${state.teamId}`); }
    catch (e) { view.innerHTML = `<div class="card"><div class="banner banner-err">无法连接本机服务：${esc(e.message)}</div></div>`; return; }
    state.reception = data;

    const code = initialCode || state.selectedCode || data.receipts[0]?.code || null;
    state.selectedCode = code;

    view.innerHTML = `
      <section class="card no-print" style="padding:14px 18px">
        <div class="row" style="justify-content:space-between">
          <div class="team-switch" role="group" aria-label="选择接待班组">
            ${data.teams.map((t) => {
              const rs = data.receipts.filter((r) => r.teamId === t.id);
              const latestCount = rs[0]?.itemCodes.length || 0;
              return `<button class="team-btn ${t.id === state.teamId ? 'active' : ''}" data-act="team" data-team="${t.id}">
                ${esc(t.name)}<span class="cnt">${t.zone} · ${rs.length} 张回执 · 最新 ${latestCount} 条</span></button>`;
            }).join('')}
          </div>
          <form id="receipt-lookup-form" class="row" style="margin:0">
            <input class="input mono" id="receipt-code-input" placeholder="输入回执号，如 HB-20261209-T2-V1" style="width:300px" value="${esc(code || '')}">
            <button class="btn btn-primary" type="submit">调阅回执</button>
          </form>
        </div>
      </section>

      <div id="lookup-error"></div>
      <div id="receipt-panel"><div class="empty-state"><div class="spinner dark"></div><p>正在载入回执…</p></div></div>

      <section class="card no-print" id="my-receipts-card">
        <h2>本班组已领取的交班回执</h2>
        <p class="sub">回执对应实际发放的版本与事项快照；旧版回执在新版本更正后仍可核对，未变事项可一次性到席。</p>
        ${data.receipts.length === 0 ? `<div class="empty-state">本班组暂无已发放回执。请馆员先在「馆员工作台」导入日程并发放。</div>` :
          data.receipts.map((r) => `<div class="dist-row">
            <div><span class="code-cell">${esc(r.code)}</span> <span class="badge ${r.versionSeq >= 2 ? 'badge-gold' : 'badge-navy'}">${esc(r.versionLabel)}</span></div>
            <div>${esc(r.teamName)} · ${r.itemCodes.length} 条</div>
            <div class="muted" style="font-size:12px">${esc(r.filename)}</div>
            <div class="mono" style="font-size:12px">${esc(r.createdAtText)}</div>
            <div><button class="btn btn-sm ${r.code === code ? 'btn-primary' : ''}" data-act="open-receipt" data-code="${esc(r.code)}">${r.code === code ? '当前调阅' : '调阅'}</button></div>
          </div>`).join('')}
      </section>`;

    $('#receipt-lookup-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const c = $('#receipt-code-input').value.trim();
      if (!c) return;
      state.selectedCode = c.toUpperCase();
      history.replaceState(null, '', `#/reception?code=${encodeURIComponent(c.toUpperCase())}`);
      await loadReceiptPanel(c.toUpperCase());
    });

    if (code) await loadReceiptPanel(code);
  }

  async function loadReceiptPanel(code) {
    const panel = $('#receipt-panel');
    const errHost = $('#lookup-error');
    if (errHost) errHost.innerHTML = '';
    panel.innerHTML = `<div class="card"><div class="empty-state"><div class="spinner dark"></div><p>正在核对回执 ${esc(code)}…</p></div></div>`;
    let detail;
    try { detail = await api(`/api/receipts/${encodeURIComponent(code)}`); }
    catch (e) {
      panel.innerHTML = '';
      if (errHost) errHost.innerHTML = `<div class="banner banner-err"><strong>无法调阅该材料：</strong>${esc(e.message)}<br><span class="muted">只有工作台已发放的回执号才能调阅与办理到席；另一班组的回执请到对应班组接待台办理。</span></div>`;
      return;
    }
    const r = detail.receipt;
    const foreign = r.teamId !== state.teamId;
    const verifyData = state.verify[r.code] || null;
    const result = state.panelResult[r.code] || null;

    panel.innerHTML = `
      <section class="card" style="padding:0;overflow:hidden">
        <div class="receipt-head" style="margin:0;border:0;border-radius:0">
          <div class="rh-top">
            <div><div class="rh-title">接待班组交班回执 · 接待阅读页</div>
              <div style="font-size:12px;color:#c7d4e6;margin-top:3px">接待员仅可见已获准交流的场地、时间、服务说明与本班事项</div></div>
            <div class="receipt-code-big" data-receipt-code="${esc(r.code)}">${esc(r.code)}</div>
          </div>
          ${receiptMetaGrid(r)}
        </div>
        <div style="padding:14px 18px 18px">
          ${foreign ? `<div class="banner banner-err"><strong>跨组材料：</strong>该回执属于 <b>${esc(r.teamName)}（${esc(r.zone)}）</b>，当前接待台为 <b>${esc(state.reception.team.name)}</b>。可以查看回执身份，但不能在本组办理到席；请切换到对应班组，或使用本组回执。</div>` : ''}
          <div id="action-banner"></div>
          ${verifyData ? verifyBannerHtml(verifyData) : ''}
          <div class="row" style="margin:6px 0 12px">
            <button class="btn btn-gold" data-act="copy" data-code="${esc(r.code)}">📋 复制交班回执文本</button>
            <button class="btn btn-primary" data-act="print" data-code="${esc(r.code)}">🖨️ 打印交班回执（Chrome 另存 PDF）</button>
            <button class="btn" data-act="verify" data-code="${esc(r.code)}">🔍 与最新日程核对</button>
            <button class="btn btn-green" data-act="arrive-all" data-code="${esc(r.code)}" ${foreign ? 'disabled' : ''}>✅ 未变事项一次性到席</button>
            <button class="btn" data-act="arrive-selected" data-code="${esc(r.code)}" ${foreign ? 'disabled' : ''}>登记勾选事项</button>
            <span class="muted">共 ${r.items.length} 条；已到席 ${Object.keys(detail.arrivals || {}).length} 条</span>
          </div>
          ${itemTableHtml(r, detail.arrivals || {}, verifyData, { withCheck: !foreign, withActions: !foreign })}
        </div>
      </section>`;
    bindViewActions();
    if (result) renderActionResult(r.code, result);
  }

  function verifyBannerHtml(v) {
    const s = v.summary;
    if (s.changed > 0) {
      return `<div id="verify-panel" class="banner banner-warn" data-verify-summary>
        <strong>核对完成（依据 ${esc(v.receipt.code)} 所领 ${esc(v.receipt.versionLabel)}）：</strong>
        <span class="badge badge-green">仍有效 ${s.same}</span>
        <span class="badge badge-gold">到席位置已更正 ${s.changed}</span>
        <span class="badge badge-gray">缺失 ${s.missing}</span>
        <div style="margin-top:6px">已更正事项：${v.items.filter((i) => i.status === 'changed').map((i) => `<code>${esc(i.code)}</code> ${esc(i.name)}：${esc(i.snapshotVenue)} → <b>${esc(i.currentVenue)}</b>`).join('；')}</div>
        <div style="margin-top:4px">旧回执中未更正的事项可一次性办理到席；被更正的事项请改用 <button class="btn-link" data-act="use-new-receipt" data-code="${esc(v.latestReceiptCode)}">新版回执 ${esc(v.latestReceiptCode || '（未发放）')}</button> 办理。</div>
      </div>`;
    }
    return `<div id="verify-panel" class="banner banner-ok" data-verify-summary><strong>核对完成：</strong>回执 ${esc(v.receipt.code)} 与最新日程一致，${s.same} 条事项全部仍有效。</div>`;
  }

  function renderActionResult(code, res) {
    const host = $('#action-banner');
    if (!host) return;
    const parts = [];
    if (res.counts.newly) parts.push(`<span class="badge badge-green">本次新增到席 ${res.counts.newly}</span>`);
    if (res.counts.already) parts.push(`<span class="badge badge-gray">重复/已到席跳过 ${res.counts.already}</span>`);
    if (res.counts.blockedChanged) parts.push(`<span class="badge badge-gold">位置已更正拦截 ${res.counts.blockedChanged}</span>`);
    if (res.counts.blockedMissing) parts.push(`<span class="badge badge-red">缺失拦截 ${res.counts.blockedMissing}</span>`);
    host.innerHTML = `<div class="banner ${res.counts.newly ? 'banner-ok' : res.counts.blockedChanged ? 'banner-warn' : 'banner-info'}" style="margin-bottom:12px">
      <strong>办理结果：</strong>${parts.join(' ')}　<span class="muted">全馆累计到席 ${res.counts.totalArrived}/${res.counts.totalItems}</span>
      ${res.blockedChanged.length ? `<div style="margin-top:6px">以下事项不能用旧回执在旧位置办席：${res.blockedChanged.map((b) => `<code>${esc(b.code)}</code> ${esc(b.name)}（${esc(b.oldVenue)} → ${esc(b.newVenue)}）${b.latestReceiptCode ? `；<button class="btn-link" data-act="use-new-receipt" data-code="${esc(b.latestReceiptCode)}">用新回执 ${esc(b.latestReceiptCode)}</button>` : ''}`).join('；')}</div>` : ''}
    </div>`;
    bindViewActions();
  }

  async function doCopy(code) {
    try {
      const detail = await api(`/api/receipts/${encodeURIComponent(code)}`);
      const text = Parser.buildReceiptText(detail.receipt);
      let ok = false;
      try { await navigator.clipboard.writeText(text); ok = true; }
      catch {
        const ta = document.createElement('textarea');
        ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
        document.body.appendChild(ta); ta.focus(); ta.select();
        try { ok = document.execCommand('copy'); } catch { ok = false; }
        ta.remove();
      }
      if (!ok) { toast('复制失败：浏览器拒绝了剪贴板访问，请手动选择文本', 'err', 5000); return; }
      await api(`/api/receipts/${encodeURIComponent(code)}/action`, { method: 'POST', body: JSON.stringify({ kind: 'copied' }) });
      toast(`回执 ${code} 文本已复制（${new Blob([text]).size} 字节），可粘贴与接待页核对`, 'ok', 4200);
    } catch (e) { toast(`复制失败：${e.message}`, 'err'); }
  }

  async function doVerify(code) {
    toast('正在比对回执快照与最新日程…', 'info', 1500);
    try {
      const v = await api(`/api/receipts/${encodeURIComponent(code)}/verify`, { method: 'POST', body: '{}' });
      state.verify[code] = v;
      await loadReceiptPanel(code);
      toast(`核对完成：仍有效 ${v.summary.same}，已更正 ${v.summary.changed}`, v.summary.changed ? 'warn' : 'ok', 4200);
    } catch (e) { toast(`核对失败：${e.message}`, 'err', 5000); }
  }

  async function doArrive(code, itemCodes) {
    if (state.busy) return;
    state.busy = true;
    try {
      const res = await api('/api/arrivals', { method: 'POST', body: JSON.stringify({ teamId: state.teamId, receiptCode: code, itemCodes }) });
      state.panelResult[code] = res;
      toast(`到席办理完成：新增 ${res.counts.newly}，跳过已到席 ${res.counts.already}，更正拦截 ${res.counts.blockedChanged}`, res.counts.newly ? 'ok' : 'warn', 4200);
      await renderReception(code);
      if (state.verify[code]) { /* 重新核对以刷新状态 */ }
    } catch (e) {
      const host = $('#action-banner');
      if (host) host.innerHTML = `<div class="banner banner-err"><strong>到席办理被拒绝（${esc(e.code || 'ERROR')}）：</strong>${esc(e.message)}</div>`;
      toast(`办理被拒绝：${e.message}`, 'err', 6000);
    } finally { state.busy = false; }
  }

  // ================= 台账 =================
  async function renderLedger() {
    setActiveTab('ledger');
    const view = $('#view');
    view.innerHTML = `<div class="empty-state"><div class="spinner dark"></div><p>正在读取台账…</p></div>`;
    const d = await api('/api/ledger');
    view.innerHTML = `
      <div class="stat-grid" id="ledger-stats">
        <div class="stat"><div class="num">${d.versions.length}</div><div class="lbl">导入版本</div></div>
        <div class="stat"><div class="num">${d.distributions.length}</div><div class="lbl">领取回执</div></div>
        <div class="stat"><div class="num">${d.totalArrived}/80</div><div class="lbl">已登记到席（去重事项）</div></div>
        <div class="stat"><div class="num">${d.events.length}</div><div class="lbl">审计事件（最近）</div></div>
      </div>
      <section class="card">
        <h2>每次领取记录（哪版、哪条、给谁）</h2>
        <div class="table-wrap"><table class="data">
          <thead><tr><th>回执号</th><th>班组</th><th>版本</th><th>来源文件</th><th>发放时间</th><th>事项</th><th>指纹</th><th>打印/复制</th><th></th></tr></thead>
          <tbody>${d.distributions.map((r) => `<tr>
            <td class="code-cell">${esc(r.code)}</td><td>${esc(r.teamName)}</td>
            <td>${esc(r.versionLabel)} <span class="muted mono">V${r.versionSeq}</span></td>
            <td style="max-width:260px">${esc(r.filename)}</td>
            <td class="mono" style="font-size:12px">${esc(r.createdAtText)}</td>
            <td>${r.itemCodes.length}</td>
            <td class="mono" style="font-size:11px">${esc(r.fingerprint.slice(0, 10))}</td>
            <td>${r.printCount}/${r.copyCount}</td>
            <td><button class="btn btn-sm" data-act="open-receipt" data-code="${esc(r.code)}">核对回执</button></td>
          </tr>`).join('') || '<tr><td colspan="9" class="empty-state">暂无发放</td></tr>'}</tbody>
        </table></div>
      </section>
      <section class="card">
        <h2>每次到席依据（回执 + 事项 + 时间，重复使用不重复计数）</h2>
        <div class="table-wrap"><table class="data">
          <thead><tr><th>事项码</th><th>活动</th><th>班组</th><th>到席位置（办理时）</th><th>到席时间</th><th>依据回执</th><th>依据版本</th><th>操作员</th></tr></thead>
          <tbody>${d.arrivals.map((a) => `<tr>
            <td class="code-cell">${esc(a.code)}</td><td>${esc(a.name)}</td><td>${esc(a.teamName)}</td>
            <td class="venue">${esc(a.venueAtArrival)}</td>
            <td class="mono" style="font-size:12px">${esc(a.arrivedAtText)}</td>
            <td class="code-cell">${esc(a.receiptCode)}</td><td class="mono">V${a.versionSeq}</td><td>${esc(a.operator)}</td>
          </tr>`).join('') || '<tr><td colspan="8" class="empty-state">暂无到席记录</td></tr>'}</tbody>
        </table></div>
      </section>
      <section class="card">
        <h2>操作审计时间线</h2>
        <ul class="timeline">${d.events.map((e) => `<li><div class="t-at">${esc(e.at)}</div><div class="t-msg"><span class="badge badge-navy" style="margin-right:6px">${esc(e.type)}</span>${esc(e.message)}</div></li>`).join('')}</ul>
      </section>`;
    bindViewActions();
  }

  // ================= 打印回执页（独立路由，打印样式） =================
  async function renderPrint(code) {
    setActiveTab('print');
    const view = $('#view');
    view.innerHTML = `<div class="print-route"><div class="print-toolbar no-print"><div class="muted" style="margin-right:auto">打印视图：A4 横向，表头跨页重复；在 Chrome 中选择“另存为 PDF”。</div>
      <button class="btn btn-primary" data-act="print-dialog" data-code="${esc(code)}">调用浏览器打印 / 另存 PDF</button>
      <button class="btn" data-act="back-reception">返回接待台</button></div>
      <div class="print-sheet" id="print-sheet" data-print-ready="0"><div class="empty-state"><div class="spinner dark"></div><p>正在生成打印回执…</p></div></div></div>`;
    let detail;
    try { detail = await api(`/api/receipts/${encodeURIComponent(code)}`); }
    catch (e) { $('#print-sheet').innerHTML = `<div class="banner banner-err">回执不存在或未经发放：${esc(e.message)}</div>`; bindViewActions(); return; }
    const r = detail.receipt;
    const rows = r.items.map((it, idx) => {
      let section = '';
      return `<tr>
        <td class="col-idx">${idx + 1}</td>
        <td class="col-code">${esc(it.code)}</td>
        <td class="col-time">${esc(it.timeLabel)}</td>
        <td><b>${it.nameHtml ? it.nameHtml : esc(it.name)}</b><div style="margin-top:2px;color:#222">${esc(it.service)}</div>${it.sameStationText ? `<div style="margin-top:2px;color:#333">同站说明：${esc(it.sameStationText)}</div>` : ''}</td>
        <td class="col-venue">${esc(it.venue)}</td>
      </tr>`;
    });
    // 分区行插入
    const withSections = [];
    let last = null;
    r.items.forEach((it, idx) => {
      if (it.sectionTitle && it.sectionTitle !== last) {
        last = it.sectionTitle;
        withSections.push(`<tr class="print-section-row"><td colspan="5">▍${esc(it.sectionTitle)}</td></tr>`);
      }
      const row = rows[idx];
      withSections.push(row);
    });
    $('#print-sheet').innerHTML = `
      <div class="ps-title">
        <h1>区图书馆 · 接待班组交班回执</h1>
        <p>${esc(r.teamName)}（${esc(r.zone || '')}）　|　日程日期 ${esc(r.date)}　|　本回执共 ${r.items.length} 条事项</p>
      </div>
      <table class="print-meta">
        <tr><td class="k">回执号</td><td class="code-cell" style="font-size:14px">${esc(r.code)}</td>
          <td class="k">依据版本</td><td>${esc(r.versionLabel)}（V${r.versionSeq}）</td>
          <td class="k">发放时间</td><td class="mono">${esc(r.createdAtText)}</td></tr>
        <tr><td class="k">来源文件</td><td colspan="3">${esc(r.filename)}</td>
          <td class="k">指纹</td><td class="mono">sha256:${esc(r.fingerprint)}</td></tr>
      </table>
      <table class="print-table">
        <thead><tr>
          <th class="col-idx">序</th><th class="col-code">事项码</th><th class="col-time">时间刻度</th>
          <th>活动事项 / 服务说明 / 同站说明</th><th class="col-venue">到席位置</th>
        </tr></thead>
        <tbody>${withSections.join('')}</tbody>
      </table>
      <div class="print-foot">
        <span>核对：凭回执号可在工作台查询该班组实际领取的版本与事项；跨组/未发放材料不得办席；同一回执重复使用不重复计数。</span>
        <span class="mono">${esc(r.code)} · 第 <span class="pg">?</span> 页 / 共 <span class="pg">?</span> 页（Chrome 页眉页脚或表头跨页重复）</span>
      </div>
      <div class="print-foot"><span>本件仅含获准交流信息；外站去向、内嵌内容与馆员私有备注不列入。打印后如单条位置更正，旧回执该条以工作台核对结果为准。</span></div>`;
    bindViewActions();
    // 等字体与布局稳定后标记 ready，供自动化取 PDF
    try { await document.fonts.ready; } catch {}
    requestAnimationFrame(() => requestAnimationFrame(() => { const s = $('#print-sheet'); if (s) s.setAttribute('data-print-ready', '1'); }));
  }

  // ---------------- 事件委托 ----------------
  function bindViewActions() {
    // 委托只绑定一次到 document
  }
  document.addEventListener('click', async (e) => {
    const modalMask = e.target.closest('[data-act="close-modal"]');
    if (modalMask) { closeModal(); if (e.target.classList.contains('modal-mask')) return; }
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const act = btn.dataset.act;
    try {
      switch (act) {
        case 'close-modal': closeModal(); break;
        case 'load-sample': {
          const name = btn.dataset.file;
          toast(`正在读取随包原稿 ${name}…`, 'info', 1500);
          const res = await fetch(`/source/${encodeURIComponent(name)}`);
          if (!res.ok) throw new Error(`示例文件读取失败 ${res.status}`);
          await importScheduleText(name, await res.text());
          break;
        }
        case 'preview-raw': {
          const d = await api(`/api/versions/${encodeURIComponent(btn.dataset.id)}/raw`);
          openRawModal(d.filename, d.rawHtml);
          break;
        }
        case 'distribute': {
          const vid = btn.dataset.version;
          const teamSel = $(`#dist-team-${vid}`);
          const teamId = teamSel ? teamSel.value : state.teamId;
          btn.disabled = true; const old = btn.textContent; btn.innerHTML = '<span class="spinner dark"></span> 发放中…';
          try {
            const r = await api('/api/distribute', { method: 'POST', body: JSON.stringify({ versionId: vid, teamId }) });
            toast(`${r.duplicated ? '该回执已存在：' : '已发放：'}${r.receipt.code}（${r.receipt.teamName}，${r.receipt.itemCodes.length} 条）`, 'ok', 5200);
            await renderLibrarian();
          } catch (err) { toast(`发放失败：${err.message}`, 'err', 5000); btn.disabled = false; btn.textContent = old; }
          break;
        }
        case 'team': {
          state.teamId = btn.dataset.team; localStorage.setItem('lb.team', state.teamId);
          state.selectedCode = null;
          history.replaceState(null, '', '#/reception');
          await renderReception();
          break;
        }
        case 'open-receipt': {
          const code = btn.dataset.code;
          state.selectedCode = code;
          go(`#/reception?code=${encodeURIComponent(code)}`);
          break;
        }
        case 'use-new-receipt': {
          const code = btn.dataset.code;
          if (!code) { toast('新版回执尚未发放，请馆员先发放更正版本', 'warn'); break; }
          state.selectedCode = code;
          delete state.verify[code];
          go(`#/reception?code=${encodeURIComponent(code)}`);
          break;
        }
        case 'copy': await doCopy(btn.dataset.code); break;
        case 'print': go(`#/print/${encodeURIComponent(btn.dataset.code)}`); break;
        case 'verify': await doVerify(btn.dataset.code); break;
        case 'arrive-all': await doArrive(btn.dataset.code); break;
        case 'arrive-one': await doArrive(btn.dataset.code, [btn.dataset.item]); break;
        case 'arrive-selected': {
          const codes = $$('.item-check:checked').map((c) => c.value);
          if (!codes.length) { toast('请先勾选要登记的事项', 'warn'); break; }
          await doArrive(btn.dataset.code, codes);
          break;
        }
        case 'toggle-station': {
          const row = document.getElementById(btn.dataset.target);
          if (row) row.hidden = !row.hidden;
          break;
        }
        case 'print-dialog': {
          const code = btn.dataset.code;
          try { await api(`/api/receipts/${encodeURIComponent(code)}/action`, { method: 'POST', body: JSON.stringify({ kind: 'printed' }) }); } catch {}
          window.print();
          break;
        }
        case 'back-reception': go('#/reception'); break;
      }
    } catch (err) {
      toast(`操作失败：${err.message}`, 'err', 5000);
    }
  });
  // 点击遮罩空白关闭 modal
  document.addEventListener('click', (e) => { if (e.target.classList?.contains('modal-mask')) closeModal(); });

  // 顶部标签
  $$('.role-tabs .tab').forEach((t) => t.addEventListener('click', () => go(`#/${t.dataset.route}`)));

  // 时钟与健康
  function tick() { const el = $('#clock'); if (el) el.textContent = new Date().toLocaleString('zh-CN', { hour12: false }); }
  setInterval(tick, 1000); tick();
  async function health() {
    try { await api('/api/health'); const d = $('#conn-dot'); d?.classList.add('ok'); d?.classList.remove('bad'); }
    catch { const d = $('#conn-dot'); d?.classList.add('bad'); d?.classList.remove('ok'); }
  }
  setInterval(health, 15000); health();

  // 拖放导入
  document.addEventListener('dragover', (e) => { const dz = e.target.closest?.('.import-drop'); if (dz) { e.preventDefault(); dz.classList.add('drag'); } });
  document.addEventListener('dragleave', (e) => { const dz = e.target.closest?.('.import-drop'); if (dz) dz.classList.remove('drag'); });
  document.addEventListener('drop', async (e) => {
    const dz = e.target.closest?.('.import-drop');
    if (!dz) return;
    e.preventDefault(); dz.classList.remove('drag');
    const file = e.dataTransfer.files?.[0];
    if (file) await importScheduleText(file.name, await file.text());
  });

  // ---------------- 路由入口 ----------------
  async function route() {
    const h = parseHash();
    closeModal();
    if (h.name === 'librarian') return renderLibrarian();
    if (h.name === 'ledger') return renderLedger();
    if (h.name === 'print' && h.arg) return renderPrint(decodeURIComponent(h.arg));
    return renderReception(h.query.get('code') ? decodeURIComponent(h.query.get('code')) : null);
  }
  window.addEventListener('hashchange', route);
  if (!location.hash) location.hash = '#/reception';
  route();
})();
