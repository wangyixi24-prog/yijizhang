'use strict';

const APP_VERSION = '13.0.0';

const DB_NAME = 'yijizhang-db';
const STORE = 'entries';
const DB_VERSION = 1;
let db;
let recognition;
let currentView = 'home';
let pendingImports = [];

const $ = (id) => document.getElementById(id);
const fmt = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' });
const localISO = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const todayISO = () => localISO(new Date());
const monthISO = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;

const categoryEmoji = {
  '餐饮':'🍜','交通':'🚕','购物':'🛍️','医疗':'💊','住房':'🏠','日用品':'🧻','娱乐':'🎬','学习':'📚','人情往来':'🎁','工资':'💼','业务收入':'📥','其他收入':'➕','其他支出':'➖'
};

function toast(message) {
  const el = $('toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.remove('show'), 2100);
}

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const database = req.result;
      if (!database.objectStoreNames.contains(STORE)) {
        const store = database.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true });
        store.createIndex('date', 'date');
        store.createIndex('type', 'type');
      }
    };
    req.onsuccess = () => { db = req.result; resolve(db); };
    req.onerror = () => reject(req.error);
  });
}

function tx(mode = 'readonly') { return db.transaction(STORE, mode).objectStore(STORE); }
function getAllEntries() {
  return new Promise((resolve, reject) => {
    const req = tx().getAll();
    req.onsuccess = () => resolve(req.result.sort((a,b) => b.date.localeCompare(a.date) || b.id-a.id));
    req.onerror = () => reject(req.error);
  });
}
function saveEntry(entry) {
  return new Promise((resolve, reject) => {
    const store = tx('readwrite');
    const req = entry.id ? store.put(entry) : store.add(entry);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
function removeEntry(id) {
  return new Promise((resolve, reject) => {
    const req = tx('readwrite').delete(Number(id));
    req.onsuccess = resolve;
    req.onerror = () => reject(req.error);
  });
}
function clearEntries() {
  return new Promise((resolve, reject) => {
    const req = tx('readwrite').clear();
    req.onsuccess = resolve;
    req.onerror = () => reject(req.error);
  });
}

function normalizeDigits(input) {
  return String(input || '')
    .replace(/[０-９]/g, ch => String(ch.charCodeAt(0) - 0xFF10))
    .replace(/．/g, '.')
    .replace(/[，,]/g, '')
    .replace(/[：]/g, ':');
}

function chineseToNumber(input) {
  if (!input) return NaN;
  if (/^\d+(\.\d+)?$/.test(input)) return Number(input);
  const digit = {零:0,〇:0,一:1,二:2,两:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9};
  const unit = {十:10,百:100,千:1000,万:10000};
  if (input.includes('点')) {
    const [a,b] = input.split('点');
    const left = chineseToNumber(a);
    const right = [...b].map(c => digit[c] ?? '').join('');
    return Number(`${left}.${right}`);
  }
  let result = 0, section = 0, number = 0;
  for (const ch of input) {
    if (digit[ch] !== undefined) number = digit[ch];
    else if (unit[ch]) {
      const u = unit[ch];
      if (u === 10000) { section = (section + number) * u; result += section; section = 0; number = 0; }
      else { if (number === 0) number = 1; section += number * u; number = 0; }
    }
  }
  return result + section + number;
}

function extractAmount(text) {
  const normalized = normalizeDigits(text);
  const compact = normalized.replace(/\s/g, '');
  let m = compact.match(/(\d+)块(\d)(?!\d)/);
  if (m) return Number(`${m[1]}.${m[2]}`);
  m = compact.match(/(?:人民币|RMB|CNY|¥|￥)?([+-]?\d+(?:\.\d{1,2})?)\s*(?:元|块钱|块|圆)/i);
  if (m) return Math.abs(Number(m[1]));
  m = compact.match(/([零〇一二两三四五六七八九十百千万点]+)(?:元|块钱|块|圆)/);
  if (m) return chineseToNumber(m[1]);
  m = compact.match(/(?:收入|收到|到账|工资|花了|付了|消费|买了|支出|扣款|实付|合计|金额)[^\d零〇一二两三四五六七八九十百千万]{0,8}([+-]?\d+(?:\.\d{1,2})?)(?!\s*(?:个|件|份|公里|千米|米|人|次|张|杯|瓶|小时|分钟|天|个月))/);
  if (m) return Math.abs(Number(m[1]));

  // 无“元/块”的自然口语：先移除日期、时间、卡号、订单号和数量，再挑选最像金额的数字。
  let cleaned = compact
    .replace(/20\d{2}[年\/.\-]\d{1,2}[月\/.\-]\d{1,2}日?/g, ' ')
    .replace(/\d{1,2}月\d{1,2}[日号]?/g, ' ')
    .replace(/\d{1,2}(?::\d{2}(?::\d{2})?|点(?:\d{1,2}分)?)/g, ' ')
    .replace(/(?:尾号|卡号|账号|订单号|交易单号|商户单号|流水号)[：:]?[A-Za-z0-9_-]{3,}/gi, ' ')
    .replace(/\d+(?:\.\d+)?(?:个|件|份|公里|千米|米|人|次|张|杯|瓶|小时|分钟|天|个月)/g, ' ');

  const chinese = cleaned.match(/([零〇一二两三四五六七八九十百千万点]{1,10})(?=$|微信|支付宝|银行卡|信用卡|现金|花呗|付|支付|付款|消费|支出|收入|到账|收到)/);
  if (chinese) {
    const n = chineseToNumber(chinese[1]);
    if (Number.isFinite(n) && n > 0) return n;
  }

  const candidates = [];
  const re = /(^|[^\d.])([+-]?\d+(?:\.\d{1,2})?)(?![\d.])/g;
  let match;
  while ((match = re.exec(cleaned))) {
    const raw = match[2];
    const amount = Math.abs(Number(raw));
    if (!Number.isFinite(amount) || amount <= 0 || amount >= 100000000) continue;
    const index = match.index + match[1].length;
    const before = cleaned.slice(Math.max(0, index - 18), index);
    const after = cleaned.slice(index + raw.length, index + raw.length + 14);
    if (/(?:年|月|日|号|点|时|分|秒|尾号|卡号|账号)$/.test(before) || /^(?:年|月|日|号|点|时|分|秒|个|件|份|公里|人|次|张|杯|瓶)/.test(after)) continue;
    let score = 1;
    if (/(?:花|付|消费|买|支出|扣款|收入|收到|到账|工资|奖金|报销|退款|实付|合计|金额)[^\d]{0,8}$/.test(before)) score += 8;
    if (/(?:午饭|晚饭|早饭|早餐|午餐|晚餐|打车|咖啡|奶茶|停车|加油|房租|药|购物|工资|奖金)[^\d]{0,8}$/.test(before)) score += 5;
    if (/^(?:微信|支付宝|银行卡|信用卡|现金|花呗|付|支付|付款|消费|支出|收入|到账|收到|$)/.test(after)) score += 5;
    if (raw.includes('.')) score += 2;
    score += index / Math.max(1, cleaned.length); // 相同条件下优先靠后的数字。
    candidates.push({ amount, score, index });
  }
  candidates.sort((a,b) => b.score - a.score || b.index - a.index);
  return candidates[0]?.amount || 0;
}

function removeKnownAmount(text, amount) {
  let result = String(text || '');
  if (!amount || !Number.isFinite(Number(amount))) return result;
  const n = Number(amount);
  const variants = new Set([String(n), n.toFixed(2).replace(/0+$/,'').replace(/\.$/,'')]);
  if (!Number.isInteger(n)) {
    const [yuan, decimal=''] = String(n).split('.');
    if (decimal) variants.add(`${yuan}块${decimal}`);
  }
  for (const value of [...variants].sort((a,b)=>b.length-a.length)) {
    const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    result = result.replace(new RegExp(`(^|[^\\d])${escaped}(?=$|[^\\d])`, 'g'), '$1 ');
  }
  result = result.replace(/[零〇一二两三四五六七八九十百千万点]{1,10}/g, token => {
    const parsed = chineseToNumber(token);
    return Number.isFinite(parsed) && Math.abs(parsed - n) < 0.001 ? ' ' : token;
  });
  return result;
}

function dateFromText(text) {
  const base = new Date();
  if (/前天/.test(text)) base.setDate(base.getDate()-2);
  else if (/昨天|昨日/.test(text)) base.setDate(base.getDate()-1);
  else {
    const full = String(text).match(/(20\d{2})[年\/.\-](\d{1,2})[月\/.\-](\d{1,2})日?/);
    if (full) return `${full[1]}-${full[2].padStart(2,'0')}-${full[3].padStart(2,'0')}`;
    const md = String(text).match(/(\d{1,2})月(\d{1,2})[日号]?/);
    if (md) return `${base.getFullYear()}-${md[1].padStart(2,'0')}-${md[2].padStart(2,'0')}`;
  }
  return localISO(base);
}


function formatShortAmount(amount) {
  const n = Number(amount || 0);
  if (!Number.isFinite(n) || n <= 0) return '';
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100).replace(/0+$/,'').replace(/\.$/,'');
}

function extractItemCandidate(text) {
  const raw = String(text || '');
  const patterns = [
    /买(?:了)?(?:一[个件双只条杯盒包瓶份碗张])?([^，。,.!?；;\s]{1,8})/,
    /购买(?:了)?(?:一[个件双只条杯盒包瓶份碗张])?([^，。,.!?；;\s]{1,8})/,
    /吃(?:了)?([^，。,.!?；;\s]{1,8})/,
    /喝(?:了)?([^，。,.!?；;\s]{1,8})/
  ];
  for (const pattern of patterns) {
    const matched = raw.match(pattern);
    if (matched) {
      let item = matched[1] || '';
      item = item
        .replace(/^(?:一[个件双只条杯盒包瓶份碗张])/, '')
        .replace(/^(?:双|个|件|只|条|杯|盒|包|瓶|份|碗|张)/, '')
        .replace(/(?:花了|付款|支付|微信|支付宝|银行卡|信用卡|现金|元|块|块钱|圆|外卖|订单|今天|昨天|前天).*/g, '')
        .replace(/^[的地得把被给在去从为向]+/, '')
        .replace(/[0-9零〇一二两三四五六七八九十百千万点]+/g, '')
        .trim();
      if (item && item.length <= 6) return item;
    }
  }
  const directWords = ['拖鞋','外卖','奶茶','咖啡','午饭','晚饭','早餐','午餐','买药','电影','打车','地铁','公交','房租'];
  for (const word of directWords) if (raw.includes(word)) return word;
  return '';
}

function simplifyNote(note, text, entry = {}) {
  let result = String(note || '').trim();
  const raw = String(text || '');
  const amountText = formatShortAmount(entry.amount);
  const transferParty = extractTransferCounterparty(raw);
  if (transferParty) return transferParty;
  const platformMap = [
    ['淘宝', /淘宝/], ['天猫', /天猫/], ['京东', /京东/], ['拼多多', /拼多多/],
    ['饿了么', /饿了么/], ['美团', /美团(?!外卖员)/], ['滴滴', /滴滴/], ['高德', /高德打车|高德/],
    ['瑞幸', /瑞幸/], ['星巴克', /星巴克/], ['盒马', /盒马/], ['山姆', /山姆/]
  ];
  let platform = '';
  for (const [name, pattern] of platformMap) { if (pattern.test(raw)) { platform = name; break; } }
  const item = extractItemCandidate(raw);

  if (platform) {
    if (platform === '美团' && /美团买菜/.test(raw)) return '美团买菜';
    if (/^(滴滴|高德)$/.test(platform)) return platform;
    if (platform === '饿了么') return '饿了么';
    if (platform === '美团' && /外卖/.test(raw)) {
      if (amountText) return `${platform}${amountText}`;
      return platform;
    }
    if (item && item !== '外卖' && !platform.includes(item)) return `${platform}${item}`.slice(0, 10);
    if (amountText && /淘宝|天猫|京东|拼多多/.test(platform)) return `${platform}${amountText}`;
    return platform;
  }

  if (/买药|药店|药房|医院/.test(raw)) return '药房';

  const replacements = [
    [/^买药$/, '药房'],
    [/^午餐$/, '午饭'],
    [/^晚餐$/, '晚饭']
  ];
  for (const [pattern, value] of replacements) if (pattern.test(result)) result = value;

  if (entry.type === 'expense' && /^其他支出|支出$/.test(result) && amountText) return amountText;
  result = result.replace(/^(?:买|购买|吃|喝)/, '').trim();
  if (result.length > 10) result = result.slice(0, 10).trim();
  return result || entry.category || (entry.type === 'income' ? '收入' : '支出');
}

function extractNote(text, { type, category, amount } = {}) {
  let note = removeKnownAmount(String(text || ''), amount)
    .replace(/[，。！？；、,.!?;：:]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const semanticRules = [
    [/客户.{0,8}(?:欠|借).{0,8}(?:还|打|转|付).{0,6}(?:来|回|到)/, '客户还款'],
    [/(?:报销款?|费用报销).{0,8}(?:到账|收到|打来|转来)?/, '报销'],
    [/(?:工资|薪资|薪水).{0,8}(?:到账|发放|收到)?/, '工资'],
    [/(?:奖金|年终奖).{0,8}(?:到账|发放|收到)?/, '奖金'],
    [/(?:退款|退费).{0,8}(?:到账|收到|退回)?/, '退款'],
    [/(咨询费|律师费|服务费|项目款).{0,8}(?:到账|收到|打来|转来)?/, '$1']
  ];
  for (const [pattern, replacement] of semanticRules) {
    const matched = note.match(pattern);
    if (matched) return replacement === '$1' ? matched[1] : replacement;
  }

  const removablePatterns = [
    /(?:20\d{2})[年\/.\-]\d{1,2}[月\/.\-]\d{1,2}日?(?:\s*\d{1,2}:\d{2}(?::\d{2})?)?/g,
    /\d{1,2}月\d{1,2}[日号]?(?:\s*\d{1,2}:\d{2})?/g,
    /(?:大前天|前天|昨天|昨日|今天|今日|明天|刚刚|刚才)/g,
    /(?:早上|上午|中午|下午|傍晚|晚上|夜里)\s*/g,
    /(?:订单号|交易单号|商户单号|流水号|卡号|账号|尾号)[：:]?\s*[A-Za-z0-9_-]{3,}/gi,
    /\d+(?:\.\d+)?(?:个|件|份|公里|千米|米|人|次|张|杯|瓶|小时|分钟|天|个月)/g,
    /\d+块\d(?!\d)/g,
    /(?:^|\s)\d+(?:\.\d{1,2})?(?=\s*(?:微信|支付宝|银行卡|信用卡|现金|花呗|支付|付款|付的|到账|收到|$))/g,
    /(?:人民币|RMB|CNY|¥|￥)?\s*\d+(?:\.\d{1,2})?\s*(?:元|块钱|块|圆)/gi,
    /[零〇一二两三四五六七八九十百千万点]+(?:元|块钱|块|圆)/g,
    /(?:尾号|卡号|账号)\s*\d{2,8}/g,
    /(?:用|通过|走)?\s*(?:微信(?:支付)?|支付宝|花呗|信用卡|储蓄卡|银行卡|现金)(?:支付|付款|付的|付了|扣款|转账)?/g,
    /(?:微信|支付宝|花呗|信用卡|储蓄卡|银行卡|现金)\s*(?:支付|付款|付的|付了|扣款|转账)/g,
    /(?:付款成功|支付成功|交易成功|扣款成功|消费成功|商户消费|商户付款|您本次|本次交易|交易金额)/g,
    /(?:总共|一共|合计|大概|大约|差不多|一共是|总计)/g,
    /(?:我|本人|然后|顺便|刚好|已经|又|还|这次|这笔)/g,
    /(?:花费了?|花了|消费了?|支出了?|付了|付款了?|支付了?|买了|购买了|订了|交了|缴了|扣了)/g,
    /(?:收到|收到了|到账|入账|转入|打过来|转过来|赚了|收入了?|进账)/g,
    /(?:的钱|块钱|元钱)/g,
    /(?:的是|是|了|啦|呢|啊|哦|呀)$/g
  ];
  for (const pattern of removablePatterns) note = note.replace(pattern, ' ');

  note = note
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[的地得把被给在去从为向]+/, '')
    .replace(/[的地得把被给在去从为向]+$/, '')
    .trim();

  if (!note) return category || (type === 'income' ? '收入' : '支出');
  if (note.length > 32) note = note.slice(0, 32).trim();
  return note;
}

function classifyText(text, type = 'expense') {
  let category = type === 'income' ? '其他收入' : '其他支出';
  const rules = [
    ['餐饮',/吃饭|午饭|晚饭|早饭|早餐|午餐|晚餐|咖啡|奶茶|外卖|饿了么|美团外卖|肯德基|麦当劳|星巴克|瑞幸|餐饮|餐厅|饭店|火锅|烧烤|水果|零食|面包|甜品/],
    ['交通',/打车|滴滴|高德打车|出租车|地铁|公交|高铁|火车|铁路12306|机票|航空|停车|加油|过路费|交通|充电桩/],
    ['购物',/淘宝|天猫|京东|拼多多|唯品会|得物|苏宁|衣服|鞋|包|购物|商场|苹果商店|Apple Store|数码|家电/i],
    ['医疗',/医院|挂号|看病|药房|药店|买药|体检|医疗|牙医|诊所/],
    ['住房',/房租|物业|水费|电费|燃气|宽带|装修|住房|供电|自来水/],
    ['日用品',/超市|便利店|纸巾|洗衣液|日用品|生活用品|盒马|山姆|Costco|开市客/i],
    ['娱乐',/电影|影院|游戏|唱歌|KTV|旅游|门票|娱乐|会员|视频|音乐/],
    ['学习',/书店|图书|课程|培训|考试|学费|学习|教育/],
    ['人情往来',/红包|礼物|随礼|份子钱|人情|转账给朋友/],
    ['工资',/工资|薪资|薪水/],
    ['业务收入',/咨询费|律师费|服务费|业务收入|项目款/]
  ];
  for (const [name, regex] of rules) if (regex.test(text)) { category = name; break; }
  return category;
}

function parseEntry(text) {
  const incomingTransfer = /(?:向你|给你)\s*转账|转账给你|收到.{0,20}(?:的)?转账|已收款|收款成功/;
  const outgoingTransfer = /(?:向|给|转账给|付款给|付给|汇给)\s*[^，。,.!?；;]{1,30}(?:转账|付款|支付|汇款)?/;
  const incomeWords = /工资|奖金|报销|到账|收到|收入|退款|退费|返现|咨询费|律师费|利息|分红|赚了|存入|入账|客户.{0,10}(?:欠|借).{0,10}(?:还|打|转|付).{0,8}(?:来|回|到)|(?:欠款|借款).{0,8}(?:收回|归还|到账)/;
  const type = incomingTransfer.test(text) ? 'income' : outgoingTransfer.test(text) ? 'expense' : incomeWords.test(text) ? 'income' : 'expense';
  const category = classifyText(text, type);
  const amount = extractAmount(text);
  let account = '其他';
  if (/微信|财付通/.test(text)) account = '微信';
  else if (/支付宝|蚂蚁/.test(text)) account = '支付宝';
  else if (/信用卡|花呗/.test(text)) account = '信用卡';
  else if (/银行卡|储蓄卡|银行|尾号\d{2,}/.test(text)) account = '银行卡';
  else if (/现金/.test(text)) account = '现金';
  const entry = { type, amount, category, account, date: dateFromText(text), raw: text };
  entry.note = simplifyNote(extractNote(text, entry), text, entry);
  return entry;
}

function openEntryDialog(entry = {}) {
  $('editId').value = entry.id ?? '';
  $('entryType').value = entry.type ?? 'expense';
  $('entryAmount').value = entry.amount ?? '';
  $('entryCategory').value = entry.category ?? '其他支出';
  $('entryAccount').value = entry.account ?? '其他';
  $('entryDate').value = entry.date ?? todayISO();
  $('entryNote').value = entry.note ?? '';
  $('entryRaw').value = entry.raw ?? '';
  $('dialogTitle').textContent = entry.id ? '编辑账目' : '确认账目';
  $('deleteEntryBtn').classList.toggle('hidden', !entry.id);
  $('entryDialog').showModal();
}

function recordHTML(e) {
  const sign = e.type === 'income' ? '+' : '-';
  return `<button class="record-row" data-id="${e.id}" type="button">
    <span class="record-icon">${categoryEmoji[e.category] || '🧾'}</span>
    <span class="record-main"><strong>${escapeHTML(e.note || e.category)}</strong><span>${e.date} · ${escapeHTML(e.category)} · ${escapeHTML(e.account)}</span></span>
    <span class="record-amount"><strong class="${e.type}">${sign}${fmt.format(Number(e.amount || 0))}</strong><span>${e.type === 'income' ? '收入' : '支出'}</span></span>
  </button>`;
}
function escapeHTML(s='') { return String(s).replace(/[&<>'"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[c])); }


function renderPieChart(rows) {
  const canvas = $('categoryPie');
  const legend = $('pieLegend');
  if (!canvas || !legend) return;
  const ctx = canvas.getContext('2d');
  const width = canvas.width;
  const height = canvas.height;
  ctx.clearRect(0, 0, width, height);
  if (!rows.length) {
    legend.classList.add('empty-state');
    legend.innerHTML = '暂无支出数据';
    ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--surface-2');
    ctx.beginPath();
    ctx.arc(width/2, height/2, 76, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--surface');
    ctx.beginPath();
    ctx.arc(width/2, height/2, 38, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  const styles = getComputedStyle(document.documentElement);
  const palette = ['#5b8def','#64b587','#f2a65a','#ef6f6c','#9b7ede','#50b8d1','#e283b6','#8d9f57'];
  const total = rows.reduce((sum, [, value]) => sum + value, 0) || 1;
  let start = -Math.PI / 2;
  rows.forEach(([cat, value], index) => {
    const angle = (value / total) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(width / 2, height / 2);
    ctx.fillStyle = palette[index % palette.length];
    ctx.arc(width / 2, height / 2, 76, start, start + angle);
    ctx.closePath();
    ctx.fill();
    start += angle;
  });
  ctx.fillStyle = styles.getPropertyValue('--surface');
  ctx.beginPath();
  ctx.arc(width / 2, height / 2, 38, 0, Math.PI * 2);
  ctx.fill();

  legend.classList.remove('empty-state');
  legend.innerHTML = rows.map(([cat, value], index) => {
    const pct = total ? Math.round(value / total * 100) : 0;
    return `<div class="pie-item"><span class="pie-label"><i style="background:${palette[index % palette.length]}"></i>${escapeHTML(cat)}</span><strong>${pct}%</strong></div>`;
  }).join('');
}

async function refresh() {
  const entries = await getAllEntries();
  const month = $('monthFilter').value || monthISO();
  const monthEntries = entries.filter(e => e.date.startsWith(month));
  const income = monthEntries.filter(e=>e.type==='income').reduce((s,e)=>s+Number(e.amount),0);
  const expense = monthEntries.filter(e=>e.type==='expense').reduce((s,e)=>s+Number(e.amount),0);
  ['monthIncome','statsIncome'].forEach(id => $(id).textContent = fmt.format(income));
  ['monthExpense','statsExpense'].forEach(id => $(id).textContent = fmt.format(expense));
  ['monthBalance','statsBalance'].forEach(id => $(id).textContent = fmt.format(income-expense));

  const recent = entries.slice(0,5);
  $('recentList').classList.toggle('empty-state', !recent.length);
  $('recentList').innerHTML = recent.length ? recent.map(recordHTML).join('') : '还没有账目';

  const q = $('searchFilter').value.trim().toLowerCase();
  const type = $('typeFilter').value;
  const filtered = entries.filter(e => e.date.startsWith(month) && (type==='all'||e.type===type) && (!q || `${e.note} ${e.category} ${e.account}`.toLowerCase().includes(q)));
  $('allRecordsList').classList.toggle('empty-state', !filtered.length);
  $('allRecordsList').innerHTML = filtered.length ? filtered.map(recordHTML).join('') : '没有符合条件的账目';

  const categoryMap = {};
  monthEntries.filter(e=>e.type==='expense').forEach(e => categoryMap[e.category] = (categoryMap[e.category]||0)+Number(e.amount));
  const rows = Object.entries(categoryMap).sort((a,b)=>b[1]-a[1]);
  const max = rows[0]?.[1] || 1;
  $('categoryBars').classList.toggle('empty-state', !rows.length);
  $('categoryBars').innerHTML = rows.length ? rows.map(([cat,val]) => `<div class="bar-row"><div class="bar-label"><span>${categoryEmoji[cat]||'🧾'} ${escapeHTML(cat)}</span><strong>${fmt.format(val)}</strong></div><div class="bar-track"><div class="bar-fill" style="width:${Math.max(6,val/max*100)}%"></div></div></div>`).join('') : '暂无支出数据';
  renderPieChart(rows);
}

function switchView(view) {
  currentView = view;
  document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
  $(`${view}View`).classList.add('active');
  document.querySelectorAll('.nav-btn').forEach(b => b.classList.toggle('active', b.dataset.view===view));
  refresh();
}

function startVoice() {
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognition) {
    $('voiceStatus').textContent = '当前模式不支持网页语音，请使用“用键盘听写”。';
    $('rawInput').focus();
    return;
  }
  try {
    recognition = new SpeechRecognition();
    recognition.lang = 'zh-CN';
    recognition.interimResults = true;
    recognition.continuous = false;
    recognition.onstart = () => { $('voiceBtn').textContent='正在听…'; $('voiceStatus').textContent='请说一句账目'; };
    recognition.onresult = (event) => {
      let text='';
      for (let i=event.resultIndex;i<event.results.length;i++) text += event.results[i][0].transcript;
      $('rawInput').value = text;
    };
    recognition.onerror = (e) => { $('voiceStatus').textContent = `语音不可用（${e.error}），请改用键盘听写。`; };
    recognition.onend = () => { $('voiceBtn').textContent='开始语音'; if ($('rawInput').value.trim()) $('voiceStatus').textContent='已识别，可点击“识别账目”'; };
    recognition.start();
  } catch (e) {
    $('voiceStatus').textContent='语音启动失败，请改用键盘听写。';
  }
}

function csvEscape(value) { const s=String(value??''); return /[",\n]/.test(s) ? `"${s.replace(/"/g,'""')}"` : s; }
async function exportCSV() {
  const entries = await getAllEntries();
  const rows = [['日期','类型','金额','分类','账户','备注','原始语句','来源','交易单号','发生时间']];
  entries.forEach(e => rows.push([e.date,e.type==='income'?'收入':'支出',e.amount,e.category,e.account,e.note,e.raw,e.source||'',e.externalId||'',e.occurredAt||'']));
  const content = '\uFEFF' + rows.map(r=>r.map(csvEscape).join(',')).join('\n');
  const blob = new Blob([content],{type:'text/csv;charset=utf-8'});
  const url = URL.createObjectURL(blob);
  const a=document.createElement('a'); a.href=url; a.download=`一句账备份-${todayISO()}.csv`; a.click(); URL.revokeObjectURL(url);
  localStorage.setItem('lastBackupDate', todayISO());
  toast('备份文件已生成，请保存到“文件”App');
}

function parseDelimited(text, delimiter = ',') {
  const rows=[]; let row=[], field='', quote=false;
  for(let i=0;i<text.length;i++){
    const c=text[i];
    if(quote){ if(c==='"'&&text[i+1]==='"'){field+='"';i++;} else if(c==='"') quote=false; else field+=c; }
    else { if(c==='"') quote=true; else if(c===delimiter){row.push(field);field='';} else if(c==='\n'){row.push(field);rows.push(row);row=[];field='';} else if(c!=='\r'&&c!=='\uFEFF') field+=c; }
  }
  row.push(field); if(row.some(v=>String(v).trim())) rows.push(row); return rows;
}
function parseCSV(text) { return parseDelimited(text, ','); }

async function importCSV(file) {
  const rows=parseCSV(await readFileText(file));
  if(rows.length<2) throw new Error('CSV 没有数据');
  const header=rows[0].map(normalizeHeader);
  const pos=(name,fallback)=>{const i=header.indexOf(normalizeHeader(name));return i>=0?i:fallback;};
  for(const r of rows.slice(1)) {
    const date=r[pos('日期',0)]; if(!date) continue;
    const entry={
      date,
      type:r[pos('类型',1)]==='收入'?'income':'expense',
      amount:Number(r[pos('金额',2)])||0,
      category:r[pos('分类',3)]||'其他支出',
      account:r[pos('账户',4)]||'其他',
      note:r[pos('备注',5)]||'',
      raw:r[pos('原始语句',6)]||r[pos('备注',5)]||'',
      source:r[pos('来源',7)]||'',
      externalId:r[pos('交易单号',8)]||'',
      occurredAt:r[pos('发生时间',9)]||'',
      createdAt:new Date().toISOString()
    };
    entry.importKey = buildImportKey(entry);
    await saveEntry(entry);
  }
}

function normalizeHeader(value) {
  return String(value || '')
    .replace(/^\uFEFF/, '')
    .replace(/[\s　]/g, '')
    .replace(/[（）()【】\[\]：:]/g, '')
    .replace(/\/+/g, '/')
    .toLowerCase();
}

const headerAliases = {
  date: ['交易时间','交易创建时间','付款时间','记账日期','交易日期','入账时间','发生时间','时间','日期'],
  type: ['收/支','收支','收支类型','借贷标志','借贷方向','交易方向','资金方向','类型'],
  amount: ['金额元','交易金额元','交易金额','发生额','本次金额','金额'],
  incomeAmount: ['收入金额','贷方金额','收入元','收入'],
  expenseAmount: ['支出金额','借方金额','支出元','支出'],
  counterparty: ['交易对方','对方户名','收款方','付款方','商户名称','交易商户','对方名称'],
  product: ['商品说明','商品名称','商品','交易内容','用途'],
  summary: ['交易摘要','摘要','交易描述','附言'],
  remark: ['备注','备注说明'],
  payment: ['支付方式','付款方式','资金渠道','交易渠道','卡类型','账户名称','账户'],
  status: ['当前状态','交易状态','状态','资金状态'],
  externalId: ['交易单号','交易号','商户单号','商家订单号','流水号','订单号','交易流水号']
};

function findColumn(headers, aliases) {
  const normalizedAliases = aliases.map(normalizeHeader);
  for (const alias of normalizedAliases) {
    const idx = headers.indexOf(alias);
    if (idx >= 0) return idx;
  }
  for (const alias of normalizedAliases) {
    const idx = headers.findIndex(h => h.length >= 2 && alias.length >= 3 && (h.includes(alias) || alias.includes(h)));
    if (idx >= 0) return idx;
  }
  return -1;
}

function scoreHeader(row) {
  const headers = row.map(normalizeHeader);
  let score = 0;
  for (const aliases of Object.values(headerAliases)) if (findColumn(headers, aliases) >= 0) score++;
  return score;
}

function chooseRows(text) {
  const commaRows = parseDelimited(text, ',');
  const tabRows = parseDelimited(text, '\t');
  const commaScore = Math.max(0, ...commaRows.slice(0,30).map(scoreHeader));
  const tabScore = Math.max(0, ...tabRows.slice(0,30).map(scoreHeader));
  if (tabScore > commaScore) return tabRows;
  if (commaScore > 0) return commaRows;
  return text.includes('\t') ? tabRows : commaRows;
}

async function readFileText(file) {
  const ext = file.name.split('.').pop().toLowerCase();
  if (['xlsx','xls'].includes(ext)) throw new Error('暂不直接读取 Excel，请在 Excel 中“另存为 CSV”后再导入');
  if (ext === 'zip') throw new Error('请先解压账单压缩包，再选择其中的 CSV 或 TXT 文件');
  const buffer = await file.arrayBuffer();
  let utf8 = new TextDecoder('utf-8').decode(buffer);
  const looksBroken = (utf8.match(/�/g)||[]).length > 2 || /浜ゆ槗|鏀粯|閲戦|鏃堕棿/.test(utf8);
  if (looksBroken) {
    try {
      const gb = new TextDecoder('gb18030').decode(buffer);
      if ((gb.match(/�/g)||[]).length < (utf8.match(/�/g)||[]).length || /交易|支付|金额|时间/.test(gb)) utf8 = gb;
    } catch (_) { /* 使用 UTF-8 结果 */ }
  }
  return utf8;
}

function detectSource(sourceHint, fileName, text) {
  if (sourceHint && sourceHint !== 'auto') return sourceHint;
  const sample = `${fileName || ''}\n${String(text).slice(0,4000)}`;
  if (/微信|财付通|零钱|WeChat/i.test(sample)) return '微信';
  if (/支付宝|蚂蚁|Alipay/i.test(sample)) return '支付宝';
  return '银行卡';
}

function moneyValue(value) {
  let s = String(value ?? '').trim();
  if (!s || /^[-—/无]$/.test(s)) return 0;
  const negative = /^\(.*\)$/.test(s) || /^-/.test(s);
  s = s.replace(/[()人民币RMB,CNY￥¥元\s]/gi, '').replace(/[^\d.\-]/g, '');
  const n = Number(s);
  return Number.isFinite(n) ? (negative ? -Math.abs(n) : n) : 0;
}

function parseDateValue(value) {
  const s = String(value || '').trim();
  const now = new Date();
  let m = s.match(/(20\d{2})[年\/.\-](\d{1,2})[月\/.\-](\d{1,2})日?(?:[ T]*(\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if (m) {
    const date = `${m[1]}-${m[2].padStart(2,'0')}-${m[3].padStart(2,'0')}`;
    return { date, occurredAt: m[4] ? `${date} ${m[4].padStart(2,'0')}:${m[5]}:${m[6]||'00'}` : date };
  }
  m = s.match(/(\d{1,2})月(\d{1,2})[日号]?(?:[ T]*(\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if (m) {
    const date = `${now.getFullYear()}-${m[1].padStart(2,'0')}-${m[2].padStart(2,'0')}`;
    return { date, occurredAt: m[3] ? `${date} ${m[3].padStart(2,'0')}:${m[4]}:${m[5]||'00'}` : date };
  }
  return { date: dateFromText(s), occurredAt: '' };
}

function joinDistinct(values) {
  const seen = new Set();
  return values.map(v=>String(v||'').trim()).filter(v=>v && !/^[-—/]$/.test(v)).filter(v=>{const k=v.toLowerCase();if(seen.has(k))return false;seen.add(k);return true;}).join(' · ');
}

function inferType(typeText, rowText, amountRaw, incomeAmount, expenseAmount) {
  if (incomeAmount > 0 && expenseAmount <= 0) return 'income';
  if (expenseAmount > 0 && incomeAmount <= 0) return 'expense';
  const t = `${typeText} ${rowText}`;
  if (/退款|退费|收入|收款|转入|入账|存入|贷方|贷记|工资|奖金|报销/.test(t)) return 'income';
  if (/支出|付款|消费|转出|扣款|借方|借记|提现|缴费/.test(t)) return 'expense';
  return amountRaw < 0 ? 'expense' : 'expense';
}

function normalizeImportedNote(raw, source, type) {
  let text = String(raw || '')
    .replace(/微信支付|支付宝|财付通|交易成功|支付成功|付款成功|扣款成功|消费成功/g, ' ')
    .replace(/(?:交易单号|商户单号|订单号|流水号)[：:]?\s*[A-Za-z0-9_-]+/g, ' ')
    .replace(/[|｜]/g, ' · ')
    .replace(/\s*·\s*[-—/]\s*/g, ' · ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) text = type === 'income' ? `${source}收入` : `${source}付款`;
  const category = classifyText(text, type);
  let note = extractNote(text, {type, category});
  note = note.replace(/^(?:商户|交易对方|商品|摘要)[：:]?\s*/,'').replace(/^[·•\-—\s]+|[·•\-—\s]+$/g,'').trim();
  note = simplifyNote(note || category, text, { type, category, amount: extractAmount(text) });
  return { note: note || category, category };
}

function isInternalTransfer(text) {
  return /充值|提现|信用卡还款|花呗还款|借记卡还款|账户互转|银行卡转入|银行卡转出|余额转入|余额转出|零钱通|余额宝转入|余额宝转出|理财申购|理财赎回|基金申购|基金赎回|自动还款/.test(text);
}

function statusShouldSkip(status) {
  return /交易关闭|已关闭|已撤销|撤销成功|失败|未支付|待支付|取消|已取消|无效/.test(status);
}

function accountFrom(source, paymentText) {
  if (source === '微信' || source === '支付宝') return source;
  if (/信用卡|贷记卡|花呗/.test(paymentText)) return '信用卡';
  return '银行卡';
}

function parseStatementText(text, sourceHint = 'auto', fileName = '', skipTransfers = true) {
  const rows = chooseRows(text);
  if (!rows.length) throw new Error('账单文件为空');
  let headerIndex = -1;
  let bestScore = 0;
  rows.slice(0,50).forEach((row,i)=>{const s=scoreHeader(row);if(s>bestScore){bestScore=s;headerIndex=i;}});
  if (headerIndex < 0 || bestScore < 2) throw new Error('没有识别到账单表头，请改用 CSV 格式或粘贴通知文本');

  const source = detectSource(sourceHint, fileName, text);
  const headers = rows[headerIndex].map(normalizeHeader);
  const col = {};
  for (const [key, aliases] of Object.entries(headerAliases)) col[key] = findColumn(headers, aliases);
  const entries = [];
  let ignored = 0;

  for (const row of rows.slice(headerIndex + 1)) {
    if (!row.some(v=>String(v).trim())) continue;
    const get = key => col[key] >= 0 ? String(row[col[key]] ?? '').trim() : '';
    const rowText = row.join(' ');
    const status = get('status');
    if (statusShouldSkip(status)) { ignored++; continue; }

    const incomeAmount = moneyValue(get('incomeAmount'));
    const expenseAmount = moneyValue(get('expenseAmount'));
    const amountRaw = moneyValue(get('amount'));
    const amount = Math.abs(incomeAmount || expenseAmount || amountRaw || extractAmount(rowText));
    if (!amount) { ignored++; continue; }

    const type = inferType(get('type'), rowText, amountRaw, incomeAmount, expenseAmount);
    const rawNote = joinDistinct([get('counterparty'), get('product'), get('summary'), get('remark')]) || rowText;
    if (skipTransfers && isInternalTransfer(rawNote)) { ignored++; continue; }

    const parsedDate = parseDateValue(get('date') || rowText);
    const paymentMethod = get('payment');
    const account = accountFrom(source, paymentMethod);
    const cleaned = normalizeImportedNote(rawNote, source, type);
    const externalId = get('externalId');
    const entry = {
      type,
      amount,
      category: cleaned.category,
      account,
      date: parsedDate.date,
      occurredAt: parsedDate.occurredAt,
      note: cleaned.note,
      raw: rawNote,
      source,
      paymentMethod,
      externalId,
      createdAt: new Date().toISOString()
    };
    entry.importKey = buildImportKey(entry);
    entries.push(entry);
  }
  if (!entries.length) throw new Error('没有识别到可导入的有效交易');
  return { source, entries, ignored };
}

function extractScreenshotAmount(text) {
  const normalized = normalizeDigits(text).replace(/\r/g, '\n');
  const candidates = [];
  const addMatches = (regex, baseScore, amountGroup = 1) => {
    let m;
    while ((m = regex.exec(normalized))) {
      const raw = m[amountGroup];
      const amount = Math.abs(moneyValue(raw));
      if (!amount || amount >= 100000000) continue;
      const index = m.index + m[0].indexOf(raw);
      const context = normalized.slice(Math.max(0,index-24), index+raw.length+24);
      let score = baseScore;
      if (/实付|付款金额|支付金额|交易金额|消费金额|转账金额|订单金额|本次金额/.test(context)) score += 55;
      if (/支出|消费|付款|支付成功|收款|收入|退款/.test(context)) score += 18;
      if (/优惠|红包|折扣|立减|余额|剩余|可用额度|积分|手续费|服务费|原价/.test(context)) score -= 55;
      if (/订单号|交易单号|商户单号|流水号|卡号|尾号/.test(context)) score -= 90;
      const line = normalized.slice(normalized.lastIndexOf('\n', index)+1, normalized.indexOf('\n', index) < 0 ? normalized.length : normalized.indexOf('\n', index)).trim();
      if (/^[+\-]?[¥￥]?\s*\d+(?:\.\d{1,2})?\s*(?:元)?$/.test(line)) score += 25;
      candidates.push({ amount, score, index, signed: /^\s*\+/.test(raw) ? 1 : /^\s*-/.test(raw) ? -1 : 0 });
    }
  };
  addMatches(/(?:实付|付款金额|支付金额|交易金额|消费金额|转账金额|订单金额|本次金额|金额)[：:\s]*([+\-]?[¥￥]?\s*\d[\d,]*(?:\.\d{1,2})?\s*(?:元)?)/g, 120);
  addMatches(/([+\-]?\s*[¥￥]\s*\d[\d,]*(?:\.\d{1,2})?)/g, 85);
  addMatches(/(?:^|\n)\s*([+\-]?\d+(?:\.\d{1,2})?)\s*(?:元)?\s*(?=\n|$)/g, 55);
  candidates.sort((a,b)=>b.score-a.score || a.index-b.index);
  if (candidates[0]?.score > 0) return candidates[0];
  const fallback = extractAmount(normalized);
  return fallback ? { amount:fallback, score:1, index:0, signed:0 } : null;
}

function cleanCounterpartyName(value) {
  let name = String(value || '')
    .replace(/\([^)]*\)|（[^）]*）/g, ' ')
    .replace(/(?:转账成功|收款成功|付款成功|支付成功|交易成功|已收款|已到账|转账|付款|支付|收款).*$/g, ' ')
    .replace(/(?:金额|备注|留言|转账时间|交易时间|付款时间|支付方式|交易单号|订单号|流水号)[：:].*$/g, ' ')
    .replace(/(?:尾号|账号|卡号)[：:]?\s*[A-Za-z0-9*]+/g, ' ')
    .replace(/^[：:\s·•\-—]+|[：:\s·•\-—]+$/g, '')
    .replace(/\s+/g, ' ')
    .replace(/([A-Za-z\u4e00-\u9fff])\s+(?=[A-Za-z\u4e00-\u9fff])/g, '$1')
    .trim();
  if (/^(?:你|我|本人|好友|对方|收款方|收款人|付款方|付款人|转账|微信|支付宝|银行卡)$/.test(name)) return '';
  if (/^[¥￥]?\d+(?:\.\d{1,2})?(?:元)?$/.test(name)) return '';
  if (name.length > 20) name = name.slice(0, 20).trim();
  return name;
}

function extractTransferCounterparty(text) {
  const normalized = normalizeDigits(text)
    .replace(/\r/g, '\n')
    .replace(/[\u00a0\u2000-\u200b\u202f\u205f\u3000]/g, ' ');
  const lines = normalized.split(/\n+/).map(v => v.trim()).filter(Boolean);

  // 先逐行识别微信账单标题。这是本类截图最可靠的位置。
  for (const line of lines) {
    const titleMatch = line.match(/(?:转账|转帐)\s*[-—–－﹣]?\s*(?:转给|给)\s*[：:]?\s*(.+)$/);
    if (titleMatch) {
      const name = cleanCounterpartyName(titleMatch[1]);
      if (name && !isScreenshotNoiseLine(name)) return name;
    }
  }

  const patterns = [
    /(?:转账|转帐)\s*[-—–－﹣]?\s*(?:转给|给)\s*[：:]?\s*([^\n，。；;]{1,40})/,
    /(?:收款方|收款人|收款账户名|对方户名|对方姓名|交易对方|付款对象|转入账户)[：:\s]+([^\n，。；;]{1,40})/,
    /(?:转账给|付款给|付给|汇给|向|给)\s*([^\n，。；;：:]{1,30}?)(?=\s*(?:转账|付款|支付|汇款|收款|¥|￥|人民币|[-+]?\d|$))/,
    /([^\n，。；;：:]{1,30}?)\s*(?:向你|给你)\s*转账/,
    /(?:收到|已收取)\s*([^\n，。；;：:]{1,30}?)\s*(?:的)?转账/,
    /([^\n，。；;：:]{1,30}?)\s*转账给你/
  ];
  for (const pattern of patterns) {
    const match = normalized.match(pattern);
    if (!match) continue;
    let candidate = match[1] || '';
    candidate = candidate
      .replace(/[-+]?\s*[¥￥]?\s*\d+(?:\.\d{1,2})?.*$/g, ' ')
      .replace(/(?:当前状态|转账说明|转账时间|收款时间|支付方式|转账单号).*$/g, ' ');
    const name = cleanCounterpartyName(candidate);
    if (name && !isScreenshotNoiseLine(name)) return name;
  }

  // OCR 有时把标题拆成两行：“转账-转给” / “张三”。
  const transferTitleIndex = lines.findIndex(line => /(?:转账|转帐)\s*[-—–－﹣]?\s*(?:转给|给)\s*[：:]?\s*$/.test(line));
  if (transferTitleIndex >= 0 && lines[transferTitleIndex + 1]) {
    const name = cleanCounterpartyName(lines[transferTitleIndex + 1]);
    if (name && !isScreenshotNoiseLine(name)) return name;
  }

  // OCR 可能把“转账-转给B色长”拆成多个文本块但不换行。
  const compact = normalized.replace(/[ \t]/g, '');
  const compactMatch = compact.match(/(?:转账|转帐)[-—–－﹣]?(?:转给|给)([^\n，。；;0-9+\-¥￥]{1,20})/);
  if (compactMatch) {
    const name = cleanCounterpartyName(compactMatch[1]);
    if (name && !isScreenshotNoiseLine(name)) return name;
  }

  return '';
}
function isScreenshotNoiseLine(line) {
  const value = String(line || '').trim();
  if (!value) return true;
  if (/^(?:账单|账单服务|当前状态|对方已收钱|转账说明|微信转账|转账时间|收款时间|支付方式|零钱|转账单号|查看往来转账|申请转账电子凭证|对订单有疑惑|定位到聊天位置|本服务由财付通提供|完成|返回|更多|删除|确认保存)$/i.test(value)) return true;
  if (/^[×xX$¥￥·•\-—_\s]+$/.test(value)) return true;
  // 状态栏时间后常被 OCR 拼入麦克风、美元符号等杂字符，例如“12:10 $”。
  if (/^\d{1,2}[:：]\d{2}(?:[:：]\d{2})?\s*[^\p{L}\p{N}\u4e00-\u9fff]*$/u.test(value)) return true;
  if (/^\d{1,2}\s+\d{2}\s*[^\p{L}\p{N}\u4e00-\u9fff]*$/u.test(value)) return true;
  if (/^[-+]?\s*[¥￥]?\s*\d+(?:\.\d{1,2})?(?:元)?$/.test(value)) return true;
  if (/20\d{2}[年\/.-]\d{1,2}[月\/.-]\d{1,2}/.test(value)) return true;
  if (/^(?:订单号|交易单号|转账单号|流水号|卡号|尾号)/.test(value)) return true;
  return false;
}
function screenshotLines(text) {
  return normalizeDigits(text)
    .replace(/\r/g, '\n')
    .replace(/[\u00a0\u2000-\u200b\u202f\u205f\u3000]/g, ' ')
    .split(/\n+/)
    .map(line => line.replace(/^[·•▪▫◦●○◆◇★☆→←↔✓✔︎]+\s*/, '').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

function isScreenshotFieldLabel(line) {
  return /^(?:商户全称|商户名称|商户|商家|交易商户|交易对方|交易对象|对方名称|对方户名|对方姓名|收款方|收款人|收款人姓名|付款方|付款人|付款给|转给谁|转入账户|转出账户|收款账户|付款账户|商品说明|商品名称|商品|交易摘要|摘要|交易描述|用途|附言|备注|转账说明)[：:]?$/i.test(String(line || '').trim());
}

function cleanScreenshotCandidate(value) {
  let candidate = cleanCounterpartyName(value);
  candidate = candidate
    .replace(/^(?:商户全称|商户名称|商户|商家|交易商户|交易对方|交易对象|对方名称|对方户名|对方姓名|收款方|收款人|收款人姓名|付款方|付款人|付款给|商品说明|商品名称|商品|交易摘要|摘要|交易描述|用途|附言|备注|转账说明)[：:]?\s*/i, '')
    .replace(/(?:当前状态|交易状态|交易时间|创建时间|付款时间|支付时间|转账时间|收款时间|支付方式|付款方式|交易单号|商户单号|订单号|流水号).*$/g, '')
    .replace(/[-+]?\s*[¥￥]?\s*\d[\d,]*(?:\.\d{1,2})?\s*(?:元)?.*$/g, '')
    .replace(/^[：:\s·•\-—]+|[：:\s·•\-—]+$/g, '')
    .trim();
  if (isScreenshotNoiseLine(candidate) || isScreenshotFieldLabel(candidate)) return '';
  if (/^(?:成功|已完成|已支付|已收款|对方已收钱|零钱|余额|银行卡|信用卡|花呗|微信支付|支付宝)$/.test(candidate)) return '';
  if (candidate.length > 28) candidate = candidate.slice(0, 28).trim();
  return candidate;
}

function collectScreenshotCandidates(text) {
  const normalized = normalizeDigits(text).replace(/\r/g, '\n');
  const lines = screenshotLines(normalized);
  const results = [];
  const add = (value, score, reason) => {
    const name = cleanScreenshotCandidate(value);
    if (!name) return;
    const existing = results.find(item => item.name === name);
    if (existing) { if (score > existing.score) Object.assign(existing, {score, reason}); return; }
    results.push({name, score, reason});
  };

  const transfer = extractTransferCounterparty(normalized);
  if (transfer) add(transfer, 180, '转账对象');

  const directPatterns = [
    [/(?:商户全称|商户名称|交易商户|交易对方|交易对象|对方名称|对方户名|对方姓名|收款方|收款人|收款人姓名|付款方|付款人)[：:\s]+([^\n，。；;]{1,50})/gi, 150, '明确字段'],
    [/(?:付款给|转账给|转给|付给|汇给)[：:\s]*([^\n，。；;]{1,40})/gi, 160, '付款对象'],
    [/(?:商品说明|商品名称|交易摘要|交易描述|用途|附言)[：:\s]+([^\n，。；;]{1,50})/gi, 118, '交易说明'],
    [/(?:在|向)\s*([^\n，。；;]{2,35}?)(?:付款|支付|消费|转账|汇款)/gi, 130, '语义对象'],
    [/(?:收到|收取)\s*([^\n，。；;]{1,35}?)(?:的)?(?:转账|付款|汇款)/gi, 165, '收入对象']
  ];
  for (const [pattern, score, reason] of directPatterns) {
    let match;
    while ((match = pattern.exec(normalized))) add(match[1], score, reason);
  }

  const labelScores = {
    '商户全称':150,'商户名称':148,'交易商户':146,'交易对方':150,'交易对象':148,
    '对方名称':150,'对方户名':155,'对方姓名':155,'收款方':158,'收款人':158,'收款人姓名':160,
    '付款方':150,'付款人':150,'付款给':160,'转给谁':165,'转入账户':0,'转出账户':0,
    '收款账户':0,'付款账户':0,'商品说明':120,'商品名称':122,'商品':110,
    '交易摘要':115,'摘要':108,'交易描述':112,'用途':105,'附言':104,'备注':90,'转账说明':88
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // 同一行“标签  值”或“标签：值”。
    const sameLine = line.match(/^(商户全称|商户名称|商户|商家|交易商户|交易对方|交易对象|对方名称|对方户名|对方姓名|收款方|收款人|收款人姓名|付款方|付款人|付款给|转给谁|转入账户|转出账户|收款账户|付款账户|商品说明|商品名称|商品|交易摘要|摘要|交易描述|用途|附言|备注|转账说明)[：:]?\s+(.+)$/i);
    if (sameLine && (labelScores[sameLine[1]] ?? 100) > 0) add(sameLine[2], labelScores[sameLine[1]] ?? 100, `字段:${sameLine[1]}`);

    if (isScreenshotFieldLabel(line)) {
      const label = line.replace(/[：:]$/,'');
      if ((labelScores[label] ?? 100) <= 0) continue;
      // OCR 经常将标签和值拆成两行，向后最多找两行。
      for (let offset = 1; offset <= 2; offset++) {
        const next = lines[i + offset];
        if (!next || isScreenshotFieldLabel(next) || isScreenshotNoiseLine(next)) continue;
        add(next, (labelScores[label] || 100) - (offset - 1) * 8, `分行字段:${label}`);
        break;
      }
    }
  }

  // 通用兜底：金额附近的醒目标题往往就是商户或对方。
  const amountIndex = lines.findIndex(line => /^[-+]?\s*[¥￥]?\s*\d[\d,]*(?:\.\d{1,2})?\s*(?:元)?$/.test(line));
  if (amountIndex >= 0) {
    for (let distance = 1; distance <= 5; distance++) {
      for (const idx of [amountIndex - distance, amountIndex + distance]) {
        const line = lines[idx];
        if (!line || isScreenshotNoiseLine(line) || isScreenshotFieldLabel(line)) continue;
        let score = 98 - distance * 7;
        if (classifyText(line, 'expense') !== '其他支出') score += 14;
        if (/转账|付款|支付|收入|支出|交易/.test(line)) score -= 22;
        add(line, score, '金额附近标题');
      }
    }
  }

  // 整页兜底：过滤所有界面噪声后，选择信息量较高的短文本。
  lines.forEach((line, index) => {
    if (isScreenshotNoiseLine(line) || isScreenshotFieldLabel(line) || line.length < 2 || line.length > 32) return;
    if (/^(?:账单详情|交易详情|订单详情|付款详情|转账详情|支付结果|付款结果)$/.test(line)) return;
    let score = 34;
    if (/[\u4e00-\u9fffA-Za-z]/.test(line)) score += 8;
    if (classifyText(line, 'expense') !== '其他支出') score += 16;
    score -= index * 0.15;
    add(line, score, '整页兜底');
  });

  return results.sort((a,b) => b.score - a.score || a.name.length - b.name.length);
}

function merchantFromScreenshot(text) {
  return collectScreenshotCandidates(text)[0]?.name || '';
}

function parseScreenshotText(text, skipTransfers = true) {
  const raw = String(text || '').trim();
  if (!raw) throw new Error('没有收到截图文字');
  const amountData = extractScreenshotAmount(raw);
  if (!amountData?.amount) throw new Error('截图中没有识别到交易金额');
  const source = detectSource('auto', '', raw);
  let type = /退款|退费|收款成功|已收款|收入|转入|入账|到账|工资|奖金|报销|向你转账|转账给你|收到.{0,20}转账/.test(raw) ? 'income' : 'expense';
  if (amountData.signed > 0) type = 'income';
  if (amountData.signed < 0) type = 'expense';
  const merchant = merchantFromScreenshot(raw);
  const looksLikeTransfer = /转账|转帐|转给|收款方|收款人|对方已收钱|微信转账/.test(raw);
  const rawNote = merchant || (looksLikeTransfer ? '微信转账' : (type === 'income' ? `${source}收入` : `${source}付款`));
  if (skipTransfers && isInternalTransfer(raw)) throw new Error('该截图更像充值、提现、还款或账户互转，已默认跳过');
  const isPersonTransfer = looksLikeTransfer && !!merchant;
  const cleaned = normalizeImportedNote(rawNote, source, type);
  if (isPersonTransfer) { cleaned.note = merchant; cleaned.category = '人情往来'; }
  const dateData = parseDateValue(raw);
  const paymentMatch = raw.match(/(?:支付方式|付款方式|付款账户|支付渠道)[：:\s]*([^\n，。；;]{2,40})/);
  const idMatch = raw.match(/(?:交易单号|订单号|商户单号|流水号)[：:\s]*([A-Za-z0-9_-]{6,})/);
  const entry = {
    type,
    amount: amountData.amount,
    category: cleaned.category,
    account: accountFrom(source, paymentMatch?.[1] || raw),
    date: dateData.date,
    occurredAt: dateData.occurredAt,
    note: cleaned.note,
    raw,
    source: `${source}截图`,
    paymentMethod: paymentMatch?.[1]?.trim() || '',
    externalId: idMatch?.[1] || '',
    recognitionCandidates: collectScreenshotCandidates(raw).slice(0, 5),
    createdAt: new Date().toISOString()
  };
  entry.importKey = buildImportKey(entry);
  return { source: entry.source, entries:[entry], ignored:0 };
}

function splitNoticeBlocks(text) {
  const cleaned = String(text || '').trim();
  if (!cleaned) return [];
  const blankBlocks = cleaned.split(/\n\s*\n+/).map(s=>s.trim()).filter(Boolean);
  if (blankBlocks.length > 1) return blankBlocks;
  const lines = cleaned.split(/\n+/).map(s=>s.trim()).filter(Boolean);
  const withAmount = lines.filter(line => extractAmount(line) > 0);
  return withAmount.length > 1 ? lines : [cleaned];
}

function merchantFromNotice(text) {
  const counterparty = extractTransferCounterparty(text);
  if (counterparty) return counterparty;
  const patterns = [
    /(?:商户|商家|交易对方|收款方|付款给)[：:]\s*([^，。；;]+)/,
    /(?:在|向)\s*([^，。；;]{2,28}?)(?:消费|付款|支付|转账)/,
    /(?:消费|付款|支付)(?:于|至)?\s*([^，。；;]{2,28})/
  ];
  for (const p of patterns) {
    const m = text.match(p);
    if (m) return m[1].replace(/余额.*$/,'').trim();
  }
  return '';
}

function parseNoticeText(text, sourceHint = 'auto', skipTransfers = true) {
  const blocks = splitNoticeBlocks(text);
  const entries = [];
  let ignored = 0;
  for (const block of blocks) {
    const amount = extractAmount(block);
    if (!amount) { ignored++; continue; }
    const source = detectSource(sourceHint, '', block);
    const type = /退款|退费|入账|存入|收入|收到|收款|转入|工资|奖金|报销/.test(block) ? 'income' : 'expense';
    const merchant = merchantFromNotice(block);
    const rawNote = merchant || block;
    if (skipTransfers && isInternalTransfer(rawNote)) { ignored++; continue; }
    const dateData = parseDateValue(block);
    const cleaned = normalizeImportedNote(rawNote, source, type);
    const idMatch = block.match(/(?:交易单号|订单号|流水号)[：:]?\s*([A-Za-z0-9_-]{6,})/);
    const entry = {
      type,
      amount,
      category: cleaned.category,
      account: accountFrom(source, block),
      date: dateData.date,
      occurredAt: dateData.occurredAt,
      note: cleaned.note,
      raw: block,
      source,
      paymentMethod: '',
      externalId: idMatch?.[1] || '',
      createdAt: new Date().toISOString()
    };
    entry.importKey = buildImportKey(entry);
    entries.push(entry);
  }
  if (!entries.length) throw new Error('没有识别到包含金额的付款或入账通知');
  return { source: sourceHint === 'auto' ? '通知文本' : sourceHint, entries, ignored };
}

function normalizeKeyText(text) {
  return String(text || '').toLowerCase().replace(/[\s·•，。,_\-—]/g,'').slice(0,60);
}

function buildImportKey(entry) {
  if (entry.externalId) return `id|${entry.source||entry.account}|${normalizeKeyText(entry.externalId)}`;
  return `row|${entry.source||entry.account}|${entry.occurredAt||entry.date}|${entry.type}|${Number(entry.amount||0).toFixed(2)}|${normalizeKeyText(entry.note||entry.raw)}`;
}

function buildLooseKey(entry) {
  return `${entry.date}|${entry.type}|${Number(entry.amount||0).toFixed(2)}|${entry.account}|${normalizeKeyText(entry.note||entry.raw)}`;
}

function buildStrictDuplicateKey(entry) {
  if (entry.externalId) return `id|${entry.source||entry.account}|${normalizeKeyText(entry.externalId)}`;
  const occurredAt = String(entry.occurredAt || '');
  if (occurredAt && occurredAt !== entry.date && /\d{1,2}:\d{2}/.test(occurredAt)) {
    return `time|${entry.source||entry.account}|${occurredAt}|${entry.type}|${Number(entry.amount||0).toFixed(2)}`;
  }
  return '';
}

async function markDuplicates(entries) {
  const existing = await getAllEntries();
  const strict = new Set(existing.map(buildStrictDuplicateKey).filter(Boolean));
  const loose = new Set(existing.map(buildLooseKey));
  const seenStrict = new Set();
  const seenLoose = new Set();
  return entries.map(entry => {
    const strictKey = buildStrictDuplicateKey(entry);
    const looseKey = buildLooseKey(entry);
    const duplicate = Boolean(strictKey && (strict.has(strictKey) || seenStrict.has(strictKey)));
    const suspectedDuplicate = !duplicate && (loose.has(looseKey) || seenLoose.has(looseKey));
    if (strictKey) seenStrict.add(strictKey);
    seenLoose.add(looseKey);
    return { ...entry, duplicate, suspectedDuplicate, selected: !duplicate && !suspectedDuplicate };
  });
}

function renderImportPreview(meta = {}) {
  const section = $('importPreviewSection');
  section.classList.toggle('hidden', !pendingImports.length);
  if (!pendingImports.length) return;
  const available = pendingImports.filter(e=>!e.duplicate).length;
  const duplicates = pendingImports.filter(e=>e.duplicate).length;
  const suspected = pendingImports.filter(e=>e.suspectedDuplicate&&!e.duplicate).length;
  const summaryParts = [`识别 ${pendingImports.length} 笔`, `可导入 ${available} 笔`];
  if (duplicates) summaryParts.push(`已存在 ${duplicates} 笔`);
  if (suspected) summaryParts.push(`可能重复 ${suspected} 笔`);
  if (meta.ignored) summaryParts.push(`忽略 ${meta.ignored} 行`);
  $('importSummary').textContent = summaryParts.join('，');
  $('selectAllImports').checked = available > 0 && pendingImports.filter(e=>!e.duplicate).every(e=>e.selected);
  $('importPreviewList').innerHTML = pendingImports.map((e,index)=>{
    const sign=e.type==='income'?'+':'-';
    const candidates = (e.recognitionCandidates || []).map(c=>c.name).filter((name,pos,arr)=>name && name!==e.note && arr.indexOf(name)===pos).slice(0,4);
    const editor = String(e.source||'').includes('截图') ? `<span class="import-note-tools"><input class="import-note-edit" data-index="${index}" value="${escapeHTML(e.note)}" aria-label="修改简短备注" />${candidates.length?`<span class="candidate-chips">${candidates.map(name=>`<button class="candidate-chip" type="button" data-index="${index}" data-note="${escapeHTML(name)}">${escapeHTML(name)}</button>`).join('')}</span>`:''}</span>`:'';
    const status = e.duplicate
      ? `<span class="duplicate-actions"><em>已存在</em><button class="duplicate-override" type="button" data-index="${index}">仍要导入</button></span>`
      : e.suspectedDuplicate ? '<em class="suspected-tag">可能重复</em>' : '';
    return `<label class="import-item ${e.duplicate?'is-duplicate':''} ${e.suspectedDuplicate?'is-suspected':''}">
      <input class="import-check" type="checkbox" data-index="${index}" ${e.selected?'checked':''} ${e.duplicate?'disabled':''} />
      <span class="import-info"><strong>${escapeHTML(e.note)}</strong><small>${escapeHTML(e.date)} · ${escapeHTML(e.category)} · ${escapeHTML(e.account)}${e.paymentMethod?` · ${escapeHTML(e.paymentMethod)}`:''}</small>${editor}</span>
      <span class="import-money ${e.type}">${sign}${fmt.format(e.amount)}</span>
      ${status}
    </label>`;
  }).join('');
  $('confirmImportBtn').disabled = !pendingImports.some(e=>e.selected&&!e.duplicate);
}

async function prepareScreenshotPreview(text) {
  const result = parseScreenshotText(text, $('skipTransfers').checked);
  pendingImports = await markDuplicates(result.entries);
  renderImportPreview(result);
  $('importPreviewSection').scrollIntoView({behavior:'smooth',block:'start'});
}

function appBaseURL() {
  const url = new URL(location.href);
  url.search = '';
  url.hash = '';
  if (url.pathname.endsWith('/index.html')) url.pathname = url.pathname.slice(0, -'index.html'.length);
  return url.toString();
}

function updateShortcutURLPreview() {
  const preview = $('shortcutURLPreview');
  if (preview) preview.textContent = `${appBaseURL()}?mode=screenshot&text=[URL编码后的截图文字]`;
}

async function copyShortcutURLPrefix() {
  const prefix = `${appBaseURL()}?mode=screenshot&text=`;
  try {
    await navigator.clipboard.writeText(prefix);
    toast('已复制快捷指令链接前缀');
  } catch (_) {
    prompt('复制下面的链接前缀：', prefix);
  }
}

async function prepareStatementPreview(file) {
  const text = await readFileText(file);
  const result = parseStatementText(text, $('statementSource').value, file.name, $('skipTransfers').checked);
  pendingImports = await markDuplicates(result.entries);
  renderImportPreview(result);
  $('importPreviewSection').scrollIntoView({behavior:'smooth',block:'start'});
}

async function prepareNoticePreview(text) {
  const result = parseNoticeText(text, 'auto', $('skipTransfers').checked);
  pendingImports = await markDuplicates(result.entries);
  renderImportPreview(result);
  $('importPreviewSection').scrollIntoView({behavior:'smooth',block:'start'});
}

async function confirmPendingImports() {
  const selected = pendingImports.filter(e=>e.selected&&!e.duplicate);
  if (!selected.length) return toast('没有选中可导入的账目');
  for (const entry of selected) {
    const clean = {...entry};
    delete clean.duplicate;
    delete clean.selected;
    clean.importedAt = new Date().toISOString();
    await saveEntry(clean);
  }
  const count = selected.length;
  pendingImports = [];
  renderImportPreview();
  $('noticeInput').value = '';
  toast(`已自动记账 ${count} 笔`);
  await refresh();
}

async function handleIncomingURL() {
  const params = new URLSearchParams(location.search);
  const mode = params.get('mode') || '';
  const screenshotText = params.get('screenshot') || (mode === 'screenshot' ? params.get('text') : '');
  const noticeText = !screenshotText ? (params.get('text') || params.get('autobook')) : '';
  if (!screenshotText && !noticeText) return;
  switchView('auto');
  try {
    if (screenshotText) {
      $('screenshotTextInput').value = screenshotText;
      await prepareScreenshotPreview(screenshotText);
    } else {
      $('noticeInput').value = noticeText;
      await prepareNoticePreview(noticeText);
    }
  } catch (err) { toast(err.message); }
  try { history.replaceState({}, '', location.pathname); } catch (_) { /* 忽略 */ }
}


async function requestPersistentStorage() {
  try {
    if (navigator.storage && navigator.storage.persist) {
      const granted = await navigator.storage.persist();
      localStorage.setItem('persistentStorage', granted ? 'yes' : 'no');
    }
  } catch (_) { /* iOS 版本不支持时忽略 */ }
}

function remindBackupIfNeeded() {
  const last = localStorage.getItem('lastBackupDate');
  if (!last) return;
  const days = Math.floor((Date.now() - new Date(`${last}T00:00:00`).getTime()) / 86400000);
  if (days >= 30) setTimeout(() => toast('已超过30天未备份，建议导出 CSV'), 900);
}

async function forceUpdateApp() {
  try {
    toast('正在清除旧缓存…');
    if ('serviceWorker' in navigator) {
      const registrations = await navigator.serviceWorker.getRegistrations();
      await Promise.all(registrations.map(reg => reg.unregister()));
    }
    if ('caches' in window) {
      const keys = await caches.keys();
      await Promise.all(keys.map(key => caches.delete(key)));
    }
    localStorage.setItem('lastForcedUpdate', new Date().toISOString());
    const url = new URL(location.href);
    url.searchParams.set('_update', Date.now());
    location.replace(url.toString());
  } catch (err) {
    alert(`更新失败：${err.message}`);
  }
}

async function registerFreshServiceWorker() {
  if (!('serviceWorker' in navigator) || !location.protocol.startsWith('http')) return;
  try {
    const registration = await navigator.serviceWorker.register(`./sw.js?v=${APP_VERSION}`, { updateViaCache: 'none' });
    await registration.update();
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (sessionStorage.getItem(`swReloaded-${APP_VERSION}`)) return;
      sessionStorage.setItem(`swReloaded-${APP_VERSION}`, 'yes');
      location.reload();
    });
  } catch (_) { /* 不影响本地记账 */ }
}

async function init() {
  await openDB();
  requestPersistentStorage();
  $('monthFilter').value = monthISO();
  const savedTheme = localStorage.getItem('theme');
  if (savedTheme) document.documentElement.dataset.theme = savedTheme;

  document.querySelectorAll('.nav-btn').forEach(b => b.addEventListener('click',()=>switchView(b.dataset.view)));
  document.querySelectorAll('[data-nav]').forEach(b => b.addEventListener('click',()=>switchView(b.dataset.nav)));
  $('themeBtn').addEventListener('click',()=>{
    const next=document.documentElement.dataset.theme==='dark'?'light':'dark';
    document.documentElement.dataset.theme=next; localStorage.setItem('theme',next);
  });
  $('voiceBtn').addEventListener('click', startVoice);
  $('keyboardBtn').addEventListener('click',()=>{ $('rawInput').focus(); $('voiceStatus').textContent='请点击 iPhone 键盘上的麦克风开始听写。'; });
  $('parseBtn').addEventListener('click',()=>{
    const text=$('rawInput').value.trim();
    if(!text) return toast('请先说话或输入一句账目');
    const entry=parseEntry(text);
    if(!entry.amount) toast('仍未识别到金额，请在确认页补充');
    openEntryDialog(entry);
  });
  $('manualAddBtn').addEventListener('click',()=>openEntryDialog({date:todayISO(),type:'expense',category:'其他支出',account:'其他'}));
  $('closeDialogBtn').addEventListener('click',()=> $('entryDialog').close());
  $('entryForm').addEventListener('submit',async(e)=>{
    e.preventDefault();
    const oldId=$('editId').value?Number($('editId').value):undefined;
    const oldEntry=oldId?(await getAllEntries()).find(x=>x.id===oldId):null;
    const entry={
      ...(oldEntry||{}),
      id:oldId,
      type:$('entryType').value,
      amount:Number($('entryAmount').value),
      category:$('entryCategory').value,
      account:$('entryAccount').value,
      date:$('entryDate').value,
      note:$('entryNote').value.trim() || $('entryCategory').value,
      raw:$('entryRaw').value.trim(),
      createdAt:oldEntry?.createdAt||new Date().toISOString(),
      updatedAt:new Date().toISOString()
    };
    if(!entry.amount || entry.amount<0) return toast('请填写正确金额');
    entry.importKey=entry.importKey||buildImportKey(entry);
    await saveEntry(entry); $('entryDialog').close(); $('rawInput').value=''; toast('已保存'); await refresh();
  });
  $('deleteEntryBtn').addEventListener('click',async()=>{
    if(confirm('确定删除这笔账目吗？')) { await removeEntry($('editId').value); $('entryDialog').close(); toast('已删除'); await refresh(); }
  });
  document.body.addEventListener('click',async(e)=>{
    const row=e.target.closest('.record-row'); if(!row) return;
    const entries=await getAllEntries(); const found=entries.find(x=>x.id===Number(row.dataset.id)); if(found) openEntryDialog(found);
  });
  ['monthFilter','typeFilter','searchFilter'].forEach(id=>$(id).addEventListener('input',refresh));
  $('exportBtn').addEventListener('click',exportCSV);
  $('importInput').addEventListener('change',async(e)=>{
    const file=e.target.files[0]; if(!file) return;
    try { await importCSV(file); toast('备份导入完成'); await refresh(); } catch(err){ alert(`导入失败：${err.message}`); }
    e.target.value='';
  });

  $('statementInput').addEventListener('change',async(e)=>{
    const file=e.target.files[0]; if(!file) return;
    try { await prepareStatementPreview(file); toast('账单识别完成，请确认预览'); }
    catch(err) { alert(`识别失败：${err.message}`); }
    e.target.value='';
  });
  $('parseScreenshotBtn').addEventListener('click',async()=>{
    const text=$('screenshotTextInput').value.trim();
    if(!text) return toast('请先粘贴截图提取出的文字');
    try { await prepareScreenshotPreview(text); }
    catch(err) { toast(err.message); }
  });
  $('copyShortcutURLBtn').addEventListener('click',copyShortcutURLPrefix);
  updateShortcutURLPreview();

  $('parseNoticeBtn').addEventListener('click',async()=>{
    const text=$('noticeInput').value.trim();
    if(!text) return toast('请先粘贴付款通知或银行短信');
    try { await prepareNoticePreview(text); }
    catch(err) { toast(err.message); }
  });
  $('importPreviewList').addEventListener('change',e=>{
    const check=e.target.closest('.import-check');
    if(check) { pendingImports[Number(check.dataset.index)].selected=check.checked; renderImportPreview(); return; }
    const noteInput=e.target.closest('.import-note-edit');
    if(noteInput) {
      const item=pendingImports[Number(noteInput.dataset.index)];
      item.note=noteInput.value.trim() || item.note;
      if (!/人情往来/.test(item.category)) item.category=classifyText(item.note,item.type);
      renderImportPreview();
    }
  });
  $('importPreviewList').addEventListener('click',e=>{
    const override=e.target.closest('.duplicate-override');
    if(override) {
      e.preventDefault();
      const item=pendingImports[Number(override.dataset.index)];
      item.duplicate=false;
      item.suspectedDuplicate=true;
      item.selected=true;
      renderImportPreview();
      toast('已允许导入，请再次核对后保存');
      return;
    }
    const chip=e.target.closest('.candidate-chip'); if(!chip) return;
    e.preventDefault();
    const item=pendingImports[Number(chip.dataset.index)];
    item.note=chip.dataset.note;
    if (!/人情往来/.test(item.category)) item.category=classifyText(item.note,item.type);
    renderImportPreview();
  });
  $('selectAllImports').addEventListener('change',e=>{
    pendingImports.forEach(item=>{if(!item.duplicate)item.selected=e.target.checked;});
    renderImportPreview();
  });
  $('clearPreviewBtn').addEventListener('click',()=>{pendingImports=[];renderImportPreview();});
  $('confirmImportBtn').addEventListener('click',confirmPendingImports);

  $('demoBtn').addEventListener('click',async()=>{
    const d=todayISO();
    await saveEntry({type:'expense',amount:38,category:'餐饮',account:'微信',date:d,note:'午饭',raw:'今天午饭38块微信付的',createdAt:new Date().toISOString()});
    await saveEntry({type:'expense',amount:46.5,category:'交通',account:'支付宝',date:d,note:'打车',raw:'打车46块5支付宝付的',createdAt:new Date().toISOString()});
    await saveEntry({type:'income',amount:8000,category:'工资',account:'银行卡',date:d,note:'工资',raw:'工资到账8000元',createdAt:new Date().toISOString()});
    toast('已添加示例'); refresh();
  });
  $('clearBtn').addEventListener('click',async()=>{
    if(confirm('确定清空全部账目吗？此操作不可恢复。')) { await clearEntries(); toast('数据已清空'); refresh(); }
  });
  if ($('forceUpdateBtn')) $('forceUpdateBtn').addEventListener('click', forceUpdateApp);
  if ($('versionText')) $('versionText').textContent = `当前版本 V${APP_VERSION}`;

  await registerFreshServiceWorker();
  await refresh();
  remindBackupIfNeeded();
  await handleIncomingURL();
}

init().catch(err => { console.error(err); alert('应用初始化失败，请刷新重试。'); });
