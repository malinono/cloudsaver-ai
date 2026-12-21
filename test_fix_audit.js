// ============================================================================
// 修复前后对照测试 — 2026-12-21 有限 BUG 修复轮
// 每一项 BUG 都有"修复前失败、修复后通过"的断言。
// 预期值独立写死，不从实现结果反推 —— 避免"照着答案写测试"。
// P0-1 额外用 git show main:index.html 加载老内核，做真实前后对照。
// 注意：全部为合成数据，不代表真实 AWS CUR 验证。
// ============================================================================
const fs = require('fs');
const vm = require('vm');
const path = require('path');
const cp = require('child_process');

const HTML = path.join(__dirname, 'index.html');
const html = fs.readFileSync(HTML, 'utf8');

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

const FN_NAMES = [
  'parseAmount', 'detectCurrency', 'currencyLabel', 'analyzeCurrency', 'classifyRow',
  'detectColumns', 'looksLikeCUR', 'parseCSV', 'parseCSVLine', 'analyzeWaste',
  'isZombieResource', 'isOverProvisioned', 'isIdleLoadBalancer', 'isStaleSnapshot',
  'isUnusedIP', 'isStorageTierIssue', 'escapeHtml'
];

function buildContext(src) {
  let code = FN_NAMES.map(n => extractFn(src, n)).filter(Boolean).join('\n');
  const d = src.match(/let lastSkippedRows\s*=\s*0[^;]*;/);
  if (d) code = d[0] + '\n' + code;
  const c = { console, Math, parseFloat, isNaN, String, Object, Array, JSON, Number, RegExp, Set, Intl };
  vm.createContext(c);
  vm.runInContext(code + '\nglobalThis.__skipped = () => (typeof lastSkippedRows !== "undefined" ? lastSkippedRows : -1);', c);
  return c;
}

const C = buildContext(html);

let pass = 0, fail = 0;
function eq(label, got, want) {
  if (got === want) { pass++; console.log('  PASS ' + label); }
  else { fail++; console.log('  FAIL ' + label + ' | got=' + JSON.stringify(got) + ' want=' + JSON.stringify(want)); }
}

// ============================================================================
console.log('\n--- P0-1 退款金额识别（老内核 vs 修复版真实对照）---');
// ============================================================================
const REFUND_CSV =
  'LineItem/ProductCode,LineItem/UsageType,LineItem/ResourceId,LineItem/LineItemDescription,LineItem/UnBlendedCost,LineItem/CurrencyCode\n' +
  'AmazonEC2,EIP:IdleAddress,,Unattached Elastic IP,10.00,USD\n' +
  'AmazonEC2,Refund,,Unattached Elastic IP refund,-10.00,USD';

// 老内核（main 分支）应该把 -10 翻正算成第二条浪费 → totalWaste=20
try {
  const oldHtml = cp.execFileSync('git', ['show', 'main:index.html'], { cwd: __dirname, encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 });
  const OLD = buildContext(oldHtml);
  const oldWaste = OLD.analyzeWaste(OLD.parseCSV(REFUND_CSV)).totalWaste;
  eq('P0-1 老内核(修复前)确实虚高 totalWaste=20', oldWaste, 20);
} catch (e) {
  fail++; console.log('  FAIL P0-1 无法加载 main 老内核做对照: ' + e.message);
}
// 修复版应该 =10（退款不进 findings）
const newWaste = C.analyzeWaste(C.parseCSV(REFUND_CSV)).totalWaste;
eq('P0-1 修复版 totalWaste=10（退款不虚增）', newWaste, 10);

// ============================================================================
console.log('\n--- P1-c isUnusedIP 命中边界（3 应命中 / 5 不得命中）---');
// ============================================================================
// 正例：真闲置 IP 应命中
eq('P1-c 正例 Unattached Elastic IP address', C.isUnusedIP('AmazonEC2', 'Unattached Elastic IP address', 'EIP:IdleAddress'), true);
eq('P1-c 正例 Elastic IP not associated with any instance', C.isUnusedIP('AmazonEC2', 'Elastic IP not associated with any instance', 'EIP:IdleAddress'), true);
eq('P1-c 正例 Unassociated Elastic IP', C.isUnusedIP('AmazonEC2', 'Unassociated Elastic IP', 'EIP:IdleAddress'), true);
// 反例：正常含 address 收费不得命中
eq('P1-c 反例 Route53 domain address record', C.isUnusedIP('AmazonRoute53', 'Hosted zone domain address record', 'Route53:HostedZone'), false);
eq('P1-c 反例 VPC secondary private address', C.isUnusedIP('AmazonVPC', 'VPC secondary private address translation', 'NatGateway:Hours'), false);
eq('P1-c 反例 ELB address allocation', C.isUnusedIP('AmazonEC2', 'Elastic Load Balancing address allocation', 'ELB:Usage'), false);
eq('P1-c 反例 S3 website endpoint address', C.isUnusedIP('AmazonS3', 'Bucket website endpoint address', 'TimedStorage'), false);
eq('P1-c 反例 EC2 ENI attachment', C.isUnusedIP('AmazonEC2', 'Elastic network interface (ENI) attachment', 'ENI:Usage'), false);

// 反例不得进入界面金额
const FALSE_IP_CSV =
  'LineItem/ProductCode,LineItem/UsageType,LineItem/ResourceId,LineItem/LineItemDescription,LineItem/UnBlendedCost,LineItem/CurrencyCode\n' +
  'AmazonRoute53,Route53:HostedZone,,Domain address record for example.com,25.00,USD\n' +
  'AmazonVPC,NatGateway:Hours,,VPC secondary address translation,15.00,USD';
eq('P1-c 反例行不虚增 totalWaste（应=0）', C.analyzeWaste(C.parseCSV(FALSE_IP_CSV)).totalWaste, 0);

// ============================================================================
console.log('\n--- P1-d CSV 引号内换行（10 场景矩阵）---');
// ============================================================================
const HD = 'LineItem/ProductCode,LineItem/LineItemDescription,LineItem/UnBlendedCost';
const csvCases = [
  { name: 'LF 基础3行', csv: HD + '\nAmazonEC2,desc1,10.00\nAmazonS3,desc2,5.00', want: 2 },
  { name: 'CRLF 基础行', csv: HD + '\r\nAmazonEC2,desc1,10.00\r\nAmazonS3,desc2,5.00', want: 2 },
  { name: '引号内逗号', csv: HD + '\nAmazonEC2,"desc, with comma",10.00\nAmazonS3,desc2,5.00', want: 2 },
  { name: '引号内双引号转义', csv: HD + '\nAmazonEC2,"desc ""quoted"" here",10.00', want: 1 },
  { name: '引号内 LF 换行', csv: HD + '\nAmazonEC2,"multi\nline desc",10.00\nAmazonS3,desc2,5.00', want: 2 },
  { name: '引号内 CRLF 换行', csv: HD + '\nAmazonEC2,"multi\r\nline desc",10.00\nAmazonS3,desc2,5.00', want: 2 },
  { name: '末行无换行符', csv: HD + '\nAmazonEC2,desc1,10.00', want: 1 },
  { name: '多余空行', csv: HD + '\nAmazonEC2,desc1,10.00\n\n', want: 1 },
  { name: '字段数不足（异常行）', csv: HD + '\nAmazonEC2,only2', want: 0 },
  { name: 'UTF-8 BOM 表头', csv: '\uFEFF' + HD + '\nAmazonEC2,desc1,10.00', want: 1 }
];
for (const tc of csvCases) {
  const rows = C.parseCSV(tc.csv);
  eq('P1-d ' + tc.name + ' 解析行数=' + tc.want, rows.length, tc.want);
}
// 关键：引号内换行那行费用不得丢失
const qRows = C.parseCSV(HD + '\nAmazonEC2,"multi\nline desc",10.00\nAmazonS3,desc2,5.00');
eq('P1-d 引号内换行行描述完整', qRows[0] && qRows[0]['LineItem/LineItemDescription'], 'multi\nline desc');
eq('P1-d 引号内换行行金额=10.00', qRows[0] && qRows[0]['LineItem/UnBlendedCost'], '10.00');

// ============================================================================
console.log('\n--- P1-a XSS 转义覆盖所有 findings 输出点 ---');
// ============================================================================
const findingsStart = html.indexOf('container.innerHTML = analysis.findings.map');
const findingsEnd = html.indexOf("}).join('')", findingsStart);
const findingsTpl = findingsStart >= 0 && findingsEnd > findingsStart ? html.slice(findingsStart, findingsEnd) : '';
eq('P1-a findings 模板存在', findingsTpl.length > 0, true);
eq('P1-a f.title 已转义', /escapeHtml\(f\.title\)/.test(findingsTpl), true);
eq('P1-a f.description 已转义', /escapeHtml\(f\.description\)/.test(findingsTpl), true);
eq('P1-a f.savingsTip 已转义', /escapeHtml\(f\.savingsTip\)/.test(findingsTpl), true);
// escapeHtml 本身能中和事件处理器载荷
if (typeof C.escapeHtml === 'function') {
  const payload = '<img src=x onerror="window.__X=1">';
  eq('P1-a escapeHtml 中和 <', C.escapeHtml(payload).includes('<'), false);
  eq('P1-a escapeHtml 保留可读文本', C.escapeHtml(payload).includes('img'), true);
} else {
  fail += 2; console.log('  FAIL P1-a escapeHtml 函数不存在');
}

// ============================================================================
console.log('\n--- P1-b paid 埋点语义（任何 URL 参数不得当收款凭证）---');
// ============================================================================
const pa = fs.readFileSync(path.join(__dirname, 'pro-audit.html'), 'utf8');
// 只看真实执行代码，排除注释行里对历史写法的描述（收紧断言，避免把注释误判为代码）
const paCode = pa.split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n');
eq('P1-b 真实代码不存在 track(paid) 把回跳当付费', /track\(\s*['"]paid['"]/.test(paCode), false);
eq('P1-b 回跳使用明确的待确认事件名', /track\(\s*['"]pro_audit_return_pending['"]/.test(paCode), true);
eq('P1-b 成功 banner 文案不宣称已到账（确认中措辞）', /confirm|pending|we'll confirm/i.test(pa), true);

console.log('\n========================================');
console.log('TOTAL PASS=' + pass + ' FAIL=' + fail);
console.log('注：全部为合成数据，不代表真实 AWS CUR 验证。');
console.log('========================================');
process.exit(fail > 0 ? 1 : 0);
