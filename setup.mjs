// fish-pond setup｜批5B：check 体检／backup 备份／rollback 还原／migrate 占位（批6）｜纯 Node 无依赖｜红线：只读外部路径·写只在 --出 目录（默认本区测试包内）·凭据零接触（含凭据件只记指纹不抄内容）·板永不回滚
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const 此目 = path.dirname(fileURLToPath(import.meta.url));
const 参 = process.argv.slice(2);
const 令 = 参[0] ?? 'check';
const 取开关 = k => { const i = 参.indexOf('--' + k); return i >= 0 && 参[i + 1] && !参[i + 1].startsWith('--') ? 参[i + 1] : null; };
const 根 = path.resolve(取开关('根') ?? 此目);
const 出 = 取开关('出') ? path.resolve(取开关('出')) : null;
const 从 = 取开关('从') ? path.resolve(取开关('从')) : null;
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const 件sha = p => { try { return sha(fs.readFileSync(p)); } catch { return null; } };
const 件字节 = p => { try { return fs.statSync(p).size; } catch { return null; } };
// 凭据形态探测：只认形态词（密钥自身绝不入码）：secret/akid/api[-_]?key/token[=:] 等；命中的件＝凭据件（只记指纹不抄内容）
const 凭据形态 = /secret|akid|api[-_]?key|access[-_]?key|private[-_]?key|token\s*[:=]/i;
const 似凭据 = t => 凭据形态.test(t);
const 清单件 = p => path.join(p, '备份清单.json');
// 读一份「可能存根」的源 → {件, B, sha256, 凭据, 抄}；B=null 表示不存在
const 探件 = p => {
  const B = 件字节(p);
  if (B === null) return { 件: p, B: null, sha256: null, 凭据: false, 抄: false };
  const t = fs.readFileSync(p, 'utf8');
  const 凭 = 似凭据(t);
  return { 件: p, B, sha256: sha(Buffer.from(t, 'utf8')), 凭据: 凭, 抄: !凭 };
};
// 根目录下目标件名清单（写死：profile 五件）＋附加：teams 枚举的团配置件、审计日志件（目录级探列）
const 五件 = ['cordis.patch.yml', 'cordis.yml', 'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml'];
const 探列 = (d, 名s) => 名s.map(n => path.join(d, n)).filter(fs.existsSync).map(探件).concat(
  名s.map(n => path.join(d, n)).filter(p => !fs.existsSync(p)).map(p => ({ 件: p, B: null, sha256: null, 凭据: false, 抄: false })));
const 状 = f => { try { return fs.statSync(f); } catch { return null; } };
const 时 = () => new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
const 报 = o => process.stdout.write(JSON.stringify(o) + '\n');
const 红 = (msgs) => { for (const m of msgs) process.stderr.write(m + '\n'); process.exit(1); };

// 环境三件：profile 目录（$DSH_PROFILE_DIR 优先）、teams 团配置目录、审计目录（根/审计）
const profile目 = process.env.DSH_PROFILE_DIR ? path.resolve(process.env.DSH_PROFILE_DIR) : null;
const teams目 = path.join(根, '团队配置');
const 审计目 = path.join(根, '审计');
const 团配置件们 = fs.existsSync(teams目) ? fs.readdirSync(teams目).filter(f => f.endsWith('.json')).map(f => path.join(teams目, f)) : [];
const 审计件们 = fs.existsSync(审计目) ? fs.readdirSync(审计目).filter(f => f.endsWith('.md') || f.endsWith('.txt') || f.endsWith('.log')).map(f => path.join(审计目, f)) : [];

if (令 === 'check') {
  // 体检：profile 五件存在＋字节＋sha；teams 团配置件；审计目录；输出一行一行清单
  const 行们 = [];
  if (!profile目) { 行们.push('profile目录: 环境变量DSH_PROFILE_DIR缺失（无法体检profile五件）'); }
  else {
    const s = 状(profile目);
    if (!s || !s.isDirectory()) 行们.push('profile目录: 不可读或非目录 ' + profile目);
    else 探列(profile目, 五件).forEach(x => 行们.push('profile件: ' + path.basename(x.件) + (x.B === null ? ' 缺' : ' ' + x.B + 'B ' + x.sha256.slice(0, 16) + (x.凭据 ? ' 凭据件(只指纹)' : ' 可抄'))));
  }
  团配置件们.forEach(p => 行们.push('团配置件: ' + path.relative(根, p) + ' ' + 件字节(p) + 'B'));
  if (审计件们.length === 0) 行们.push('审计目录: 空或缺失（' + 审计目 + '）');
  else 行们.push('审计目录: ' + 审计件们.length + ' 件（' + 审计目 + '）');
  报({ 令: 'check', 根, 时: 时(), 行: 行们 });
  process.exit(行们.some(l => l.includes('profile件') && (l.includes('缺') || l.includes('不可读'))) ? 1 : 0);
}

if (令 === 'backup') {
  const 出目 = 出 ?? path.join(此目, '备份', 'setup-' + 时());
  fs.mkdirSync(出目, { recursive: true });
  const 账 = [];
  if (profile目) {
    for (const x of 探列(profile目, 五件)) {
      if (x.B === null) { 账.push({ 件: path.basename(x.件), 状态: '缺' }); continue; }
      if (x.凭据) { 账.push({ 件: path.basename(x.件), 状态: '凭据件只指纹', B: x.B, sha256: x.sha256 }); continue; }
      fs.copyFileSync(x.件, path.join(出目, path.basename(x.件)));
      账.push({ 件: path.basename(x.件), 状态: '已抄', B: x.B, sha256: x.sha256 });
    }
  } else 账.push({ 件: 'profile五件', 状态: 'profile目录缺失未备份' });
  团配置件们.forEach(p => { fs.copyFileSync(p, path.join(出目, '团配置-' + path.basename(p))); 账.push({ 件: '团配置-' + path.basename(p), 状态: '已抄', B: 件字节(p), sha256: 件sha(p) }); });
  审计件们.forEach(p => { fs.copyFileSync(p, path.join(出目, '审计-' + path.basename(p))); 账.push({ 件: '审计-' + path.basename(p), 状态: '已抄', B: 件字节(p), sha256: 件sha(p) }); });
  fs.writeFileSync(清单件(出目), JSON.stringify({ 令: 'backup', 时: 时(), 出: 出目, 账 }, null, 2));
  报({ 令: 'backup', 出: 出目, 账 });
  process.exit(0);
}

if (令 === 'rollback') {
  if (!从) 红(['rollback 需 --从 <备份目录>']);
  const 单 = 清单件(从);
  if (!fs.existsSync(单)) 红(['备份目录无清单：' + 从]);
  const j = JSON.parse(fs.readFileSync(单, 'utf8'));
  const 还 = [];
  for (const x of j.账 ?? []) {
    if (x.状态 !== '已抄') continue;
    const 源 = path.join(从, x.件);
    const 目标 = x.件.startsWith('团配置-') ? path.join(teams目, x.件.slice('团配置-'.length))
      : x.件.startsWith('审计-') ? path.join(审计目, x.件.slice('审计-'.length))
      : profile目 ? path.join(profile目, x.件) : null;
    if (!目标) continue;
    fs.copyFileSync(源, 目标);
    还.push({ 件: 目标, sha核: 件sha(目标) === x.sha256 });
  }
  const 凭据件 = (j.账 ?? []).filter(x => x.状态 === '凭据件只指纹');
  报({ 令: 'rollback', 已还: 还, 凭据件未自动还原: 凭据件.map(x => x.件), 提示: '板永不回滚·凭据件只指纹未抄内容·须人工核对' });
  process.exit(还.every(x => x.sha核) ? 0 : 1);
}

if (令 === 'migrate') {
  // 批11（蓝图批7·P0-2b）：migrate 报告版＝迁移对账（V5 旧物 ↔ V6 新物差集核·不迁移数据本体）。
  //   --force 落盘留痕到 --出（默认本区测试包/迁移报告/）；红线：绝不改源目录。
  const 力 = 参.includes('--force');
  const 出目 = 出 ?? path.join(此目, '迁移报告', 'migrate-' + 时());
  const 扫 = (d) => { try { return fs.readdirSync(d).filter(f => /V[56]/.test(f)).sort(); } catch { return []; } };
  const 旧物 = 扫(根).concat(teams目 ? 扫(teams目).map(f => '团队配置/' + f) : []).concat(审计目 ? 扫(审计目).map(f => '审计/' + f) : []);
  const 新物 = 旧物.filter(f => /V6/.test(f)).map(f => f.replace(/V6/, 'V5'));
  const 旧对应 = 旧物.filter(f => /V5/.test(f)).map(f => f.replace(/V5/, 'V6'));
  const 差集 = 新物.filter(f => !旧物.includes(f)).concat(旧对应.filter(f => !旧物.includes(f)));
  const 全等 = 差集.length === 0;
  const 账 = { 令: 'migrate', 时: 时(), 根, 力, 全等, 旧物V5: 旧物.filter(f => /V5/.test(f)), 新物V6: 旧物.filter(f => /V6/.test(f)), 差集, 提示: '报告版不迁移数据·--force 落盘留痕' };
  if (力) { fs.mkdirSync(出目, { recursive: true }); const 落 = path.join(出目, '迁移对账.json'); fs.writeFileSync(落, JSON.stringify(账, null, 2)); 账.留痕 = 落; }
  报(账);
  process.exit(0);
}

红(['未知命令：' + 令 + '（可用 check|backup|rollback|migrate）']);
