// 第三轮专项测试 —— 小P 2026-12-15 第三轮处理建议（老韩执行）
// 只测本轮新增：① LineItemType 优先 ② 正数 Refund 待核 ③ 币种冲突诊断 ④ 无效币种代码待核 ⑤ 空列默认 ⑥ 公式算例 ⑦ 混合币种分别计算
// 不重做已通过的旧测试（parser 22 / supplement 42 / round2 38）。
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

console.log('===== ① LineItemType 优先，避免模糊关键词误判（小P 1.5）=====');
const cm = ctx.detectColumns(mkRows('LineItem/LineItemType,LineItem/ProductCode,LineItem/UnblendedCost,LineItem/Description\nUsage,AmazonEC2,12.00,Refund Processing Fee')[0]);
eq('识别 LineItem/LineItemType 列', cm.lineItemType, 'LineItem/LineItemType');
eq('LineItemType 不被误当 service 列', cm.service, 'LineItem/ProductCode');
const feeRow = mkRows('LineItem/LineItemType,LineItem/ProductCode,LineItem/UnblendedCost,LineItem/Description\nUsage,AmazonEC2,12.00,Refund Processing Fee')[0];
eq('描述含 refund 但 LineItemType=Usage → included（不被误减）', ctx.classifyRow(feeRow, cm).category, 'included');
const creditRow = mkRows('LineItem/LineItemType,LineItem/ProductCode,LineItem/UnblendedCost\nCredit,AmazonEC2,-2.00')[0];
eq('LineItemType=Credit → credit', ctx.classifyRow(creditRow, cm).category, 'credit');
eq('LineItemType=Credit 保留原始符号 -2', ctx.classifyRow(creditRow, cm).amount, -2);
const refundNeg = mkRows('LineItem/LineItemType,LineItem/ProductCode,LineItem/UnblendedCost\nRefund,AmazonEC2,-8.00')[0];
eq('LineItemType=Refund + 负数 → refund', ctx.classifyRow(refundNeg, cm).category, 'refund');
eq('负数 Refund 保留原始符号 -8', ctx.classifyRow(refundNeg, cm).amount, -8);
// 无 LineItemType 列时退回关键词（向后兼容）
const cmNoLit = ctx.detectColumns(mkRows('Service,LineItem/UnblendedCost,Description\nAmazonEC2,-5.00,refund')[0]);
eq('无 LineItemType 列 + 描述 refund → 不补判', ctx.classifyRow(mkRows('Service,LineItem/UnblendedCost,Description\nAmazonEC2,-5.00,refund')[0], cmNoLit).category, 'included');

console.log('\n===== ② 正数 Refund 标待核（小P 1.2/1.3/1.4）=====');
const posRefund = ctx.classifyRow(mkRows('LineItem/LineItemType,LineItem/ProductCode,LineItem/UnblendedCost\nRefund,AmazonEC2,5.00')[0], cm);
eq('LineItemType=Refund + 正数 → pending', posRefund.category, 'pending');
eq('正数 Refund 不翻转符号（amount 仍为 +5）', posRefund.amount, 5);
eq('正数 Refund 待核原因写明', /positive refund/i.test(posRefund.reason), true);
const kwPosRefund = ctx.classifyRow(mkRows('Service,LineItem/UnblendedCost,Description\nAmazonEC2,5.00,refund adjustment')[0], cmNoLit);
eq('无列 + 描述 refund 正数 → 不依赖描述补判', kwPosRefund.category, 'included');

console.log('\n===== ③ 币种冲突诊断（小P 2.3/2.4/2.5）=====');
const conflictDiag = ctx.analyzeCurrency('€20.00', 'USD');
eq('币种列 USD + 金额 € → conflict', conflictDiag.conflict, true);
eq('冲突时保留币种列解析结果 USD', conflictDiag.code, 'USD');
eq('冲突诊断含金额符号 EUR', conflictDiag.symbolCode, 'EUR');
eq('冲突诊断含币种列原值 USD', conflictDiag.explicitRaw, 'USD');
const bareDollar = ctx.analyzeCurrency('$10.00', 'USD');
eq('币种列 USD + 裸 $ → 不算冲突', bareDollar.conflict, false);
const yenSym = ctx.analyzeCurrency('¥10.00', 'USD');
eq('币种列 USD + ¥（歧义符号）→ 不算冲突', yenSym.conflict, false);
const conflictRow = mkRows('LineItem/LineItemType,LineItem/ProductCode,LineItem/UnblendedCost,LineItem/CurrencyCode\nUsage,AmazonEC2,10.00,USD\nUsage,AmazonEC2,€20.00,USD');
const aConflict = ctx.analyzeWaste(conflictRow);
eq('冲突行进 pending', aConflict.rowStats.pending, 1);
eq('冲突行计入 currencyPendingCount', aConflict.currencyPendingCount, 1);
eq('冲突行不进 USD 汇总 gross（只 10.00）', aConflict.currencySummary.find(g => g.currency === 'USD').gross, 10);
eq('冲突行诊断字段写入 rowDetails', aConflict.rowDetails.some(d => d.currencyConflict === true && d.explicitCurrency === 'USD' && d.symbolCurrency === 'EUR'), true);
eq('存在 pending → hasPending=true', aConflict.hasPending, true);

console.log('\n===== ④ 无效币种代码待核（小P 3.1-3.5）=====');
const invalidDiag = ctx.analyzeCurrency('10.00', 'XXX');
eq('币种列 XXX → invalid', invalidDiag.invalid, true);
eq('无效代码不默认 USD（code 为 null）', invalidDiag.code, null);
const invalidRow = mkRows('Service,LineItem/UnblendedCost,CurrencyCode\nAmazonEC2,10.00,XXX')[0];
eq('XXX + 纯数字 → pending', ctx.classifyRow(invalidRow, ctx.detectColumns(mkRows('Service,LineItem/UnblendedCost,CurrencyCode\nAmazonEC2,10.00,XXX')[0])).category, 'pending');
const invalidWithDollar = ctx.analyzeCurrency('$10.00', 'ABC');
eq('无效代码 ABC + $ → 不解析金额兜底为 USD', invalidWithDollar.invalid, true);
const aInvalid = ctx.analyzeWaste(mkRows('Service,LineItem/UnblendedCost,CurrencyCode\nAmazonEC2,10.00,XXX\nAmazonEC2,20.00,ABC'));
eq('两条无效代码都进 pending', aInvalid.rowStats.pending, 2);
eq('无效代码不进任何币种汇总', aInvalid.currencySummary.length, 0);
eq('无效代码原值保留在 rowDetails', aInvalid.rowDetails.filter(d => d.warningReason && /invalid currency/i.test(d.warningReason)).length, 2);

console.log('\n===== ⑤ 空币种列按默认单一币种（老陈拍板 A）=====');
const emptyCol = ctx.analyzeCurrency('10.00', '');
eq('币种列为空 → invalid=false', emptyCol.invalid, false);
eq('币种列为空 → code=null（走 UNSPECIFIED）', emptyCol.code, null);
const aEmpty = ctx.analyzeWaste(mkRows('Service,LineItem/UnblendedCost,CurrencyCode\nAmazonEC2,10.00,\nAmazonS3,20.00,'));
eq('空币种列两行都 included', aEmpty.rowStats.included, 2);
eq('空币种列正常计入净支出 30', aEmpty.totalSpend, 30);
eq('空币种列不进 pending', aEmpty.rowStats.pending, 0);

console.log('\n===== ⑥ 公式算例 100 / -8 / -2 / +3 = 87（小P 二轮口径不变）=====');
const aFormula = ctx.analyzeWaste(mkRows('LineItem/LineItemType,LineItem/ProductCode,LineItem/UnblendedCost\nUsage,Service,100.00\nRefund,Service,-8.00\nCredit,Service,-2.00\nCredit,Service,3.00'));
eq('Gross = 100', aFormula.grossSpend, 100);
eq('RefundSigned = -8', aFormula.refundTotal, -8);
eq('CreditDeduction = 5（abs(-2)+abs(3)）', aFormula.creditTotal, 5);
eq('Net = 100 - 8 - 5 = 87', aFormula.totalSpend, 87);
eq('Refund/Credit 行不进 Gross（included 只 1 行）', aFormula.rowStats.included, 1);

console.log('\n===== ⑦ 混合币种分别计算（小P 二轮 + 三轮）=====');
const aMixed = ctx.analyzeWaste(mkRows('LineItem/LineItemType,LineItem/ProductCode,LineItem/UnblendedCost,LineItem/CurrencyCode\nUsage,Service,US$100.00,\nUsage,Service,€50.00,\nRefund,Service,-8.00,USD'));
eq('检测出 2 种币种', aMixed.detectedCurrencies.length, 2);
eq('mixedCurrency=true', aMixed.mixedCurrency, true);
const usdG = aMixed.currencySummary.find(g => g.currency === 'USD');
const eurG = aMixed.currencySummary.find(g => g.currency === 'EUR');
eq('USD gross=100', usdG.gross, 100);
eq('USD refund=-8', usdG.refund, -8);
eq('USD net=92', usdG.net, 92);
eq('EUR gross=50', eurG.gross, 50);
eq('EUR net=50', eurG.net, 50);
eq('无跨币种相加的 150 single', aMixed.singleCurrency, null);

console.log('\n===== RESULT =====');
console.log('PASS=' + pass + ' FAIL=' + fail);
if (fail > 0) process.exitCode = 1;
