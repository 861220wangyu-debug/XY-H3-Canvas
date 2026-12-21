// H3 六段/三段视频提示词 -> TrumanMap 可解析的简化剧本。
// 只做确定性结构转换：角色名、场景、时间、动作节拍和对白；不生成运镜关键帧。

const NAME = '[\\u4e00-\\u9fa5A-Za-z][\\u4e00-\\u9fa5A-Za-z0-9_·\\- ]{0,19}?';
const TIME_WORD = /(夜|晚|黄昏|傍晚|深夜|凌晨|霓虹|彩灯|月光|夜景|NIGHT|EVENING|DUSK)/i;
const DUSK_WORD = /(黄昏|傍晚|夕阳|DUSK|SUNSET)/i;

export function isH3CoveragePrompt(text) {
  const s = String(text || '');
  return /subject_definitions|<Subject\s+\d+>|<Picture\s+\d+>|detailed_description|overall_soundscape|non_diegetic_music/i.test(s);
}

function cleanName(value) {
  return String(value || '')
    .replace(/^(?:角色|人物|场景|空间|是|为|的)+/, '')
    .replace(/[，。；;：:、\s]+$/, '')
    .trim()
    .slice(0, 20);
}

// 当前 H3 英文提示词会把同一批角色写成拼音名；在中英混排工程里统一到中文角色名，避免 Lin Wan/Su/Su Su 被拆成不同人。
export function canonicalH3Name(value, sourceText = '') {
  const raw = cleanName(value);
  const key = raw.toLowerCase().replace(/\s+/g, ' ');
  const bilingualChristmasCast = /lin\s*wan/i.test(sourceText) && /(?:su\s*su|\bsu\b)/i.test(sourceText);
  if (bilingualChristmasCast) {
    if (key === 'lin wan' || key === 'lin') return '林晚';
    if (key === 'su su' || key === 'su') return '苏苏';
  }
  return raw;
}

export function replaceH3NameAliases(value, sourceText = value) {
  let text = String(value || '');
  if (/lin\s*wan/i.test(sourceText) && /(?:su\s*su|\bsu\b)/i.test(sourceText)) {
    text = text.replace(/Lin\s*Wan/gi, '林晚');
    text = text.replace(/Su\s*Su/gi, '苏苏');
    text = text.replace(/\bSu\b/g, '苏苏');
  }
  return text;
}

function isPersonName(name) {
  if (!name || name.length < 2 || name.length > 20) return false;
  if (/^(Subject|Picture|Shot|Chinese|English|N\/A)$/i.test(name)) return false;
  if (/场景|空间|画面|镜头|公寓|客厅|卧室|厨房|街道|城市|背景|灯光|音乐|音效/.test(name)) return false;
  return true;
}

const WORN_OR_APPEARANCE_RE = /(羽绒服|外套|大衣|风衣|毛衣|针织衫|衬衫|T恤|西装|制服|上衣|裤子|长裤|牛仔裤|裙子|连衣裙|围巾|手套|帽子|鞋子|靴子|袜子|背包的肩带|发型|头发|长发|短发|刘海|妆容|五官|脸型|眼睛|眉毛|嘴唇|皮肤|clothing|coat|jacket|sweater|shirt|t-?shirt|trousers|pants|jeans|dress|skirt|scarf|glove|hat|cap|shoe|boot|sock|hairstyle|hair|makeup|facial feature)/i;

/** 穿在角色身上的服装、发型和五官不是场景道具，不检索素材，也不生成几何占位。 */
export function isH3WornOrAppearance(text) {
  return WORN_OR_APPEARANCE_RE.test(String(text || ''));
}

export function extractH3Names(prompt) {
  const text = String(prompt || '');
  const names = new Map();

  const remember = (id, raw) => {
    const name = canonicalH3Name(raw, text);
    if (!isPersonName(name)) return;
    if (!names.has(id)) names.set(id, name);
  };

  const englishName = '[A-Z][A-Za-z]+(?:\\s+[A-Z][A-Za-z]+){0,2}';
  const patterns = [
    new RegExp(`<Subject\\s*(\\d+)>[^。\\n]*?<Picture\\s*\\d+>[^。\\n]*?(?:角色|人物)\\s*(${NAME})(?:。|，|,|；|;|只锁|$)`, 'gi'),
    new RegExp(`<Subject\\s*(\\d+)>[^。\\n]*?(?:是|为)\\s*<Picture\\s*\\d+>[^。\\n]*?(?:角色|人物)\\s*(${NAME})(?:。|，|,|；|;|只锁|$)`, 'gi'),
    new RegExp(`来自\\s*<Picture\\s*\\d+>\\s*的\\s*(${NAME})`, 'g'),
    new RegExp(`<Subject\\s*(\\d+)>[^.\\n]{0,180}?(?:character|person)[^.\\n]{0,60}?(${englishName})(?:\\s*,|\\s+(?:in|from)\\s+<Picture|$)`, 'gi'),
    new RegExp(`<Subject\\s*(\\d+)>\\s+is\\s+(?:the\\s+)?(?:character|person)?\\s*(${englishName})(?:\\s+from|\\s*,|\\s+in|$)`, 'gi'),
    new RegExp(`<Subject\\s*(\\d+)>\\s*,?\\s*(${englishName})\\s+(?:from|in)\\s+<Picture`, 'gi'),
    new RegExp(`(${englishName})\\s*\\(S\\d+\\)\\s*(?:says|speaks)?`, 'g'),
  ];

  patterns.forEach((re, index) => {
    let m;
    while ((m = re.exec(text))) {
      if (index === 2 || index === 6) {
        // “来自 Picture 的林晚”和 “Su Su (S1)” 没有稳定 Subject 编号，按名字收集。
        const name = canonicalH3Name(m[1], text);
        if (isPersonName(name)) names.set(`name:${name}`, name);
      } else if (m[1] && m[2]) {
        remember(Number(m[1]), m[2]);
      }
    }
  });

  // 保留分析/ retention 段里的 “林晚的身份”。
  const retention = text.matchAll(/([\u4e00-\u9fa5A-Za-z][\u4e00-\u9fa5A-Za-z0-9_·\-]{1,19})(?=\s*\([^)]*\)\s*:?\s*(?:fully_preserved|身份|appears))/gi);
  for (const m of retention) {
    const name = canonicalH3Name(m[1], text);
    if (isPersonName(name)) names.set(`name:${name}`, name);
  }

  return [...new Set(names.values())];
}

function extractLocation(prompt) {
  const text = String(prompt || '');
  const patterns = [
    /<Subject\s*\d+>[^。\n]*?场景\s*([^。\n，,；;]{2,40})/,
    /<Subject\s*\d+>[^。\n]*?(?:场景图|空间)[^。\n]*?[，,]\s*([^。\n，,；;]{2,40})/,
    /(?:场景|空间|布景)[是为：:]\s*([^。\n，,；;]{2,40})/,
    /(?:在|位于)\s*([\u4e00-\u9fa5A-Za-z0-9]{2,24}?(?:客厅|卧室|厨房|餐厅|办公室|街道|教室|医院|咖啡馆|酒吧|庭院|客栈|大堂|房间|公寓))/,
  ];
  for (const re of patterns) {
    const m = text.match(re);
    const location = cleanName(m?.[1]);
    if (location && location.length >= 2) return location.slice(0, 40);
  }
  return '室内';
}

export function extractH3DetailedText(prompt) {
  const text = String(prompt || '');
  const m = text.match(/detailed_description\s*:?([\s\S]*?)(?:\n\s*(?:overall_soundscape|non_diegetic_music|soundscape|music|声音|音乐)\s*:|$)/i);
  const body = m?.[1] || text.match(/summary\s*:?([\s\S]*?)(?:\n\s*(?:retention_analysis|detailed_description)\s*:|$)/i)?.[1] || '';
  return body.trim();
}

function stripVisualTags(line, names) {
  let s = String(line || '');
  s = s.replace(/<Picture\s*\d+>/gi, '');
  s = s.replace(/<\/?d>/gi, '');
  s = s.replace(/<Subject\s*(\d+)>/gi, (_, id) => {
    const numeric = Number(id);
    return names.get(numeric) || names.get(`name:${id}`) || '';
  });
  s = replaceH3NameAliases(s);
  for (const name of names.values()) {
    s = s.replace(new RegExp(`<Subject\\s*\\d+>[^。\\n]*?${name}`, 'g'), name);
  }
  s = s.replace(/\[\s*Shot\s*\d+\s*\]/gi, '');
  s = s.replace(/\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d+)?\s*(?:[-–—~至到]{1,2}\s*\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d+)?)?/g, '');
  s = s.replace(/\bAt\s*(?=[,，])/gi, '');
  s = s.replace(/\s*(?:from|in)\s*(?=[,，])/gi, '');
  s = s.replace(/来自\s*的\s*/g, '');
  s = s.replace(/\s+/g, ' ');
  s = s.replace(/([，,。；;])\s*[，,。；;]+/g, '$1');
  s = s.replace(/^[，,\s]+|[，,\s]+$/g, '');
  // “林晚，来自 的林晚” 这类替换残留。
  for (const name of names.values()) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    s = s.replace(new RegExp(`${escaped}\\s*[，,]\\s*(?:来自\\s*)?的?\\s*${escaped}`, 'g'), name);
  }
  return s.trim();
}

function splitSentences(text) {
  // 英文 H3 用 “At 00:02.000, ...” 且句末是 ASCII 句点；先保护时间码里的小数点，避免把毫秒切成独立句子。
  const protectedText = String(text || '').replace(/(\d{1,2}:\d{2})\.(\d{1,3})/g, '$1\u0003$2');
  return protectedText
    .split(/\r?\n/)
    .flatMap(line => line.match(/[^。！？!?；;.]+[。！？!?；;.]?/g) || [])
    .map(s => s.replace(/\u0003/g, '.').trim())
    .filter(Boolean);
}

function lastMentionedName(text, names) {
  let best = { name: '', index: -1 };
  for (const name of names) {
    const index = String(text).lastIndexOf(name);
    if (index > best.index) best = { name, index };
  }
  return best.name;
}

function firstMentionedName(text, names) {
  let best = { name: '', index: Number.POSITIVE_INFINITY };
  for (const name of names) {
    const index = String(text).indexOf(name);
    if (index >= 0 && index < best.index) best = { name, index };
  }
  return best.name;
}

function speakerBeforeDialogue(sentence, names) {
  const before = sentence.split(/<d>/i)[0] || '';
  const named = lastMentionedName(before, names);
  if (named) return named;
  const m = before.match(/([\u4e00-\u9fa5A-Za-z][\u4e00-\u9fa5A-Za-z0-9_·\-]{1,19})\s*(?:\([^)]*\)|（[^）]*）)?[^：:]{0,50}[：:]\s*$/);
  return m ? canonicalH3Name(m[1], sentence) : '';
}

function dialogueText(sentence) {
  const matches = [...sentence.matchAll(/<d>\s*(?:\[[^\]]+\]\s*)?([\s\S]*?)<\/d>/gi)];
  return matches.map(m => m[1].replace(/\s+/g, ' ').trim()).filter(Boolean);
}

function stageLine(sentence, names) {
  const knownNames = [...new Set(typeof names.values === "function" ? names.values() : names)];
  const s = stripVisualTags(sentence, names);
  if (!s || s.length < 3) return '';
  if (/^(?:\[Shot|\d{1,2}:\d{2}|中景|近景|特写|全景|远景|俯拍|仰拍|跟拍|推镜|拉镜|摇镜)/.test(s) && !/[走向站坐看拿放转抬伸跑退]/.test(s)) {
    // 纯镜头术语对舞台调度价值低，保留也不会有害；这里直接丢弃，避免被当成角色动作。
    return '';
  }
  if (!knownNames.some(n => s.includes(n)) && !/[她他它]|\b(?:she|he|they|her|him|them)\b/i.test(s)) return '';
  return s.replace(/^△\s*/, '');
}

export function adaptH3CoverageScript(prompt) {
  const raw = String(prompt || '');
  if (!isH3CoveragePrompt(raw)) return raw.trim();

  const nameList = extractH3Names(raw);
  const names = new Map(nameList.map((name, i) => [i + 1, name]));
  nameList.forEach(name => names.set(`name:${name}`, name));

  const location = extractLocation(raw);
  const detailed = replaceH3NameAliases(
    extractH3DetailedText(raw).replace(/<Subject\s*(\d+)>/gi, (_, id) => names.get(Number(id)) || ''),
    raw
  );
  const time = DUSK_WORD.test(raw) ? '黄昏' : TIME_WORD.test(raw) ? '夜' : '日';
  const sceneHeading = `第1场 内景 ${location} ${time}`;

  const lines = [sceneHeading];
  if (nameList.length) lines.push(`人物：${nameList.join('、')}`);

  const actionBuffer = [];
  const flushActions = () => {
    while (actionBuffer.length) {
      const action = actionBuffer.shift();
      if (action) lines.push(`△ ${action}`);
    }
  };

  // 对白内部的感叹号/问号不能被按句切分，否则 <d> 闭合标签会落到下一句。
  const dialogueMarks = [];
  const protectedDetailed = detailed.replace(/<d>[\s\S]*?<\/d>/gi, tag =>
    tag.replace(/[。！？!?；;]/g, mark => {
      const token = `\u0001${dialogueMarks.length}\u0002`;
      dialogueMarks.push(mark);
      return token;
    }));

  for (const rawSentence of splitSentences(protectedDetailed)) {
    const sentence = rawSentence.replace(/\u0001(\d+)\u0002/g, (_, index) => dialogueMarks[Number(index)] ?? "。");
    const dialogues = dialogueText(sentence);
    if (dialogues.length) {
      const speaker = speakerBeforeDialogue(sentence, nameList) || nameList[0] || '角色';
      const beforeAction = stripVisualTags(sentence.split(/<d>/i)[0] || '', names)
        .replace(new RegExp(`^${speaker}[^：:]*[：:]?`), '')
        .replace(/[（(][^）)]*(?:S\d+|Chinese|English)[^）)]*[）)]/gi, '')
        .trim();
      if (beforeAction && beforeAction.length >= 4 && /[走向站坐看拿放转抬伸跑退笑皱眉停顿]/.test(beforeAction)) {
        actionBuffer.push(beforeAction);
      }
      flushActions();
      for (const text of dialogues) lines.push(`${speaker}：${text}`);
      const after = stripVisualTags(sentence.split(/<\/d>/i)[1] || '', names);
      if (after && after.length >= 4 && /[走向站坐看拿放转抬伸跑退]/.test(after)) actionBuffer.push(after);
      flushActions();
      continue;
    }

    const action = stageLine(sentence, names);
    if (action) actionBuffer.push(action);
  }
  flushActions();

  // 至少给导演解析器一个可用动作行，避免纯对白外没有调度。
  if (lines.length <= 2 && nameList.length) {
    lines.push(`△ ${nameList.join('和')}在${location}中面对面站立。`);
  }

  return [...new Set(lines.map(line => line.trim()).filter(Boolean))].join('\n').slice(0, 18000);
}

const COLOR_WORDS = new Map([
  ['酒红色', '#7f1d1d'], ['酒红', '#7f1d1d'], ['红色', '#dc2626'], ['大红', '#dc2626'], ['粉红', '#f472b6'], ['粉色', '#f9a8d4'],
  ['白色', '#f8fafc'], ['黑色', '#111827'], ['蓝色', '#38bdf8'], ['深蓝', '#1d4ed8'],
  ['绿色', '#16a34a'], ['金色', '#eab308'], ['黄色', '#facc15'], ['紫色', '#a855f7'],
  ['银色', '#cbd5e1'], ['灰色', '#94a3b8'], ['棕色', '#92400e'], ['橙色', '#fb923c'],
]);

const PROP_RULES = [
  { keys: ['鸡尾酒', '红酒杯', '高脚杯', '酒杯', '玻璃杯', '水杯', '杯子', 'cocktail glass', 'wine glass', 'glass', 'cup'], label: '酒杯', shape: 'cylinder', color: '#f9a8d4', scale: [0.075, 0.18, 0.075], zone: 'table' },
  { keys: ['圣诞苹果礼盒', '苹果礼盒', '苹果盒', '平安果礼盒'], label: '圣诞苹果礼盒', shape: 'box', color: '#b91c1c', scale: [0.16, 0.14, 0.16], zone: 'table' },
  { keys: ['礼物盒', '礼品盒', '礼盒', '礼物', 'gift box', 'present box', 'gift', 'present'], label: '礼盒', shape: 'box', color: '#dc2626', scale: [0.24, 0.18, 0.24], zone: 'table' },
  { keys: ['圣诞树', 'christmas tree'], label: '圣诞树', shape: 'cone', color: '#15803d', fixedColor: true, scale: [0.72, 1.65, 0.72], zone: 'back' },
  { keys: ['酒瓶', '瓶子', '饮料瓶', 'bottle'], label: '瓶子', shape: 'cylinder', color: '#7c3aed', scale: [0.08, 0.28, 0.08], zone: 'table' },
  { keys: ['蛋糕', 'cake'], label: '蛋糕', shape: 'cylinder', color: '#f9a8d4', scale: [0.24, 0.16, 0.24], zone: 'table' },
  { keys: ['花束', '鲜花', '花', 'flowers', 'bouquet'], label: '花束', shape: 'sphere', color: '#fb7185', scale: [0.18, 0.22, 0.18], zone: 'table' },
  { keys: ['手机', '电话', 'mobile phone', 'phone'], label: '手机', shape: 'box', color: '#111827', scale: [0.08, 0.015, 0.16], zone: 'table' },
  { keys: ['钥匙', 'keys', 'key'], label: '钥匙', shape: 'box', color: '#eab308', scale: [0.04, 0.012, 0.12], zone: 'table' },
  { keys: ['手提包', '包包', '皮包', '包', 'handbag', 'bag'], label: '包', shape: 'box', color: '#92400e', scale: [0.32, 0.24, 0.12], zone: 'sofa' },
  { keys: ['文件袋', '文件', '合同', '纸张', '信', 'document', 'paper', 'letter'], label: '文件', shape: 'box', color: '#e5e7eb', scale: [0.24, 0.025, 0.32], zone: 'table' },
  { keys: ['行李箱', '箱子', '皮箱', 'suitcase'], label: '行李箱', shape: 'box', color: '#475569', scale: [0.42, 0.55, 0.24], zone: 'floor' },
  { keys: ['伞', '雨伞', 'umbrella'], label: '雨伞', shape: 'cylinder', color: '#0ea5e9', scale: [0.04, 0.72, 0.04], zone: 'floor' },
];

const PROP_SUFFIX = /(盒|杯|瓶|包|裙|衣服|外套|围巾|帽|机|纸|文件|花|蛋糕|钥匙|伞|箱|袋|礼物|酒杯|饮料|遥控器|话筒|相机|电脑|平板|cup|glass|bottle|box|bag|phone|paper|letter|cake|flower|key|umbrella|dress|skirt|coat|jacket|hat)$/i;
const PROP_STOP = /(手|手腕|手臂|头发|脸|眼睛|眼神|嘴|唇|身体|肩膀|腰|腿|脚|方向|画面|镜头|时间|声音|音乐|灯光|空间|客厅|卧室|厨房|桌子|茶几|沙发|椅子|柜子|书架|墙|门|窗|地板|天花板)/;

function colorNear(text, fallback) {
  for (const [word, hex] of COLOR_WORDS) if (text.includes(word)) return { color: hex, colorWord: word };
  const english = text.match(/\b(red|pink|white|black|blue|green|gold|yellow|purple|silver|gray|grey|brown|orange)\b/i)?.[1]?.toLowerCase();
  const map = { red: '#dc2626', pink: '#f9a8d4', white: '#f8fafc', black: '#111827', blue: '#38bdf8', green: '#16a34a', gold: '#eab308', yellow: '#facc15', purple: '#a855f7', silver: '#cbd5e1', gray: '#94a3b8', grey: '#94a3b8', brown: '#92400e', orange: '#fb923c' };
  return { color: map[english] || fallback, colorWord: '' };
}

function cleanPropPhrase(value) {
  let s = String(value || '');
  s = s.replace(/<[^>]+>/g, '');
  s = s.replace(/^(?:挂在|放在|摆在|落在|拿在|握在|端在|捧在|拎在|夹在|伸向|拿起|抓起|放下|接过|打开|摆弄|整理|拿着|握着|端着|捧着|拎着|攥着|夹着)+/, '');
  s = s.replace(/^(?:一个|一只|一条|一份|一把|那件|这个|那个|这条|那份|那只|在|的)+/, '');
  if (s.includes('的')) s = s.split('的').pop();
  return s.replace(/[，。；：、\s]+$/g, '').trim().slice(0, 14);
}

function makeProp(spec, context = '') {
  if (spec.fixedColor) {
    return { key: spec.key || spec.label, label: spec.label, shape: spec.shape, color: spec.color, scale: spec.scale, zone: spec.zone };
  }
  const { color, colorWord } = colorNear(context, spec.color);
  const label = colorWord && !spec.label.includes(colorWord) ? `${colorWord}${spec.label}` : spec.label;
  return {
    key: spec.key || spec.label,
    label,
    shape: spec.shape,
    color,
    scale: spec.scale,
    zone: spec.zone,
  };
}

export function extractH3Props(prompt) {
  const raw = String(prompt || '');
  if (!isH3CoveragePrompt(raw)) return [];
  const detailed = extractH3DetailedText(raw);
  const source = detailed || raw;
  const definitions = raw;
  const found = [];
  const seen = new Set();

  const push = (spec, context = source) => {
    const key = spec.key || spec.label;
    if (!key || seen.has(key)) return;
    seen.add(key);
    found.push(makeProp({ ...spec, key }, context));
  };

  // Subject 定义里的“道具/物品”是最稳定的剧情道具来源；服装和外观项直接忽略。
  const subjectPropPatterns = [
    /<Subject\s*\d+>[^。\n]*?(?:道具|物品)(?:[^\u4e00-\u9fa5A-Za-z0-9]{0,6})([\u4e00-\u9fa5A-Za-z0-9·]{2,18})/g,
    /<Subject\s*\d+>\s*is\s+(?:a|an|the)?\s*(?:prop|object)\s*[:：]?\s*([A-Za-z0-9][A-Za-z0-9 -]{2,28})/gi,
  ];
  for (const re of subjectPropPatterns) {
    let m;
    while ((m = re.exec(definitions))) {
      const label = cleanPropPhrase(m[1]);
      if (!label || isH3WornOrAppearance(label)) continue;
      push({
        key: label,
        label,
        shape: /(杯|瓶|罐|筒|cup|bottle|glass)/i.test(label) ? 'cylinder' : 'box',
        color: '#c8b28a',
        scale: [0.22, 0.22, 0.22],
        zone: /(桌|台|几|杯|盒|纸|手机|钥匙|文件)/.test(label) ? 'table' : 'floor',
      }, m[0]);
    }
  }

  const sentences = splitSentences(source);
  for (const rule of PROP_RULES) {
    const lowerSource = source.toLowerCase();
    const hitKey = rule.keys.find(key => lowerSource.includes(key.toLowerCase()));
    if (!hitKey || isH3WornOrAppearance(rule.label)) continue;
    const context = sentences.find(sentence => sentence.toLowerCase().includes(hitKey.toLowerCase())) || source;
    push({ ...rule, key: rule.label }, context);
  }

  const verbPatterns = [
    /(?:拿着|举起|握着|端着|捧着|拎着|攥着|夹着|拿起|抓起|放下|伸向|接过|打开|摆弄|整理)([^，。；：、]{1,18})/g,
    /(?:holding|carrying|grabbing|picking up|putting down|reaching for|organizing)\s+(?:a|an|the)?\s*([a-z][a-z -]{1,28})/gi,
  ];
  for (const re of verbPatterns) {
    let m;
    while ((m = re.exec(source))) {
      const phrase = cleanPropPhrase(m[1]);
      if (!phrase || phrase.length < 2 || phrase.length > 14 || PROP_STOP.test(phrase) || !PROP_SUFFIX.test(phrase)) continue;
      if (isH3WornOrAppearance(phrase)) continue;
      if ([...seen].some(key => phrase.includes(key) || key.includes(phrase))) continue;
      const isTable = /(杯|瓶|盒|纸|文件|花|蛋糕|钥匙|手机|电脑|相机|遥控器)/.test(phrase);
      push({
        key: phrase,
        label: phrase,
        shape: isTable ? 'cylinder' : 'box',
        color: '#d6c3a5',
        scale: [0.22, 0.22, 0.22],
        zone: isTable ? 'table' : 'floor',
      }, m[0]);
    }
  }

  const normalizePropCore = value => String(value || '').replace(/^(?:酒红|红色|粉红|粉色|白色|黑色|蓝色|深蓝|绿色|金色|黄色|紫色|银色|灰色|棕色|橙色)+色?/, '');
  const deduped = [];
  for (const item of found) {
    const core = normalizePropCore(item.label);
    const duplicateIndex = deduped.findIndex(existing => {
      const other = normalizePropCore(existing.label);
      return core && other && (core.includes(other) || other.includes(core));
    });
    if (duplicateIndex < 0) {
      deduped.push(item);
    } else if (core.length > normalizePropCore(deduped[duplicateIndex].label).length) {
      deduped[duplicateIndex] = item;
    }
  }
  return deduped.slice(0, 10);
}

export function h3ProxyPosition(zone, index) {
  if (zone === 'table') return { x: -0.42 + (index % 4) * 0.28, y: 0.43, z: 0.08 };
  if (zone === 'sofa') return { x: 0.15 + (index % 4) * 0.34, y: 0.86, z: 1.82 };
  if (zone === 'back') return { x: 2.85 - (index % 3) * 0.55, y: 0, z: -2.72 };
  const angle = -0.9 + (index % 6) * 0.36;
  return { x: Math.sin(angle) * 2.35, y: 0, z: -1.55 + Math.cos(angle) * 0.55 };
}

const H3_FURNITURE_RULES = [
  { key: 'sofa', label: '沙发', width: 2.7, depth: 1.05 },
  { key: 'table', label: '茶几', width: 1.25, depth: 0.65 },
  { key: 'table', label: '餐桌', width: 1.5, depth: 0.85 },
  { key: 'table', label: '书桌', width: 1.35, depth: 0.65 },
  { key: 'tree', label: '圣诞树', width: 0.9, depth: 0.9 },
  { key: 'bed', label: '床', width: 1.75, depth: 2.1 },
  { key: 'bar', label: '吧台', width: 1.8, depth: 0.65 },
  { key: 'counter', label: '柜台', width: 1.6, depth: 0.65 },
  { key: 'door', label: '房门', width: 0.9, depth: 0.18 },
  { key: 'door', label: '大门', width: 1.1, depth: 0.18 },
  { key: 'window', label: '落地窗', width: 2.2, depth: 0.18 },
  { key: 'window', label: '窗户', width: 1.6, depth: 0.18 },
];

function escapeRegExp(value) {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function chineseMeters(value) {
  if (!value) return undefined;
  if (/^\d/.test(value)) return Number(value);
  const digits = { 一: 1, 两: 2, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
  if (value === '十') return 10;
  if (value.includes('十')) {
    const [left, right] = value.split('十');
    return (digits[left] ?? 1) * 10 + (digits[right] ?? 0);
  }
  return digits[value];
}

function h3ScreenVector(sentence) {
  let x = 0;
  let depth = 0;
  if (/画面(?:最)?左侧|画面左边|从左侧入|从左边入|screen left|frame left|\bon the left\b|\bleft of the frame\b|\bleft foreground\b|\bfrom the left\b/i.test(sentence)) x = -1;
  else if (/画面(?:最)?右侧|画面右边|从右侧入|从右边入|screen right|frame right|\bon the right\b|\bright of the frame\b|\bright foreground\b|\bfrom the right\b/i.test(sentence)) x = 1;
  if (/前景|镜头前|画面前方|foreground|medium foreground/i.test(sentence)) depth = -1;
  else if (/后景|背景深处|画面深处|后方|background/i.test(sentence)) depth = 1;
  else if (/中景|midground/i.test(sentence)) depth = 0;
  return x || depth ? { x, depth } : undefined;
}

function h3Facing(sentence) {
  if (/面向画面右|脸朝(?:画面)?右|看向画面右|面朝右|faces? (?:screen )?right/i.test(sentence)) return { type: 'screen', x: 1, depth: 0 };
  if (/面向画面左|脸朝(?:画面)?左|看向画面左|面朝左|faces? (?:screen )?left/i.test(sentence)) return { type: 'screen', x: -1, depth: 0 };
  if (/面向镜头|看向镜头|正对镜头|faces? (?:the )?camera/i.test(sentence)) return { type: 'screen', x: 0, depth: -1 };
  if (/背对镜头|背向镜头|faces? away from (?:the )?camera/i.test(sentence)) return { type: 'screen', x: 0, depth: 1 };
  return undefined;
}

const H3_ANCHOR_ALIASES = {
  sofa: ['沙发', '贵妃', 'sofa', 'couch'],
  table: ['茶几', '咖啡桌', 'coffee table', '茶几桌', '桌子', 'table'],
  tree: ['圣诞树', 'christmas tree'],
  bed: ['床', 'bed'],
  bar: ['吧台', 'bar counter'],
  counter: ['柜台', 'counter'],
  door: ['房门', '大门', '门', 'door'],
  window: ['落地窗', '窗户', 'floor-to-ceiling window', 'window'],
};

function h3Anchor(sentence, includeMovementTarget = false) {
  // “走向圣诞树前方”是运动终点，不是开场站位；初始锚点只认站/坐/位于/镜首等静态描述。
  if (!includeMovementTarget && /(?:走向|走到|跑向|奔向|冲向|移步|walk(?:s|ing)? toward)/.test(sentence) && !/(?:停在|站在|坐在|位于|镜首|stop|stand)/i.test(sentence)) return undefined;
  for (const rule of H3_FURNITURE_RULES) {
    const aliases = H3_ANCHOR_ALIASES[rule.key] ?? [rule.label];
    const alias = aliases.find(word => sentence.toLowerCase().includes(word.toLowerCase()));
    if (!alias) continue;
    const index = sentence.toLowerCase().indexOf(alias.toLowerCase());
    const around = sentence.slice(Math.max(0, index - 14), index + alias.length + 18);
    let side = 'near';
    if (/左侧|左边|左面|left side/i.test(around)) side = 'left';
    else if (/右侧|右边|右面|right side/i.test(around)) side = 'right';
    else if (/前方|前面|前侧|面前|in front/i.test(around)) side = 'front';
    else if (/后方|后面|背后|身后|behind/i.test(around)) side = 'back';
    else if (/旁边|身旁|一侧|beside|next to/i.test(around)) side = 'side';
    return { key: rule.key, label: rule.label, side, width: rule.width, depth: rule.depth };
  }
  return undefined;
}

function h3Relation(sentence, actor, names) {
  for (const target of names) {
    if (target === actor || !sentence.includes(target)) continue;
    const escaped = escapeRegExp(target);
    if (new RegExp(`(?:in front of|opposite|face-to-face with)\\s*[^.,;]{0,24}?${escaped}`, 'i').test(sentence)) {
      return { target, side: 'front', distance: 2 };
    }
    const re = new RegExp(
      `(?:停在|站在|走到|走向|走到了|位于|在|stop(?:s)? (?:in front of|opposite)|walk(?:s)? (?:to|toward))\\s*${escaped}[^，。；]{0,18}?` +
      `(左前方|右前方|左后方|右后方|正前方|前方|对面|左侧|左边|右侧|右边|旁边|in front of|opposite|left|right|beside)?` +
      `(?:约?\\s*([0-9]+(?:\\.[0-9]+)?|[一二两三四五六七八九十]+)\\s*米)?`,
      'i'
    );
    const m = sentence.match(re);
    if (!m) continue;
    const rawSide = (m[1] || 'front').toLowerCase();
    const side = /左前|front-left/.test(rawSide)
      ? 'front-left'
      : /右前|front-right/.test(rawSide)
        ? 'front-right'
        : /左后|back-left/.test(rawSide)
          ? 'back-left'
          : /右后|back-right/.test(rawSide)
            ? 'back-right'
            : /左|left/.test(rawSide)
              ? 'left'
              : /右|right/.test(rawSide)
                ? 'right'
                : /旁|beside/.test(rawSide) ? 'side' : 'front';
    const distanceMatch = sentence.match(/(?:约|距离)?\s*([0-9]+(?:\.[0-9]+)?|[一二两三四五六七八九十]+)\s*米/);
    return {
      target,
      side,
      distance: chineseMeters(m[2]) ?? chineseMeters(distanceMatch?.[1]) ?? (/对面|opposite/.test(rawSide) ? 1.6 : undefined),
    };
  }
  return undefined;
}

/** 处理“苏苏站在她右前方”这类代词和右前/左后复合方位；按逗号分句，避免一句多人时把关系挂到第一个角色。 */
function h3RelativePlacement(sentence, names) {
  for (const clause of String(sentence || '').split(/[，,；;。]/)) {
    const actorOrder = names
      .map(name => ({ name, index: clause.indexOf(name) }))
      .filter(item => item.index >= 0)
      .sort((a, b) => a.index - b.index);
    let actor = actorOrder[0]?.name || '';
    const positionMatch = clause.match(/(?:停在|站在|走到|位于|在)[^，。；]{0,24}?(左前方|右前方|左后方|右后方|正前方|前方|对面|左侧|左边|右侧|右边|旁边)/);
    if (!actor || !positionMatch) continue;

    const otherNames = names.filter(name => name !== actor);
    let target = otherNames.find(name => {
      const positionAt = positionMatch.index ?? 0;
      const nameAt = clause.indexOf(name);
      return nameAt >= 0 && nameAt < positionAt + positionMatch[0].length;
    }) || '';

    if (!target && /(她|他|对方|him|her|them)/i.test(clause) && otherNames.length === 1) target = otherNames[0];
    if (!target) continue;

    const rawSide = positionMatch[1];
    const side = /左前/.test(rawSide)
      ? 'front-left'
      : /右前/.test(rawSide)
        ? 'front-right'
        : /左后/.test(rawSide)
          ? 'back-left'
          : /右后/.test(rawSide)
            ? 'back-right'
            : /左/.test(rawSide) ? 'left' : /右/.test(rawSide) ? 'right' : /旁/.test(rawSide) ? 'side' : 'front';
    const distanceText = clause.match(/(?:约|距离)?\s*([0-9]+(?:\.[0-9]+)?|[一二两三四五六七八九十]+)\s*米/);
    return {
      actor,
      relation: {
        target,
        side,
        distance: chineseMeters(distanceText?.[1]) ?? (/对面|前方/.test(rawSide) ? 1.5 : 1.15),
      },
    };
  }
  return undefined;
}

/**
 * 从 H3 正文提取确定性站位线索。坐标换算由宿主结合当前编辑器视角和家具包围盒完成，
 * 这里只返回“画面左右/前后、家具锚点、人物相对关系、朝向”。
 */
export function extractH3Blocking(prompt) {
  const raw = String(prompt || '');
  if (!isH3CoveragePrompt(raw)) return [];
  const names = extractH3Names(raw);
  if (!names.length) return [];
  const nameMap = new Map(names.map((name, i) => [i + 1, name]));
  const detailed = replaceH3NameAliases(
    extractH3DetailedText(raw).replace(/<Subject\s*(\d+)>/gi, (_, id) => nameMap.get(Number(id)) || ''),
    raw
  );
  const people = new Map();

  for (const sentence of splitSentences(detailed)) {
    const actor = names
      .map(name => ({ name, index: sentence.indexOf(name) }))
      .filter(item => item.index >= 0)
      .sort((a, b) => a.index - b.index)[0]?.name;
    if (!actor) continue;
    if (!people.has(actor)) people.set(actor, { name: actor, start: {}, face: undefined, stop: undefined });
    const item = people.get(actor);

    const screen = h3ScreenVector(sentence);
    if (screen && !item.start.screen) item.start.screen = screen;

    const anchor = h3Anchor(sentence);
    if (anchor && (!item.start.anchor || anchor.side !== 'near')) item.start.anchor = anchor;

    const face = h3Facing(sentence);
    if (face) item.face = face;

    const relation = h3Relation(sentence, actor, names);
    if (relation) {
      item.stop = { relation };
      if (!item.face || item.face.type === 'screen') item.face = { type: 'target', target: relation.target };
    }

    if (/(?:入画|走进|走入|跑进|走向|走到|走近|跑向|奔向|离开|enter|walk|exit)/i.test(sentence)) {
      const movementAnchor = h3Anchor(sentence, true);
      item.motion = {
        kind: /入画|走进|走入|enter/i.test(sentence) ? 'enter' : /离开|exit/i.test(sentence) ? 'exit' : 'walk',
        screen,
        target: relation?.target || movementAnchor?.label || '',
      };
    }

    const placement = h3RelativePlacement(sentence, names);
    if (placement) {
      if (!people.has(placement.actor)) {
        people.set(placement.actor, { name: placement.actor, start: {}, face: undefined, stop: undefined });
      }
      const placedItem = people.get(placement.actor);
      placedItem.stop = { relation: placement.relation };
      if (!placedItem.face || placedItem.face.type === 'screen') {
        placedItem.face = { type: 'target', target: placement.relation.target };
      }
    }
  }

  return [...people.values()].filter(item => item.start.screen || item.start.anchor || item.stop || item.face || item.motion);
}

const H3_CLOCK_RE = /(\d{1,2}):(\d{2})(?:[.,](\d{1,3}))?/g;

function h3ClockToSeconds(value) {
  const m = String(value || '').match(/^(\d{1,2}):(\d{2})(?:[.,](\d{1,3}))?$/);
  if (!m) return undefined;
  const fraction = m[3] ? Number(`0.${m[3].padEnd(3, '0')}`) : 0;
  return Number(m[1]) * 60 + Number(m[2]) + fraction;
}

export function normalizeH3Text(value) {
  return String(value || '')
    .replace(/<[^>]+>/g, '')
    .replace(/\[\s*Shot\s*\d+\s*\]/gi, '')
    .replace(/\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d+)?/g, '')
    .replace(/[\s\p{P}\p{S}\u0000-\u001F]/gu, '')
    .toLowerCase();
}

function h3SentenceFocus(sentence, names) {
  const dialogue = sentence.match(/<d>/i);
  if (dialogue) {
    const before = sentence.split(/<d>/i)[0] || '';
    const speaker = lastMentionedName(before, names);
    if (speaker) return speaker;
  }
  // 无对白的动作句通常以首要执行者开头；不能因句尾提到对手就把焦点切走。
  return firstMentionedName(sentence, names);
}

const H3_SIZE_RULES = [
  { size: '大特写', re: /大特写|extreme close-?up|\bECU\b/i, focal: 100 },
  { size: '特写', re: /特写|close-?up|\bCU\b/i, focal: 72 },
  { size: '近景', re: /近景|中近景|close medium|medium close|\bMCU\b/i, focal: 52 },
  { size: '中景', re: /中景|medium shot|\bMS\b/i, focal: 38 },
  { size: '全景', re: /全景|全身|full shot|wide shot(?!.*远景)|\bFS\b/i, focal: 28 },
  { size: '远景', re: /远景|大远景|远景镜头|long shot|extreme wide|establishing wide|\bEWS\b|\bWS\b/i, focal: 22 },
];

export function h3CameraLanguage(text) {
  const s = String(text || '');
  const sizeHit = H3_SIZE_RULES.find(rule => rule.re.test(s));
  const movement = [];
  if (/推镜|缓推|向前推|推近|dolly in|push in|zoom in/i.test(s)) movement.push('push');
  if (/拉镜|缓拉|向后拉|后拉|拉远|dolly out|pull out|zoom out/i.test(s)) movement.push('pull');
  if (/横摇|摇镜|pan (?:left|right)|camera pans/i.test(s)) movement.push('pan');
  if (/横移|平移|跟移|truck|tracking shot|track(?:ing)? (?:left|right)/i.test(s)) movement.push('truck');
  if (/升降|升起|下降|crane|boom/i.test(s)) movement.push('crane');
  if (/一镜到底|长镜头|continuous take|single take|oner/i.test(s)) movement.push('oner');
  return {
    shotSize: sizeHit?.size || '',
    focalLength: sizeHit?.focal || 0,
    movement: [...new Set(movement)].join('+'),
  };
}

/** 一个 H3 镜头块内部可能从手部特写后拉到中景，需要保留首尾焦段而不是只取第一个景别。 */
export function h3CameraArc(text) {
  const s = String(text || '');
  const sizes = [];
  for (const rule of H3_SIZE_RULES) {
    const flags = rule.re.flags.includes('g') ? rule.re.flags : `${rule.re.flags}g`;
    const re = new RegExp(rule.re.source, flags);
    let match;
    while ((match = re.exec(s))) sizes.push({ index: match.index ?? 0, size: rule.size, focalLength: rule.focal });
  }
  sizes.sort((a, b) => a.index - b.index);
  const first = sizes[0];
  const last = sizes.at(-1);
  const language = h3CameraLanguage(s);
  const heldObject = /(?:手部|手指|掌心|手里|手中|托着|捧着|拿着|握着|举起|递出|接过|苹果|礼盒|盒子|手机|钥匙|杯子)/.test(s);
  const detail = heldObject && /特写|近景|大特写|close-?up|ECU|MCU/i.test(s);
  return {
    startShotSize: first?.size || language.shotSize || '',
    startFocalLength: first?.focalLength || language.focalLength || 0,
    endShotSize: last?.size || first?.size || language.shotSize || '',
    endFocalLength: last?.focalLength || first?.focalLength || language.focalLength || 0,
    movement: language.movement,
    detail,
  };
}

/**
 * 提取 H3 镜头内部的时间戳分组。H3 经常只有一个 [Shot 1]，但会用 00:02 / 00:03.5 标记动作节拍；
 * 这些分组用于把自动生成的镜头段尽量压回原始停留时间。
 */
const H3_LAYOUT_RULES = [
  { key: 'shelf', label: '书架', aliases: ['置物架', '木质置物架', '展示架', '书架', '柜子', '边柜', '餐边柜'] },
  { key: 'window', label: '落地窗', aliases: ['落地窗', '窗户', '玻璃窗'] },
  { key: 'tree', label: '圣诞树', aliases: ['圣诞树'] },
  { key: 'table', label: '茶几', aliases: ['茶几', '咖啡桌', '桌子'] },
  { key: 'sofa', label: '沙发', aliases: ['沙发', '贵妃位', '卡座'] },
  { key: 'door', label: '门', aliases: ['卧室门', '房门', '门洞', '大门'] },
];

/** 从场景图生成词/视觉布局说明里提取大件的画面方位；只用于粗布局，不还原尺寸。 */
export function extractH3LayoutZones(text) {
  const rawSource = String(text || '');
  if (!rawSource) return [];
  // 素材生成词的【地标】段专门描述大件位置；动作正文里的“沙发左侧”是演员站位，不能拿来摆家具。
  const landmark = rawSource.match(/【\s*地标\s*】([\s\S]*?)(?:\n\s*【|$)/);
  const source = landmark?.[1]?.trim() || rawSource;
  const zones = [];
  const seen = new Set();

  for (const rule of H3_LAYOUT_RULES) {
    const alias = rule.aliases.find(word => source.includes(word));
    if (!alias || seen.has(rule.key)) continue;
    const clauses = source
      .split(/[。！？!?；;\n，,、]/)
      .map(item => item.trim())
      .filter(item => rule.aliases.some(word => item.includes(word)));
    const sentence = clauses.join(' ') || source;
    // “茶几在圣诞树正前方”描述的是茶几；对圣诞树来说这是参照物关系，不能把圣诞树判到前景。
    const positionalClauses = clauses.filter(item =>
      !new RegExp(`在[^，,；;]{0,24}${alias}(?:的)?(?:正)?(?:前方|后方|左侧|右侧|左前|右前|左后|右后)`).test(item));

    let screenX = 0;
    if (positionalClauses.some(item => /最左侧|左侧|左边|左面|靠左|left/i.test(item))) screenX = -1;
    else if (positionalClauses.some(item => /最右侧|右侧|右边|右面|靠右|right/i.test(item))) screenX = 1;
    else if (positionalClauses.some(item => /正中|中央|中间|居中|center/i.test(item))) screenX = 0;

    let depth = 0;
    if (positionalClauses.some(item => /前景|近景|画面下方|偏前|前方|靠前|foreground/i.test(item))) depth = -1;
    else if (positionalClauses.some(item => /远景|后景|背景|深处|靠墙|后方|后面|靠窗|background/i.test(item))) depth = 1;
    else if (positionalClauses.some(item => /中景|midground/i.test(item))) depth = 0;

    zones.push({ key: rule.key, label: rule.label, alias, screenX, depth, sentence: sentence.slice(0, 180) });
    seen.add(rule.key);
  }
  return zones;
}

export function extractH3Timeline(prompt) {
  const raw = String(prompt || '');
  if (!isH3CoveragePrompt(raw)) return { duration: 0, groups: [] };
  const names = extractH3Names(raw);
  const subjectNames = new Map(names.map((name, index) => [index + 1, name]));
  const detailed = extractH3DetailedText(raw);
  const headerMatches = [...detailed.matchAll(/\[Shot\s*\d+\]/gi)];
  const blocks = [];

  if (headerMatches.length) {
    headerMatches.forEach((header, index) => {
      const startAt = header.index ?? 0;
      const endAt = index + 1 < headerMatches.length ? headerMatches[index + 1].index ?? detailed.length : detailed.length;
      blocks.push(detailed.slice(startAt, endAt));
    });
  } else if (detailed.trim()) {
    blocks.push(detailed);
  }

  const groups = [];
  let duration = 0;

  for (const block of blocks) {
    const rangePattern = /(\d{1,2}:\d{2}(?:[.,]\d{1,3})?)\s*[-–—~至到]{1,2}\s*(\d{1,2}:\d{2}(?:[.,]\d{1,3})?)/g;
    const ranges = [...block.matchAll(rangePattern)];
    const range = ranges[0] ?? null;
    const blockStart = h3ClockToSeconds(range?.[1]) ?? 0;
    // 一个 Shot 内可能连续写多个动作区间（00:00-00:05、00:05-00:09），不能把第一个区间结尾当成整镜时长。
    let blockEnd = ranges.reduce((max, item) => Math.max(max, h3ClockToSeconds(item[2]) ?? 0), 0);
    let body = block;
    if (range) body = block.slice((range.index ?? 0) + range[0].length);

    const protectedBody = body.replace(/<d>[\s\S]*?<\/d>/gi, tag =>
      tag.replace(/[。！？!?；;]/g, mark => `\u0001${mark}\u0002`));
    const sentences = splitSentences(protectedBody)
      .map(sentence => sentence.replace(/\u0001([。！？!?；;])\u0002/g, '$1'))
      .filter(Boolean);

    let cursor = blockStart;
    let current = { start: blockStart, end: blockEnd, focus: '', text: '', sentences: [], shotSize: '', focalLength: 0, movement: '' };
    const closeGroup = (end) => {
      const cleanText = normalizeH3Text(current.text);
      if (end > current.start + 0.04 && cleanText.length >= 4) {
        const arc = h3CameraArc(current.text);
        groups.push({
          start: Math.round(current.start * 1000) / 1000,
          end: Math.round(end * 1000) / 1000,
          focus: current.focus,
          text: cleanText.slice(0, 900),
          shotSize: arc.startShotSize || current.shotSize,
          focalLength: arc.startFocalLength || current.focalLength,
          endShotSize: arc.endShotSize,
          endFocalLength: arc.endFocalLength,
          movement: arc.movement || current.movement,
          detail: arc.detail,
        });
      }
    };

    for (const sentence of sentences) {
      const leadingRange = sentence.match(/^\s*(?:\[[^\]]+\]\s*)?(\d{1,2}:\d{2}(?:[.,]\d{1,3})?)\s*[-–—~至到]{1,2}\s*(\d{1,2}:\d{2}(?:[.,]\d{1,3})?)/);
      let handledLeadingRange = false;
      if (leadingRange && (leadingRange.index ?? 0) <= 12) {
        handledLeadingRange = true;
        const rangeStart = h3ClockToSeconds(leadingRange[1]);
        const rangeEnd = h3ClockToSeconds(leadingRange[2]);
        if (Number.isFinite(rangeStart) && rangeStart > cursor + 0.08) {
          closeGroup(rangeStart);
          cursor = rangeStart;
          current = { start: cursor, end: Math.max(blockEnd, rangeEnd), focus: '', text: '', sentences: [], shotSize: '', focalLength: 0, movement: '' };
        } else if (Number.isFinite(rangeEnd) && rangeEnd > current.end) {
          current.end = rangeEnd;
        }
      }
      // 注意：句中的 00:01 / 00:03 通常是同一镜头内的动作或运镜节拍，不能当成剪辑点。
      // 只有 [Shot n] 块或句首完整的 00:00-00:03 区间才允许分组。
      void handledLeadingRange;
      const cameraLanguage = h3CameraLanguage(sentence);
      if (!current.shotSize && cameraLanguage.shotSize) {
        current.shotSize = cameraLanguage.shotSize;
        current.focalLength = cameraLanguage.focalLength;
      }
      if (!current.movement && cameraLanguage.movement) current.movement = cameraLanguage.movement;
      const focusSource = replaceH3NameAliases(
        sentence.replace(/<Subject\s*(\d+)>/gi, (_, id) => subjectNames.get(Number(id)) || ''),
        raw
      );
      const focus = h3SentenceFocus(focusSource, names);
      if (focus) current.focus = focus;
      else if (!current.focus && cursor > blockStart + 0.02) {
        const previousGroup = groups[groups.length - 1];
        if (previousGroup?.focus) current.focus = previousGroup.focus;
      }
      current.sentences.push(sentence);
      current.text += ` ${sentence}`;
    }

    if (!blockEnd || blockEnd <= blockStart) {
      const clocks = [...body.matchAll(H3_CLOCK_RE)].map(match => h3ClockToSeconds(match[0])).filter(Number.isFinite);
      blockEnd = Math.max(blockStart + 0.8, ...clocks);
    }
    closeGroup(blockEnd);
    duration = Math.max(duration, blockEnd);
  }

  // 相邻同焦点且时间极短的碎组没有独立剪辑价值，合并后仍保留原始边界的近似区间。
  const merged = [];
  for (const group of groups.sort((a, b) => a.start - b.start)) {
    const previous = merged.at(-1);
    if (previous && previous.end - previous.start < 0.25 && group.start <= previous.end + 0.03 && group.end > previous.end) {
      previous.end = group.end;
      previous.text = `${previous.text}${group.text}`.slice(0, 900);
      if (!previous.focus && group.focus) previous.focus = group.focus;
      if (!previous.shotSize && group.shotSize) {
        previous.shotSize = group.shotSize;
        previous.focalLength = group.focalLength;
      }
      if (!previous.movement && group.movement) previous.movement = group.movement;
      if (group.endShotSize) previous.endShotSize = group.endShotSize;
      if (group.endFocalLength) previous.endFocalLength = group.endFocalLength;
      if (group.detail) previous.detail = true;
    } else {
      merged.push({ ...group });
    }
  }

  return { duration: Math.round(duration * 1000) / 1000, groups: merged };
}

/**
 * 生成后的确定性预演契合度检查。
 * 只检查时间、焦点角色、关键道具占位和走位落地；不把白模当成最终成片画面评分。
 */
export function evaluateH3Previs({ prompt = '', duration = 0, cameras = [], objects = [], moveTrackCount = 0 } = {}) {
  const issues = [];
  const timeline = extractH3Timeline(prompt);
  const shots = cameras.flatMap(camera => camera.shots ?? []);
  const people = objects.filter(object => /person/i.test(object.asset?.shape ?? object.shape ?? ''));
  const objectNames = objects.map(object => String(object.name ?? ''));

  if (duration > 0 && timeline.duration > 0 && Math.abs(timeline.duration - duration) > Math.max(1.2, duration * 0.18)) {
    issues.push(`时间码总时长约 ${timeline.duration.toFixed(1)}s，与当前分镜 ${duration.toFixed(1)}s 偏差较大，需核对是否漏段或错切。`);
  }
  if (!shots.length) issues.push('没有生成镜头段。');

  for (const group of timeline.groups.slice(0, 12)) {
    if (group.focus && !people.some(person => person.name === group.focus || person.name.includes(group.focus) || group.focus.includes(person.name))) {
      issues.push(`焦点「${group.focus}」没有匹配到场景角色。`);
    }
  }

  for (const prop of extractH3Props(prompt).slice(0, 10)) {
    const core = String(prop.label || '').replace(/^(?:[红白黑蓝绿金紫灰棕橙粉]+色?)/, '');
    if (core && !objectNames.some(name => name.includes(core) || name.includes(prop.label))) {
      issues.push(`关键道具「${prop.label}」未生成几何占位或匹配素材。`);
    }
  }

  const expectedMoves = extractH3Blocking(prompt).filter(item => item.motion).length;
  if (expectedMoves > moveTrackCount) {
    issues.push(`文本中有 ${expectedMoves} 处明确走位，仅落地 ${moveTrackCount} 条移动示意；可能是目标名、入出画动词或镜头时间窗未匹配。`);
  }

  return [...new Set(issues)].slice(0, 12);
}
