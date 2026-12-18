// public/lib/dataclass.js — 资料分析「问法 → 求什么量 / 七章考点」规则分类器（0 token）
// 依据：花生十三《资料分析笔记》体系（ABRX / 比重 / 盐水 / 比较 / 平均倍数）

export const ASKS = {
  A: { key: 'A', name: '现期量', desc: '直接求今年的值 / 某个绝对量' },
  B: { key: 'B', name: '基期量', desc: '求上年、去年、基期的值' },
  X: { key: 'X', name: '增长量', desc: '增长/减少了多少（绝对量）' },
  R: { key: 'R', name: '增长率', desc: '增长百分之几 / 增速 / 增幅' },
  P: { key: 'P', name: '比重', desc: '占…比重 / 占比 / 贡献率' },
  M: { key: 'M', name: '平均数', desc: '人均 / 亩均 / 平均每月' },
  N: { key: 'N', name: '倍数', desc: '是…的几倍 / 多几倍' },
  C: { key: 'C', name: '比较', desc: '谁最高/最低、排序、增长最快' },
  S: { key: 'S', name: '综合分析', desc: '下列正确/错误的是、能推出的是' },
};

export const TOPICS = {
  abrx: { key: 'abrx', name: 'ABRX 类', desc: '已知两个求另一个（基期/现期/增长量/增长率）' },
  bizhong: { key: 'bizhong', name: '比重类', desc: '现期比重 / 基期比重 / 比重变化' },
  yanshui: { key: 'yanshui', name: '盐水类', desc: '混合增长率、十字交叉' },
  bijiao: { key: 'bijiao', name: '比较类', desc: '比值大小比较、趋势法' },
  beishu: { key: 'beishu', name: '平均倍数类', desc: '平均数、倍数' },
  other: { key: 'other', name: '其他', desc: '综合分析 / 无法归类' },
};

/** 问什么量：按关键词优先级匹配（先具体后笼统） */
export function classifyAsk(text = '') {
  const t = String(text || '').replace(/\s+/g, '');
  const hit = (re) => { const m = t.match(re); return m ? m[0] : ''; };
  // 综合分析（不能直接算某个量）
  let k = hit(/(下列说法(?:正确|错误|不正确)|以下说法(?:正确|错误)|能够?推出的是|不能推出的是|正确的有几项)/);
  if (k) return { ask: 'S', keyword: k, why: '综合分析题（逐项判断），不是单点计算' };
  // 比较类优先（"最高/最低/最接近"常与比重/增速同现）
  k = hit(/(最高|最低|最大|最小|最接近|最相似|排序|从大到小|从小到大|增幅最大|增速最快|增速最慢|涨幅最大|下降最快|排名)/);
  if (k) return { ask: 'C', keyword: k, why: '出现排序/极值/最接近词' };
  // 盐水（混合）
  k = hit(/(混合增长|整体增速|总体增速|介于.*之间|十字交叉|盐水)/);
  if (k) return { ask: 'R', keyword: k, why: '混合增长率题（盐水类），求的是增速' };
  // 比重
  k = hit(/(占[^，。；]{0,8}比重|占比|比重|贡献率|所占比例)/);
  if (k) return { ask: 'P', keyword: k, why: '出现"比重/占比/贡献率"' };
  // 倍数
  k = hit(/(的多少倍|是.{0,12}的.{0,4}倍|多几倍|翻了几?番)/);
  if (k) return { ask: 'N', keyword: k, why: '出现"倍/翻番"' };
  // 平均数
  k = hit(/(平均|人均|亩均|单位面积|每万|每月|日均|年均)/);
  if (k) return { ask: 'M', keyword: k, why: '出现"平均/人均/亩均"' };
  // 增长量（先于增长率：因为"减少约多少"是量）
  k = hit(/(增长量|增加值|增长额|增加了?约?多少|减少了?约?多少|约增加|约减少|同比增加约|同比减少约|增加了?约?[0-9.]+|减少了?约?[0-9.]+)/);
  if (k) return { ask: 'X', keyword: k, why: '问"增加/减少了多少"=绝对量' };
  // 增长率
  k = hit(/(增长率|增速|增幅|增长速度|增长幅度|上涨了?|下降了?|同比.{0,6}%|百分之几)/);
  if (k) return { ask: 'R', keyword: k, why: '问"增长百分之几/增速"' };
  // 基期
  k = hit(/(上年|去年|前年|基期|同期|比.{0,8}年.{0,4}(增长|下降)|较.{0,8}(上年|去年|同期))/);
  if (k) return { ask: 'B', keyword: k, why: '问"上年/去年/基期"=基期量' };
  // 现期
  k = hit(/(今年|本年|该年|当期|现期|20\d{2}年(?:末|底)?(?:约|的)?(?:是|为|达到))/);
  if (k) return { ask: 'A', keyword: k, why: '问当前年份的值=现期量' };
  return { ask: 'A', keyword: '', why: '未命中明确问法，默认按现期量处理' };
}

/** 七章考点 */
export function classifyTopic(text = '', ask = '') {
  const t = String(text || '').replace(/\s+/g, '');
  if (/(混合增长|整体增速|总体增速|十字交叉|盐水)/.test(t)) return 'yanshui';
  if (/(最高|最低|最大|最小|排序|从大到小|从小到大|增幅最大|增速最快|增速最慢|排名)/.test(t)) return 'bijiao';
  if (ask === 'S') return 'other';
  if (/(占[^，。；]{0,8}比重|占比|比重|贡献率)/.test(t)) return 'bizhong';
  if (ask === 'M' || ask === 'N' || /(平均|人均|亩均|的多少倍|多几倍)/.test(t)) return 'beishu';
  if (['A', 'B', 'X', 'R'].includes(ask) || /(增长|下降|基期|现期|增速|同比|环比)/.test(t)) return 'abrx';
  return 'other';
}

/** 一体化分类 */
export function classifyDataQuestion({ content = '', options = [] } = {}) {
  const ask = classifyAsk(content);
  const topic = classifyTopic(content, ask.ask);
  // 置信度：命中关键词 + 选项是否数值型
  const numericOpts = (options || []).filter((o) => /\d/.test(String(o))).length;
  const confidence = (ask.keyword ? 0.7 : 0.3) + (numericOpts >= 2 ? 0.2 : 0) + (topic !== 'other' ? 0.1 : 0);
  return {
    ask: ask.ask,
    askName: ASKS[ask.ask]?.name || '未知',
    keyword: ask.keyword,
    why: ask.why,
    topic,
    topicName: TOPICS[topic]?.name || '其他',
    confidence: Math.min(1, Math.round(confidence * 100) / 100),
  };
}