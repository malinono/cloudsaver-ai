// 补充测试 —— 小P 2026-12-14 首轮验收要求（老韩 2026-12-15 执行）
// 覆盖：① 含负数退款端到端 ② totalSpend 语义 ③ Findings 全量 ④ 行分类数量+多币种 ⑤ 不支持格式
// 预期值独立写死；从真实 index.html 抽取函数，不照结果反推。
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

console.log('===== ① 含负数退款的端到端（读取→解析→分类→汇总→Findings→展示数据）=====');
const csvRefund = `LineItem/LineItemType,Service,UsageType,Resource,Description,LineItem/UnblendedCost
Usage,AmazonEC2,BoxUsage,i-aaa,unattached orphaned instance,20.00
Usage,AmazonS3,TimedStorage,,old snapshots backup,10.00
Refund,AmazonEC2,Refund,,refund of overcharge,-6.00
Credit,AmazonEC2,Credit,,account credit,-2.00`;
const rowsR = mkRows(csvRefund);
const aR = ctx.analyzeWaste(rowsR);
console.log('  输入=', rowsR.length, '行 | rowStats=', JSON.stringify(aR.rowStats));
console.log('  gross=', aR.grossSpend, 'refund=', aR.refundTotal, 'credit=', aR.creditTotal, 'net=', aR.totalSpend, 'waste=', aR.totalWaste);
// 2026-12-15 第二轮：Credit 从 Refund 拆出，独立分类。
eq('4 行全部归类且总数一致', aR.rowStats.included + aR.rowStats.refund + aR.rowStats.credit + aR.rowStats.pending + aR.rowStats.excluded, 4);
eq('included=2（正常费用行）', aR.rowStats.included, 2);
eq('refund=1（负数退款）', aR.rowStats.refund, 1);
eq('credit=1（账户抵扣，独立分类）', aR.rowStats.credit, 1);
eq('毛支出=20+10=30', aR.grossSpend, 30);
eq('退款合计=-6（保留原符号）', aR.refundTotal, -6);
eq('账户抵扣合计=2（按绝对值抵扣）', aR.creditTotal, 2);
eq('净支出=30-6-2=22', aR.totalSpend, 22);
eq('退款行未新增成本（findings 均来自 included）', aR.findings.length <= 2, true);
// 原始金额保留在 rowDetails
const creditDetails = aR.rowDetails.filter(d => d.category === 'credit');
eq('退款原始金额保留 -6.00', aR.rowDetails.some(d => d.category === 'refund' && d.raw === '-6.00'), true);
eq('Credit 原始符号保留 -2.00', creditDetails.some(d => d.raw === '-2.00'), true);

console.log('\n===== ② totalSpend 语义（净支出而非毛支出，含 credit）=====');
eq('净支出字段=22（含退款+抵扣冲减）', aR.totalSpend, 22);
eq('毛支出字段=30（独立字段未被污染）', aR.grossSpend, 30);
eq('净支出=毛+退款-抵扣', aR.totalSpend, aR.grossSpend + aR.refundTotal - aR.creditTotal);

console.log('\n===== ③ Findings 全量（11/15/更多条函数与展示数据一致）=====');
function manyFindings(n) {
  const lines = ['Service,UsageType,Resource,Description,LineItem/UnblendedCost'];
  for (let i = 0; i < n; i++) lines.push(`AmazonEC2,EIP:IdleAddress,i-eip${i},unused elastic ip ${i},${(i + 1).toFixed(2)}`);
  return ctx.analyzeWaste(mkRows(lines.join('\n')));
}
[11, 15, 25].forEach(n => {
  const a = manyFindings(n);
  eq(n + ' 条 findings 全部返回（无 slice 截断）', a.findings.length, n);
  eq(n + ' 条 totalFindingCount 一致', a.totalFindingCount, n);
});

console.log('\n===== ④ 行分类数量核对（每行恰好一类）+ 多币种分别汇总 =====');
const csvCat = `LineItem/LineItemType,Service,UsageType,Resource,Description,LineItem/UnblendedCost
Usage,AmazonEC2,BoxUsage,i-1,running instance,10.00
Refund,AmazonEC2,Refund,,refund,-5.00
Usage,AWS Marketplace,Usage,,marketplace line,8.00
Usage,AmazonEC2,BadAmount,,garbage amount,N/A
Usage,AmazonEC2,BadAmount,,empty amount,`;
const aCat = ctx.analyzeWaste(mkRows(csvCat));
const s = aCat.rowStats;
console.log('  rowStats=', JSON.stringify(s));
eq('输入 5 行全部归类（含空金额行 excluded）', s.included + s.refund + s.pending + s.excluded, 5);
eq('每行只归一类：各类相加=输入行数', aCat.rowDetails.length, 5);
eq('included=1', s.included, 1);
eq('refund=1', s.refund, 1);
eq('pending=1（marketplace）', s.pending, 1);
eq('excluded=2（garbage + empty）', s.excluded, 2);

// 单币种（欧元）：不跨币种，符号为 €
const csvEur = `Service,UsageType,Resource,Description,LineItem/UnblendedCost
AmazonEC2,BoxUsage,i-e1,running instance,€10.00
AmazonEC2,BoxUsage,i-e2,running instance,€20.00`;
const aEur = ctx.analyzeWaste(mkRows(csvEur));
eq('单币种 detectedCurrencies=[EUR]', JSON.stringify(aEur.detectedCurrencies), JSON.stringify(['EUR']));
eq('单币种 mixedCurrency=false', aEur.mixedCurrency, false);
eq('单币种 singleCurrency=EUR', aEur.singleCurrency, 'EUR');
eq('EUR 分别汇总 gross=30', aEur.currencySummary.find(g => g.currency === 'EUR').gross, 30);

// 混合币种（美元+欧元）：必须拦截，分别汇总
// 2026-12-15 第二轮：单独 $ 已改标待核，故 USD 用明确的 US$ 表达
const csvMix = `Service,UsageType,Resource,Description,LineItem/UnblendedCost
AmazonEC2,BoxUsage,i-u1,running instance,US$10.00
AmazonEC2,BoxUsage,i-e1,running instance,€20.00`;
const aMix = ctx.analyzeWaste(mkRows(csvMix));
console.log('  currencySummary=', JSON.stringify(aMix.currencySummary));
eq('混合币种 detectedCurrencies 含 USD+EUR', aMix.detectedCurrencies.length, 2);
eq('混合币种 mixedCurrency=true（拦截单一总数）', aMix.mixedCurrency, true);
eq('USD 分别汇总 gross=10', aMix.currencySummary.find(g => g.currency === 'USD').gross, 10);
eq('EUR 分别汇总 gross=20', aMix.currencySummary.find(g => g.currency === 'EUR').gross, 20);
// 关键：没有把 10 USD + 20 EUR 当成 30 单一币种
eq('不跨币种相加：currencySummary 逐币种而非合并 30', aMix.currencySummary.some(g => g.gross === 30), false);

// 歧义币种 ¥（JPY or CNY）：标待核
const csvYen = `Service,UsageType,Resource,Description,LineItem/UnblendedCost
AmazonEC2,BoxUsage,i-y1,running instance,¥1000`;
const aYen = ctx.analyzeWaste(mkRows(csvYen));
eq('¥ 歧义币种行 pending', aYen.rowStats.pending, 1);
eq('¥ 歧义币种行 included=0（未静默计入）', aYen.rowStats.included, 0);

console.log('\n===== ⑤ 不支持格式（Refund / Credit / Marketplace，不外推为全格式兼容）=====');
const cm = ctx.detectColumns({ Service: 'AmazonEC2', 'LineItem/UnblendedCost': '10.00' });
const cmLitRefund = ctx.detectColumns({ 'LineItem/LineItemType': 'Refund', Service: 'AmazonEC2', 'LineItem/UnblendedCost': '10.00' });
eq('Refund 正数 → pending（正数退款待核）', ctx.classifyRow({ 'LineItem/LineItemType': 'Refund', Service: 'AmazonEC2', 'LineItem/UnblendedCost': '5.00' }, cmLitRefund).category, 'pending');
eq('Refund 负数 → refund（对照）', ctx.classifyRow({ 'LineItem/LineItemType': 'Refund', Service: 'AmazonEC2', 'LineItem/UnblendedCost': '-5.00' }, cmLitRefund).category, 'refund');
eq('描述含 refund 但无 LineItemType → 不自动判退款', ctx.classifyRow({ Service: 'AmazonEC2', 'LineItem/UnblendedCost': '-5.00', Desc: 'refund adjustment' }, cm).category === 'refund', false);
eq('Credit 服务 → credit（独立分类，非现金退款）', ctx.classifyRow({ Service: 'Credit', 'LineItem/UnblendedCost': '3.00' }, cm).category, 'credit');
eq('Marketplace → pending', ctx.classifyRow({ Service: 'AWS Marketplace', 'LineItem/UnblendedCost': '8.00' }, cm).category, 'pending');
eq('括号负数 → pending（不外推为兼容会计格式）', ctx.classifyRow({ Service: 'AmazonEC2', 'LineItem/UnblendedCost': '(12.34)' }, cm).category, 'pending');
eq('多小数点 → pending', ctx.classifyRow({ Service: 'AmazonEC2', 'LineItem/UnblendedCost': '1.2.3' }, cm).category, 'pending');

console.log('\n===== totalSpend 全引用语义（源码静态检查）=====');
const refs = html.split('\n').map((l, i) => ({ n: i + 1, t: l })).filter(x => x.t.includes('totalSpend'));
refs.forEach(r => console.log('  index.html:' + r.n + ' ' + r.t.trim().slice(0, 110)));

console.log('\n===== 汇总 =====');
console.log('PASS=' + pass + ' FAIL=' + fail);
process.exit(fail > 0 ? 1 : 0);
