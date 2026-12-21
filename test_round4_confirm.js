// 第四轮（老陈 2026-12-15 拍板后）回归验证 —— 小P复核三问的落地验证。
// 拍板：①LineItemType 精确匹配 + Reversal→Pending；②负数标准类型只改文案（分类/数值不动）；
//       ③a UNSPECIFIED 与明确币种混合→拦截；③b 分享卡/报告模板不补提示。
// 本脚本验证修改后的 index.html 是否符合上述拍板。不重跑旧测试。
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
const names = ['parseAmount', 'detectCurrency', 'currencyLabel', 'analyzeCurrency',
  'classifyRow', 'detectColumns', 'parseCSV', 'parseCSVLine', 'analyzeWaste', 'looksLikeCUR',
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
  const good = actual === expected;
  good ? pass++ : fail++;
  console.log((good ? '  PASS ' : '  FAIL ') + label + ' | got=' + JSON.stringify(actual) + ' want=' + JSON.stringify(expected));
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
function clsOf(header, datarow) {
  const row = mkRows(header + '\n' + datarow)[0];
  return ctx.classifyRow(row, ctx.detectColumns(row));
}
const LIT_H = 'LineItem/LineItemType,LineItem/ProductCode,LineItem/UnblendedCost';

console.log('===== ① LineItemType 精确匹配 + Reversal→Pending（老陈拍板①）=====');
eq('LineItemType=Credit → credit', clsOf(LIT_H, 'Credit,Service,-2.00').category, 'credit');
eq('LineItemType=Refund(负) → refund', clsOf(LIT_H, 'Refund,Service,-8.00').category, 'refund');
eq('LineItemType=Refund(正) → pending', clsOf(LIT_H, 'Refund,Service,8.00').category, 'pending');
eq('Reversal(LineItemType,负) → pending', clsOf(LIT_H, 'Reversal,Service,-8.00').category, 'pending');
eq('Reversal(LineItemType,正) → pending', clsOf(LIT_H, 'Reversal,Service,8.00').category, 'pending');
eq('标准类型 Tax → included', clsOf(LIT_H, 'Tax,Service,3.00').category, 'included');
eq('标准类型 RIFee → included', clsOf(LIT_H, 'RIFee,Service,3.00').category, 'included');
eq('白名单 SavingsPlanRecurringFee → included', clsOf(LIT_H, 'SavingsPlanRecurringFee,Service,3.00').category, 'included');
eq('真未知类型 FooBar → pending', clsOf(LIT_H, 'FooBar,Service,3.00').category, 'pending');
const kwRev = (() => {
  const row = mkRows('LineItem/LineItemType,Service,LineItem/UnblendedCost\nReversal,AmazonEC2,-8.00')[0];
  return ctx.classifyRow(row, ctx.detectColumns(row));
})();
eq('Reversal 不依赖描述 → pending', kwRev.category, 'pending');
const descRev = (() => {
  const row = mkRows('Service,LineItem/UnblendedCost,Description\nAmazonEC2,-8.00,reversal of charge')[0];
  return ctx.classifyRow(row, ctx.detectColumns(row));
})();
eq('无列时描述 reversal 不自动退款', descRev.category === 'refund', false);
['Discount','BundledDiscount','FlatRateSubscription','SavingsPlanCoveredUsage','SavingsPlanNegation'].forEach(t => {
  eq('标准类型 ' + t + '(正) → included', clsOf(LIT_H, t + ',Service,10.00').category, 'included');
});

console.log('\n===== ② 负数标准类型：保留符号进正常行（第五轮拍板，推翻旧B）=====');
eq('SavingsPlanNegation(负) → included', clsOf(LIT_H, 'SavingsPlanNegation,Service,-10.00').category, 'included');
eq('Discount(负) → included', clsOf(LIT_H, 'Discount,Service,-10.00').category, 'included');
eq('SavingsPlanCoveredUsage(负) → pending', clsOf(LIT_H, 'SavingsPlanCoveredUsage,Service,-10.00').category, 'pending');
const aGross = ctx.analyzeWaste(mkRows(
  'LineItem/LineItemType,LineItem/ProductCode,LineItem/UnblendedCost\nUsage,Service,100.00\nSavingsPlanCoveredUsage,Service,50.00\nSavingsPlanNegation,Service,-50.00\nDiscount,Service,-5.00'));
eq('grossSpend=95（100+50-50-5，负数保留符号）', aGross.grossSpend, 95);
eq('refundTotal=0（折扣/冲销不算退款）', aGross.refundTotal, 0);
eq('totalSpend=95', aGross.totalSpend, 95);
eq('notes 说 Savings Plan offset', /Savings Plan offset/.test(html), true);
eq('notes 说 AWS discount line item', /AWS discount line item/.test(html), true);
eq('notes 恢复 Refunds total 文案', /Refunds total \$\{/.test(html), true);
eq('reasonCode 内部字段存在', /reasonCode: 'unknown_line_item_type'/.test(html), true);

console.log('\n===== ③a 空币种/混合：UNSPECIFIED 与明确币种并存→拦截（老陈拍板A）=====');
const aEmpty = ctx.analyzeWaste(mkRows(
  'Service,LineItem/UnblendedCost,CurrencyCode\nAmazonEC2,10.00,\nAmazonS3,20.00,'));
eq('例A 单一 UNSPECIFIED 桶', aEmpty.currencySummary.length, 1);
eq('例A 桶名 UNSPECIFIED', aEmpty.currencySummary[0].currency, 'UNSPECIFIED');
eq('例A gross=30', aEmpty.currencySummary[0].gross, 30);
eq('例A 不拦截 mixedCurrency=false', aEmpty.mixedCurrency, false);
eq('例A 净支出=30', aEmpty.totalSpend, 30);
const aCode = ctx.analyzeWaste(mkRows(
  'Service,LineItem/UnblendedCost,CurrencyCode\nAmazonEC2,10.00,USD\nAmazonS3,20.00,EUR'));
eq('例B USD 桶=10', aCode.currencySummary.find(g => g.currency === 'USD').gross, 10);
eq('例B EUR 桶=20', aCode.currencySummary.find(g => g.currency === 'EUR').gross, 20);
eq('例B mixedCurrency=true', aCode.mixedCurrency, true);
const aPartial = ctx.analyzeWaste(mkRows(
  'Service,LineItem/UnblendedCost,CurrencyCode\nAmazonEC2,10.00,USD\nAmazonS3,20.00,'));
eq('例C 空行不继承 USD(UNSPECIFIED=20)', aPartial.currencySummary.find(g => g.currency === 'UNSPECIFIED').gross, 20);
eq('例C USD 桶仍=10', aPartial.currencySummary.find(g => g.currency === 'USD').gross, 10);
eq('③a UNSPECIFIED+USD 混合→mixedCurrency=true(拦截)', aPartial.mixedCurrency, true);

console.log('\n===== ③b 分享卡/报告模板：第五轮拍板"都补" =====');
const shareStart = html.indexOf('const shareCard');
const shareEnd = html.indexOf('function copyShareCard');
const shareBlock = html.slice(shareStart, shareEnd);
eq('分享卡提示估算只覆盖可分析费用', /Estimate covers analyzable charges only/.test(shareBlock), true);
eq('分享卡提示待核未计入', /flagged for review and are not included/.test(shareBlock), true);
eq('报告模板净支出附近补不完整提示',
  /Not a complete net spend/.test(fs.readFileSync(path.join(__dirname, 'report-formal-template.html'), 'utf8')), true);

console.log('\n===== 其它既有行为未回归 =====');
const aPend = ctx.analyzeWaste(mkRows(
  'Service,LineItem/UnblendedCost,CurrencyCode\nAmazonEC2,10.00,\nAmazonEC2,€20.00,USD'));
const pd = aPend.rowDetails.find(d => d.category === 'pending');
eq('Pending 不进净支出', aPend.totalSpend, 10);
eq('Pending 原始金额保留', pd && pd.raw, '€20.00');
eq('Pending 币种诊断保留(explicit)', pd && pd.explicitCurrency, 'USD');
eq('Pending 币种诊断保留(symbol)', pd && pd.symbolCurrency, 'EUR');
eq('主页面 not a complete net spend 仍在', /not a complete net spend/.test(html), true);

console.log('\n===== RESULT =====');
console.log('PASS=' + pass + ' FAIL=' + fail);
if (fail > 0) process.exitCode = 1;
