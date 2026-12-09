// 生成“各部门报送”的日程原稿 HTML（v1 与 v2 更正稿）。
// 结构刻意包含：跨行日期(rowspan)、跨列班组(colspan)、时间刻度、相邻合并标题行、
// 跨组同名活动、合法强调(<strong>)与同站说明锚点，以及必须对接待侧屏蔽的
// 私有改稿备注 / 外站去向 / 内嵌内容。
// 用法: node scripts/build-source.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'source');
mkdirSync(OUT, { recursive: true });

const DATE = '2026-12-09';
const DATE_CN = '2026年12月9日（星期三）';
const SCHEDULE_ID = 'SCH-20261209-LIB';

// ---- 时间刻度：09:00 起，每刻度 25 分钟（20 分钟活动 + 5 分钟切换），共 28 格 ----
function fmt(min) {
  const h = Math.floor(min / 60), m = min % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}
const SLOTS = Array.from({ length: 28 }, (_, i) => {
  const start = 9 * 60 + i * 25;
  return { i, start: fmt(start), end: fmt(start + 20), label: `${fmt(start)}–${fmt(start + 20)}` };
});

const SECTIONS = [
  { title: '上午板块 · 少儿与亲子', start: 0, end: 7 },
  { title: '午间衔接 · 借阅与服务席位', start: 8, end: 13 },
  { title: '下午板块 · 青少年与数字资源', start: 14, end: 21 },
  { title: '晚间板块 · 全民阅读与推广', start: 22, end: 27 },
];

const TEAMS = [
  { id: 'T1', name: '接待一组', zone: '东门接待区', place: '一层公共大厅' },
  { id: 'T2', name: '接待二组', zone: '少儿阅览区', place: '一层少儿部' },
  { id: 'T3', name: '接待三组', zone: '二层综合区', place: '二层' },
];

// 条目: [名称, 到席位置, 服务说明, 需要强调的原文片段(可空)]；null = 该刻度无分配
const E = (name, venue, service, hl = '') => ({ name, venue, service, hl });

// ===================== T1 接待一组（27 条，末格空） =====================
const T1 = [
  E('开馆迎宾与东门咨询值守（服务席位）', '一层 东门入口·迎宾咨询台', '开馆前15分钟到岗；负责入馆引导、寄存与当日活动指引；佩戴接待组标识。'),
  E('“阅读点亮清晨”晨读带领', '一层 东门大厅·阅读长廊', '带领读者晨读20分钟；提供当日推荐书目折页；现场音量控制在60分贝以内。', '阅读点亮清晨'),
  E('亲子绘本共读：《好饿的毛毛虫》', '一层 东门大厅·亲子候读角', '提前10分钟签到；准备绘本12册、坐垫16个；接待员协助分组入座。', '《好饿的毛毛虫》'),
  E('无障碍服务协助（轮椅/助行器借用）', '一层 总服务台·无障碍服务席', '检查无障碍坡道与轮椅2台；协助残障读者预约专人陪同；登记借用台账。'),
  E('展览导览：“城市记忆”老照片展', '一层 展览厅·A展区', '每整点导览一场；展签附二维码语音；控制团队人流不超过25人。', '城市记忆'),
  E('自助借还设备巡检与协助', '一层 自助借还区·1–4号机', '每20分钟巡检一次；处理卡滞与凭条打印；引导读者使用信用借阅。'),
  E('“图书义诊”：破损图书修补体验', '一层 展览厅侧·手工修补桌', '馆员演示修补流程，读者可体验装订；工具由接待组看管，儿童需家长陪同。'),
  E('午间咨询台值守与活动预告', '一层 总服务台·1号窗口', '接听咨询电话；发放次日活动预告单；午间保留1名接待员在岗。'),
  E('午间书香电影展映（动画短片）', '一层 报告厅·放映厅', '放映国产动画短片3部共20分钟；提前检查投影与音响；报告厅共80座。'),
  E('休息区饮水与便民服务巡检', '一层 读者休息区·饮水点', '检查直饮水温度与纸杯存量；整理雨伞架与充电插座；每半小时巡视一次。'),
  E('“打卡图书馆”集章活动', '一层 东门大厅·集章台', '发放集章卡，集齐4枚兑换书签；核对集章规则，每日限200份。', '打卡图书馆'),
  E('团体接待：区实验小学参观团', '一层 东门大厅集合→展览厅', '接待师生42人；提前与带队老师确认名单；安排2名接待员分段引导。'),
  E('讲座签到与座位引导', '一层 报告厅·签到处', '14:00起签到；发放讲座资料120份；按预约分区就座，预留前排无障碍位。'),
  E('“养老阅读”数字适老化协助', '一层 总服务台·适老服务席', '协助老年读者预约、办理电子借阅证与大字模式；提供老花镜与放大镜。'),
  E('讲座：《城市书房的十年》', '一层 报告厅·主会场', '主讲人14:50到场调试；接待员负责门口核验与计时；正式讲座约60分钟。'),
  E('数字资源体验课：数据库检索入门', '一层 自助借还区旁·数字体验席', '协助读者登录读者证账号；每席限1人、时长20分钟；发放检索速查卡。'),
  E('读者意见征集与满意度回访', '一层 总服务台·回访席', '邀请当日读者填写问卷；收集场地与活动意见；纸质问卷与平板各备10份。'),
  E('“非遗手作”：剪纸体验（第一场）', '一层 展览厅侧·非遗工坊', '材料包30份；剪刀由工作人员统一发放回收；作品可带走；结束后清理纸屑。'),
  E('非遗手作：剪纸体验（第二场）', '一层 展览厅侧·非遗工坊', '第二场限25人；复用桌面物料；结束后10分钟内完成场地复位。'),
  E('傍晚借还高峰疏导', '一层 自助借还区与总服务台', '高峰时段增开1个人工借还窗口；引导排队保持一米线；处理逾期咨询。'),
  E('“下班顺路读”快闪推荐', '一层 东门大厅·推荐展架', '摆放10本职场与生活类推荐书，每本附推荐卡；接待员做3分钟快讲。'),
  E('闭馆前安全巡查（一层）', '一层 大厅/展览厅/报告厅', '检查电源、门窗与遗留物品；确认报告厅设备断电；填写巡查记录。'),
  E('夜间读者入馆引导（东门）', '一层 东门·夜间通道', '核验夜间自习读者预约；引导至二层自习区；18:30后东门仅保留夜间通道。'),
  E('“夜间读书会”签到', '一层 东门大厅·夜间签到台', '签到20人；发放共读章节打印稿；引导读者乘梯至二层。'),
  E('夜间读书会：《夜晚的潜水艇》共读', '一层 报告厅·小型研讨室', '围坐形式；准备茶饮与书签；阅读推广部负责主持，接待员负责场地与计时。'),
  E('夜间便民服务：打印复印协助', '一层 总服务台·打印席', '协助读者打印证件与资料；说明自助打印计费；处理卡纸与缺纸。'),
  E('当日接待台账汇总与交接', '一层 总服务台·接待班组交接点', '汇总当日回执到席情况；填写纸质交班表；与三组夜间值守核对遗留事项。'),
  null,
];

// ===================== T2 接待二组（27 条，末格空；第13条为更正项 T2-13） =====================
const T2 = [
  E('少儿部开馆准备与绘本架整理（服务席位）', '一层 少儿阅览室·服务台', '开馆前整理绘本架与机动坐垫；检查亲子室安全圆角与电源；签到表就位。'),
  E('“晨光故事屋”：童话故事讲读', '一层 少儿阅览室·故事屋', '面向4–7岁儿童，每场限18个家庭；讲读员由少儿部安排，接待员负责秩序。'),
  E('少儿办证与读者证咨询', '一层 少儿服务台·办证窗口', '协助家长办理少儿读者证；核对身份证明；讲解少儿借阅规则。'),
  E('玩具图书馆开放值守', '一层 少儿阅览区·玩具图书馆', '玩具按箱编号借出，每小时清点；提醒家长全程陪同；消毒湿巾备用。'),
  E('亲子绘本共读：《好饿的毛毛虫》', '一层 少儿阅览室·绘本角①', '先播放5分钟轻柔音乐；提供手偶与绘本；家长陪同就座。', '《好饿的毛毛虫》'),
  E('“小小管理员”职业体验（第一场）', '一层 少儿阅览室·全区域', '招募8名儿童体验上架与借还；发放小马甲；拍照需事先取得家长授权。'),
  E('少儿阅读指导：分级阅读咨询', '一层 少儿服务台·阅读指导席', '按年龄推荐分级书目；提供分级阅读清单；每次咨询约10分钟。'),
  E('亲子室午间值守与安全巡视', '一层 亲子活动室', '午间轮流值守；检查地垫与小桌椅；提醒家长看护；记录异常情况。'),
  E('“馆员带你逛书架”导览服务', '一层 少儿阅览室·书架导览路线（起点：少儿服务台）', '每团不超过15人；讲解少儿分类；发放寻宝任务卡。'),
  E('午间动画赏析：《国漫经典》', '一层 少儿视听室', '播放20分钟国漫短片；音量适中；视听室限25人，满员发等候号。'),
  E('“绘本剧场”道具排练协助', '一层 亲子活动室·小舞台', '协助摆放手偶与背景板；清点道具箱；排练期间谢绝围观。'),
  E('少儿借还高峰协助', '一层 少儿服务台·借还机', '高峰增派1人协助儿童自助借还；登记绘本污损；引导排队。'),
  E('少儿科学小实验：火山喷发', '一层 少儿阅览区·科学实验角A', '实验材料由少儿部备齐；需佩戴护目镜；每场限20名儿童，家长在旁观席；实验后清洁桌面。', '火山喷发'),
  E('“小小管理员”职业体验（第二场）', '一层 少儿阅览室·全区域', '第二场8人轮换岗位；结束颁发体验证书。'),
  E('少儿手工：节气折纸（冬至）', '一层 亲子活动室·手工桌', '材料25份；提供折纸范例；使用安全剪刀；作品可带回家。'),
  E('亲子阅读沙龙：如何陪孩子读绘本', '一层 亲子活动室·围坐区', '面向家长20人；发放阅读指引；讲师由少儿部邀请；接待员负责签到与茶水。'),
  E('少儿数字资源体验：动画绘本数据库', '一层 少儿阅览区·少儿数字角', '引导使用少儿动画绘本库；每席20分钟；协助注册与登录。'),
  E('“故事接力”集体共读', '一层 少儿阅览室·绘本角②', '儿童轮流朗读；接待员控场鼓励；准备接力小话筒。'),
  E('绘本展示架更新与推荐', '一层 少儿阅览室·新书展示架', '上架本周新到绘本30册；制作推荐卡；核对架位与系统。'),
  E('放学时段少儿人流疏导', '一层 少儿阅览室入口', '放学时段家庭读者增多；引导动线；提醒保管随身物品。'),
  E('“晚安故事”录制协助', '一层 少儿视听室·录音角', '协助小读者录制晚安故事；调试设备；录制文件交少儿部审核。'),
  E('少儿区闭架整理与安全检查', '一层 少儿阅览室/亲子室/玩具馆', '归位绘本与玩具；检查电器与门窗；填写安全巡查表。'),
  E('晚间亲子借阅接待', '一层 少儿服务台', '服务晚间到馆家庭；办理借还与续借；推荐睡前读物。'),
  E('“晚安故事屋”晚间讲读', '一层 少儿阅览室·故事屋', '晚间场次限15个家庭；灯光调暖；讲读20分钟后引导有序离馆。'),
  E('亲子手作：新年挂饰（预热）', '一层 亲子活动室·手工桌', '材料20份；热熔胶枪由接待员操作；注意小零件，防止误吞。'),
  E('少儿区夜间清点与交接', '一层 少儿服务台·交接点', '清点当日活动场次与到席记录；核对物料；向值班主管交接。'),
  E('少儿部晚间闭馆引导', '一层 少儿阅览室各出口', '提醒家庭读者离馆；检查遗漏物品；20:10关闭少儿区照明（保留应急灯）。'),
  null,
];

// ===================== T3 接待三组（26 条；第7格与末格空） =====================
const T3 = [
  E('二层综合区开馆值守（服务席位）', '二层 综合阅览区·咨询台', '开馆检查检索机与OPAC；整理报刊架；准备当日活动指引。'),
  E('报刊新刊上架与导读', '二层 报刊阅览室·新刊架', '上架当日报纸与新到期刊；张贴导读；核对缺期。'),
  E('中老年读报会', '二层 报刊阅览室·读报角', '带领中老年读者读报20分钟；大字版报纸备6份；控制讨论音量。'),
  E('地方文献查阅协助', '二层 地方文献室·查阅席', '协助查找区志与家谱资料；文献限室内阅览；复印需登记。'),
  E('图书检索（OPAC）一对一辅导', '二层 综合阅览区·检索机1–3号', '指导书名、作者与分类检索；讲解预约与跨馆调配；每客约10分钟。'),
  E('“书架寻宝”找书服务', '二层 综合阅览区·分类书架', '根据索书号引导读者找书；纠正错架；记录高频找书位置。'),
  null,
  E('午间自习区秩序维护', '二层 综合自习区', '午间保持安静；处理占座；提醒读者保管贵重物品。'),
  E('电子阅览室开放与机位检查', '二层 电子阅览室·前台', '检查20台机位与网络；登记上机；协助读者登录。'),
  E('数据库远程访问指导', '二层 电子阅览室·辅导位', '指导读者馆外访问数据库；协助完成账号绑定；发放操作单。'),
  E('“馆员带你逛书架”导览服务', '二层 综合阅览区·分类书架导览线（起点：二层咨询台）', '面向成人读者；讲解图书分类与预约取书；全程约20分钟。'),
  E('公文写作资料检索咨询', '二层 综合阅览区·咨询台', '协助查找政策文件与写作参考书；提供复印与打印指引。'),
  E('培训室设备调试（活动前）', '二层 多功能培训室', '调试投影、音响与网络设备；准备签到表与饮用水；提前30分钟完成。'),
  E('技能培训：手机摄影与修图', '二层 多功能培训室', '限25人；提供平板10台或读者自带手机；接待员负责签到与设备发放。', '手机摄影'),
  E('期刊论文下载辅导', '二层 电子阅览室·辅导位', '指导知网、万方检索与导出；提醒版权使用范围。'),
  E('政务信息公开查阅服务', '二层 地方文献室·政务公开角', '提供政府公报与政策文件查阅；协助填写查阅登记。'),
  E('数字资源体验课：数据库检索入门', '二层 电子阅览室·培训机位B区', '配备10台机位与投影；演示学术库与本馆特色库；课后发放指南。'),
  E('英语角：读书片段朗读', '二层 综合阅览区·交流角', '限20人；提供英文读物片段；接待员负责计时与秩序。'),
  E('考研考公自习保障巡查', '二层 综合自习区', '巡查座位与电源；提供静音提醒；补充饮用水。'),
  E('新书推荐展（成人文学）', '二层 综合阅览区·新书展架', '陈列近三月成人文学新书40册；附馆员推荐语；每周更新。'),
  E('读者荐购处理与登记', '二层 咨询台·荐购席', '受理读者荐购；录入荐购系统；告知到书通知方式。'),
  E('二层区域安全巡查（傍晚）', '二层 阅览区/电子室/培训室', '检查设备断电与门窗；整理桌椅；填写巡查记录。'),
  E('夜间自习区开放值守', '二层 综合自习区·值班位', '核验夜间自习预约；维持安静；每小时巡场一次。'),
  E('夜间讲座：人工智能与日常生活', '二层 多功能培训室', '签到60人；调试设备；接待员引导就座与计时。', '人工智能'),
  E('夜间讲座答疑与资料发放', '二层 多功能培训室', '讲座后协助答疑；发放纸质课件提纲；回收反馈表。'),
  E('电子资源夜间咨询', '二层 电子阅览室·值班机', '处理远程访问与账号问题；无法当场解决的登记后转交数字资源部。'),
  E('二层闭馆清点与交班', '二层 咨询台·交接点', '清点到席与设备；汇总回执办理情况；与一组总交接核对。'),
  null,
];

const DATA = { T1, T2, T3 };

// 按班组内有分配的顺序赋稳定事项码
const items = [];
for (const team of TEAMS) {
  let n = 0;
  DATA[team.id].forEach((entry, slotIdx) => {
    if (!entry) return;
    n += 1;
    items.push({ code: `${team.id}-${String(n).padStart(2, '0')}`, teamId: team.id, slotIdx, ...entry });
  });
}
const byCode = Object.fromEntries(items.map((it) => [it.code, it]));
const corrected = byCode['T2-13'];
if (!corrected || corrected.name !== '少儿科学小实验：火山喷发') {
  throw new Error('更正项定位失败: T2-13 应为少儿科学小实验');
}
const V2_VENUE = '一层 多功能报告厅·实验操作区（器材组临时调整）';

function nameHtml(it) {
  if (it.hl && it.name.includes(it.hl)) {
    return it.name.replace(it.hl, `<strong class="emph">${it.hl}</strong>`);
  }
  return it.name;
}

function stationNoteText(it, team) {
  return `同站说明：${it.code}「${it.name}」的到席位置与${team.name}（${team.zone}）值班服务台同站，签到终端、问询与应急协助由本班接待员负责；本说明与日程表中“同站说明”链接锚点 #station-${it.code} 一一对应。`;
}

function renderHtml(version) {
  const isV2 = version === 2;
  const docVersion = isV2 ? 'v2' : 'v1';
  const versionLabel = isV2 ? '第二版（更正稿）' : '第一版（导入原稿）';
  const title = `区图书馆 ${DATE} 活动与服务席位分配日程表（${isV2 ? 'V2 更正稿' : 'V1 原稿'}）`;

  const bodyRows = [];
  for (const sec of SECTIONS) {
    // 相邻合并标题陷阱：午间板块正式标题前先放一条紧邻的合并标题行（两行都只作分区）
    if (sec.start === 8) {
      bodyRows.push(`      <tr class="band-row band-row-adjacent" data-band="午间板块（相邻合并标题）">
        <th colspan="8" class="band-title band-title-adjacent">▍午间板块 <span class="band-hint">（相邻的合并标题行，请勿与下一条事项串并）</span></th>
      </tr>`);
    }
    bodyRows.push(`      <tr class="band-row" data-band="${sec.title}">
        <th colspan="8" class="band-title">▍${sec.title} <span class="band-hint">（跨列合并分区标题，仅用于分区，不是活动事项）</span></th>
      </tr>`);
    const span = sec.end - sec.start + 1;
    for (let s = sec.start; s <= sec.end; s++) {
      const slot = SLOTS[s];
      const tds = [];
      if (s === sec.start) {
        tds.push(`<td class="date-cell" rowspan="${span}">${DATE}<br><span class="date-cn">星期三</span></td>`);
      } else {
        tds.push(''); // 日期被跨行合并，本行不再输出日期单元格
      }
      tds.push(`<td class="time-cell" data-time="${slot.label}"><span class="time-start">${slot.start}</span><br><span class="time-end">${slot.end}</span></td>`);
      for (const team of TEAMS) {
        const it = DATA[team.id][s] ? items.find((x) => x.teamId === team.id && x.slotIdx === s) : null;
        if (it) {
          const venue = isV2 && it.code === 'T2-13' ? V2_VENUE : it.venue;
          tds.push(`<td class="activity-cell">
          <article class="act" data-code="${it.code}" data-team="${team.id}">
            <h4 class="act-name">${nameHtml(it)}</h4>
            <p class="act-service">服务说明：${it.service}</p>
            <a class="same-station-link" href="#station-${it.code}">同站说明</a>
          </article>
        </td>`);
          tds.push(`<td class="venue-cell"><span class="venue-text" data-code="${it.code}">${venue}</span></td>`);
        } else {
          tds.push('<td class="activity-cell"><span class="empty-mark">—</span></td>');
          tds.push('<td class="venue-cell"><span class="empty-mark">—</span></td>');
        }
      }
      bodyRows.push(`      <tr class="slot-row" data-slot="${slot.label}" data-slot-index="${s}">
        ${tds.filter(Boolean).join('\n        ')}
      </tr>`);
    }
  }

  const stationNotes = TEAMS.flatMap((team) =>
    items.filter((it) => it.teamId === team.id).map((it) => `    <div class="station-note" id="station-${it.code}" data-code="${it.code}">
      <h3>同站说明 · ${it.code} · ${it.name}</h3>
      <p>${stationNoteText(it, team)}</p>
    </div>`),
  ).join('\n');

  const privateBlock = `  <!-- 馆员私有备注（仅改稿用，禁止进入公开打印版或复制内容）LEAKCHECK_PRIVATE_9F3A -->
  <section class="private-editor-notes" data-private="editor-only">
    <h2>馆员改稿备注（不对接待/读者公开）</h2>
    <ul>
      <li data-private-note="1">LEAKCHECK_PRIVATE_9F3A｜${corrected.code}「${corrected.name}」若实验器材未按时到位，到席位置由“${corrected.venue}”改到“${V2_VENUE}”；更正后需重发二组回执。</li>
      <li data-private-note="2">LEAKCHECK_PRIVATE_9F3A｜跨组同名活动“亲子绘本共读：《好饿的毛毛虫》”有两条（T1-03 东门候读角 / T2-05 少儿绘本角①），发放时必须按回执码区分，不能按名称合并。</li>
      <li data-private-note="3">LEAKCHECK_PRIVATE_9F3A｜本备注区与外站报名链接、内嵌直播窗口均不得出现在接待阅读页、打印 PDF 或复制文本中。</li>
    </ul>
  </section>
  <!-- 馆员私有备注结束 -->`;

  const externalBlock = `  <section class="external-destinations" data-external="true">
    <h2>外站去向与内嵌内容（部门附件，不进入接待交班）</h2>
    <ul>
      <li>外站报名：<a class="external-link" href="https://ext.example-lib.test/signup/LEAKCHECK_EXTERNAL_7C21">https://ext.example-lib.test/signup/LEAKCHECK_EXTERNAL_7C21</a></li>
      <li>外站直播页：<a class="external-link" href="https://ext.example-lib.test/live/T2-13?token=LEAKCHECK_EXTERNAL_7C21">外站直播（LEAKCHECK_EXTERNAL_7C21）</a></li>
    </ul>
    <iframe class="embedded-content" src="https://embed.example-lib.test/embed/LEAKCHECK_EMBED_4D88" title="内嵌直播窗口 LEAKCHECK_EMBED_4D88"></iframe>
    <object class="embedded-object" data="https://embed.example-lib.test/handout/LEAKCHECK_EMBED_4D88.pdf" type="application/pdf">内嵌讲义 LEAKCHECK_EMBED_4D88</object>
  </section>`;

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
  body{font-family:"Noto Sans CJK SC","Microsoft YaHei",sans-serif;color:#1f2937;margin:24px;line-height:1.55}
  h1{font-size:22px;margin:0 0 6px} h2{font-size:17px} h3{font-size:14px}
  .doc-meta{color:#4b5563;font-size:13px;margin:0 0 16px}
  table#daily-schedule{border-collapse:collapse;width:100%;font-size:12.5px}
  #daily-schedule th,#daily-schedule td{border:1px solid #9ca3af;padding:6px 8px;vertical-align:top;text-align:left}
  #daily-schedule thead th{background:#1e3a5f;color:#fff;text-align:center}
  .h-sub{display:block;font-size:10.5px;font-weight:400;opacity:.85}
  .date-cell,.time-cell{background:#eef2f7;text-align:center;font-weight:600;white-space:nowrap}
  .date-cn,.time-end{font-weight:400;font-size:11px;color:#374151}
  .band-title{background:#dce7f5;color:#1e3a5f;font-size:13px;letter-spacing:.5px}
  .band-title-adjacent{background:#e8eef8}
  .band-hint{font-weight:400;font-size:11px;color:#64748b}
  .act-name{margin:0 0 4px;font-size:13px}
  .act-name strong.emph{color:#b45309;background:#fef3c7;padding:0 2px;border-radius:2px}
  .act-service{margin:2px 0 4px;color:#374151;font-size:12px}
  .same-station-link{font-size:11.5px;color:#1d4ed8;text-decoration:underline}
  .venue-text{font-weight:600;color:#111827}
  .empty-mark{color:#9ca3af}
  .private-editor-notes{border:1px dashed #b91c1c;background:#fef2f2;padding:10px 14px;margin:18px 0}
  .external-destinations{border:1px solid #6b7280;background:#f9fafb;padding:10px 14px;margin:18px 0}
  .embedded-content{width:420px;height:240px;border:1px solid #9ca3af;margin:8px 0}
  .station-notes{margin-top:22px}
  .station-note{border:1px solid #cbd5e1;border-radius:6px;padding:8px 12px;margin:8px 0;background:#f8fafc}
  .station-note p{margin:4px 0 0;font-size:12.5px;color:#334155}
</style>
</head>
<body>
<header class="doc-head">
  <h1>区图书馆每日活动与服务席位分配日程表</h1>
  <p class="doc-meta">报送部门：读者服务部 · 少儿部 · 数字资源部（联合报送）　|　服务日期：<b>${DATE_CN}</b>　|　日程编号：${SCHEDULE_ID}　|　稿次：<b data-version="${docVersion}">${versionLabel}</b>　|　生成时间：2026-12-09 08:30</p>
</header>

${privateBlock}

<main>
<table id="daily-schedule" data-schedule-id="${SCHEDULE_ID}" data-date="${DATE}" data-version="${docVersion}">
  <caption style="caption-side:top;text-align:left;font-weight:700;padding:4px 0 8px">${DATE_CN} · 时间刻度 × 接待班组（含跨行日期、跨列班组表头与合并分区标题）</caption>
  <thead>
    <tr>
      <th class="h-date" rowspan="2" scope="row">日期<span class="h-sub">跨行日期</span></th>
      <th class="h-time" rowspan="2" scope="col">时间刻度<span class="h-sub">时段</span></th>
      ${TEAMS.map((t) => `<th class="h-team" colspan="2" data-team="${t.id}">${t.name}<span class="h-sub">${t.zone} · ${t.place}</span></th>`).join('\n      ')}
    </tr>
    <tr>
      <th class="h-field" data-field="activity">活动事项</th>
      <th class="h-field" data-field="venue">到席位置</th>
      <th class="h-field" data-field="activity">活动事项</th>
      <th class="h-field" data-field="venue">到席位置</th>
      <th class="h-field" data-field="activity">活动事项</th>
      <th class="h-field" data-field="venue">到席位置</th>
    </tr>
  </thead>
  <tbody>
${bodyRows.join('\n')}
  </tbody>
</table>

<section class="station-notes" aria-label="同站说明">
  <h2>同站说明（与上表“同站说明”链接锚点一一对应）</h2>
${stationNotes}
</section>

${externalBlock}
</main>
</body>
</html>`;
}

const v1 = renderHtml(1);
const v2 = renderHtml(2);
writeFileSync(join(OUT, '部门日程_2026-12-09_v1.html'), v1, 'utf8');
writeFileSync(join(OUT, '部门日程_2026-12-09_v2_更正T2-13.html'), v2, 'utf8');

const perTeam = TEAMS.map((t) => `${t.id}=${items.filter((i) => i.teamId === t.id).length}`).join(' ');
const sameNames = new Map();
for (const it of items) sameNames.set(it.name, (sameNames.get(it.name) || 0) + 1);
const dupNames = [...sameNames.entries()].filter(([, n]) => n > 1);
const hash = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 12);
console.log(JSON.stringify({
  total: items.length,
  perTeam,
  slots: SLOTS.length,
  bandRows: SECTIONS.length + 1,
  corrected: { code: corrected.code, slot: SLOTS[corrected.slotIdx].label, v1: corrected.venue, v2: V2_VENUE },
  duplicateNames: dupNames,
  files: {
    v1: `source/部门日程_2026-12-09_v1.html (${Buffer.byteLength(v1)}B, sha12=${hash(v1)})`,
    v2: `source/部门日程_2026-12-09_v2_更正T2-13.html (${Buffer.byteLength(v2)}B, sha12=${hash(v2)})`,
  },
}, null, 2));
