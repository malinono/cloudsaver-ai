// 独立测试基准：从真实 index.html 抽取解析函数在 Node 中运行。
// 预期值是独立写死的，不看实现结果反推 —— 避免"照着答案写测试"。
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const HTML = path.join(__dirname, 'index.html');
const html = fs.readFileSync(HTML, 'utf8');

// 抽取 <script> 块里我们需要的函数：parseAmount, classifyRow（若存在）, analyzeWaste 等
// 用函数边界抓取，避免整段 script 里的 DOM 调用报错
function extractFn(src, name) {
  const start = src.indexOf('function ' + name + '(');
  if (start < 0) return null;
  let i = src.indexOf('{', start), depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) return src.slice(start, i + 1); }
  }
  return null;
}

const names = ['parseAmount', 'detectCurrency', 'currencyLabel', 'analyzeCurrency', 'classifyRow', 'detectColumns', 'looksLikeCUR',
  'parseCSV', 'parseCSVLine', 'analyzeWaste',
  'isZombieResource', 'isOverProvisioned', 'isIdleLoadBalancer',
  'isStaleSnapshot', 'isUnusedIP', 'isStorageTierIssue'];
let code = '';
for (const n of names) {
  const f = extractFn(html, n);
  if (f) code += f + '\n';
}
// 抓 let lastSkippedRows 声明
const decl = html.match(/let lastSkippedRows\s*=\s*0[^;]*;/);
if (decl) code = decl[0] + '\n' + code;

const ctx = { console, Math, parseFloat, isNaN, String, Object, Array, JSON };
vm.createContext(ctx);
vm.runInContext(code, ctx);

let pass = 0, fail = 0;
function eq(label, actual, expected) {
  const ok = actual === expected;
  if (ok) pass++; else fail++;
  console.log((ok ? '  PASS ' : '  FAIL ') + label +
    ' | got=' + JSON.stringify(actual) + ' expected=' + JSON.stringify(expected));
}

console.log('===== A. parseAmount 金额解析 =====');
// 独立预期：正常正数、负数退款、零、货币符号、千分位、括号负数(不支持则0)、垃圾值
eq('正数 12.34', ctx.parseAmount('12.34'), 12.34);
eq('负数退款 -12.34 保留负号', ctx.parseAmount('-12.34'), -12.34);
eq('零 0', ctx.parseAmount('0'), 0);
eq('美元 $12.34', ctx.parseAmount('$12.34'), 12.34);
eq('欧元 €12.34', ctx.parseAmount('€12.34'), 12.34);
eq('人民币 ¥12.34', ctx.parseAmount('¥12.34'), 12.34);
eq('千分位 1,234.56', ctx.parseAmount('1,234.56'), 1234.56);
eq('负退款带符号 -$1,234.56', ctx.parseAmount('-$1,234.56'), -1234.56);
eq('空值', ctx.parseAmount(''), 0);
eq('垃圾文本', ctx.parseAmount('N/A'), 0);

console.log('\n===== B. classifyRow 行分类 =====');
if (typeof ctx.classifyRow === 'function') {
  const colMap = ctx.detectColumns({ Service: 'AmazonEC2', 'LineItem/UnblendedCost': '10.00' });
  console.log('  colMap=', JSON.stringify(colMap));
  eq('正常费用行 included', ctx.classifyRow({ Service: 'AmazonEC2', 'LineItem/UnblendedCost': '10.00' }, colMap).category, 'included');
  const colMapLit = ctx.detectColumns({ 'LineItem/LineItemType': 'Refund', Service: 'AmazonEC2', 'LineItem/UnblendedCost': '-5.00' });
  eq('负数退款 refund（明确 LineItemType=Refund）', ctx.classifyRow({ 'LineItem/LineItemType': 'Refund', Service: 'AmazonEC2', 'LineItem/UnblendedCost': '-5.00' }, colMapLit).category, 'refund');
  eq('Credit 行 → credit（与 refund 拆分，2026-12-15 第二轮）', ctx.classifyRow({ Service: 'Credit', 'LineItem/UnblendedCost': '3.00' }, colMap).category, 'credit');
  eq('Marketplace 行 pending', ctx.classifyRow({ Service: 'AWS Marketplace', 'LineItem/UnblendedCost': '8.00' }, colMap).category, 'pending');
  eq('无金额 excluded', ctx.classifyRow({ Service: 'AmazonEC2', 'LineItem/UnblendedCost': '' }, colMap).category, 'excluded');
  eq('括号负数 pending', ctx.classifyRow({ Service: 'AmazonEC2', 'LineItem/UnblendedCost': '(12.34)' }, colMap).category, 'pending');
} else {
  console.log('  classifyRow 尚未实现');
}

console.log('\n===== C. analyzeWaste 退款不得计为新增成本 =====');
// 构造：一行正常费用10，一行退款-5。有效成本应为10，退款不得变+5累加成15。
function mkRows(csv) {
  const lines = csv.trim().split('\n');
  const headers = lines[0].split(',');
  return lines.slice(1).map(l => {
    const vals = l.split(','); const o = {};
    headers.forEach((h, i) => o[h.trim()] = (vals[i] || '').trim());
    return o;
  });
}
const rowsRefund = mkRows(`LineItem/LineItemType,Service,UsageType,Resource,Description,LineItem/UnblendedCost
Usage,AmazonEC2,BoxUsage,i-1,running instance,10.00
Refund,AmazonEC2,Refund,,refund of overcharge,-5.00`);
const a = ctx.analyzeWaste(rowsRefund);
console.log('  totalSpend=', a.totalSpend, '| totalWaste=', a.totalWaste, '| refundTotal=', a.refundTotal);
// +10 charge and -5 refund => net spend 5. The bug would have produced 15.
eq('净支出=10-5=5(退款被冲减而非加成15)', a.totalSpend, 5);
eq('refundTotal记录为-5', a.refundTotal, -5);
eq('grossSpend=10(冲减前)', a.grossSpend, 10);
if ('rowStats' in a) {
  console.log('  rowStats=', JSON.stringify(a.rowStats));
  eq('行统计 included=1', a.rowStats.included, 1);
  eq('行统计 refund=1', a.rowStats.refund, 1);
} else {
  console.log('  rowStats 尚未实现（P0-5 待做）');
}

console.log('\n===== D. Findings 全量展示（不得截10条） =====');
const many = [];
many.push('Service,UsageType,Resource,Description,LineItem/UnblendedCost');
for (let i = 0; i < 15; i++) {
  many.push(`AmazonEC2,EIP:IdleAddress,i-eip${i},unused elastic ip ${i},${(i + 1).toFixed(2)}`);
}
const aMany = ctx.analyzeWaste(mkRows(many.join('\n')));
console.log('  findings.length=', aMany.findings.length, '| totalFindingCount=', aMany.totalFindingCount);
eq('15条finding全部返回(findings.length===15)', aMany.findings.length, 15);

console.log('\n===== 汇总 =====');
console.log('PASS=' + pass + ' FAIL=' + fail);
process.exit(fail > 0 ? 1 : 0);
