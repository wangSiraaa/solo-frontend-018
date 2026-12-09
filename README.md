# 区图书馆 · 接待排班工作台（本机版）

一套在**本机完成**「部门日程导入 → 班组交班发放（回执）→ 回执核对 → 到席登记」的工作台。
零运行时依赖（Node.js 内置模块），前端为原生 HTML/CSS/JS；数据保存在本机 `data/workbench.json`，
重启服务、重开浏览器仍可查询每次领取与到席依据。

本次验收已在 Chrome 内核（Playwright 自带 Chromium 131.0.6778.33，arm64）中跑完
**三个班组共 80 条活动/服务场次**的完整流程，43 项自动化断言全部通过，证据见 [`运行记录.md`](./运行记录.md)
与 [`artifacts/metrics.json`](./artifacts/metrics.json)。

---

## 1. 快速开始

```bash
# 仅需 Node.js ≥ 18（开发机为 Node v20.20.2）
node server.js            # 默认监听 http://127.0.0.1:4173 ，可用 PORT=xxxx 覆盖
```

浏览器打开 <http://127.0.0.1:4173/>：

- **馆员工作台**：导入部门日程 HTML（可点「载入 V1 原稿 / V2 更正稿」使用随包样例，或用文件选择/拖入
  `source/部门日程_2026-12-09_v1.html`、`source/部门日程_2026-12-09_v2_更正T2-13.html`）；
  预览原稿（含私有改稿备注/外站/内嵌，仅馆员可见）；选择班组发放，生成交班回执。
- **接待台**：切换「接待一组/二组/三组」，调阅本组回执；查看已获准的时间刻度、事项（含强调）、
  到席位置、服务说明与同站说明；可**复制回执文本**、**打印/另存 PDF**（独立打印路由，A4 横向、
  表头跨页重复）、**与最新日程核对**、**一次性到席 / 单条登记 / 勾选登记**。
- **领取与到席台账**：每个版本、每张回执（哪版、哪条、发给谁、打印/复制次数）、每条到席依据
  （事项 + 时间 + 回执号 + 版本 + 操作员）与审计时间线。
- **打印回执**：`http://127.0.0.1:4173/#/print/<回执号>`，页面内「调用浏览器打印 / 另存 PDF」。

## 2. 一键复现验收走查

```bash
npm install            # 仅为安装 playwright（用于自动化驱动 Chrome）
npx playwright install chromium
bash scripts/run-demo.sh
# 或：先 node server.js & ，再 node scripts/walkthrough.mjs
```

`scripts/walkthrough.mjs` 会：重置本机台账 → 用真实文件选择导入 V1 → 馆员预览原稿 →
向三个班组发放 V1 并连续生成 3 份打印 PDF → 在 Chrome 剪贴板产生一次真实复制结果 →
导入仅更正 T2-13 到席位置的 V2 并发放给二组 → 未经发放/跨组拒绝测试 →
旧回执核对（26 仍有效 / 1 已更正，记录响应体大小）→ 旧回执一次性办 26 条 →
新回执办更正条 → 一/三组办齐 → 重复回执幂等 → 台账断言 → **重启服务 + 全新浏览器会话**验证持久化 →
PDF 检查（尺寸、跨页表头、中文、泄漏、逐页渲染图）。

产物：

| 路径 | 内容 |
| --- | --- |
| `artifacts/metrics.json` | 全部 43 项断言、时序、尺寸、计数、泄漏扫描等结构化指标 |
| `artifacts/old-receipt-verification.json` | 旧回执 `HB-20261209-T2-V1` 对 V2 的逐条核对结果 |
| `artifacts/print/打印回执-T{1,2,3}-HB-…-V1.pdf` | 三次连续浏览器打印文件（各 4 页，均 < 2 MiB） |
| `artifacts/交班回执打印件-接待一组-HB-20261209-T1-V1.pdf` | 与复制件配对保留的一份打印文件 |
| `artifacts/copy/浏览器复制结果-接待一组-HB-20261209-T1-V1.txt` | 从 Chrome 剪贴板读出的真实复制结果 |
| `artifacts/pdf-check.json`、`artifacts/pdf-pages/*.png` | PDF 文本/表头/泄漏检查与逐页渲染图 |
| `artifacts/screenshots/*.png` | 原稿预览、复制、旧回执更正核对、到席、台账（含重启后）截图 |
| `logs/walkthrough-final.log`、`logs/server-restart.log` | 走查日志与重启后的服务日志 |

PDF 检查依赖 PyMuPDF：项目内已建 `.venv`（`/workspace/.venv`）；
也可 `/tmp/pyvenv` 或自行 `pip install pymupdf`。

> 本机为 arm64 Debian 12 且无 root：Playwright Chromium 的系统库以 deb 解包到 `/tmp/chrome-libs`
> 并通过 `LD_LIBRARY_PATH` 注入，中文字体 Noto Sans CJK 装在 `~/.local/share/fonts`。
> 在常规带 root 的机器上执行 `npx playwright install-deps chromium` 与安装 `fonts-noto-cjk` 即可。

## 3. 日程原稿与解析语义

`scripts/build-source.mjs` 生成两份「部门报送」HTML（可重复生成，数据为 80 条固定场次）：

- 28 个时间刻度（09:00–20:35，每格 25 分钟），4 个分区合并标题，其中午间前故意放置
  **两条相邻合并标题行**作为防串并陷阱；
- 表头为 `日期(rowspan=2) + 时间刻度(rowspan=2) + 三个班组(colspan=2，各含「活动事项/到席位置」子列)`；
- 每个事项以稳定码 `T1-01…T1-27 / T2-01…T2-27 / T3-01…T3-26` 标识；
- 3 组**跨组同名**活动（如两组都有「亲子绘本共读：《好饿的毛毛虫》」），码与位置均不同；
- 每条带合法 `<strong class="emph">` 强调与 `href="#station-<码>"` 同站说明锚点（文末有对应说明正文）；
- 原稿另含**仅馆员可见**的私有改稿备注（`data-private="editor-only"` 与 HTML 注释，带
  `LEAKCHECK_PRIVATE_9F3A` 哨兵）、外站链接（`ext.example-lib.test/...LEAKCHECK_EXTERNAL_7C21`）、
  iframe/object 内嵌内容（`...LEAKCHECK_EMBED_4D88`）。
- V2 与 V1 的唯一业务差异：`T2-13 少儿科学小实验：火山喷发` 的到席位置由
  `一层 少儿阅览区·科学实验角A` 改为 `一层 多功能报告厅·实验操作区（器材组临时调整）`。

解析器 `public/parser.js` 用浏览器原生 `DOMParser` 构建真实 rowspan/colspan 网格：
合并标题行只更新分区、不产出事项；日期跨行单元格按网格占位映射；字段列号跳过 rowspan 占位；
同名不同码即两条；同站锚点解析为正文。解析器自带合成表自测（走查中在 Chrome 内执行）。

## 4. 权限与内容边界（安全模型）

- 馆员接口 `/api/librarian/state`、`/api/versions/:id/raw` 才返回原稿全文（含私有备注/外站/内嵌），
  且仅在馆员预览弹窗的沙箱 iframe 中渲染。
- 接待接口 `/api/reception/state?teamId=`、`/api/receipts/:code`、`/verify`、打印路由与复制文本，
  **只包含获准字段**：码、班组、日期、时间刻度、分区、名称（仅保留 strong/em 强调）、服务说明、
  到席位置、同站说明。私有备注、外站 URL、iframe/object 内嵌内容在服务端投影阶段就不存在。
- 自动化对 60 个接待相关 API 响应体、Chrome 剪贴板文本、3 份 PDF 提取文本做哨兵扫描，
  结果均为 0 命中（见 `metrics.json` 的 `apiLeakScan` / `copy.leakHits` / `pdfCheck`）。
- 复制与打印均由回执快照生成，不读取原稿私有区；复制结果与 `ScheduleParser.buildReceiptText()`
  逐字一致（`copy.matchesBuilder=true`）。

## 5. 回执、核对与到席规则

- 发放生成回执号 `HB-YYYYMMDD-<班组>-V<版本>`（如 `HB-20261209-T2-V1`），内含该班组该版本
  全部事项快照与 `sha256` 指纹；同一班组同一版本重复发放返回同一张回执（幂等）。
- 核对（`POST /api/receipts/:code/verify`）把回执快照逐条与该日程最新版本的事项指纹比对：
  `same / changed / missing`；位置等字段变化给出旧→新值与该班组最新回执号。
- 到席（`POST /api/arrivals`）服务端强制：
  1. 回执号必须存在且已发放，否则 `404 RECEIPT_NOT_FOUND`（未经发放材料不能办席）；
  2. 回执班组必须等于当前接待台班组，否则 `403 TEAM_MISMATCH`（另一班组回执不能在本组办）；
  3. 回执中相对最新版本已变更的条目（如旧 V1 的 T2-13）在旧回执下**拦截**，指引改用新回执；
  4. 每条事项全局至多一条到席记录，重复使用同一回执只返回 `alreadyArrived`，**不重复计数**。
- 台账保留每条到席的 `receiptCode / versionSeq / 办理时位置 / 时间 / 操作员`，重启后可读。

## 6. HTTP API 一览

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/health` | 健康检查 |
| GET | `/api/bootstrap` | 班组与计数 |
| GET | `/api/librarian/state` | 馆员视图：版本列表（不含 rawHtml）、回执、事件 |
| GET | `/api/versions/:id/raw` | 原稿全文（馆员预览） |
| POST | `/api/import` | 导入 `{filename, rawHtml, parsed}` |
| POST | `/api/distribute` | `{versionId, teamId}` 发放并生成回执 |
| GET | `/api/reception/state?teamId=T1` | 接待台：本班回执与到席映射 |
| GET | `/api/receipts/:code` | 回执安全快照 + 相关到席 |
| POST | `/api/receipts/:code/verify` | 与最新版本逐条核对 |
| POST | `/api/receipts/:code/action` | `{kind:"printed"|"copied"}` 计数与审计 |
| POST | `/api/arrivals` | `{teamId, receiptCode, itemCodes?}` 到席登记（批量/单条） |
| GET | `/api/ledger` | 版本/回执/到席依据/事件全量台账 |
| POST | `/api/reset` | 清空本机台账（走查用） |
| GET | `/source/<file>` | 随包原稿文件 |

## 7. 目录

```
server.js               零依赖 HTTP 服务 + JSON 持久化 + 全部业务规则
public/index.html       工作台外壳
public/styles.css       屏幕样式 + 打印样式（A4 横向、thead 跨页重复、行内不拆）
public/parser.js        日程表格合并语义解析 + 回执复制文本构建 + 泄漏扫描
public/app.js           SPA：馆员/接待/台账/打印路由与全部交互
scripts/build-source.mjs  生成 v1/v2 部门日程原稿（80 条）
scripts/walkthrough.mjs   Chrome 全流程走查与证据/指标采集
scripts/check_pdf.py       PDF 尺寸/跨页表头/中文/泄漏检查 + 逐页渲染
scripts/run-demo.sh        一键复现
source/                  两份日程原稿（导入样例）
data/workbench.json      本机台账（走查终态：2 版本 / 4 回执 / 80 到席）
artifacts/               打印件、复制结果、截图、指标、PDF 检查
```
