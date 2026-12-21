// 第二轮专项测试 —— 小P 2026-12-14 第二轮复核（老韩 2026-12-15 执行）
// 只测新增边界：① 币种识别边界 ② Credit/Refund 拆分与正负金额汇总。
// 不重做已通过的测试。
const fs = require('fs');
const vm = require('vm');
const path = require('path');
const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');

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
const names = ['parseAmount', 'detectCurrency', 'currencyLabel', 'analyzeCurrency', 'classifyRow', 'detectColumns',
  'parseCSV', 'parseCSVLine', 'analyzeWaste', 'looksLikeCUR',
  'isZombieResource', 'isOverProvisioned', 'isIdleLoadBalancer',
  'isStaleSnapshot', 'isUnusedIP', 'isStorageTierIssue'];
let code = '';
for (const n of names) { const f = extractFn(html, n); if (f) code += f + '\n'; }
const decl = html.match(/let lastSkippedRows\s*=\s*0[^;]*;/);
if (decl) code = decl[0] + '\n' + code;
const ctx = { console, Math, parseFloat, isNaN, String, Object, Array, JSON, Number, Set };
vm.createContext(ctx);
vm.runInContext(code, ctx);

let pass = 0, fail = 0;
function eq(label, actual, expected) {
  const ok = actual === expected;
  ok ? pass++ : fail++;
  console.log((ok ? '  PASS ' : '  FAIL ') + label + ' | got=' + JSON.stringify(actual) + ' expected=' + JSON.stringify(expected));
}
function mkRows(csv) {
  const lines = csv.trim().split('\n');
  const headers = lines[0].split(',');
  return lines.slice(1).map(l => {
    const vals = l.split(','); const o = {};
    headers.forEach((h, i) => o[h.trim()] = (vals[i] || '').trim());
    return o;
  });
}

console.log('===== ① 币种识别边界（小P 2.1）=====');
// 带前缀的 $
eq('US$ → USD', ctx.detectCurrency('US$10.00'), 'USD');
eq('C$ → CAD', ctx.detectCurrency('C$10.00'), 'CAD');
eq('A$ → AUD', ctx.detectCurrency('A$10.00'), 'AUD');
// 单独 $ 不能自动判 USD —— 待核
eq('单独 $ → USD?（待核，不自动判 USD）', ctx.detectCurrency('$10.00'), 'USD?');
eq('单独 $-5 → USD?', ctx.detectCurrency('-$5.00'), 'USD?');
// 明确币种代码优先于单独符号
eq('独立列 USD + 金额 $10 → USD（代码优先）', ctx.detectCurrency('$10.00', 'USD'), 'USD');
eq('独立列 CAD + 金额 $10 → CAD（代码优先）', ctx.detectCurrency('$10.00', 'CAD'), 'CAD');
eq('独立列 AUD + 金额 C$10 → AUD（代码优先）', ctx.detectCurrency('C$10.00', 'AUD'), 'AUD');
eq('独立列 EUR + 单独 $ → EUR（代码优先）', ctx.detectCurrency('$10.00', 'EUR'), 'EUR');
// 金额串里的 ISO 代码
eq('金额串 USD 10 → USD', ctx.detectCurrency('USD 10.00'), 'USD');
eq('金额串含 CAD → CAD', ctx.detectCurrency('CAD 5.00'), 'CAD');
// 其他符号不变
eq('€ → EUR', ctx.detectCurrency('€10.00'), 'EUR');
eq('£ → GBP', ctx.detectCurrency('£10.00'), 'GBP');
eq('¥ → JPY?（歧义待核）', ctx.detectCurrency('¥1000'), 'JPY?');
eq('无符号 → null', ctx.detectCurrency('10.00'), null);
// 符号映射
eq('currencyLabel(CAD)=C$', ctx.currencyLabel('CAD'), 'C$');
eq('currencyLabel(AUD)=A$', ctx.currencyLabel('AUD'), 'A$');

// 单独 $ 的行必须 pending，不静默计入
const cm = ctx.detectColumns({ Service: 'AmazonEC2', 'LineItem/UnblendedCost': '10.00' });
eq('单独 $ 行 → pending（不自动计 USD）', ctx.classifyRow({ Service: 'AmazonEC2', 'LineItem/UnblendedCost': '$10.00' }, cm).category, 'pending');
// 有独立币种列时，$10 行按 USD 计入
const cmCur = ctx.detectColumns({ Service: 'AmazonEC2', 'LineItem/UnblendedCost': '10.00', 'LineItem/CurrencyCode': 'USD' });
eq('独立币种列 USD + $10 → included', ctx.classifyRow({ Service: 'AmazonEC2', 'LineItem/UnblendedCost': '$10.00', 'LineItem/CurrencyCode': 'USD' }, cmCur).category, 'included');

console.log('\n===== ② Credit / Refund 拆分与正负金额（小P 2.2）=====');
const cm2 = ctx.detectColumns({ Service: 'AmazonEC2', 'LineItem/UnblendedCost': '10.00' });
const cm2Lit = ctx.detectColumns({ 'LineItem/LineItemType': 'Refund', Service: 'AmazonEC2', 'LineItem/UnblendedCost': '10.00' });
// 分类拆分（第五轮：描述不再作分类依据，退款只看明确 LineItemType）
eq('Refund 正数 → pending（第三轮新规）', ctx.classifyRow({ 'LineItem/LineItemType': 'Refund', Service: 'AmazonEC2', 'LineItem/UnblendedCost': '5.00' }, cm2Lit).category, 'pending');
eq('Refund 负数 → refund（对照）', ctx.classifyRow({ 'LineItem/LineItemType': 'Refund', Service: 'AmazonEC2', 'LineItem/UnblendedCost': '-5.00' }, cm2Lit).category, 'refund');
eq('无 LineItemType 且负数 → 不再兜底判退款', ctx.classifyRow({ Service: 'AmazonEC2', 'LineItem/UnblendedCost': '-5.00' }, cm2).category, 'included');
eq('Credit 服务 → credit', ctx.classifyRow({ Service: 'Credit', 'LineItem/UnblendedCost': '3.00' }, cm2).category, 'credit');
eq('描述含 credit 但无 LineItemType → 不自动判 credit', ctx.classifyRow({ Service: 'AmazonEC2', 'LineItem/UnblendedCost': '3.00', Desc: 'aws credit applied' }, cm2).category === 'credit', false);
eq('描述含 refund 不干扰 Credit 服务分类', ctx.classifyRow({ Service: 'Credit', 'LineItem/UnblendedCost': '3.00', Desc: 'refund adjustment' }, cm2).category, 'credit');
// 原始符号保留
const cr = ctx.classifyRow({ Service: 'Credit', 'LineItem/UnblendedCost': '-2.00' }, cm2);
eq('Credit 负数原始 amount 保留 -2', cr.amount, -2);
eq('Credit 负数原始 raw 保留 -2.00', cr.raw, '-2.00');

// 汇总：正负金额一律按减项
const csvCredit = `LineItem/LineItemType,Service,UsageType,Resource,Description,LineItem/UnblendedCost
Usage,AmazonEC2,BoxUsage,i-1,running instance,20.00
Usage,AmazonEC2,BoxUsage,i-2,running instance,10.00
Refund,AmazonEC2,Refund,,refund,-6.00
Credit,AWS Credit,Credit,,credit applied,-2.00
Credit,AWS Credit,Credit,,credit applied,3.00`;
const aC = ctx.analyzeWaste(mkRows(csvCredit));
console.log('  rowStats=', JSON.stringify(aC.rowStats));
console.log('  gross=', aC.grossSpend, 'refund=', aC.refundTotal, 'credit=', aC.creditTotal, 'net=', aC.totalSpend);
eq('credit 分类=2 行', aC.rowStats.credit, 2);
eq('refund 分类=1 行', aC.rowStats.refund, 1);
eq('毛支出=30', aC.grossSpend, 30);
eq('退款=-6（原符号）', aC.refundTotal, -6);
eq('抵扣合计=|-2|+|3|=5（正负一律按减项）', aC.creditTotal, 5);
eq('净支出=30-6-5=19', aC.totalSpend, 19);
eq('净支出=毛+退款-抵扣', aC.totalSpend, aC.grossSpend + aC.refundTotal - aC.creditTotal);

// 逐币种 credit 汇总
const csvCurCredit = `Service,UsageType,Resource,Description,LineItem/UnblendedCost,LineItem/CurrencyCode
AmazonEC2,BoxUsage,i-1,running instance,20,USD
AWS Credit,Credit,,credit applied,-2,USD
AmazonEC2,BoxUsage,i-e1,running instance,€10,EUR`;
const aCC = ctx.analyzeWaste(mkRows(csvCurCredit));
const gUSD = aCC.currencySummary.find(g => g.currency === 'USD');
const gEUR = aCC.currencySummary.find(g => g.currency === 'EUR');
console.log('  currencySummary=', JSON.stringify(aCC.currencySummary));
eq('USD credit=2', gUSD.credit, 2);
eq('USD net=20-2=18', gUSD.net, 18);
eq('EUR credit=0', gEUR.credit, 0);
eq('EUR net=10', gEUR.net, 10);
eq('独立币种列生效，mixedCurrency=true', aCC.mixedCurrency, true);

console.log('\n===== 汇总 =====');
console.log('PASS=' + pass + ' FAIL=' + fail);
process.exit(fail > 0 ? 1 : 0);
