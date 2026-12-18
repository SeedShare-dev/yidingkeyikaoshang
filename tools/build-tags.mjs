/**
 * tools/build-tags.mjs — 细粒度考点标签（规则版，0 token）
 * 用法：node tools/build-tags.mjs [--all]
 */
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';

const ROOT = process.cwd();
const ALL = process.argv.includes('--all');
const tiku = new DatabaseSync(path.join(ROOT, 'tiku.db'));
const practice = new DatabaseSync(path.join(ROOT, 'practice.db'));

practice.exec(`CREATE TABLE IF NOT EXISTS question_tags (question_id INTEGER NOT NULL, subject TEXT NOT NULL DEFAULT '', tag TEXT NOT NULL, PRIMARY KEY (question_id, tag))`);
practice.exec('CREATE INDEX IF NOT EXISTS idx_qt_tag ON question_tags(tag)');

const RULES = [
  ['法律', /(宪法|民法典|刑法|行政法|诉讼法|合同|侵权|违法|犯罪|立法|法条|条例|处罚|司法|判决|仲裁|专利|著作权|商标|婚姻|继承|监护|赔偿|行政处罚|行政许可|行政复议)/],
  ['政治', /(马克思|毛泽东|邓小平|习近平|中国特色社会主义|中国共产党|党的领导|人民代表大会|政协|一国两制|民主|共产主义|初级阶段|主要矛盾|五位一体|四个全面)/],
  ['经济', /(通货膨胀|通货紧缩|GDP|国民收入|财政|货币|供求|价格|税收|银行|汇率|利率|市场|经济体制|基尼系数|CPI|恩格尔|供给侧)/],
  ['管理', /(行政管理|组织|领导|决策|激励|绩效考核|职能|公共服务|危机管理|人力资源管理|编制)/],
  ['公文', /(公文|通知|请示|报告|批复|函|纪要|决定|命令|公告|主送|抄送|发文|行文|密级)/],
  ['科技', /(物理|化学|生物|医学|天文|航天|计算机|互联网|人工智能|新能源|基因|病毒|疫苗|材料|能量|光年|量子)/],
  ['人文', /(文学|历史|朝代|诗经|唐诗|宋词|著作|书法|绘画|哲学|宗教|民俗|非遗|传统节日|史记|四书五经)/],
  ['地理', /(气候|地形|河流|山脉|海洋|经度|纬度|省份|自治区|地质|地貌|季风|洋流|高原|盆地|沙漠)/],
  ['时政', /(两会|二十大|三中全会|十四五|十五五|政府工作报告|新质生产力|乡村振兴|共同富裕|碳达峰|碳中和|规划纲要)/],
  ['军事', /(军事|国防|军队|武器|战争|战役|航母|导弹|兵法)/],
  ['言语理解', /(填入.{0,6}(横线|划横线)|依次填入|意在说明|这段文字|文段|成语|词语|语句排序|主旨|标题填入)/],
  ['判断推理', /(最能(削弱|加强|支持|质疑)|定义判断|类比推理|图形推理|下列属于.{0,10}的是|逻辑推理|前提是|结论是)/],
  ['资料分析', /(同比|环比|比重|增长率|增速|年平均|百分点|占.{0,8}比例|进出口额)/],
  ['数量关系', /(工程问题|行程问题|牛吃草|概率|排列组合|浓度问题|年龄问题|几何|利润|水池|相遇|追及)/],
  ['生活常识', /(煤气|触电|消防|急救|食品|营养|维生素|药物|睡眠|运动损伤|家用电器|垃圾分类)/],
];

const targets = ALL ? [['事业编·公基', null], ['公务员·行测', '常识判断']] : [['事业编·公基', null]];
const del = practice.prepare('DELETE FROM question_tags WHERE question_id = ?');
const ins = practice.prepare('INSERT OR REPLACE INTO question_tags (question_id, subject, tag) VALUES (?, ?, ?)');

practice.exec('BEGIN');
let total = 0;
const counts = {};
for (const [subject, category] of targets) {
  let rows;
  if (category) {
    const ids = practice.prepare('SELECT question_id id FROM question_categories WHERE subject = ? AND category = ?').all(subject, category).map((r) => r.id);
    rows = [];
    for (let i = 0; i < ids.length; i += 500) {
      const chunk = ids.slice(i, i + 500);
      const qs = tiku.prepare('SELECT questionId id, content c FROM questions WHERE questionId IN (' + chunk.map(() => '?').join(',') + ')').all(...chunk);
      rows.push(...qs);
    }
  } else {
    rows = tiku.prepare('SELECT DISTINCT q.questionId id, q.content c FROM questions q JOIN papers p ON p.id = q.paperId WHERE p.subjectName = ?').all(subject);
  }
  for (const r of rows) {
    const text = String(r.c || '').slice(0, 400);
    const tags = RULES.filter(([, re]) => re.test(text)).map(([t]) => t);
    if (!tags.length) tags.push('其他');
    del.run(r.id);
    for (const t of tags) {
      ins.run(r.id, subject, t);
      counts[subject + '·' + t] = (counts[subject + '·' + t] || 0) + 1;
    }
    total++;
  }
  console.log(`${subject}${category ? '·' + category : ''}: ${rows.length} 题已打标`);
}
practice.exec('COMMIT');
console.log('\n题量:', total);
Object.entries(counts).sort((a, b) => b[1] - a[1]).forEach(([k, v]) => console.log('  ' + k + ': ' + v));

// ---------- 资料分析：按七章考点打标（用问法分类器，和「四问识别」同一套规则） ----------
import { classifyDataQuestion } from '../public/lib/dataclass.js';
const TOPIC_TAG = {
  abrx: '资料·ABRX',
  bizhong: '资料·比重',
  yanshui: '资料·盐水',
  bijiao: '资料·比较',
  beishu: '资料·平均倍数',
};
practice.exec('BEGIN');
let dz = 0;
const dzIds = practice.prepare("SELECT question_id id FROM question_categories WHERE subject = '公务员·行测' AND category = '资料分析'").all().map((r) => r.id);
for (let i = 0; i < dzIds.length; i += 500) {
  const chunk = dzIds.slice(i, i + 500);
  const qs = tiku.prepare('SELECT questionId id, content c FROM questions WHERE questionId IN (' + chunk.map(() => '?').join(',') + ')').all(...chunk);
  for (const r of qs) {
    const c = classifyDataQuestion({ content: r.c, options: [] });
    const tag = TOPIC_TAG[c.topic];
    if (!tag || !c.keyword) continue;
    del.run(r.id);
    ins.run(r.id, '公务员·行测', tag);
    dz++;
  }
}
console.log('资料分析考点标签:', dz, '题');
