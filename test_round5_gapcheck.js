// 第五轮小P反方意见 —— 修改前基线核对（不修改 index.html，只输出符合/差距）。
// 期望值严格按小P本轮要求写；代码改动后本脚本 GAP 应归零。
const fs = require('fs');
const vm = require('vm');
const path = require('path');
const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const reportHtml = fs.readFileSync(path.join(__dirname, 'report-formal-template.html'), 'utf8');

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

let ok = 0, gap = 0;
function check(label, actual, expected) {
  const good = actual === expected;
  good ? ok++ : gap++;
  console.log((good ? '  OK   ' : '  GAP  ') + label + ' | got=' + JSON.stringify(actual) + ' want=' + JSON.stringify(expected));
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
const reasonCode = c => (c && (c.reasonCode || c.reason)) || null;

console.log('===== 一、LineItemType 精确识别 =====');
const revNeg = clsOf(LIT_H, 'Reversal,Service,-8.00');
const revPos = clsOf(LIT_H, 'Reversal,Service,8.00');
check('Reversal 负数 → pending', revNeg.category, 'pending');
check('Reversal 正数 → pending', revPos.category, 'pending');
check('未知类型待核原因 = unknown_line_item_type', reasonCode(revNeg), 'unknown_line_item_type');
const refPos = clsOf(LIT_H, 'Refund,Service,8.00');
check('正数 Refund → pending', refPos.category, 'pending');
check('正数 Refund 待核原因 = positive_refund_amount', reasonCode(refPos), 'positive_refund_amount');
check('Reversal 与正数 Refund 待核原因不同', reasonCode(revPos) === reasonCode(refPos), false);
check('Credit Adjustment(有列) → 不归 Credit', clsOf(LIT_H, 'Credit Adjustment,Service,5.00').category !== 'credit', true);
const blankLit = clsOf(
  'LineItem/LineItemType,LineItem/ProductCode,LineItem/UnblendedCost,LineItem/LineItemDescription',
  ',Service,10.00,credit adjustment for usage');
check('有列但类型为空 + 描述含 credit → 不得补判', blankLit.category === 'credit', false);
const noLitDesc = clsOf(
  'Service,LineItem/UnblendedCost,LineItem/LineItemDescription',
  'AmazonEC2,10.00,credit for usage');
check('无 LineItemType 列时不依赖描述判 Credit', noLitDesc.category === 'credit', false);
['Discount', 'BundledDiscount', 'FlatRateSubscription', 'SavingsPlanCoveredUsage',
 'SavingsPlanNegation', 'SavingsPlanRecurringFee', 'SavingsPlanUpfrontFee', 'Tax', 'RIFee'
].forEach(t => check('标准类型 ' + t + '(正) 不归退款/抵扣',
  ['refund', 'credit'].indexOf(clsOf(LIT_H, t + ',Service,10.00').category) === -1, true));

console.log('\n===== 二、金额符号与类型分类 =====');
check('Refund 负数 → Refund 保留符号', clsOf(LIT_H, 'Refund,Service,-8.00').category, 'refund');
const cr = clsOf(LIT_H, 'Credit,Service,-2.00');
check('Credit(负) → credit', cr.category, 'credit');
check('SavingsPlanNegation -5 → included', clsOf(LIT_H, 'SavingsPlanNegation,Service,-5.00').category, 'included');
check('Discount -5 → included', clsOf(LIT_H, 'Discount,Service,-5.00').category, 'included');
check('SavingsPlanCoveredUsage -5 → pending', clsOf(LIT_H, 'SavingsPlanCoveredUsage,Service,-5.00').category, 'pending');
check('Usage -5 不因 parsed<0 兜底判 Refund', clsOf(LIT_H, 'Usage,Service,-5.00').category !== 'refund', true);
const aOffset = ctx.analyzeWaste(mkRows(
  'LineItem/LineItemType,LineItem/ProductCode,LineItem/UnblendedCost\nUsage,Service,100.00\nSavingsPlanNegation,Service,-5.00'));
check('示例 grossAll = 95', aOffset.grossSpend, 95);
check('示例 refundTotal = 0', aOffset.refundTotal, 0);
check('示例 totalSpend = 95', aOffset.totalSpend, 95);
const aDisc = ctx.analyzeWaste(mkRows(
  'LineItem/LineItemType,LineItem/ProductCode,LineItem/UnblendedCost\nUsage,Service,100.00\nDiscount,Service,-5.00'));
check('Discount -5 不进 refundTotal', aDisc.refundTotal, 0);
check('notes 说明 Savings Plan offset', /Savings Plan offset/i.test(html), true);
check('notes 说明 AWS discount line item', /AWS discount line item/i.test(html), true);

console.log('\n===== 三、币种桶及混合拦截 =====');
const cEmpty = ctx.analyzeWaste(mkRows(
  'Service,LineItem/UnblendedCost,CurrencyCode\nAmazonEC2,10.00,\nAmazonS3,20.00,'));
check('整列空 → 1 桶', cEmpty.currencySummary.length, 1);
check('整列空 → UNSPECIFIED', cEmpty.currencySummary[0] && cEmpty.currencySummary[0].currency, 'UNSPECIFIED');
check('整列空 → 不拦截', cEmpty.mixedCurrency, false);
const cEU = ctx.analyzeWaste(mkRows(
  'Service,LineItem/UnblendedCost,CurrencyCode\nAmazonEC2,10.00,USD\nAmazonS3,20.00,EUR'));
check('USD + EUR → 2 桶', cEU.currencySummary.length, 2);
check('USD + EUR → 拦截', cEU.mixedCurrency, true);
const cPart = ctx.analyzeWaste(mkRows(
  'Service,LineItem/UnblendedCost,CurrencyCode\nAmazonEC2,10.00,USD\nAmazonS3,20.00,'));
check('USD + UNSPECIFIED → 2 桶', cPart.currencySummary.length, 2);
check('USD + UNSPECIFIED → 拦截', cPart.mixedCurrency, true);
const cTri = ctx.analyzeWaste(mkRows(
  'Service,LineItem/UnblendedCost,CurrencyCode\nA,10.00,USD\nB,20.00,EUR\nC,30.00,'));
check('USD + EUR + UNSPECIFIED → 3 桶', cTri.currencySummary.length, 3);
check('混合时不生成单一 totalSpend', cPart.totalSpend === null || cPart.totalSpend === undefined, true);
const cPend = ctx.analyzeWaste(mkRows(
  'Service,LineItem/UnblendedCost,CurrencyCode\nAmazonEC2,10.00,USD\nAmazonS3,€20.00,USD'));
check('Pending 行不建币种桶', cPend.currencySummary.length, 1);
check('Pending 触发数据不完整提示', /not a complete net spend/.test(html), true);

console.log('\n===== 四、完整性提示覆盖 =====');
const shareStart = html.indexOf('const shareCard');
const shareEnd = html.indexOf('function copyShareCard');
const shareBlock = html.slice(shareStart, shareEnd);
check('分享卡提示估算只覆盖可分析费用', /estimate|only covers|analyzable|可分析/i.test(shareBlock), true);
check('分享卡提示部分行待核未计入', /needs review|not included|待核/i.test(shareBlock), true);
const spendIdx = reportHtml.indexOf('{{MONTHLY_SPEND}}');
const reportNear = spendIdx >= 0 ? reportHtml.slice(Math.max(0, spendIdx - 600), spendIdx + 600) : '';
check('正式报告净支出附近有不完整提示',
  /not a complete|incomplete|partial|needs review|待核/i.test(reportNear), true);
const e2eSrc = fs.readFileSync(path.join(__dirname, 'e2e_browser_check.js'), 'utf8');
check('e2e 含分享卡渲染场景', /name: 'share-card-notice'/.test(e2eSrc), true);
check('e2e 含报告模板渲染验证', /report-template-render/.test(e2eSrc), true);
check('报告模板渲染断言写在浏览器侧', /tplDom\.includes\('Not a complete net spend'\)/.test(e2eSrc), true);

console.log('\n===== RESULT =====');
console.log('OK=' + ok + ' GAP=' + gap);
