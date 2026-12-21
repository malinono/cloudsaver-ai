// 端到端浏览器验证：真实加载 index.html，注入 CSV，检查 DOM 渲染与 JS 错误。
// 用同步调用 parseCSV→analyzeWaste→renderResults，把结果写入专用 div，避免匹配到 script 源码字面量。
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const HTML = path.join(__dirname, 'index.html');

const scenarios = [
  {
    name: 'refund',
    csv: 'LineItem/LineItemType,Service,UsageType,Resource,Description,LineItem/UnblendedCost\nUsage,AmazonEC2,BoxUsage,i-aaa,unattached orphaned instance,20.00\nRefund,AmazonEC2,Refund,,refund of overcharge,-5.00',
    checks: [
      ['notes 行数核对', 'Rows read: 2'],
      ['退款冲减说明', 'were subtracted from spend'],
      ['退款非折扣/冲销说明', 'not discounts or Savings Plan offsets'],
      ['退款金额 5.00', '5.00'],
      ['净支出 net=15（20-5）', '|net=15']
    ]
  },
  {
    name: 'mixed-currency',
    csv: 'Service,UsageType,Resource,Description,LineItem/UnblendedCost\nAmazonEC2,BoxUsage,i-u1,running instance,US$10.00\nAmazonEC2,BoxUsage,i-e1,running instance,€20.00',
    checks: [
      ['多币种拦截提示', 'Multiple currencies detected'],
      ['总数改显示 breakdown', 'See breakdown'],
      ['USD 分别汇总 10.00', 'gross $10.00'],
      ['EUR 分别汇总 20.00', 'gross €20.00'],
      ['不出现跨币种 30 总额', '__NO_CROSS_SUM__'],
      ['混合时 totalSpend 置空', '|net=null']
    ]
  },
  {
    name: 'credit-separate',
    csv: 'LineItem/LineItemType,Service,UsageType,Resource,Description,LineItem/UnblendedCost\nUsage,AmazonEC2,BoxUsage,i-1,running instance,20.00\nRefund,AmazonEC2,Refund,,refund,-5.00\nCredit,AWS Credit,Credit,,credit applied,-2.00',
    checks: [
      ['行数核对=3', 'Rows read: 3'],
      ['退款与 credit 分开列示', '1 refunds (subtracted from spend), 1 account credits'],
      ['退款冲减说明', 'Refunds total'],
      ['credit 说明', 'Account credits total'],
      ['credit 非现金退款措辞', 'not cash refunds'],
      ['净支出 net=13（20-5-2）', '|net=13']
    ]
  },
  {
    name: 'positive-refund-pending',
    csv: 'LineItem/LineItemType,Service,UsageType,Resource,Description,LineItem/UnblendedCost\nUsage,AmazonEC2,BoxUsage,i-1,running instance,20.00\nRefund,AmazonEC2,Refund,,refund adjustment,5.00',
    checks: [
      ['净支出不含待核提示', 'not a complete net spend'],
      ['正数退款进待核区', 'Needs review'],
      ['正数退款待核原因', 'Positive refund amount'],
      ['净支出 net=20（正数退款不冲减）', '|net=20']
    ]
  },
  {
    name: 'currency-conflict-pending',
    csv: 'Service,LineItem/UnblendedCost,CurrencyCode\nAmazonEC2,10.00,USD\nAmazonEC2,€20.00,USD',
    checks: [
      ['币种冲突待核提示', 'invalid or conflicting currency'],
      ['冲突行显示币种列原值', 'currency column: USD'],
      ['冲突行显示金额符号', 'amount mark: EUR'],
      ['币种待核计数=1', '|curpend=1'],
      ['净支出只含正常行 10', '|net=10']
    ]
  },
  {
    name: 'invalid-code-pending',
    csv: 'Service,LineItem/UnblendedCost,CurrencyCode\nAmazonEC2,10.00,XXX\nAmazonEC2,20.00,ABC',
    checks: [
      ['无效代码待核提示', 'invalid or conflicting currency'],
      ['币种待核计数=2', '|curpend=2'],
      ['待核原因含 invalid currency', 'invalid currency code'],
      ['净支出=0（两行都未计入）', '|net=0']
    ]
  },
  {
    name: 'reversal-pending',
    csv: 'LineItem/LineItemType,Service,LineItem/UnblendedCost\nUsage,AmazonEC2,10.00\nReversal,AmazonEC2,-8.00\nReversal,AmazonEC2,8.00',
    checks: [
      ['Reversal 正负均进待核', 'Unknown line item type'],
      ['待核行数=2', '2 marked "needs review"'],
      ['净支出只含正常行 10', '|net=10']
    ]
  },
  {
    name: 'savings-plan-offset',
    csv: 'LineItem/LineItemType,Service,LineItem/UnblendedCost\nUsage,AmazonEC2,100.00\nSavingsPlanNegation,AmazonEC2,-5.00',
    checks: [
      ['gross=95（冲销保留负号进毛支出）', '|gross=95'],
      ['refundTotal=0（冲销不算退款）', '|refund=0'],
      ['净支出=95', '|net=95'],
      ['说明 Savings Plan offset', 'Savings Plan offset'],
      ['不误称现金退款', 'not treated as cash refunds']
    ]
  },
  {
    name: 'discount-negative',
    csv: 'LineItem/LineItemType,Service,LineItem/UnblendedCost\nUsage,AmazonEC2,100.00\nDiscount,AmazonEC2,-5.00',
    checks: [
      ['gross=95（折扣保留负号）', '|gross=95'],
      ['refundTotal=0（折扣不算退款）', '|refund=0'],
      ['说明 AWS discount line item', 'AWS discount line item'],
      ['净支出=95', '|net=95']
    ]
  },
  {
    name: 'blank-lineitem-type',
    csv: 'LineItem/LineItemType,Service,LineItem/UnblendedCost,LineItem/LineItemDescription\n,Service,10.00,credit adjustment for usage',
    checks: [
      ['空类型未从描述补判 credit', 'included, 0 refunds'],
      ['空类型进待核', 'Unknown line item type'],
      ['净支出不含该行', '|net=0']
    ]
  },
  {
    name: 'share-card-notice',
    csv: 'LineItem/LineItemType,Service,LineItem/UnblendedCost\nUsage,AmazonEC2,10.00',
    checks: [
      ['分享卡估算只覆盖可分析费用', 'Estimate covers analyzable charges only'],
      ['分享卡提示待核未计入', 'Some lines are flagged for review and are not included']
    ]
  }
];

function buildTestHtml(csv) {
  let html = fs.readFileSync(HTML, 'utf8');
  const inject = `
<div id="__e2e_result" style="display:none"></div>
<script>
window.addEventListener('load', function(){
  var out = document.getElementById('__e2e_result');
  try {
    var rows = parseCSV(${JSON.stringify(csv)});
    var analysis = analyzeWaste(rows);
    renderResults(analysis);
    var notes = (document.getElementById('scan-notes')||{}).textContent || '';
    var total = (document.getElementById('waste-total')||{}).textContent || '';
    var summary = (document.getElementById('summary-cards')||{}).textContent || '';
    var pending = (document.getElementById('findings-container')||{}).textContent || '';
    var share = (document.getElementById('share-card')||{}).textContent || '';
    out.textContent = 'RESULT|notes=' + notes + '|total=' + total + '|summary=' + summary + '|gross=' + analysis.grossSpend + '|refund=' + analysis.refundTotal + '|net=' + analysis.totalSpend + '|curpend=' + analysis.currencyPendingCount + '|pending=' + pending + '|share=' + share;
  } catch(e) { out.textContent = 'E2E_ERROR|' + e.message; }
});
</script>`;
  return html.replace('</body>', inject + '\n</body>');
}

function extractResult(dom) {
  const m = dom.match(/<div id="__e2e_result"[^>]*>([\s\S]*?)<\/div>/);
  return m ? m[1] : null;
}

let allOk = true;
for (const sc of scenarios) {
  const tmp = path.join(__dirname, '_e2e_' + sc.name + '.html');
  fs.writeFileSync(tmp, buildTestHtml(sc.csv), 'utf8');
  let dom = '';
  try {
    dom = execFileSync(CHROME, [
      '--headless', '--disable-gpu', '--no-sandbox', '--virtual-time-budget=3000',
      '--dump-dom', 'file:///' + tmp.replace(/\\/g, '/')
    ], { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024, timeout: 30000 });
  } catch (e) {
    console.log(sc.name + ' Chrome 运行失败: ' + e.message);
    allOk = false; continue;
  }
  const result = extractResult(dom);
  console.log('\n===== ' + sc.name + ' =====');
  console.log('  result=' + (result ? result.slice(0, 300) : 'NULL'));
  let ok = true;
  if (!result || result.indexOf('E2E_ERROR') === 0) {
    console.log('  FAIL 页面 JS 抛错或未产出结果'); ok = false;
  } else {
    for (const [label, needle] of sc.checks) {
      let hit;
      if (needle === '__NO_CROSS_SUM__') {
        // 确认没有把 10 USD + 20 EUR 当成 30 单一总额：total 不是 $30.00
        hit = !/total=\$?30\.00/.test(result);
      } else {
        hit = result.includes(needle);
      }
      console.log('  ' + (hit ? 'PASS ' : 'FAIL ') + label + ' | 期望=' + needle);
      if (!hit) ok = false;
    }
  }
  if (!ok) allOk = false;
  fs.unlinkSync(tmp);
}
// 正式报告模板：实际用浏览器渲染后检查净支出提示，不靠源码查文案。
const tplPath = path.join(__dirname, 'report-formal-template.html');
try {
  const tplDom = execFileSync(CHROME, [
    '--headless', '--disable-gpu', '--no-sandbox', '--virtual-time-budget=3000',
    '--dump-dom', 'file:///' + tplPath.replace(/\\/g, '/')
  ], { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024, timeout: 30000 });
  const tplOk = tplDom.includes('Not a complete net spend');
  console.log('\n===== report-template-render =====');
  console.log('  ' + (tplOk ? 'PASS ' : 'FAIL ') + '报告模板渲染后出现净支出不完整提示');
  if (!tplOk) allOk = false;
} catch (e) {
  console.log('\n===== report-template-render =====');
  console.log('  FAIL 报告模板渲染失败: ' + e.message);
  allOk = false;
}

console.log('\n===== 汇总: ' + (allOk ? 'ALL PASS' : 'HAS FAIL') + ' =====');
process.exit(allOk ? 0 : 1);
