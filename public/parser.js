/*
 * ScheduleParser —— 部门日程原稿解析（浏览器内 DOMParser，保留真实行列合并语义）
 *
 * 处理：
 *  - 跨行日期单元格(rowspan)：按网格占位映射到每一行
 *  - 跨列班组表头(colspan)：建立 列 -> {teamId, field} 映射
 *  - 时间刻度行、相邻合并标题行(band)：合并标题只作分区，绝不生成事项、不与邻行串并
 *  - 每条 .act 以 data-code 为稳定身份；同名不同码视为两条事项
 *  - 保留合法强调(<strong>/<em>)与同站说明锚点文本
 *  - 私有备注 / 外站链接 / iframe/object 内嵌内容 不进入任何接待投影
 *
 * 同时提供 buildReceiptText()：由服务端下发的“回执快照”生成复制文本（只取获准字段）。
 */
(function () {
  'use strict';

  const ALLOWED_INLINE = new Set(['STRONG', 'B', 'EM', 'I', 'SPAN']);

  function normalizeText(s) {
    return (s || '').replace(/ /g, ' ').replace(/\s+/g, ' ').trim();
  }

  // 把一段 HTML 内联内容收敛为“仅强调标签”的安全 HTML 与纯文本
  function safeInline(htmlOrNode) {
    const host = document.createElement('div');
    if (typeof htmlOrNode === 'string') host.innerHTML = htmlOrNode;
    else host.appendChild(htmlOrNode.cloneNode(true));

    const walk = (node) => {
      const children = [...node.childNodes];
      for (const child of children) {
        if (child.nodeType === Node.TEXT_NODE) continue;
        if (child.nodeType !== Node.ELEMENT_NODE) { node.removeChild(child); continue; }
        const tag = child.tagName;
        if (!ALLOWED_INLINE.has(tag)) {
          // 不认识的内联元素：保留其文本
          const txt = document.createTextNode(child.textContent || '');
          node.replaceChild(txt, child);
          continue;
        }
        // 清除所有属性，仅保留 class="emph"（强调样式钩子）
        const emph = child.classList && child.classList.contains('emph');
        for (const attr of [...child.attributes]) child.removeAttribute(attr.name);
        if (emph) child.setAttribute('class', 'emph');
        walk(child);
      }
    };
    walk(host);
    return { html: host.innerHTML.trim(), text: normalizeText(host.textContent) };
  }

  // 通用网格构建：返回 cellAt(`r:c`) -> 单元格元素，以及每个单元格的占位
  function buildGrid(trs) {
    const occupied = new Map();
    const placements = [];
    let r = 0;
    for (const tr of trs) {
      let c = 0;
      const cells = [...tr.children].filter((el) => el.tagName === 'TH' || el.tagName === 'TD');
      for (const cell of cells) {
        while (occupied.has(`${r}:${c}`)) c += 1;
        const rs = cell.rowSpan || 1;
        const cs = cell.colSpan || 1;
        placements.push({ cell, r, c, rs, cs });
        for (let i = 0; i < rs; i++) {
          for (let j = 0; j < cs; j++) occupied.set(`${r + i}:${c + j}`, cell);
        }
        c += cs;
      }
      r += 1;
    }
    return { occupied, placements, rows: r };
  }

  function parseScheduleHtml(html) {
    const warnings = [];
    const doc = new DOMParser().parseFromString(html, 'text/html');

    const table = doc.querySelector('table#daily-schedule') || doc.querySelector('table');
    if (!table) throw new Error('原稿中未找到日程表格（table）');

    const meta = {
      scheduleId: table.getAttribute('data-schedule-id') || 'SCH-UNKNOWN',
      date: table.getAttribute('data-date') || '',
      version: table.getAttribute('data-version') || 'v1',
      title: normalizeText((doc.querySelector('title') || {}).textContent || '部门日程'),
    };

    // ---- 表头：跨列班组 + 子列字段（必须在同一网格内处理 rowspan=2 的日期/时间列） ----
    const headRows = table.tHead ? [...table.tHead.rows] : [...table.querySelectorAll('thead tr')];
    if (headRows.length < 2) warnings.push('表头不足两行，跨列班组映射可能不完整');
    const headGrid = buildGrid(headRows);

    const teamGroups = [];
    for (const p of headGrid.placements) {
      const teamId = p.cell.getAttribute('data-team');
      if (p.r === 0 && teamId && p.cs >= 2) {
        const nameNode = [...p.cell.childNodes].find((n) => n.nodeType === Node.TEXT_NODE && n.textContent.trim());
        teamGroups.push({
          teamId,
          teamName: normalizeText(nameNode ? nameNode.textContent : p.cell.textContent),
          zone: normalizeText((p.cell.querySelector('.h-sub') || {}).textContent || ''),
          colStart: p.c,
          colSpan: p.cs,
        });
      }
    }

    // 列元数据：colMeta[c] = { teamId, field }；字段单元格的真实列号已跳过 rowspan 占位
    const colMeta = new Map();
    for (const p of headGrid.placements) {
      const field = p.cell.getAttribute('data-field');
      if (!field) continue;
      const team = teamGroups.find((g) => p.c >= g.colStart && p.c < g.colStart + g.colSpan);
      colMeta.set(p.c, { teamId: team ? team.teamId : null, field });
    }

    const dateCol = 0;
    const timeCol = 1;

    // ---- 同站说明锚点目标（合法、同文档；取正文段落，不含锚点标题） ----
    const stationNotes = {};
    doc.querySelectorAll('.station-note[id]').forEach((node) => {
      const p = node.querySelector('p');
      let text = normalizeText(p ? p.textContent : node.textContent);
      text = text.replace(/^同站说明[:：]\s*/, '');
      stationNotes[node.id] = text;
    });

    // ---- 表体逐行 ----
    const bodyRows = table.tBodies.length ? [...table.tBodies[0].rows] : [...table.querySelectorAll('tbody tr')];
    const bodyGrid = buildGrid(bodyRows);

    const items = [];
    const sections = [];
    let bandTitlesSkipped = 0;
    let slotSeq = -1;
    let currentSection = '';

    const cellAt = (r, c) => bodyGrid.occupied.get(`${r}:${c}`) || null;

    bodyRows.forEach((tr, r) => {
      const isBand = tr.classList.contains('band-row') ||
        !!tr.querySelector('.band-title') ||
        (() => {
          const cells = [...tr.children].filter((el) => el.tagName === 'TH' || el.tagName === 'TD');
          return cells.length === 1 && (cells[0].colSpan || 1) >= 6;
        })();

      if (isBand) {
        bandTitlesSkipped += 1;
        const titleNode = tr.querySelector('.band-title') || tr;
        const title = normalizeText(titleNode.textContent).replace(/^▍/, '').replace(/（跨列合并分区标题.*?）/g, '').replace(/（相邻的合并标题行.*?）/g, '').trim();
        currentSection = tr.getAttribute('data-band') || title;
        if (!sections.includes(currentSection)) sections.push(currentSection);
        return;
      }

      slotSeq += 1;
      const timeCell = tr.querySelector('.time-cell');
      const timeLabel = tr.getAttribute('data-slot') || normalizeText(timeCell ? timeCell.textContent : '');

      // 跨行日期：从网格占位取（可能来自上方 rowspan 单元格）
      const dateCellEl = cellAt(r, dateCol);
      const dateText = normalizeText(dateCellEl ? dateCellEl.textContent : '');
      const date = meta.date || (dateText.match(/\d{4}-\d{2}-\d{2}/) || [])[0] || '';

      for (const team of teamGroups) {
        const actCol = [...colMeta.entries()].find(([c, m]) => m.teamId === team.teamId && m.field === 'activity');
        const venueCol = [...colMeta.entries()].find(([c, m]) => m.teamId === team.teamId && m.field === 'venue');
        if (!actCol || !venueCol) { warnings.push(`班组 ${team.teamId} 缺少活动/位置列映射`); continue; }
        const actCell = cellAt(r, actCol[0]);
        const venueCell = cellAt(r, venueCol[0]);
        if (!actCell) continue;

        const actEls = [...actCell.querySelectorAll('.act')];
        if (actEls.length === 0) continue; // 空刻度（—）

        for (const act of actEls) {
          const code = act.getAttribute('data-code');
          const teamId = act.getAttribute('data-team') || team.teamId;
          if (!code) { warnings.push(`第 ${r + 1} 行存在无 data-code 的事项，已跳过以防串并`); continue; }

          const nameNode = act.querySelector('.act-name');
          const inline = safeInline(nameNode ? nameNode.innerHTML : act.textContent);
          const serviceNode = act.querySelector('.act-service');
          let service = normalizeText(serviceNode ? serviceNode.textContent : '');
          service = service.replace(/^服务说明[:：]\s*/, '');

          const link = act.querySelector('a.same-station-link[href^="#"]');
          const anchor = link ? link.getAttribute('href').slice(1) : '';
          const sameStationText = stationNotes[anchor] || (link ? normalizeText(link.textContent) : '');

          let venue = '';
          if (venueCell) {
            const vLine = venueCell.querySelector(`[data-code="${CSS.escape(code)}"]`);
            venue = normalizeText(vLine ? vLine.textContent : venueCell.textContent);
          }
          if (!venue) warnings.push(`${code} 缺少到席位置`);
          if (!sameStationText) warnings.push(`${code} 缺少同站说明锚点 ${anchor}`);

          items.push({
            code,
            teamId,
            teamName: team.teamName,
            zone: team.zone,
            date,
            slotSeq,
            timeLabel,
            sectionTitle: currentSection,
            name: inline.text,
            nameHtml: inline.html,
            emphasis: /<strong|class="emph"/.test(inline.html),
            service,
            venue,
            sameStationAnchor: anchor,
            sameStationText,
          });
        }
      }
    });

    // 稳定性校验：码唯一
    const codes = new Set();
    for (const it of items) {
      if (codes.has(it.code)) warnings.push(`事项码重复: ${it.code}`);
      codes.add(it.code);
    }

    return { meta, teams: teamGroups.map(({ teamId, teamName, zone }) => ({ id: teamId, name: teamName, zone })), sections, items, stationNotes, bandTitlesSkipped, warnings };
  }

  // 回执快照 -> 复制用纯文本（只读取服务端回执中已获准的字段）
  function buildReceiptText(receipt) {
    const lines = [];
    const rule = '＝'.repeat(34);
    lines.push('区图书馆 · 接待班组交班回执（可核对）');
    lines.push(rule);
    lines.push(`回执号：${receipt.code}`);
    lines.push(`班组：${receipt.teamName}（${receipt.zone || ''}）`);
    lines.push(`日程日期：${receipt.date || ''}`);
    lines.push(`依据版本：${receipt.versionLabel}（${receipt.versionSeq ? 'V' + receipt.versionSeq : ''}）`);
    lines.push(`来源文件：${receipt.filename || ''}`);
    lines.push(`发放时间：${receipt.createdAtText || receipt.createdAt || ''}`);
    lines.push(`内容指纹：sha256:${receipt.fingerprint || ''}`);
    lines.push(`事项条数：${receipt.itemCodes ? receipt.itemCodes.length : (receipt.items || []).length}`);
    lines.push(rule);

    const items = receipt.items || receipt.snapshotItems || [];
    let idx = 0;
    let lastSection = '';
    for (const it of items) {
      idx += 1;
      if (it.sectionTitle && it.sectionTitle !== lastSection) {
        lastSection = it.sectionTitle;
        lines.push('');
        lines.push(`【${lastSection}】`);
      }
      lines.push('');
      lines.push(`[${String(idx).padStart(2, '0')}] 事项码 ${it.code}　${it.timeLabel || ''}`);
      lines.push(`活动事项：${it.name}`);
      if (it.emphasis) lines.push(`（本项含原日程强调标记）`);
      lines.push(`到席位置：${it.venue}`);
      lines.push(`服务说明：${it.service}`);
      if (it.sameStationText) lines.push(`同站说明：${it.sameStationText}`);
    }

    lines.push('');
    lines.push(rule);
    lines.push('核对与办理：凭本回执号可在工作台查询该班组实际领取的版本与事项，并登记到席。');
    lines.push('规则：跨组回执不得在本组办理；未发放材料不能办席；同一回执重复使用不重复计数；');
    lines.push('若某条到席位置在新版本中更正，旧回执中该条标注“已更正”，请改用新版回执办理。');
    lines.push('本回执仅含获准交流的场地、时间、服务说明与同站说明；');
    lines.push('外站去向、内嵌内容与馆员私有备注不在接待阅读、打印与复制范围内。');
    return lines.join('\n');
  }

  // 泄漏扫描：给定文本是否含禁用标记/私域特征
  const LEAK_PATTERNS = [
    /LEAKCHECK_PRIVATE_9F3A/,
    /LEAKCHECK_EXTERNAL_7C21/,
    /LEAKCHECK_EMBED_4D88/,
    /ext\.example-lib\.test/,
    /embed\.example-lib\.test/,
    /private-editor-notes/,
    /data-private/,
    /<iframe/i,
    /<object/i,
  ];
  function findLeak(text) {
    const hits = [];
    for (const re of LEAK_PATTERNS) if (re.test(text || '')) hits.push(re.source);
    return hits;
  }

  window.ScheduleParser = { parseScheduleHtml, buildReceiptText, findLeak, normalizeText, safeInline };
})();
