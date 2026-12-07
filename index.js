// 🐟 鱼塘（fish-pond）—— 团队协作插件 v0.7.4
// 定位：插件是壳，团队是配置。团队身份/分工/任务板路径全部写在团队配置 JSON 里（默认团队名可自定义）。
// 依赖官方 Agent Teams（agentTeams 服务）做通信与唤醒，本插件补：报到口令（身份锁定）、任务板工具（自动通知）、
// 一键开会（六阶段新流程）、会议阶段守卫、身份卡编辑、任务编辑、开场提示词、扫板补投、中文话术、真面板（团队指挥台）。
// 代码模式逐条对齐官方 tool-agent-team（installed Map 防重 + install 返回 dispose + agent/disposed 清理 + pre-step 顶层订阅）。
// 历史版本改动（含 v0.4.0 真面板 FP-06b）详见包内 CHANGELOG.md。
// v0.4.0 面板：独立模块 client.js（浏览器 React slot 面板）＋panel-server.js（Host 数据桥）；index.js 仅 7 处最小改动
//   （requireIdentity/requireLeader 加 viaPanel override＋三工具 execute 第二参透传＋apply 层注册数据桥），原 12 工具行为不变。
// 官方语义核实出处（0.2.2-rc.1 材料包，只读）：
//   followup=插 inbox＋唤醒 / inject=不唤醒（dsh-agent-loop/lib/index.js L564-578）
//   自构造消息→followup 活例（dsh-schedule/lib/index.js L1381-1403）
//   消息形态 createMessage（dsh-llm/lib/types/message.js L33-58）；source 枚举无插件自定义 kind（typert.host.js L495-496）
//   timer 服务 ctx.interval（cordis-plugin-timer）；可选服务订阅 ctx.inject（cordis/lib/index.js L1666-1678、practices.md L20）
//   留痕走本地文件，不新增 session 事件 type（practices.md L21）

import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { randomUUID, createHash } from 'node:crypto'
import { execSync } from 'node:child_process'
// FP-06b 面板数据桥（Host 侧独立模块）：可选注入 connection 注册 /api 只读数据＋编辑路由，缺失静默降级
import { registerPanelServer } from './panel-server.js'
let identityCtxWarned = false // P2-010（rc.5）：身份上下文注册失败同 boot 只提示一次，多窗 install 不刷屏
let 面板桥Warned = false // 补项甲②：面板数据桥注册失败同 boot 只提示一次

export const name = 'fish-pond'

export const inject = ['agents', 'agentTeams', 'subagents', 'sessions', 'tools', 'systemPrompt']

// ============ 小工具函数 ============

// P2-1 健康探针用：诚实读自己 package.json 的版本号（不硬编码，版本随件走）
function pluginVersion() {
  try {
    const p = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'package.json'), 'utf8'))
    return typeof p.version === 'string' && p.version ? p.version : '未知'
  } catch { return '未知' }
}

// 正则转义（B 名字表动态生成、F 工单前缀/单号定位都用它，防正则元字符注入）
function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

// P2-8 身份续用审计：模块加载时刻＝本次启动时间；启动后首操作（报到锁定/认领）时身份锁 mtime 早于此→审计「身份续用·锁未刷新」
const 启动时刻 = Date.now()
const ABSENT = Symbol('absent')
// F 原子写：先写同目录临时文件，再改名覆盖目标（POSIX 同目录改名是原子操作）。
// 强杀/断电时要么旧文件完整、要么新文件完整，不会留半截文件。板/纪要/身份文件/审计日志全走这条。
// P2-2 板容量闸的板路径提供者（插件入口函数内赋值；未初始化＝null＝闸口静默跳过，安全失败）。
let 板路径取 = () => null
// P2-3 批2影子模式：插件配置桥（插件入口函数内赋值；未初始化＝空对象＝闸字节/归档模式取默认值，安全失败）。
let 配置桥 = () => ({})
// P2-3 批2整改：通知收件人桥（writeText 顶层够不到 apply 内 leaderName，入口函数 init 赋值；默认兜底总指挥）。
let 通知收件人桥 = () => '总指挥'
// FP-06b 面板数据桥状态（模块级声明·批2缺陷2修复：原声明在下方 try 块内，扫板函数引用时报 panelState is not defined）
let panelState = { identity: null, targetName: null, membership: null, restoreHint: null, lockRejectHint: null, memberDeletedHint: null, takeoverHint: null, saveRejectHint: null, teamHint: null, scanSkip: null }
// 批2缺陷3修复：审计桥（audit 定义在 apply 函数体内，模块顶层的真自动归档/writeText 够不到；入口函数 audit 定义处赋值本桥，调用点经桥落审计行）。
let audit桥 = null
// 批10 墙内校验真（判据12墙外/判据13symlink口径·鱼大裁②·双侧直测入口）：尾段全在墙内＋symlink尺子口径（realpath成功才验越界·解析失败放行）＋大小写归一。
export function 墙内校验真(file, 团根) {
  try {
    const 绝 = path.resolve(String(file)); const 根 = path.resolve(String(团根))
    const rel = path.relative(根, 绝)
    if (rel !== '' && (rel.startsWith('..') || path.isAbsolute(rel))) return false
    try { const 真 = fs.realpathSync(绝); const 真根 = fs.realpathSync(根); if (真 !== 真根 && !真.toLowerCase().startsWith(真根.toLowerCase() + path.sep.toLowerCase())) return false } catch { /* 解析失败放行（尺子口径） */ }
    return true
  } catch { return false }
}
// 批10 默认池拦截真（判据14G7/判据18默认池·双侧直测入口）：团队缺 teamTag→throw 引导建团；有标记→通过。
export function 默认池拦截真(团队) {
  if (团队 && !团队.error && typeof 团队.teamTag === 'string' && 团队.teamTag.trim()) return true
  throw new Error('🐟 写入被拒：默认池/未建团（团队配置缺团标记 teamTag）。下一步：请先建团（建团向导）或补团队配置的 teamTag 字段后重启。')
}
// 批10 写闸桥（writeText 顶层够不到 apply 内 pondRoot/loadTeam；入口函数赋值，调用点经桥落墙内校验＋默认池拦截）。
let 写闸桥 = null

// P2-3 板闸字节（与判据库板总闸同常量：config.boardLimitBytes 默认 8000，cordis.patch.yml 与判据库闸双处同值防漂移）。
function 板闸字节() { const v = 配置桥().boardLimitBytes; return Number.isFinite(v) ? v : 8000 }

// P2-3 归档候选判定（批2影子模式）：与判据库判据7同源同串（考卷断言两处同串）。
// 只认终态（状态含✅/❌/🗑）且无挂账/待裁/冻结的工单块按板序收集候选（最旧在前）；进行中/受阻/待认领活单不入；空板/无工单块板候选空＝安全侧。
function 归档候选判定(板全文, 豁免串 = ['挂账', '待裁', '冻结']) {
  if (typeof 板全文 !== 'string') return []
  const 块们 = 板全文.split(/\n(?=### 📋 |### [A-Za-z0-9]+-\d{8}-\d+(?: ｜|$)|## 【工单 )/)
  const 候选 = []
  for (const 块 of 块们) {
    const 首行 = 块.split('\n')[0] ?? ''
    if (!/^### 📋 |^### [A-Za-z0-9]+-\d{8}-\d+(?: ｜|$)|^## 【工单 /.test(首行)) continue
    if (豁免串.some(s => 块.includes(s))) continue
    const 状态 = (块.match(/^- 状态：\s*(.*)$/m) ?? [])[1] ?? ''
    if (状态.includes('✅') || 状态.includes('❌') || 状态.includes('🗑')) 候选.push(块)
  }
  return 候选
}

// FP-113 V-007 兜底候选（v7新增）：工单块候选为空且板超闸时，启用「已办结非工单块」兜底——指针/公告/开会/发言行；
// 保留最新一条指针（不滚）；待裁/挂账/冻结行永不滚；返回单行块（最旧在前），由 真自动归档 幂等/片写复用。
function 兜底候选判定(板全文, 豁免串 = ['挂账', '待裁', '冻结']) {
  if (typeof 板全文 !== 'string') return []
  const 行们 = 板全文.split('\n')
  let 末指针 = -1
  for (let i = 0; i < 行们.length; i++) if (/^【指针】/.test(行们[i])) 末指针 = i
  const 候选 = []
  for (let i = 0; i < 行们.length; i++) {
    const 行 = 行们[i]
    if (!/^(?:【指针】|【开会】|📢|【发言】|\d{4}-\d{2}-\d{2}.*｜)/.test(行)) continue
    if (i === 末指针) continue
    if (豁免串.some(s => 行.includes(s))) continue
    if (!行.trim()) continue
    候选.push(行)
  }
  return 候选
}

// 批23（23号·F5）：板预警预算——写后 6900+ 且未超闸且板内无预警行→板尾追加黄字预警行（并入字节重算·加行后仍<板闸才带行写）
function 板预警预算(内容, 板闸) {
  const 字节 = Buffer.byteLength(内容, 'utf8')
  if (字节 >= 6900 && 字节 < 板闸 && !内容.includes('≥7000 黄字预警')) {
    const 候选行 = 内容 + '\n【板水位】' + 字节 + ' B/' + 板闸 + '（≥7000 黄字预警·临近上限·请总指挥滚行归档）'
    if (Buffer.byteLength(候选行, 'utf8') < 板闸) return { 内容: 候选行, 字节: Buffer.byteLength(候选行, 'utf8') }
  }
  return { 内容, 字节 }
}

// P2-3 真自动归档（两阶段提交·缺陷5修复）：①内存算滚后板＋片内容不动盘；②滚后≥板闸→零落盘返{提交:false}（调用方影子拒写）；
// ③滚后<板闸→写片N.md.tmp（fsync）返{提交:true,片tmp,片正式,归档后}，板写成功由调用方改名片正式；④幂等：已在归档片的同单号同回执块跳过。
function 真自动归档(板全文, 候选, 板路径) {
  try {
    if (!候选.length || !板路径) return null
    let 净 = 板全文
    const 移出 = []
    const 归目 = path.join(path.dirname(板路径), '归档')
    let 已存 = []
    try { 已存 = fs.readdirSync(归目).filter(f => f.endsWith('.md')).map(f => ({ 名: f, 内容: fs.readFileSync(path.join(归目, f), 'utf8') })) } catch { /* 无归档目录→已存空 */ }
    const 已归档片们 = []
    for (const 块 of 候选) {
      const 命 = 已存.find(p => p.内容.includes(块))
      if (命) { const 片号 = 命.名.replace(/^片(\d+).*$/, '$1'); if (!已归档片们.includes(片号)) 已归档片们.push(片号) } // 幂等：同单号同回执已在片内→记片号·不重复归档
      const idx = 净.indexOf(块)
      if (idx < 0) continue
      净 = (净.slice(0, idx).replace(/\n{2,}$/, '\n') + 净.slice(idx + 块.length).replace(/^\n+/, '')).replace(/^\n+/, '')
      if (命) continue // 幂等块已从板移除·不进移出（不重复归档）
      移出.push(块)
    }
    if (!移出.length) return { 提交: false, 幂等: 已归档片们.length > 0, 已归档片们, 净 }
    const 滚后字节 = Buffer.byteLength(净, 'utf8')
    const 板闸 = 板闸字节()
    if (滚后字节 >= 板闸) {
      try { audit桥?.('板容量真自动归档', '归档后仍超闸·零落盘（滚后 ' + 滚后字节 + ' ≥ ' + 板闸 + '，候选 ' + 移出.length + ' 块未提交，板与归档均未变更）') } catch { /* 审计失败不影响 */ }
      return { 提交: false, 滚后字节, 已归档片们 }
    }
    fs.mkdirSync(归目, { recursive: true })
    let 末号 = 0
    try { for (const f of fs.readdirSync(归目)) { const m = f.match(/^片(\d+)/); if (m) 末号 = Math.max(末号, Number(m[1])) } } catch { /* 读归档目录失败→按片1写 */ }
    const 片正式 = path.join(归目, '片' + (末号 + 1) + '.md')
    const 片tmp = 片正式 + '.tmp'
    fs.writeFileSync(片tmp, 移出.join('\n\n') + '\n', 'utf8')
    try { const fd = fs.openSync(片tmp, 'r'); try { fs.fsyncSync(fd) } finally { fs.closeSync(fd) } } catch { /* fsync 失败仍继续（rename 前已 flush） */ }
    return { 提交: true, 片tmp, 片正式, 归档后: 净, 移出: 移出.length, 移出块: 移出, 已归档片们 }
  } catch { return null }
}

// P1-3（V3步4）：通知账＝内存三态账（排队中/已发送/发送失败），上限50循环（shift最旧）。
// 面板 GET pendingNotifications 摘要只读此账；绝不落盘（FP-11 红线）。
const 通知账 = []
function 记通知账(事件, 单号, 人, 时刻, 状态) {
  const 条 = { 事件, 单号, 人, 时刻, 状态 }
  通知账.push(条)
  if (通知账.length > 50) 通知账.shift()
  return 条
}
function 通知账摘要() { return 通知账.slice().reverse() }

function writeText(file, content, base, append) {
  // 批10 统一入口（判据12-21落点·蓝图批6）：任何写先过写闸＝默认池拦截→墙内校验（settings自身豁免除外）→乱码闸→板容量闸。
  // 写闸桥未赋值（apply 未初始化）时静默跳过＝不影响非插件路径直调。
  if (写闸桥) { try { 写闸桥.默认池拦截() } catch (e) { throw e }; if (!写闸桥.墙内校验(file)) { throw new Error('写入被拒：路径越界（墙内校验未过）→ ' + file + '。下一步：团队配置路径必须落在团根内；settings 写仅限自身路径＋键白名单。') } }
  // ⑨ 乱码拒收闸（FP-22 建立·FP-25 分层）：统一挂在这个唯一闸口＝全部写入点（板/纪要/身份/审计/状态 JSON 共 21 处）一次全覆盖，
  // 任何工具不得另起炉灶（宪法草案 v0.1 第 3 条）。正常路径零影响（不含 U+FFFD 直接过）。
  // FP-25 存量/新增分层：文件里已有的存量 U+FFFD 原样重写不拦（兼容历史脏账本，清理走 FP-25 存量清理清单逐处报批），
  // 只有本次写入「新增」的乱码才拒。取舍：计数比对非位置级 diff（搬移旧乱码不增数会漏拦＝低频边缘），
  // 换来存量兼容＋真实风险场景全覆盖（新乱码必然增数）；不报告不告警（writeText 无返回通道，加输出会污染自测断言）。
  const newBad = typeof content === 'string' ? (content.match(/\uFFFD/g) ?? []).length : 0
  if (append) {
    if (newBad > 0) {
      throw new Error('写入被拒：本次追加内容含乱码替换字符 U+FFFD ' + newBad + ' 处（追加路径只检本次新增，存量不拦）。下一步：重写内容（去掉乱码）再提交；乱码反复出现请报总指挥排查来源。')
    }
    fs.mkdirSync(path.dirname(file), { recursive: true })
    let needNL = false
    try {
      const fd = fs.openSync(file, 'r')
      try { const st = fs.fstatSync(fd); if (st.size > 0) { const b = Buffer.alloc(1); fs.readSync(fd, b, 0, 1, st.size - 1); needNL = b[0] !== 10 } } finally { fs.closeSync(fd) }
    } catch (e) { if (e?.code !== 'ENOENT') throw e }
    fs.appendFileSync(file, (needNL ? '\n' : '') + content, 'utf8')
    return
  }
  const needDiskRead = newBad > 0 || (base !== undefined && base !== null) || base === ABSENT
  if (needDiskRead) {
    let disk = null
    try { disk = fs.readFileSync(file, 'utf8') } catch (e) {
      if (e?.code === 'ENOENT') { disk = null }
      else if (newBad > 0) {
        // 读失败无法核对存量：保守拒绝（宁可误拒不放过新乱码——与 FP-24 base 比对口径一致）
        throw new Error('写入被拒：无法读取现有文件核对存量乱码（' + (e?.message ?? String(e)) + '），本次写入保守放弃：' + file + '。下一步：重试；反复失败请报总指挥。')
      }
      else throw e
    }
    if (disk === null) {
      if (base !== undefined && base !== null && base !== ABSENT) {
        throw new Error('写入被拒：文件已被删除（写前重读时文件已不存在，期望存在的比对无法通过），本次写入放弃：' + file + '。下一步：先别重试，告诉大姐。')
      }
      // 文件不存在＝存量 0：本次写入含 U+FFFD 即全拒（首建含乱码仍拦，FP-22 原文行为）
      if (newBad > 0) {
        throw new Error('写入被拒：内容含乱码替换字符 U+FFFD（文件：' + file + ' 首次创建）。下一步：重写内容（去掉乱码）再提交；乱码反复出现请报总指挥排查来源。')
      }
    } else {
      // 2期「写前重读比对」低配版（FP-24 顺手项 writeTextSafe 通用化）：调用方传入读时基准 base 时，
      // 写入前重读磁盘当前内容与 base 比对——不一致＝文件已被其他窗口改动（读-改-写并发），
      // 本次写入放弃（宁可丢本轮增量也不覆盖他人更新；下轮重读自然收敛）。版本号乐观锁高级版归二期。
      // FP-25 补强：与乱码计数合并为同一次磁盘读（一次 readFileSync 既计 oldBad 又做 base 比对，避免双重 IO）。
      if (base === ABSENT) {
        throw new Error('写入冲突：文件已被其他窗口创建（期望文件不存在但已存在），本次写入放弃：' + file + '。下一步：重读文件后再操作；频繁冲突请报总指挥（可能多窗并发写同一文件）。')
      }
      if (base !== undefined && base !== null && disk !== base) {
        throw new Error('写入冲突：文件已被其他窗口改动（写前重读比对不通过），本次写入放弃：' + file + '。下一步：重读文件后再操作；频繁冲突请报总指挥（可能多窗并发写同一文件）。')
      }
      if (newBad > 0) {
        const oldBad = (disk.match(/\uFFFD/g) ?? []).length
        if (newBad > oldBad) {
          throw new Error('写入被拒：本次新增乱码替换字符 U+FFFD ' + (newBad - oldBad) + ' 处（文件已有存量乱码 ' + oldBad + ' 处，仅存量重写放行）。下一步：重写内容（去掉乱码）再提交；乱码反复出现请报总指挥排查来源。')
        }
      }
    }
  }
  // P2-2 板容量闸（唯一闸口）：仅对任务板生效——写板前现算写后字节（本函数覆写路径 content 即板全文），
  // ≥板闸拒写返话术（阈值与判据库板总闸同常量·经 板闸字节() 取 cordis.patch.yml boardLimitBytes）、≥5000 告警仍放行（告警在写盘成功后经 audit 记审计，见下）。
  // 追加路径（append）提前 return 不设防——任务板无 append 写入点（板写 4 处全为覆写）。
  // P2-3 批2影子模式：超闸先算归档候选——autoArchiveMode=auto 且候选非空先真自动归档重算（本轮不启用·待主人另拍）；
  // 否则影子三通道（audit＋归档/影子候选.md＋面板通知账）＋拒写。影子零真搬。
  let 板告警字节 = null
  // P0修复（writeText回归·同类第三次）：已归档/片tmp/片正式/滚后仍超 声明上移函数级——原在下方板闸 if 块内，块外235/243行引用，任何写入成功即抛 ReferenceError
  let 已归档 = false
  let 片tmp = null, 片正式 = null, 滚后仍超 = false, 幂等超闸片名 = null
  const 板路径 = 板路径取()
  if (板路径 !== null && path.resolve(file) === 板路径 && typeof content === 'string') {
    // 批23（23号·F5）：先滚后写原子序＋7000 黄字预警——写前先做预警预算（6900+ 加预警行），写后超闸必先真滚（不再依赖 autoArchiveMode 开关）
    const 预算 = 板预警预算(content, 板闸字节())
    content = 预算.内容
    const 写后 = 预算.字节
    const 板闸 = 板闸字节()
    // 批2缺陷1修复：已归档 声明上移至 8000 分支前——原在分支内，5000-8000 告警分支（下方 !已归档 判定）引用时报已归档 is not defined；已上移函数级（声明见上方板告警字节之后）
    if (写后 >= 板闸) {
      // 批23（23号·F5）先滚后写原子序：候选判定以「写前板」为基（调用方传 base 用 base·否则写前读盘·读不到退 content）——
      // 本次新增/状态翻转的块不在写前板里→不被滚；被滚块从新板同串移除；净后仍超闸才影子拒写。
      const 判基 = (typeof base === 'string' && base !== ABSENT) ? base : (() => { try { return fs.readFileSync(file, 'utf8') } catch { return content } })()
      let 候选 = 归档候选判定(判基)
      if (候选.length === 0) { const 兜 = 兜底候选判定(判基); if (兜.length) 候选 = 兜 }
      if (候选.length > 0) {
        const 归 = 真自动归档(判基, 候选, 板路径)
        if (归 && 归.提交) {
          片tmp = 归.片tmp; 片正式 = 归.片正式
          // 批23（23号·F5）：从新板(content)移除被滚块（判基滚出的块·新板同串者也移除）→补指针＋预警预算→净后仍超闸则影子拒
          let 净2 = content
          for (const 块 of (归.移出块 || [])) { const i2 = 净2.indexOf(块); if (i2 >= 0) 净2 = (净2.slice(0, i2).replace(/\n{2,}$/, '\n') + 净2.slice(i2 + 块.length).replace(/^\n+/, '')).replace(/^\n+/, '') }
          const 指针 = '\n【补】指针：板满滚行·' + (归.移出块 || []).length + ' 块已归档→' + path.basename(片正式) + '（被滚回执/通知见片内）'
          if (Buffer.byteLength(净2, 'utf8') + Buffer.byteLength(指针, 'utf8') < 板闸) 净2 += 指针
          const 预2 = 板预警预算(净2, 板闸)
          const 重算 = 预2.字节
          try { audit桥?.('板容量真自动归档', '板 ' + 写后 + '→' + 重算 + ' 字节（片tmp 已落·待板写成功改名片）') } catch { /* 审计失败不影响写板 */ }
          if (归.已归档片们 && 归.已归档片们.length) { try { audit桥?.('板容量真自动归档', '部分候选已在片' + 归.已归档片们.join('、') + '·未重复归档') } catch { /* 审计失败不影响写板 */ } }
          if (预2.字节 < 板闸) {
            content = 预2.内容; 已归档 = true; if (重算 >= 5000) 板告警字节 = 重算
          } else {
            滚后仍超 = true
            try { audit桥?.('板容量真自动归档', '滚后（含本次增量）仍超闸 ' + 预2.字节 + ' ≥ ' + 板闸 + '·零落盘·转影子拒') } catch { /* 审计失败不影响写板 */ }
          }
        } else if (归 && 归.幂等) {
          const 片名 = 归.已归档片们.join('、')
          const 净算 = Buffer.byteLength(归.净, 'utf8')
          if (净算 < 板闸) {
            content = 归.净; 已归档 = true; if (净算 >= 5000) 板告警字节 = 净算
            try { audit桥?.('板容量真自动归档', '候选已在片' + 片名 + '·已跳过重复归档；已从板移除·放行（写后 ' + 写后 + '→' + 净算 + ' 字节）') } catch { /* 审计失败不影响写板 */ }
          } else {
            幂等超闸片名 = 片名
            try { audit桥?.('板容量真自动归档', '候选已在片' + 片名 + '·从板移除后仍超闸（写后 ' + 写后 + '→' + 净算 + ' 字节）·需滚行归档') } catch { /* 审计失败不影响写板 */ }
            滚后仍超 = true
          }
        } else if (归 && !归.提交) {
          if (归.已归档片们 && 归.已归档片们.length) { try { audit桥?.('板容量真自动归档', '部分候选已在片' + 归.已归档片们.join('、') + '·未重复归档') } catch { /* 审计失败不影响写板 */ } }
          滚后仍超 = true
        }
      }
      if (!已归档) {
        const 单号列 = 候选.map(b => (b.split('\n')[0].match(/^### 📋 ([^\s｜]+)(?: ｜|$)|^### ([A-Za-z0-9]+-\d{8}-\d+)(?: ｜|$)|^## 【工单 ([^】]+)】/) ?? []).slice(1).find(Boolean)).filter(Boolean).join('、')
        try { audit桥?.('板容量影子', '任务板写后 ' + 写后 + ' 字节超闸（上限 ' + 板闸 + '），归档候选 ' + (候选.length ? 单号列 : '空') + '（影子·未真搬）') } catch { /* 审计失败不影响写板 */ }
        try {
          const 影子件 = path.join(path.dirname(板路径), '归档', '影子候选.md')
          const 时点 = '基于板 ' + content.split('\n').length + ' 行·' + new Date().toLocaleTimeString('zh-CN', { hour12: false }) + ' 读板'
          const 体 = 候选.length ? ('候选（最旧在前）：\n' + 候选.map(b => '- ' + (b.split('\n')[0] ?? '').replace(/^#{2,3} /, '')).join('\n')) : '候选：空（当前板无可归工单块）'
          fs.mkdirSync(path.dirname(影子件), { recursive: true })
          fs.appendFileSync(影子件, '## 影子 ' + 时点 + '\n' + 体 + '\n')
        } catch (e) { try { audit桥?.('板容量影子件', '影子候选件写入失败：' + (e?.message ?? String(e))) } catch { /* 审计失败不影响写板 */ } }
        try { 记通知账('板容量影子提示', '板超闸', 通知收件人桥(), Date.now(), '排队中') } catch { /* 通知账失败不影响写板 */ }
        throw new Error(滚后仍超 ? (幂等超闸片名 ? '写入被拒：候选已在片' + 幂等超闸片名 + '·从板移除后仍超闸·需滚行归档。下一步：请总指挥滚行归档减板后再写。' : '写入被拒：归档后仍超闸，本次拒绝写入，板与归档均未变更。下一步：请总指挥滚行归档减板后再写。') : '写入被拒：任务板写后体积 ' + 写后 + ' 字节（上限 ' + 板闸 + '，与判据库板总闸同常量）。归档候选 ' + (候选.length ? 单号列 : '空') + '（影子已记审计＋归档/影子候选件＋面板通知账，未真搬）。下一步：请总指挥滚行归档减板后再写。')
      }
    }
    if (写后 >= 5000 && !已归档) 板告警字节 = 写后
  }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = path.join(path.dirname(file), '.tmp-' + path.basename(file) + '-' + process.pid + '-' + Date.now())
  try {
    fs.writeFileSync(tmp, content, 'utf8')
    fs.renameSync(tmp, file)
    if (片tmp && 片正式) {
      try { fs.renameSync(片tmp, 片正式); try { audit桥?.('板容量真自动归档', '已归档→' + 片正式) } catch { /* 审计失败不影响 */ } } catch (e2) { try { audit桥?.('板容量真自动归档', '临时片改名失败·已保留：' + 片tmp + '（' + (e2?.message ?? String(e2)) + '）') } catch { /* 审计失败不影响 */ } }
    }
    if (板告警字节 !== null) {
      try { audit桥?.('板容量告警', '任务板写后 ' + 板告警字节 + ' 字节（≥5000 警示·<8000 放行·剩余 ' + (板闸字节() - 板告警字节) + ' 字节）：' + file) } catch { /* 审计失败不影响写板 */ }
    }
  } catch (e) {
    try { fs.unlinkSync(tmp) } catch { /* 临时文件清理失败忽略 */ }
    if (片tmp) { try { fs.unlinkSync(片tmp); try { audit桥?.('板容量真自动归档', '板写失败·临时片已删·板与归档均未变更：' + 片tmp + '（' + (e?.message ?? String(e)) + '）') } catch { /* 审计失败不影响 */ } } catch { /* 临时片清理失败忽略 */ } }
    throw new Error('文件写入失败：' + file + '（' + (e?.message ?? String(e)) + '）。下一步：检查目录是否可写、磁盘是否已满；反复失败请报总指挥。')
  }
}

// 从消息数组里健壮地提取文本（递归兼容所有消息形态：字符串、数组、{text}、{content:'str'}、{content:{text}} ACP 格式）
// 官方形态已核实（0.2.2-rc.1，dsh-llm/lib/types/message.js）：消息＝{role, content:[{type:'text',text}…]}
// I/S8 去重：节点有 text 时不再走 content，防同一文本重复拼接
function extractText(messages) {
  const parts = []
  const walk = (node) => {
    if (node == null) return
    if (typeof node === 'string') {
      parts.push(node)
      return
    }
    if (Array.isArray(node)) {
      node.forEach(walk)
      return
    }
    if (typeof node === 'object') {
      if (typeof node.text === 'string') {
        parts.push(node.text)
        return
      }
      walk(node.content)
    }
  }
  walk(messages)
  return parts.join('\n')
}

// ⑥ 扫板补投降级通道用：零依赖自构造官方形态用户消息（不 import 官方包，保持插件零依赖）。
// 形态按官方 createMessage 对齐（dsh-llm/lib/types/message.js L33-58：深冻结＋随机 id＋role:'user'）；
// source 用 {kind:'user'}（typert.host.js L495-496 的 MessageSourceMap 无插件自定义 kind）。
// 官方活例：dsh-schedule/lib/index.js L1381-1403 构造消息后 agent.followup(message) 唤醒目标窗口。
// 待核实：官方 id 是品牌字符串（brandString），这里用普通随机串，真实环境投递待复证（见改动说明待核实清单）。
function makeUserMessage(text) {
  return Object.freeze({
    id: randomUUID(),
    role: 'user',
    content: Object.freeze([Object.freeze({ type: 'text', text })]),
    source: Object.freeze({ kind: 'user' })
  })
}

// ⑦：进程启动标识（模块加载时求值一次＝每次宿主进程重启换新值）。
// 只用于扫板留痕区分「哪次重启触发的扫板」，不含身份/凭据，也不参与任何路由或判等。
const bootId = randomUUID()

// 时间戳（E/D：full 带秒供通知留证与 T0/T2 计时；file 带秒防会议文件撞名）
function stamp() {
  const now = new Date()
  const pad = n => String(n).padStart(2, '0')
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
  const time = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`
  return {
    full: date + ' ' + time,
    file: `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`,
    ymd: `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`
  }
}

// F 统一错误处理：工具 execute 任何异常都转成可读中文（发生了什么＋下一步怎么办），不裸抛
function guard(fn) {
  return async (args, exec) => {
    try {
      return await fn(args, exec)
    } catch (e) {
      return '🐟 操作失败：' + (e?.message ?? String(e)) + '\n下一步：重试一次；仍失败就把这条报错发给总指挥，让她判断。'
    }
  }
}

// F/G8 配置形状校验：members 必须是非空数组、taskBoardPath 必须是非空字符串、
// C memberId 必须存在且唯一（手写稳定字符串，重复会断身份锁，直接报错）
// ① openingPrompt 可选（自定义开场提示词），有则必须是字符串
// 新-3（FP-14）：补 name 唯一＋name 格式（禁空格/｜/控制字符，防 assigneeOf 归属截断）＋
//   canAssign 至多一位（防第二总指挥被 MindMap 过滤隐身）；与 edit_member 运行时查重口径统一
function validateTeam(team, file) {
  if (!team || typeof team !== 'object' || Array.isArray(team)) {
    return '🐟 团队配置内容不是一个对象：' + file + '\n下一步：检查该 JSON 文件内容是否被改坏，必要时对照 README 示例修复。'
  }
  if (!Array.isArray(team.members) || team.members.length === 0) {
    return '🐟 团队配置缺少 members 数组（或为空）：' + file + '\n下一步：在配置里补上成员列表（每个成员含 memberId/name/role）。'
  }
  if (typeof team.taskBoardPath !== 'string' || !team.taskBoardPath) {
    return '🐟 团队配置缺少 taskBoardPath（任务板路径）：' + file + '\n下一步：补上任务板的完整路径。任务板是团队唯一账本，必须有。'
  }
  // 批10 团标记验证（鱼大裁①）：启团无标记拒启（首启迁移在 loadTeam 已补·此处兜底拒）
  if (typeof team.teamTag !== 'string' || !team.teamTag.trim()) {
    return '🐟 团队配置缺少 teamTag（团标记）：' + file + '\n下一步：给团队 JSON 加 teamTag 字段（任意非空串），或走建团向导自动生成。'
  }
  const ids = new Set()
  const names = new Set()
  let leaderCount = 0
  for (const m of team.members) {
    if (!m || typeof m.name !== 'string' || !m.name) {
      return '🐟 团队配置里有成员缺少 name（名字）：' + file + '\n下一步：给每个成员补上名字。'
    }
    // 新-3：名字禁空格/｜/控制字符——板面块头按「｜ @名字 ｜」分列、assigneeOf 正则遇空格/｜截断归属
    if (/[\s｜\x00-\x1f\x7f]/.test(m.name)) {
      return '🐟 成员名字「' + m.name + '」含非法字符（空格、｜ 或控制字符）：' + file + '\n下一步：名字改成不含空格/｜/控制字符的连续串（如 张三），否则派单归属会被截断串卡。'
    }
    // 新-3：名字唯一——重名会让 findMember 只认第一个、身份串卡（与 edit_member 新增/改名查重同口径）
    if (names.has(m.name)) {
      return '🐟 团队配置里成员名字重复：「' + m.name + '」，重名会串身份：' + file + '\n下一步：把重复的名字改成不同的值（memberId 也要各不相同）。'
    }
    names.add(m.name)
    if (typeof m.memberId !== 'string' || !m.memberId) {
      return '🐟 成员「' + m.name + '」缺少 memberId（稳定标识）：' + file + '\n下一步：给该成员补一个手写拼音串（如 duizhang），定了就不要改——改 id 等于断身份锁。'
    }
    if (ids.has(m.memberId)) {
      return '🐟 团队配置里 memberId 重复：「' + m.memberId + '」（成员「' + m.name + '」）。memberId 必须唯一，重复会串身份。\n下一步：把重复的 memberId 改成不同的值。'
    }
    ids.add(m.memberId)
    // 新-3：统计总指挥（canAssign:true）——至多一位，多了第二总指挥会被面板思维导图过滤隐身
    if (m.canAssign === true) leaderCount++
    if (m.openingPrompt !== undefined && typeof m.openingPrompt !== 'string') {
      return '🐟 成员「' + m.name + '」的 openingPrompt 必须是字符串（自定义开场提示词，可选）。\n下一步：改成字符串，或删掉这个字段。'
    }
  }
  if (leaderCount > 1) {
    return '🐟 团队配置里有 ' + leaderCount + ' 位总指挥（canAssign:true）：' + file + '\n下一步：总指挥至多一位，请把多余的 canAssign 改成 false（指挥是结构位，多了会在面板隐身、派单线混乱）。'
  }
  return null
}

// 新-1（FP-14）：板面写入净化统一——与 content/receipt 同套（换行压成空格），
// 防含换行的 title/status/assignee 损坏工单块结构（findOrderBlock 按「### 」分行）甚至注入伪造块头。
function sanitizeBoardField(s) {
  return String(s).replace(/\n+/g, ' ')
}
// 块头字段（title/assignee）额外禁｜：块头按「｜」分列，｜会错位分列、截断 assigneeOf 归属。
function sanitizeBoardHeaderField(s) {
  return String(s).replace(/\n+/g, ' ').replace(/｜/g, ' ')
}

// ②（FP-26）：工单状态枚举一次定全。渲染字面量与现码逐字一致＝零断言影响（八套基线的状态行断言按现字面量写死）。
// 「已认领/进行中」在现码同渲染「⏳ 进行中（已认领）」；「待派」＝旧式块无状态行形态（枚举定全预留）；
// 「🗑 已删除」只定枚举值——墓碑语义（块保留、状态行标🗑）留④实现，本单不实现墓碑渲染。
// 新值入枚举前先评估既有断言（v0.3.0 组1④ 等按字面量断言状态行）。
const ORDER_STATUSES = {
  PENDING: '待派',
  DISPATCHED: '⏳ 进行中',
  CLAIMED: '⏳ 进行中（已认领）',
  IN_PROGRESS: '⏳ 进行中（已认领）',
  COMPLETED: '✅ 已完成',
  BLOCKED: '⚠️ 受阻',
  FAILED: '❌ 失败',
  DELETED: '🗑 已删除'
}

// 令011 第2步⑤：副本恢复演练用还原函数（纲12.3 b237）。逐件还原＋读回指纹比对，返回逐项比较结果。
// 硬保护：目标目录等于运行中的真实鱼塘目录时一律拒绝——真实板与唯一备份绝不用于破坏演练。
export function restoreGroup(代目录, 目标root, opts = {}) {
  const 拒绝 = 原因 => ({ ok: false, 原因, 逐项: [] })
  if (!代目录 || !目标root) return 拒绝('缺代目录或目标目录')
  if (opts.真实root && path.resolve(目标root) === path.resolve(opts.真实root) && opts.允许真实还原 !== true) {
    return 拒绝('拒绝还原到运行中的真实鱼塘目录（副本演练请指向沙盒副本目录）')
  }
  let 清单 = null
  try { 清单 = JSON.parse(fs.readFileSync(path.join(代目录, '备份清单.json'), 'utf8')) } catch (e) {
    return 拒绝('备份清单读不到或不是合法 JSON：' + (e?.message ?? String(e)))
  }
  const 逐项 = []
  for (const 件 of 清单.件 ?? []) {
    const 靶 = path.join(目标root, 件.相对路径)
    const 项 = { 相对路径: 件.相对路径, 期望md5: 件.md5, 实得md5: null, 一致: false }
    try {
      fs.mkdirSync(path.dirname(靶), { recursive: true })
      fs.copyFileSync(path.join(代目录, 件.相对路径), 靶)
      const b = fs.readFileSync(靶)
      项.实得md5 = createHash('md5').update(b).digest('hex').slice(0, 8)
      项.字节符 = b.length === 件.B
      项.一致 = 项.实得md5 === 件.md5 && 项.字节符
    } catch (e) { 项.错 = e?.message ?? String(e) }
    逐项.push(项)
  }
  return { ok: 逐项.length > 0 && 逐项.every(x => x.一致), 件数: 逐项.length, 不符: 逐项.filter(x => !x.一致).map(x => x.相对路径), 逐项 }
}

// ============ 插件主体 ============

export function apply(ctx, config = {}) {
  // 批10 冷生效读取点清单（判据20settings优先级落点）：下列配置全部 apply 启动时读一次（冷）；运行期不改不热重载——
  //   pondRoot/teamsDir/activeTeam/scanDelaySeconds/scanIntervalMinutes/scanCooldownMinutes/scanGraceMinutes/scanRepostLimit/autoArchiveMode/boardLimitBytes。
  //   切团＝写 teamsDir/当前团.json（批19 指针迁注册区）；当前团取() 优先读该件·兜底 config.activeTeam（批19 双位：新位优先→老位兜底→config）＋invalidateTeamCache＝显式重载（冷生效·不自动热）。
  // 路径兜底：配置缺失时兜底到通用默认目录/团队（os.homedir 自动适配用户名）；自定义团可在用户 profile 加 fish-pond config override
  // P0-4 批12：默认 config 清空（发布形态不写测试机路径）；未配 config 即默认池（G7 无团写拒＋引导建团）。
  // R1（P1-008）：空配置时兜底通用默认目录（os.homedir 适配用户名·不写死测试机路径），首启无团队时建团才有落点。
  const pondRoot = config.pondRoot || path.join(os.homedir(), 'Desktop', '鱼塘')
  const teamsDir = config.teamsDir || (pondRoot ? path.join(pondRoot, '团队配置') : '')
  const activeTeam = config.activeTeam || ''
  // P0-2（V3步5）：默认池归属确认标志——探测复用 config 现状（不重复造、不硬拦、不自动切换）；走默认池时经 hints 通道注入确认话术（panelState.teamHint）。
  const 默认池 = !config.activeTeam || String(config.activeTeam).trim() === ''
  // ⑥ 扫板补投参数（可在 cordis.patch.yml 的 config 里调）：
  //   scanDelaySeconds：重启后延迟多少秒自动扫板（等窗口装好；<=0 关闭重启扫板）
  //   scanIntervalMinutes：定时扫板间隔分钟（0=关闭定时；依赖官方 timer 服务，缺失时静默降级）
  //   scanCooldownMinutes：同一工单补投冷却分钟（冷却期内不重复补投，幂等闸）
  //   scanGraceMinutes：宽限期分钟（FP-28 ⑥：最近状态变更起算，宽限内不补投——与冷却分设）
  //   scanRepostLimit：同一工单补投次数上限（FP-28 ⑥：达上限工单级静音，防轰炸）
  const scanDelaySeconds = Number.isFinite(config.scanDelaySeconds) ? config.scanDelaySeconds : 30
  const scanIntervalMinutes = Number.isFinite(config.scanIntervalMinutes) ? config.scanIntervalMinutes : 10
  const scanCooldownMinutes = Number.isFinite(config.scanCooldownMinutes) ? config.scanCooldownMinutes : 10
  const scanGraceMinutes = Number.isFinite(config.scanGraceMinutes) ? config.scanGraceMinutes : 10
  const scanRepostLimit = Number.isFinite(config.scanRepostLimit) ? config.scanRepostLimit : 3
  const autoScanRetry = (onText, offText) => (scanDelaySeconds > 0 || scanIntervalMinutes > 0 ? onText : offText) // P1-b 话术条件化：两键皆0＝自动扫板关闭（只选话术·不参与任何判定分支）
  // ---- 团队配置读取（10 秒缓存＋形状校验；编辑工具保存后主动失效，保存即生效） ----
  let teamCache = null
  let teamCacheAt = 0

  // P2-2：向 writeText 层板容量闸提供任务板路径（模块顶层闸口→函数内 loadTeam 的桥）。安全失败返回 null＝容量闸静默跳过。
  // 批22（10号·0.8.6 分叉收口）：板路径分叉（存量团档 taskBoardPath 错指插件板内副本·07号档案团样例）已由存量板路修正脚本收口——本取板点只读当前团团档 taskBoardPath，校验/修正行为见判据核16。
  板路径取 = () => { try { const t = loadTeam(); return t && !t.error && typeof t.taskBoardPath === 'string' ? path.resolve(t.taskBoardPath) : null } catch { return null } }
  // P2-3：向 writeText 层板闸提供插件配置（autoArchiveMode/boardLimitBytes 两键）。安全失败返回空对象＝取默认值。
  // 批2收尾项2：配置逐键合并默认——局部 override 安全（profile 只写部分键时缺省键由插件默认补齐；cordis 层 config 整体替换语义不变）。
  配置桥 = () => { try { return { autoArchiveMode: 'shadow', boardLimitBytes: 8000, ...(config ?? {}) } } catch { return { autoArchiveMode: 'shadow', boardLimitBytes: 8000 } } }
  // P2-3 批2整改：影子通知收件人动态化＝总指挥真名（配置 canAssign 成员），失败兜底总指挥。
  通知收件人桥 = () => { try { return leaderName() ?? '总指挥' } catch { return '总指挥' } }

  function invalidateTeamCache() {
    teamCache = null
    teamCacheAt = 0
  }

  // 批19（27v2 三.1）：当前团指针件迁注册区 teamsDir/当前团.json（写只写新位）；读双位兜底＝新位优先→老位(pondRoot/状态/当前团.json 零迁移)→config.activeTeam。
  function 当前团件() { return teamsDir ? path.join(teamsDir, '当前团.json') : '' }
  function 当前团老件() { return pondRoot ? path.join(pondRoot, '状态', '当前团.json') : '' }
  function 当前团取() {
    const 新件 = 当前团件()
    if (新件) { try { const v = JSON.parse(fs.readFileSync(新件, 'utf8')); if (v && typeof v.activeTeam === 'string' && v.activeTeam.trim()) return v.activeTeam.trim() } catch { /* 无新位件→读老位 */ } }
    const 老件 = 当前团老件()
    if (老件) { try { const v = JSON.parse(fs.readFileSync(老件, 'utf8')); if (v && typeof v.activeTeam === 'string' && v.activeTeam.trim()) return v.activeTeam.trim() } catch { /* 老位也无→兜底 */ } }
    return activeTeam
  }
  // 批19（27v2 三.1/三.2 三层基准）：团根＝当前团档 teamRoot 判空（trim）回退全局 pondRoot——老团无字段零迁移；经 loadTeam 自动入缓存。
  function 团根取() { try { const t = loadTeam(); if (t && !t.error) { const r = String(t.teamRoot || '').trim(); if (r) return path.resolve(r) } } catch { /* 团档不可得→回退 */ } return path.resolve(pondRoot) }
  // 批20（29号·项3）：跨团审计写入闸——枚举 teamsDir 下全部已建团档的 teamRoot（非空才收），绝 落在「任一已建团团根内白名单目录」即过闸。
  // 用途＝切团「切入审计」须写目标团根（当前团根判定盖不到）；无 teamRoot 团根即全局根（pondRoot·已在当前团根分支覆盖）不入集。
  // 缓存10秒与 loadTeam 同频；只读团档无副作用。
  let 团根集缓存 = null
  let 团根集缓存刻 = 0
  function 团根集() {
    const now = Date.now()
    if (团根集缓存 && now - 团根集缓存刻 < 10000) return 团根集缓存
    const 集 = []
    if (teamsDir) {
      try {
        for (const f of fs.readdirSync(teamsDir)) {
          if (!f.endsWith('.json') || f === '当前团.json') continue
          try {
            const t = JSON.parse(fs.readFileSync(path.join(teamsDir, f), 'utf8'))
            if (t && typeof t.teamRoot === 'string' && t.teamRoot.trim()) 集.push(path.resolve(t.teamRoot))
          } catch { /* 跳过不可读团档 */ }
        }
      } catch { /* teamsDir 不可读→空集 */ }
    }
    团根集缓存 = 集
    团根集缓存刻 = now
    return 集
  }
  // 批19（27v2 三.3）：墙内校验双层闸——注册位（teamsDir 下团队 JSON 与当前团指针件）＋数据位（团根内白名单目录＋团档明示路径）。
  const 白名单目录 = ['任务板', '会议室', '会议', '状态', '归档', '备份', '自检', '导出']
  function 墙内校验(file) {
    const 绝 = path.resolve(String(file))
    if (teamsDir && 墙内校验真(绝, teamsDir)) {
      const rel = path.relative(path.resolve(teamsDir), 绝)
      if (rel === '当前团.json' || (rel.endsWith('.json') && !rel.includes(path.sep))) return true
    }
    const 根 = 团根取()
    if (墙内校验真(绝, 根)) {
      const rel = path.relative(根, 绝)
      if (白名单目录.includes(rel.split(path.sep)[0])) return true
    }
    // 批20（29号·项3）：跨团根判定只放行「状态」目录（切入审计落目标团根用）；板/会议等读路径仍只认当前团（跨团板读照旧拒）。
    // 批21（09号·P1-003 甲兜底）：根集并入全局根 pondRoot——切「无 teamRoot 历史团」时目标根回退全局根，当前团根分支盖不到（指针未写仍判旧团）、团根集又不含无根团，致切入审计被拒（fail-closed）；并入后仍仅「状态」目录放行。
    for (const 他根 of 团根集().concat([path.resolve(pondRoot)])) {
      if (他根 === 根) continue
      if (墙内校验真(绝, 他根)) {
        const rel = path.relative(他根, 绝)
        if (rel.split(path.sep)[0] === '状态') return true
      }
    }
    if (!墙内校验真(绝, 根)) return false
    const t = loadTeam()
    if (t && !t.error) {
      if (typeof t.taskBoardPath === 'string' && t.taskBoardPath.trim() && 绝 === path.resolve(t.taskBoardPath)) return true
      if (typeof t.meetingsDir === 'string' && t.meetingsDir.trim() && 墙内校验真(绝, t.meetingsDir)) return true
    }
    return false
  }
  function 默认池拦截() { return 默认池拦截真(loadTeam()) }
  // 批20（29号·项1）：统一板读闸——当前团板读一律走此函数（loadTeam→墙内校验→readText），跨团/墙外路径统一拒读话术（含路径＋下一步）。
  // 返回 {error} 或 {文本}；调用点拿到 error 必须立即返回/走拒读分支（不静默吞）。
  function 板读(目标板路径) {
    const team = loadTeam()
    if (team?.error) return { error: team.error }
    const 绝 = path.resolve(String(目标板路径 || team.taskBoardPath))
    if (!墙内校验(绝)) {
      return { error: '🐟 板读被拒（跨团/墙外路径）：' + 绝 + '\n下一步：报总指挥核对团队配置（taskBoardPath／teamRoot 归属），或切回本团。' }
    }
    return { 文本: readText(绝) }
  }
  function loadTeam() {
    const now = Date.now()
    if (teamCache && now - teamCacheAt < 10000) return teamCache
    const file = path.join(teamsDir, 当前团取() + '.json')
    let team
    try {
      team = JSON.parse(fs.readFileSync(file, 'utf8'))
    } catch (e) {
      return { error: '🐟 团队配置读取失败：' + (e?.message ?? String(e)) + '\n文件：' + file + '\n下一步：检查该文件是否存在、JSON 格式是否正确；路径不对就改插件配置（cordis.patch.yml）里的 pondRoot/teamsDir/activeTeam（activeTeam＝当前干活的团），改完重启 DSH。' }
    }
    // 批10 首启迁移（鱼大裁③）：团队 JSON 缺 teamTag 时自动补标记＋对账记审计（无旧格式团则首启检测为空→不写盘）。
    if (team && typeof team === 'object' && !Array.isArray(team) && (typeof team.teamTag !== 'string' || !team.teamTag.trim())) {
      try {
        const 补 = { ...team, teamTag: '团-' + 当前团取() }
        const tmp = path.join(path.dirname(file), '.tmp-' + path.basename(file) + '-' + process.pid + '-' + Date.now())
        fs.writeFileSync(tmp, JSON.stringify(补, null, 2), 'utf8'); fs.renameSync(tmp, file)
        team = 补
        audit桥?.('批10首启迁移', '团队配置补团标记 teamTag=' + 补.teamTag + '（迁移对账：迁移前无标记→迁移后已补·键数+' + (Object.keys(补).length - Object.keys(team).length + 1) + '）')
      } catch (e) {
        return { error: '🐟 团队配置补团标记失败（首启迁移）：' + (e?.message ?? String(e)) + '\n文件：' + file + '\n下一步：手动给团队 JSON 加 teamTag 字段（任意非空串）再重启。' }
      }
    }
    const shapeError = validateTeam(team, file)
    if (shapeError) return { error: shapeError }
    teamCache = team
    teamCacheAt = now
    return team
  }

  function findMember(team, name) {
    if (!team || !Array.isArray(team.members)) return null
    return team.members.find(m => m && m.name === name) ?? null
  }

  // B 锁定判定以 memberId 为准（改名不断锁）：按稳定 id 查成员
  function findMemberById(team, id) {
    if (!team || !Array.isArray(team.members) || !id) return null
    return team.members.find(m => m && m.memberId === id) ?? null
  }

  // ⑨ 留痕三要素校验（FP-22）：成员名在团（∈成员卡）＋时刻可解析＋正文非空（trim 后非空）。
  // 统一做在 sanitize 层：回执/派单通知板行（writeReceipt／assignTask 两处消费点）共用 guardTraceWrite 三要素闸；
  // 发言写回（appendMemberSpeech）走 writeText 层 U+FFFD＋base 闸·三要素由搬运检测侧自核落实（W16·红线3 双层守）；板行类插件自产由 writeText 兜底（见下两行）。任何工具不得另起炉灶。返回 null＝通过；否则返回拒绝原因话术。
  // 注：板行类内容（派单通知/回执通知板行/审计行）为插件自产、名字与时刻内建，U+FFFD 已由
  // writeText 层闸口兜底，不在此重复挂（统一性由 writeText 唯一闸口保证）。
  function guardTraceWrite(team, name, at, body) {
    // U+FFFD 前置：留痕入口直接给准话术（「回执被拒/派单被拒」）；其他非留痕路径由 writeText 层闸口兜底。
    if (typeof body === 'string' && body.includes('\uFFFD')) return '内容含乱码替换字符 U+FFFD'
    if (!team || !name || !findMember(team, name)) return '成员名不在团队里'
    if (typeof at !== 'string' || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(at)) return '时刻不可解析'
    if (typeof body !== 'string' || !body.trim()) return '正文为空'
    return null
  }

  // ④ 多团队：列出配置目录里全部团队名（报到口令带团名识别用；读不到目录时兜底只有活跃团）
  // 批23（20号·F1）：团队名白名单判定——剥后缀后须非保留名（当前团.json＝指针件非团档）、无路径分隔符、非隐藏件。
  function isTeamName(名) {
    if (typeof 名 !== 'string' || !名 || 名.startsWith('.')) return false
    if (/[\\/]/.test(名)) return false
    return 名 !== '当前团'
  }
  function allTeamNames() {
    try {
      return fs.readdirSync(teamsDir).filter(f => f.endsWith('.json')).map(f => f.slice(0, -5)).filter(isTeamName)
    } catch {
      return [activeTeam].filter(isTeamName)
    }
  }

  // ---- 身份持久化（按团隔离：pondRoot/状态/<团队名>/窗口身份.json） ----
  // 令K1c 甲路编号当钥匙（锚038/L204）：落盘键＝窗口会话编号 header.id（每窗唯一·磁盘持久·K1b重启19/0证）；
  //   新格式 { header.id: { memberId, name, locked: true, targetName } }。键唯一后公共名窗（lead）亦可安全落盘恢复（免报到）。
  //   header.id 缺失→不落盘不恢复（内存态防串台守卫）；旧格式（值为名字符串）一律不读不兼容不迁移（FP-11 设计决策）。
  //   路由（甲路）仍按 isUniqueWindowTarget 区分公共名/唯一名，与落盘键解耦（resolveName 按名字寻址不依赖键）。
  // ④ 换团语义：改 activeTeam＋重启→新团重新报到，旧团身份不迁移（各团身份文件天然隔离）
  function identityFile() {
    return path.join(团根取(), '状态', 当前团取(), '窗口身份.json')
  }

  function loadIdentities() {
    try {
      const raw = JSON.parse(fs.readFileSync(identityFile(), 'utf8'))
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
      return raw
    } catch {
      return {}
    }
  }

  // 路由（甲路）谓词：判定窗口目标名是否「唯一名窗」（teammate）。公共名（空／字面 lead／官方 role=lead）＝独立窗，走 followup 直送。
  // 令K1c 起本谓词只管路由分流（名单/requireOwnLine/独立窗直送），不再决定落盘——落盘改按 windowKey(header.id) 唯一键（见 saveIdentity）。
  function isUniqueWindowTarget(targetName, membership) {
    if (!targetName) return false
    if (targetName === 'lead') return false
    if (membership?.role === 'lead') return false
    return true
  }

  // 令K1c 甲路编号当钥匙：窗口会话编号（每窗唯一·磁盘持久）。header.id 缺失→null⇒不落盘不恢复（内存态防串台）。
  function windowKey(agent) {
    return agent?.session?.header?.id ?? null
  }

  function probeIdentityFile() {
    const f = identityFile()
    let raw
    try { raw = fs.readFileSync(f, 'utf8') }
    catch (e) {
      if (e && e.code === 'ENOENT') return { status: 'absent', data: {}, raw: null }
      return { status: 'readfail', data: null, raw: null }
    }
    if (raw === '') return { status: 'empty', data: {}, raw: '' }
    try {
      const p = JSON.parse(raw)
      if (!p || typeof p !== 'object' || Array.isArray(p)) return { status: 'corrupt', data: null, raw }
      return { status: 'ok', data: p, raw }
    } catch { return { status: 'corrupt', data: null, raw } }
  }

  function saveIdentity(key, member, targetName) {
    // 令K1c 纵深防御：唯一落盘出口统一守卫，header.id 缺失绝不写盘（键不唯一即不落盘·防串台；即使新增调用方忘守卫也不串）
    if (!key) return
    const probe = probeIdentityFile()
    if (probe.status === 'corrupt' || probe.status === 'readfail') {
      const reason = probe.status === 'corrupt' ? '身份盘文件损坏（JSON解析失败或非对象）' : '身份盘读取失败（被占用或权限IO错误）'
      auditSafe('身份拒写', '窗口：' + key + ' ｜ ' + reason + ' ｜ 保守放弃写入·原表一字未动')
      const guide = probe.status === 'corrupt' ? '记录窗口身份的文件内容坏了，读不出完整名册' : '记录窗口身份的文件暂时打不开，可能被别的程序占用或没有权限'
      return { rejected: true, hint: '🐟 身份未保存：' + guide + '。为了不弄丢其他窗口的身份，这次没有写入，原文件一个字都没动。\n下一步：请检查修复 状态/' + activeTeam + '/窗口身份.json，修好后在本窗重新发一句「' + member.name + ' 报到」。本轮还能正常干活，重启后需要重新报到。' }
    }
    const 退避 = ms => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) }
    const baseOf = pr => pr.status === 'absent' ? ABSENT : (pr.status === 'empty' ? '' : pr.raw)
    let pr = probe
    for (let attempt = 1; attempt <= 3; attempt++) {
      if (pr.status === 'corrupt' || pr.status === 'readfail') {
        const reason = pr.status === 'corrupt' ? '身份盘文件损坏（JSON解析失败或非对象）' : '身份盘读取失败（被占用或权限IO错误）'
        auditSafe('身份拒写', '窗口：' + key + ' ｜ ' + reason + ' ｜ 保守放弃写入·原表一字未动')
        const guide = pr.status === 'corrupt' ? '记录窗口身份的文件内容坏了，读不出完整名册' : '记录窗口身份的文件暂时打不开，可能被别的程序占用或没有权限'
        return { rejected: true, hint: '🐟 身份未保存：' + guide + '。为了不弄丢其他窗口的身份，这次没有写入，原文件一个字都没动。\n下一步：请检查修复 状态/' + activeTeam + '/窗口身份.json，修好后在本窗重新发一句「' + member.name + ' 报到」。本轮还能正常干活，重启后需要重新报到。' }
      }
      try {
        const all = pr.data
        all[key] = { memberId: member.memberId, name: member.name, locked: true, targetName }
        writeText(identityFile(), JSON.stringify(all, null, 2), baseOf(pr))
        try { selfCheck('身份写后') } catch {}
        return
      } catch (e) {
        const msg = e?.message ?? String(e)
        if (msg.startsWith('写入冲突')) {
          if (attempt < 3) { 退避(attempt === 1 ? 30 : 60); pr = probeIdentityFile(); continue }
          auditSafe('身份拒写', '窗口：' + key + ' ｜ 并发冲突重试耗尽（上限3次）｜ 原表一字未动')
          return { rejected: true, hint: '🐟 身份未保存：另一个窗口正在同时改身份盘，我连试几次都被挡回。原文件一个字都没动（是没写进去，不是被覆盖）。\n下一步：等那个窗口停下来，再在本窗重新发一句「' + member.name + ' 报到」。本轮还能正常干活，重启后需要重新报到。' }
        }
        if (msg.startsWith('写入被拒：文件已被删除')) {
          auditSafe('身份拒写', '窗口：' + key + ' ｜ 身份盘文件已被删除 ｜ 保守放弃写入·不重试')
          return { rejected: true, hint: '🐟 身份未保存：我准备写的时候，身份盘文件已经不在了（可能被删或被移走）。为免覆盖别人的记录，这次我没写。\n下一步：先别重试，告诉大姐。本轮还能正常干活，重启后需要重新报到。' }
        }
        // 持久化失败不阻断报到（最多下次重启再报到一次），但留日志可排查，不再静默吞掉
        console.error('[fish-pond] 身份持久化失败（不影响本轮报到，重启后需重新报到）：' + msg)
        return
      }
    }
  }

  // ① 用户级重置用：按窗口会话编号（header.id 唯一键）定向删单条持久化身份，返回旧值（供审计留痕）。
  //   令AT reset 一致性收尾：旧版经值 targetName 反查删「全部」匹配键⇒公共名 lead 多窗共值必误清他窗（过度保守故拒）；
  //   改按唯一键单删⇒只清本窗、不误清他窗（绝不串台）。key 缺失（header.id 无）⇒无持久化可删，返 null 只清内存。
  function clearIdentity(key) {
    if (!key) return null
    const pr = probeIdentityFile()
    if (pr.status === 'corrupt' || pr.status === 'readfail') {
      auditSafe('身份让渡失败', '窗口：' + key + ' ｜ 身份盘读取失败或损坏 ｜ 旧键未能从盘上删掉·内存已让渡·禁按空表写')
      return null
    }
    const all = pr.data
    if (!(key in all)) return null
    const old = all[key]
    delete all[key]
    const base = pr.status === 'absent' ? ABSENT : (pr.status === 'empty' ? '' : pr.raw)
    try {
      writeText(identityFile(), JSON.stringify(all, null, 2), base)
    } catch (e) {
      auditSafe('身份让渡失败', '窗口：' + key + ' ｜ ' + (e?.message ?? String(e)) + ' ｜ 旧键未能从盘上删掉·内存已让渡')
      return null
    }
    return old
  }

  // 令034/036/039 跨窗独占接管（修法②·锚241校准）：同 memberId 窗（含公共名 lead）只留本窗，老窗内存 identity=null＋盘键标失效 locked=false＋supersededBy 不删键·不 dispose。
  //   覆盖公共名窗（删 isUniqueWindowTarget 过滤）；memberId 不同不误清；离线同 memberId 老键亦标失效（T1）。返回被让渡窗 targetName 列表（供新窗来源提示具名）。
  function takeoverOtherWindows(member, selfAgent) {
    const taken = []
    const selfWk = windowKey(selfAgent)
    for (const [agent, rec] of installed.entries()) {
      if (agent === selfAgent) continue
      const team0 = loadTeam(); const 板文0 = team0 && !team0.error ? (((板读(team0.taskBoardPath) || {}).文本) || '') : '';
      const 忙窗 = !!rec.state.identity?.name && 板文0.split('### 📋').slice(1).some(bl => new RegExp('^- 认领人：' + escapeRegExp(rec.state.identity?.name ?? '') + '$', 'm').test(bl) && (bl.match(/^- 状态：(.*)$/m)?.[1] ?? '').trim().startsWith('⏳ 进行中')); // 锚241 T2 认领人字段口径保留＋批318观察1：改整行精确＋首个状态行整句未闭环＋去split首段（防旧批打回文本与跨段污染·块级includes作废）
      const recWk = windowKey(agent)
      const memId = rec.state.identity?.memberId ?? (recWk ? loadIdentities()[recWk]?.memberId : null)
      if (memId !== member.memberId) continue
      taken.push(rec.state.targetName)
      rec.state.identity = null
      rec.state.memberDeletedHint = null
      rec.state.takeoverHint = '身份已让给新窗，如需接回请在本窗重新报到' + (忙窗 ? '；你在干的单已交接新窗·请停手读板' : '') // 锚249②加「；」分隔（提示串变契约单列）
      if (recWk) {
        const pr = probeIdentityFile()
        if (pr.status === 'ok' || pr.status === 'empty') {
          const all0 = pr.data
          if (all0[recWk]) {
            if (all0[recWk].locked !== false) { all0[recWk].locked = false; all0[recWk].supersededBy = selfWk } // E-A62：已失效键跳过再标保首次指向（与 L521 离线路径同款守卫）
            try { writeText(identityFile(), JSON.stringify(all0, null, 2), pr.raw) } catch (e) { rec.state.takeoverHint = '🐟 身份让渡没完成：身份盘写入被拒或失败（' + (e?.message ?? String(e)) + '）。本轮老窗已不再认领，但盘上旧键未标失效；重启后若两窗都认同一人，在老窗重新报到即可归位。请告诉大姐。' }
          }
        } else { rec.state.takeoverHint = '🐟 身份让渡没完成：身份盘这会儿读不出来（可能损坏或被占用），老窗的旧身份没能标失效。本轮老窗已不再认领，但重启后它可能又认回去。\n下一步：重启后若发现两个窗口都认同一人，在老窗重新发一句「' + member.name + ' 报到」即可归位。盘读不出来这件事请告诉大姐。' }
      }
      auditSafe('身份让渡', (盘 => '被清窗：' + (recWk ?? '（未知）') + ' ｜ 成员：' + member.name + '（' + member.memberId + '）' + (忙窗 ? '｜忙窗接管' : '') + (盘 && 盘.locked === false && 盘.supersededBy !== selfWk ? '｜已失效·跳过写盘' : '') + '｜ 触发窗：' + (selfWk ?? '（未知）') + ' ｜ supersededBy：' + (盘?.supersededBy ?? '（未知）') + ' ｜ 跨窗独占')(loadIdentities()[recWk])) // 锚241件6甲＋E-A62附①＋批410改点2：supersededBy 取盘上实际值·增「已失效·跳过写盘」区分标签（修B甲选·保痕不丢）·触发窗字段保留。★本行在L506写盘之后执行，盘上 locked 恒已为 false 不足以判别首次/重复⇒以「locked=false 且 supersededBy≠本次窗」判别 L506 确曾跳过；盘记录一次读取复用免二次IO
    }
    // 锚241 T1：盘上离线同 memberId 老键亦标失效（不删键·合修法②/A4戊·排除本窗与在线已遍历键·重启不复活守卫不动·接回靠重报到整键重建）
    const prOff = probeIdentityFile()
    if (prOff.status === 'ok' || prOff.status === 'empty') {
      const allOff = prOff.data
      const 在线键 = new Set([...installed.keys()].map(ag => windowKey(ag)).filter(Boolean))
      let 改Off = false
      for (const [k, v] of Object.entries(allOff)) {
        if (k === selfWk || 在线键.has(k)) continue
        if (!v || typeof v !== 'object' || v.memberId !== member.memberId || v.locked === false) continue
        allOff[k].locked = false; allOff[k].supersededBy = selfWk; 改Off = true
        auditSafe('身份让渡', '被清窗：' + k + ' ｜ 成员：' + member.name + '（' + member.memberId + '）｜离线老键标失效｜ 触发窗：' + (selfWk ?? '（未知）') + ' ｜ supersededBy：' + (selfWk ?? '（未知）') + ' ｜ 跨窗独占')
      }
      if (改Off) { try { writeText(identityFile(), JSON.stringify(allOff, null, 2), prOff.raw) } catch (e) { auditSafe('身份让渡失败', '离线老键标失效写盘失败：' + (e?.message ?? String(e)) + ' ｜ 触发窗：' + (selfWk ?? '（未知）')) } }
    }
    return taken
  }

  // 令039 新窗让渡来源提示（与报到成功话术并存·禁术语·真实插值·多扇用「其他窗」）。
  function newWindowTakeoverHint(takenNames, member) {
    const src = takenNames.length > 1 ? '其他窗' : (takenNames[0] ? '「' + takenNames[0] + '」' : '另一扇窗')
    return '🐟 报到成功：身份已从' + src + '转到本窗，那扇窗已让位。若你认错了窗，在想用的那扇窗重新发一句「' + member.name + ' 报到」就能转回。'
  }

  // 令AT：reset 定向解析目标窗唯一键（header.id）。唯一名窗按 targetName 首匹配（向后兼容·wk 缺失只清内存）；
  //   公共名 lead 窗须 memberId 消歧——按各扇「当前身份」（内存 ?? 持久[wk]）匹配唯一一扇；离线扫持久值定位键；
  //   多扇命中＝歧义即诚实拒（绝不串台）；无命中诚实告知。返回 {key, rec} 或 {error}。
  function resolveResetTarget(targetName, memberId, unique) {
    const 在线 = []
    for (const [agent, rec] of installed.entries()) {
      if (rec.state.targetName !== targetName) continue
      const wk = windowKey(agent)
      if (unique) return { key: wk, rec }
      const cur = rec.state.identity ?? (wk ? loadIdentities()[wk] : null) ?? null
      if (memberId && cur && cur.memberId === memberId) 在线.push({ key: wk, rec })
    }
    if (在线.length === 1) return 在线[0]
    if (在线.length > 1) return { error: '🐟 公共名窗口「' + targetName + '」有多扇在线独立窗都锁定身份「' + memberId + '」，插件分不清你要重置哪一扇（绝不串台是最高红线）。请核对成员编号后重试。' }
    const all = loadIdentities()
    const 离线 = Object.entries(all).filter(([, v]) => v && typeof v === 'object' && v.targetName === targetName && (unique || (memberId && v.memberId === memberId)))
    if (离线.length === 1) return { key: 离线[0][0], rec: null }
    if (离线.length > 1) return { error: '🐟 公共名窗口「' + targetName + '」有多条持久化身份都匹配「' + memberId + '」，分不清要重置哪一扇（绝不串台）。请核对成员编号后重试。' }
    if (!unique && memberId) return { error: '🐟 找不到公共名窗口「' + targetName + '」中锁定身份「' + memberId + '」的独立窗（在线与持久化都无匹配）。请核对成员编号（以该窗当前报到锁定的身份为准）后重试。' }
    return { key: null, rec: null }
  }

  // I/S6 身份每轮重取：配置热更新（改名/职责/权限）传导到已报到窗口，不用重新报到
  // ① 删成员语义：按 memberId 优先、name 兜底都查不到→返回 null（身份失效，工具暂停）；
  //   配置读不到（team.error）时保留快照，不误伤瞬时故障
  function currentMember(state) {
    if (!state.identity) return null
    const team = loadTeam()
    if (!team || team.error) return state.identity
    return findMemberById(team, state.identity.memberId) ?? findMember(team, state.identity.name) ?? null
  }

  // 批13低偏1修复：身份失效话术分流——currentMember 为 null 时判「跨团」还是「真删」。
  // 跨团＝内存身份 memberId 在其他团队 JSON 里存在（切团后本窗身份属旧团）→话术「你不在当前团·请重新报到」；
  // 真删＝任何团都查不到该 memberId →保留原「成员卡已删除」话术。只读遍历 teamsDir，零写入零副作用。
  function 身份跨团判(身份) {
    if (!身份 || typeof 身份.memberId !== 'string' || !身份.memberId) return { 跨团: false, 名单: [] }
    const 名单 = []
    const 当前 = 当前团取()
    try {
      for (const f of fs.readdirSync(teamsDir)) {
        if (!f.endsWith('.json')) continue
        const 团名 = f.slice(0, -5)
        if (团名 === 当前) continue
        try {
          const t = JSON.parse(fs.readFileSync(path.join(teamsDir, f), 'utf8'))
          if (t && Array.isArray(t.members) && t.members.some(m => m && m.memberId === 身份.memberId)) 名单.push(团名)
        } catch { /* 单团文件读不动＝跳过（不误伤） */ }
      }
    } catch { /* teamsDir 读不动＝按非跨团处理 */ }
    return { 跨团: 名单.length > 0, 名单 }
  }
  // 批22（10号·0.8.6 删除团）：删团判——身份 memberId 落在删团台账「成员：」段＝其团已被删除→话术「你的团已被删除·请重新报到」。
  // 批23（21号·F3）：签名扩窗键——未报到窗无身份时按「窗键：」段（header.id）判；台账行「窗键：」段由删团工具删状态目录前先取落盘。
  // 触发路＝按删团台账逐行查；只读台账·零写入零副作用。
  function 删团判(身份, 窗键) {
    if ((!身份 || typeof 身份.memberId !== 'string' || !身份.memberId) && !窗键) return false
    try {
      const 台账 = path.join(teamsDir, '删团台账.md')
      if (!fs.existsSync(台账)) return false
      const lines = fs.readFileSync(台账, 'utf8').split('\n')
      for (const line of lines) {
        const m = line.match(/成员：([^\n｜]*)/)
        if (身份 && m && m[1].split(',').map(s => s.trim()).filter(Boolean).includes(身份.memberId)) return true
        const k = line.match(/窗键：([^\n]*)$/)
        if (窗键 && k && k[1].split(',').map(s => s.trim()).filter(Boolean).includes(窗键)) return true
      }
    } catch { /* 台账读不动＝按未删团处理（不误伤） */ }
    return false
  }

  // ---- 审计日志（① 用户级操作留痕：重置身份/编辑身份卡/删成员/删工单） ----
  // 追加式，只增不改（指审计记录行；头部注明属元信息·旧文件一次性迁移补注明·见 audit）；审计失败不阻断主操作，但返回警告话术（不假装成功）
  function auditFile() {
    return path.join(团根取(), '状态', 当前团取(), '审计日志.md')
  }

  let 留痕深度 = 0 // 令K1a-1：防自检递归（自检内留痕不再重跑）
const 通道故障 = [] // 令K1a-1：通道失败原因留痕（自检亮红＋审计·禁静默）
function 记通道故障(点, 原因) {
  const 因 = String(原因?.message ?? 原因 ?? '未知原因')
  if (通道故障.some(x => x.点 === 点 && x.原因 === 因)) return
  通道故障.push({ 时刻: stamp().full, 点, 原因: 因 })
  try { audit('通道故障', 点 + '｜' + 因) } catch {}
  留痕深度++
  if (留痕深度 === 1) { try { selfCheck('通道故障') } catch {} } // 令K1a-1：留痕即重跑自检⇒红项真到面板（防递归）
  留痕深度--
}

function audit(action, detail, 团, 根) {
    // 批20（29号·项3）：第四参 根 供跨团审计落目标团根（切团切入审计·目标团 teamRoot 非空传之）；缺省＝团根取()（现行为不变·零回归）
    const file = 团 ? path.join(根 || 团根取(), '状态', 团, '审计日志.md') : auditFile()
    const line = '- ' + stamp().full + ' ｜ ' + action + ' ｜ ' + detail
    const raw = readText(file)
    // F 报到审计（投票⑤乙 3:0·板 L1610/L1632/L1686）：标题注明「本日志不是身份来源·绝不用于恢复」——
    //   身份恢复只读 窗口身份.json（loadIdentities），审计日志.md 从不被读回认身份（写审计无劫持向量·FP-11 功能语义照旧）。
    const NOTICE = '（⚠️ 本日志不是身份来源·绝不用于恢复身份；身份恢复只读 窗口身份.json，身份按窗口会话编号落盘（键唯一·独立窗免报到），header.id 缺失不落盘重启须重新报到）'
    if (raw === null || raw === '') {
      const head = '# 🐟 鱼塘审计日志 · ' + (团 || 当前团取()) + '\n\n（追加式，只增不改；报到／重置身份／编辑身份卡／删成员／删工单等操作都记在这里）\n' + NOTICE + '\n'
      writeText(file, head + line + '\n', ABSENT)
      return
    } else if (!raw.includes('本日志不是身份来源')) {
      // 旧文件头部一次性迁移（F 批2 前生成的审计日志标题无注明行）：在标题行（首行）后补注明·幂等（已含注明绝不重复插）。
      //   只动头部元信息·任何历史记录行原样保留——「追加式只增不改」约束指审计记录行·头部注明是元信息（非记录）。
      let cur = raw
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          const nl = cur.indexOf('\n')
          const mig = nl < 0 ? cur + '\n' + NOTICE + '\n' : cur.slice(0, nl + 1) + NOTICE + '\n' + cur.slice(nl + 1)
          writeText(file, mig.replace(/\n*$/, '\n') + line + '\n', cur)
          return
        } catch (e) {
          const msg = e?.message ?? String(e)
          if (msg.startsWith('写入冲突') && attempt < 3) {
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, attempt === 1 ? 30 : 60)
            cur = readText(file)
            if (cur === null || cur === '' || cur.includes('本日志不是身份来源')) { writeText(file, line + '\n', undefined, true); return }
            continue
          }
          throw e
        }
      }
      return
    }
    writeText(file, line + '\n', undefined, true)
  }

  function auditSafe(action, detail) {
    try {
      audit(action, detail)
      return ''
    } catch (e) {
      return '\n⚠️ 审计留痕失败（操作本身已成功）：' + (e?.message ?? String(e)) + '\n下一步：报总指挥检查状态目录是否可写。'
    }
  }

  // rc.5（批27 清零·首报审计两态）：该团该窗键「首次/补绑」写一行「报到」；已写过则不再写（防重复刷屏）。
  function 首报补绑审计(wk, member, record) {
    if (!wk) return
    try {
      const raw = readText(auditFile()) || ''
      if (raw.split('\n').some(l => l.includes('｜ 报到 ｜') && l.includes('窗键：' + wk))) return
      auditSafe('报到', '窗口：' + (record.state.targetName ?? '（未知）') + ' ｜ 成员：' + member.name + '（' + member.memberId + '）｜ 窗键：' + wk + ' ｜ 首次锁定（补绑·同名幂等）')
    } catch { /* 审计失败不阻断报到 */ }
  }

  // P2-8 身份续用审计：重启后沿用旧身份锁（锁文件 mtime 早于本次启动时刻）→ 启动后首操作时审计一次（不刷新不改归属）。
  let 续用已审 = false
  function 身份续用核() {
    if (续用已审) return
    try {
      const st = fs.statSync(identityFile())
      if (st.mtimeMs < 启动时刻) { 续用已审 = true; auditSafe('身份续用', '身份锁 mtime 早于本次启动时刻（沿用旧锁·锁未刷新）；不改归属不刷新锁·仅审计留痕。锁文件：' + identityFile()) }
    } catch { /* 无身份文件或不可读→无可审 */ }
  }

  // 批2缺陷3修复：审计桥赋值（模块顶层真自动归档/writeText 经 audit桥 落审计行；赋值在本函数体 audit 定义之后执行）。
  audit桥 = audit
  // 批10 写闸桥赋值：默认池拦截＋墙内校验供模块级 writeText 调用（settings自身豁免不在写闸对象内·切团工具写状态件属墙内）。
  写闸桥 = { 默认池拦截, 墙内校验 }

  // 批2缺陷5收尾：启动对账归档/*.tmp——板中首块仍在→清tmp（板未写成功归档未发生）；板中已不在→补改名片正式；正式片已存在→清tmp。不丢块不重复。
  function 对账临时片() {
    try {
      const 板路径 = 板路径取()
      const 归目 = path.join(path.dirname(板路径), '归档')
      if (!fs.existsSync(归目)) return
      const 板全文 = fs.readFileSync(板路径, 'utf8')
      for (const f of fs.readdirSync(归目)) {
        if (!f.endsWith('.tmp')) continue
        const tmp件 = path.join(归目, f)
        const 正式件 = tmp件.slice(0, -4)
        const 体 = fs.readFileSync(tmp件, 'utf8')
        const 首块 = (体.split('\n\n')[0] ?? '').trim()
        if (首块 && 板全文.includes(首块)) {
          try { fs.unlinkSync(tmp件); audit桥?.('归档对账', '板中块仍在·临时片已清理：' + f) } catch { /* 清理失败下轮再试 */ }
        } else if (fs.existsSync(正式件)) {
          try { fs.unlinkSync(tmp件); audit桥?.('归档对账', '正式片已存在·临时片已清理：' + f) } catch { /* 清理失败下轮再试 */ }
        } else {
          try { fs.renameSync(tmp件, 正式件); audit桥?.('归档对账', '补改名片：' + f + '→' + path.basename(正式件)) } catch (e) { try { audit桥?.('归档对账', '补改名失败：' + f + '（' + (e?.message ?? String(e)) + '）') } catch { /* 审计失败不影响 */ } }
        }
      }
    } catch { /* 启动对账失败静默不阻断插件 */ }
  }
  对账临时片()

  // ---- 每个 agent 的安装记录：{ dispose, state } ----
  const installed = new Map()

  // P0 回执通知批：派单锚点——记住每张工单是哪扇总指挥窗派的（orderId→leaderAgent 句柄）。
  // 回执通知优先用派单时记下的句柄 followup 直送，不靠窗口名判等/路由（多独立窗公共名全 'lead' 会恒真/歧义）。
  // 纯内存：窗口关闭/重启即失效→resolveLeaderDelivery 现查兜底；绝不落盘（FP-11：公共名窗身份不落盘不恢复）。
  const leaderAgentByOrder = new Map()

  // ---- 归档判定（单一事实源：只读 workspaceRegistry.archivedSessionIds·绝不写盘） ----
  // 可选注入 workspaceRegistry（与 timer/connection 同款 cordis 写法）：服务就绪才启用归档判定；
  // 缺失（纯命令行/沙盒旧 mock）静默回退现行为——两谓词恒 false/空集·七处过滤自然不生效·736 零适配。
  // L25 硬 inject 不动；注入失败 try/catch 兜底，绝不阻断插件主体。archiveAware 标志经 api 桥暴露给面板（注入可见化）。
  let archiveAware = false
  // 批23（23号·F6）：回退态显式化——未注入/注入失败不静默，回退话术经 api 桥透出（面板状态行＋自检锚同串）
  let 归档回退 = '归档感知回退：本机未注入 workspaceRegistry·以回退态运行'
  let archivedSet = () => null
  try {
    ctx.inject(['workspaceRegistry'], (scope) => {
      const reg = scope.workspaceRegistry
      archivedSet = () => { try { return reg?.archivedSessionIds ?? null } catch { return null } }
      archiveAware = true
      归档回退 = ''
      console.log('[fish-pond] 归档判定已启用（workspaceRegistry 就绪·归档窗派单/开会/复审自动跳过）')
    })
  } catch { /* workspaceRegistry 不可用：回退态运行（归档判定不启用·回退话术已置） */ }

  // 归档集成员判定（兼容数组 includes / Set has·全程防御·id 缺失一律 false）
  function archivedHas(archived, id) {
    if (id === undefined || id === null) return false
    try {
      if (typeof archived.includes === 'function') return archived.includes(id)
      if (typeof archived.has === 'function') return archived.has(id)
    } catch { /* 防御：归档集形态异常一律不滤 */ }
    return false
  }

  // 谓词甲 isAgentArchived：忠实复刻官方 underArchivedSession（archived-session-gate L35-51）——
  // header.id 在归档集→true；origin==='subagent' 沿 parentSession 上溯（visited 防环·fork 不上溯）；
  // parent 句柄取 ctx.sessions.get ?? ctx.agents.get（live 双保险·沙盒 mock 只有 agents 也能跑）；
  // parent 不可得→回退归档集查 parentSession；全程可选链·任何缺失→false。覆盖 installed 内存路（独立窗＋live 小弟窗）。
  function isAgentArchived(agent) {
    const archived = archivedSet()
    if (!archived || !agent) return false
    try {
      let header = agent.session?.header
      if (!header) return false
      const visited = new Set()
      while (header && !visited.has(header.id)) {
        if (archivedHas(archived, header.id)) return true
        visited.add(header.id)
        if (header.origin !== 'subagent' || header.parentSession === undefined) return false
        let parentHeader = null
        const sess = ctx.sessions?.get?.(header.parentSession)
        if (sess && sess.header) parentHeader = sess.header
        else {
          const ag = ctx.agents?.get?.(header.parentSession)
          if (ag && ag.session && ag.session.header) parentHeader = ag.session.header
        }
        if (!parentHeader) return archivedHas(archived, header.parentSession)
        header = parentHeader
      }
      return false
    } catch { return false }
  }

  // 谓词乙 rosterArchivedNames：官方 roster 行自带持久 id（lead 行 id=root.id·teammate 行 id=member.id）·
  // teammate＝root 直接子（tryMembership 结构保证·一跳即根）→归档集查 mate.id || rootId 即完整覆盖
  // 「窗自身被归档＋根被归档」·含离线窗（journal 持久·不依赖句柄）。带 id 防御：旧 mock 无 id 不滤。
  // 覆盖落盘小弟窗路＋开会/复审路；根被归档→全队 teammate 滤掉＝与 gate 整系拦步语义一致。
  function rosterArchivedNames(roster) {
    const archived = archivedSet()
    const out = new Set()
    if (!archived || !Array.isArray(roster)) return out
    const lead = roster.find(x => x && x.role === 'lead')
    const rootId = lead ? lead.id : undefined
    const rootArchived = archivedHas(archived, rootId)
    for (const mate of roster) {
      if (!mate || mate.role !== 'teammate') continue
      if (rootArchived || (mate.id && archivedHas(archived, mate.id))) {
        if (mate.name) out.add(mate.name)
      }
    }
    return out
  }

  // #19 名字映射：官方 roster spawn 名（ceshi-*）→插件成员名。谓词乙 rosterArchivedNames 返回官方 spawn 名，
  // 面板/派单/扫板/改派按插件成员名（member.name）聚合匹配→须映射回成员名才匹配得上。
  // 映射源＝落盘身份（targetName→{name}·与开会 nameOfTarget 同款）；查不到回退 spawn 名（不匹配任何成员·无害）。
  // 开会/复审按 roster spawn 名匹配，不走此映射（rosterArchivedNames 原样保留）。
  function spawnToMemberName(spawnName, identityMap) {
    // 令K1c 甲路解耦：落盘键＝header.id·经值 targetName 反查成员名（旧格式 string 不读）
    for (const info of Object.values(identityMap)) {
      if (info && typeof info === 'object' && info.targetName === spawnName && info.name) return info.name
    }
    return spawnName
  }

  // #19 归档成员名集（多根并集＋名字映射）：遍历全部 installed lead 的 roster 取并集——
  // 多独立窗各自成根，只借第一个 lead（leadRecord）会借错根（roster 不含挂别根下的窗）→空名单。
  // installed 装窗含现查名单全部 Team 窗（maybeInstall·含归档根窗仍在注册表者），逐 lead 取 roster 覆盖多根。
  // 谓词乙判定（根归档||mate.id 归档）原样调用不动；返回的 spawn 名映射回插件成员名。
  // 面板 archivedTargetNames／派单／扫板／改派共用，使 member.name 匹配成立。只读·无 lead 回退空集。
  function archivedMemberNameSet() {
    const out = new Set()
    const identityMap = loadIdentities()
    for (const [agent, record] of installed.entries()) {
      if (record.state.membership?.role !== 'lead') continue
      let roster = []
      try { roster = 插件成员名单(agent) } catch { continue }
      for (const sn of rosterArchivedNames(roster)) out.add(spawnToMemberName(sn, identityMap))
    }
    return out
  }

  // K1a-4 A簇裁①：rc.5 删了 listMembers ⇒ 插件没有持久 roster，窗口离线（agent/disposed 清出 installed）后归档态查不到。
  // 落盘身份还在≠窗还在：旧逻辑把这种目标当可发送目标→必然失败→谎报「通知失败」；反过来谎报「还没报到」或「已归档」同样是假。
  // 唯一诚实口径＝报未知＋审计留痕交人工确认（去静默立法延伸：禁静默、禁假成功、禁假失败）。
  function 离线不可查因由(名, 目标集) {
    return '成员「' + 名 + '」有落盘报到记录，但窗口已不在插件登记表（' + 目标集.join('、') + '）：宿主已不提供持久窗口名单，其归档态插件查不到，如实报未知（不判未报到也不判已归档）'
  }
  function 离线不可查话术(名) {
    return '⚠️ 「' + 名 + '」曾报到，但她的窗口已离线、插件查不到归档态（宿主已不提供持久窗口名单）：是退出团还是只是关了窗，插件无法判定，如实报未知。'
  }

  // G11 lead 目标名动态化：从已安装窗口的 membership.role 找 lead，兜底 'lead'（旧环境实测值，账本 4.3）
  // ⚠️ 契约收口（P0 回执通知批）：本函数返回值【只用于话术称呼】（如「已通知 lead」里的名字），
  // 【禁止再做路由目标或身份判等】——多独立窗 membership.role 全 'lead'，返回的第一个 targetName 有歧义：
  // 拿它判等会恒真（队员窗误判自己是总指挥→回执通知静默跳过）；拿它路由会撞官方自消息墙
  // （resolveActiveMember 'lead'→root.id＋sendAdmitted target.id===caller.id 抛 TEAM_SELF_MESSAGE）。
  // 路由请用 resolveLeaderDelivery()（派单锚点＋现查独立窗 followup 直送）；身份判等请用 identity.canAssign===true。
  function leadTargetName() {
    for (const record of installed.values()) {
      if (record.state.membership?.role === 'lead' && record.state.targetName) return record.state.targetName
    }
    return 'lead'
  }

  // ⑥ 扫板补投双通道用：找 lead 窗口的安装记录（在线时优先走官方 sendMessage 通道）
  function leadRecord() {
    for (const [agent, record] of installed.entries()) {
      if (record.state.membership?.role === 'lead') return { agent, ...record }
    }
    return null
  }

  // ⑥ 扫板补投降级通道用：按窗口目标名找安装记录（lead 不在线时直接 agent.followup 唤醒）
  function recordByTarget(targetName) {
    for (const [agent, record] of installed.entries()) {
      if (record.state.targetName === targetName) return { agent, ...record }
    }
    return null
  }

  // A②③（P0 修复）：发送时现查新鲜句柄——不靠 installed 缓存（宿主可能已换对象，缓存句柄 followup 失效）。
  // 按官方 roster 名从 ctx.agents.list() 找当前 live agent，复用 isUniqueWindowTarget 守卫（公共名 lead 不匹配·FP-11 不受影响）。
  // 返回 { agent, membership }；查不到返回 null（调用方兜底缓存 recordByTarget）。组件级独证不了宿主句柄属 A/B 哪种生命周期，须真机钉死。
  // 令K1a-2：装窗与名单改插件自有——rc.5 已删 tryMembership/listMembers；窗口名与根窗改 subagents.namesOf/rootOf
  // （A证据：namesOf 返回 {self,parent} 对象·独立根窗 self=lead；rootOf 返回精确 live 对象·独立根窗返回自身）。
  // 返回形状与旧 membership 等价 {name,role,root}⇒下游 isUniqueWindowTarget/saveIdentity/callerForTarget 一字不动（FP-11 落盘守卫不触碰）。
  function 插件成员信息(agent) {
    if (!agent) return null
    // 接口存在＝以宿主为准：取不到名就是该窗尚未就绪（provisioning 竞态）⇒漏装等 sweepInstall 补装，禁降级硬装。
    if (typeof ctx.subagents?.namesOf === 'function') {
      try {
        const names = ctx.subagents.namesOf(agent)
        if (!names || typeof names.self !== 'string') { 记通道故障('成员查询', '宿主 namesOf 未给出窗口名（窗可能尚未就绪），本窗暂不装，等补装重试'); return null }
        let root = null
        try { root = ctx.subagents?.rootOf?.(agent) ?? null } catch (e) { 记通道故障('取根窗', e) }
        return { name: names.self, role: names.parent === undefined ? 'lead' : 'teammate', root }
      } catch (e) { 记通道故障('成员查询', e); return null }
    }
    // 仅接口缺失才降级（范围3）：用 live 现查＋窗口自身已有属性判装窗，不再向宿主要成员接口。
    // 判不出人名时 name=null⇒targetName=null⇒FP-11 守卫天然不落盘（公共名与无名窗都不写盘）。
    let live = []
    try { live = ctx.agents?.list?.() ?? [] } catch (e) { 记通道故障('装窗取live', e) }
    if (live.length && !live.includes(agent)) return null
    const m = agent.membership ?? null
    const 是根 = (agent.session?.header?.origin ?? 'root') !== 'subagent'
    const role = typeof m?.role === 'string' ? m.role : (是根 ? 'lead' : 'teammate')
    const name = typeof m?.name === 'string' ? m.name : (role === 'lead' ? 'lead' : null)
    return { name, role, root: m?.root ?? (role === 'lead' ? agent : null) }
  }

  // 令K1a-2：成员名单插件自有（installed 内存＋ctx.agents.list 现查＋isAgentArchived 滤）。
  // 只收唯一名窗为 teammate⇒与上游 independentCandidates/independentWindowsForMember 的独立窗直送名单分离，防双发。
  // 行同形官方 roster：{name,role,id}（lead 行 id＝根窗 id·teammate 行 id＝该窗 id），谓词乙 rosterArchivedNames 原样可用。
  function 插件成员名单(caller) {
    let live = []
    try { live = ctx.agents?.list?.() ?? [] } catch (e) { 记通道故障('名单取现窗', e) }
    const 活 = new Set(live)
    const mates = []
    let lead行 = { name: 'lead', role: 'lead', id: caller?.session?.header?.id }
    for (const [ag, rec] of installed.entries()) {
      const 归档 = isAgentArchived(ag)
      // 归档窗不在此滤：四个消费点全用 rosterArchivedNames(roster) 做谓词乙，名单层先滤＝归档名集恒空（K1a-3 真回归根因）。
      // 归档窗可能已不在现查名单（离线兜底），故绕过 live 检查；在线非归档窗仍须现查在列。
      if (!归档 && live.length && !活.has(ag)) continue
      const tn = rec.state.targetName
      const id = ag.session?.header?.id
      if (!isUniqueWindowTarget(tn, rec.state.membership)) {
        // 在线公共名独立窗由上游 indep/indepMates 循环直送，不进 roster 防双发；
        // 已归档者必须收行，否则归档跳过出声与全归档专话术失效（下游 mates 会按 archivedNames 滤掉，不投递）。
        if (归档 && rec.state.identity) mates.push({ name: rec.state.identity.name ?? tn, role: 'teammate', id })
        else if (ag === caller) lead行 = { name: tn ?? 'lead', role: 'lead', id: rec.state.membership?.root?.session?.header?.id ?? id }
        continue
      }
      mates.push({ name: tn, role: 'teammate', id, canAssign: rec.state.identity?.canAssign === true })
    }
    return [lead行, ...mates]
  }
  function freshMembershipByTarget(targetName) {
    if (!targetName) return null
    let agents = []
    try { agents = ctx.agents?.list?.() ?? [] } catch { return null }
    for (const agent of agents) {
      let membership = null
      try { membership = 插件成员信息(agent) } catch (e) { membership = null; 记通道故障('成员查询', e) }
      if (membership && membership.name === targetName && isUniqueWindowTarget(membership.name, membership)) return { agent, membership }
    }
    return null
  }

  // A②（P0 修复）：逐目标取正确 caller——官方 sendAdmitted（lib L1586-1589）按 caller 所属 root 查 target，
  // 故 caller 必须是 target 所在团的 lead（＝target 新鲜 membership.root），不能全局借第一个 lead（多独立窗各自成根会借错）。
  // 现查不到时兜底 leadRecord()（旧行为），再不行由降级 followup 兜底。
  function callerForTarget(targetName) {
    const fresh = freshMembershipByTarget(targetName)
    return fresh?.membership?.root ?? leadRecord()?.agent ?? null
  }

  // B 话术称谓动态化：总指挥名从配置 canAssign 成员取，兜底中性词（换团不用改代码）
  function leaderName() {
    const team = loadTeam()
    const leader = (Array.isArray(team?.members) ? team.members : []).find(m => m && m.canAssign === true)
    return leader?.name || '总指挥'
  }

  // D 派单通知目标：按 memberId 从身份文件找该成员已报到的唯一名窗（令K1c 甲路解耦：落盘键＝header.id·路由目标取值 targetName）。
  // 独立窗（公共名 lead）由 independentWindowsForMember 内存名单 followup 直送，不在此返回（防官方通道 lead 歧义双发）。
  function targetsForMember(team, member) {
    const all = loadIdentities()
    const out = []
    for (const info of Object.values(all)) {
      if (!info || typeof info !== 'object') continue // FP-11：旧格式（string 值）一律不读，只认新格式 object
      const target = info.targetName
      if (!isUniqueWindowTarget(target, null)) continue // 只唯一名窗走官方路由（独立窗 lead 由内存名单直送）
      const id = info.memberId ?? null
      const name = info.name ?? null
      if (((id && id === member.memberId) || (!id && name && name === member.name)) && !out.includes(target)) out.push(target)
    }
    return out
  }

  // D 乙（投票②乙 3:0·板 L1608·P0-2 修复）：独立窗运行期反查——独立窗身份只存内存不落盘（FP-11），
  // targetsForMember 只读落盘查不到她们（改派/派单/扫板通知结构性到不了独立窗的根因）。
  // 这里遍历 installed 内存登记，找已报到为该成员的独立窗。只读内存，绝不写盘（不碰 窗口身份.json）。
  // 自收发守卫：followup 绕开官方 TEAM_SELF_MESSAGE 保护，须跳过调用窗自身（callerAgent；面板/自动扫板传 null）。
  // 多窗同身份全通知（宁可多送不可漏送）：双认领由 pond_claim_task 认领守卫兜底（前置硬条件已补）。
  function independentWindowsForMember(member, callerAgent) {
    const out = []
    for (const [agent, record] of installed.entries()) {
      const id = record.state.identity
      if (!id) continue
      if (callerAgent && agent === callerAgent) continue // 自收发守卫：不投给调用窗自己
      // P2 锁定（禁改 logic·回归锁死）：isUniqueWindowTarget 对官方公共名窗（targetName='lead'／role='lead'）返回 false→不 continue→被收进「独立窗」名单。
      // 这是派单/改派/扫板补投/回执通知 followup 直送的承重前提：官方公共名窗无唯一名可走官方 sendMessage（'lead'→root.id 撞 TEAM_SELF_MESSAGE），只能靠此名单 followup 直送。
      // 若误把公共名窗也 continue 跳过，直送名单恒空→所有独立窗通知静默丢失。改此处须先过 P0 回执通知靶心回归。
      if (isUniqueWindowTarget(record.state.targetName, record.state.membership)) continue // 小弟窗（唯一名）走官方通道，这里只收独立窗（含官方公共名窗）
      if (isAgentArchived(agent)) continue // 归档窗＝退出团：派单/改派/扫板独立窗直送自动跳过（谓词甲·防假成功丢单）
      if ((id.memberId && id.memberId === member.memberId) || (!id.memberId && id.name && id.name === member.name)) {
        out.push({ agent, targetName: record.state.targetName })
      }
    }
    return out
  }

  // 组3 ⑤（FP-04）：开会/复审的「独立窗候选」名单。名单源＝installed 内存表，不靠官方 listMembers。
  // 为什么不用官方名单：roster.list 首行恒写死 {name:'lead', role:'lead'}、只遍历 state.members；
  // 三独立窗各自是「自己的根」，state.members 数组是空的 → 除自己那行 lead 外没有任何 teammate，
  // 于是 mates 恒空 → 开会直接失败在「没有可通知的成员」（这不是发不出去，是名单一开始就空的）。
  // 只收「已报到」的公共名独立窗（state.identity 非空）；唯一名窗走官方 roster，不在这里重复收。
  // 人名一律取 record.state.identity.name——独立窗的 targetName 恒为 'lead'（公共名），不能当人名用。
  function independentCandidates(callerAgent) {
    const out = []
    let order = 0
    // 批20（29号·项4·R7）：当前团成员过滤——独立窗候选只收当前团成员表内身份（memberId 匹配；旧记录无 memberId 按 name 回退）。
    // 防串团误投：切团后他团已报到独立窗（同实例·targetName 恒为 lead）不再被开会/复审/终态广播命中。
    const team = loadTeam()
    const 成员集 = new Set(Array.isArray(team?.members) ? team.members.map(m => m?.memberId).filter(Boolean) : [])
    const 名集 = new Set(Array.isArray(team?.members) ? team.members.map(m => m?.name).filter(Boolean) : [])
    for (const [agentId, record] of installed.entries()) {
      order++
      if (!record?.state) continue
      if (record.state.membership?.role !== 'lead') continue                        // 只收公共名独立窗
      if (isUniqueWindowTarget(record.state.targetName, record.state.membership)) continue // 唯一名窗走官方
      if (!record.state.identity) continue                                          // 没报到的不算候选
      const id = record.state.identity
      if (!(id.memberId && 成员集.has(id.memberId)) && !(!id.memberId && id.name && 名集.has(id.name))) continue // 批20·项4：非当前团成员不收（防串团误投）
      if (isAgentArchived(agentId)) continue                                        // 归档＝退出团
      if (callerAgent && agentId === callerAgent) continue                          // 开会不需要通知自己
      out.push({
        agent: agentId,                                                             // ★installed 的 key 就是句柄本身（勿再包一层）
        name: id.name,
        memberId: id.memberId ?? null,
        targetName: record.state.targetName,
        order
      })
    }
    return out
  }

  // D 乙：独立窗直送（followup 注入用户消息）——官方 sendMessage 对公共名 lead 歧义＋自收发保护，结构性走不通，故直接 followup。
  // 句柄失效防御（风险①·同 A/B 生命周期）：先核对现查名单句柄还在不在——不在＝已失效（关闭/宿主替换）；
  // 独立窗无唯一名可反查新鲜句柄，只能如实报失败（真实属 A/B 哪种须真机钉死·open item③）。
  // 返回 { ok:true } 或 { ok:false, reason }——失败必出声（保障②），由调用方写话术，绝不静默。
  // 令K1a-2：八发送点统一路由（三分支·同形旧签名⇒调用点 content/signal 原文一字不动，b144 三十秒合并信号原样保留）
  // ①已报到独立窗/公共名⇒插件 followup 直送主通道（句柄 live 现查＋归档防御＋失败出声全由 deliverToIndependentWindow 保留）
  // ②树内唯一名成员⇒官方 resolveName＋sendMessage 四参（sender 须 ctx.agents.list 现查之精确 live 对象·信号必需）
  // ③两者皆非⇒如实失败亮红＋留痕（禁静默、禁硬走官方）。只读 installed 内存，绝不落盘（FP-11）。
  async function 路由发送(sender, { target, content, signal }) {
    // 防双发守卫：同名唯一名窗在装 ⇒ 该 target 归官方通道，独立窗由上游 indepTargets/indep 循环直送，通道层不重复投。
    const 有同名唯一名窗 = [...installed.values()].some(rec => isUniqueWindowTarget(rec.state.targetName, rec.state.membership) && rec.state.targetName === target)
    const 直送窗 = []
    for (const [ag, rec] of installed.entries()) {
      if (sender && ag === sender) continue
      const id = rec.state.identity
      if (!id) continue
      if (isUniqueWindowTarget(rec.state.targetName, rec.state.membership)) continue
      if (isAgentArchived(ag)) continue
      if (id.name === target || rec.state.targetName === target) 直送窗.push({ agent: ag, targetName: rec.state.targetName })
    }
    if (!有同名唯一名窗 && 直送窗.length) {
      // 八发送点均有配对的独立窗直送循环（indep／indepMates）：通道层再自投＝同一窗重复收单，故只判可达并让位上游。
      return { messageId: 'plugin-independent-loop' }
    }
    if (typeof ctx.subagents?.resolveName === 'function' && typeof ctx.subagents?.sendMessage === 'function') {
      let live = null
      try { live = (ctx.agents?.list?.() ?? []).find(a => a === sender) ?? null } catch (e) { 记通道故障('路由取live', e) }
      if (!live) { const 因 = '官方通道要求发送窗为现查 live 精确对象，sender 不在现查名单（面板调用无窗口上下文）'; 记通道故障('路由官方', 因); throw new Error(因) }
      const targetId = await ctx.subagents.resolveName(live, target, signal)
      return await ctx.subagents.sendMessage(live, targetId, content, { signal })
    }
    const 因 = '目标「' + target + '」既非已报到独立窗（插件直送名单空），宿主也未提供树内官方通道（subagents.resolveName／sendMessage 缺失）'
    记通道故障('路由不可达', 因)
    throw new Error(因)
  }
  function deliverToIndependentWindow(w, text) {
    try {
      const list = ctx.agents?.list?.() ?? []
      if (list.length && !list.includes(w.agent)) {
        return { ok: false, reason: '窗口句柄已不在现查名单（窗口可能已关闭或被宿主替换）；独立窗身份不落盘，无法反查新句柄，请该窗重新报到' }
      }
    } catch { /* 名单查不了：保守用缓存句柄试一次 */ }
    if (!w.agent || typeof w.agent.followup !== 'function') {
      return { ok: false, reason: '窗口记录在但不能唤醒（无 followup 能力）' }
    }
    // 归档防御（时间差窗唯一闸）：枚举已滤归档·此为陈旧句柄兜底——归档窗 followup 受理≠处理（gate 拦步）＝假成功丢单，故跳过。
    if (isAgentArchived(w.agent)) {
      return { ok: false, reason: '窗口已归档（算退出团·取消归档即归队）；' + autoScanRetry('插件扫板会在取消归档后自动补投', '自动扫板当前关闭，取消归档后需人工 pond_scan_board 补投') }
    }
    try {
      w.agent.followup(makeUserMessage(text))
      return { ok: true }
    } catch (e) {
      return { ok: false, reason: '直接唤醒抛错：' + (e?.message ?? String(e)) }
    }
  }

  // P0 回执通知批：解析「该把回执通知直送给哪扇总指挥窗」（终拍路由：派单锚点＋现查兜底）。
  // 优先级：①派单锚点 leaderAgentByOrder（记住谁派的单·最准）→②无锚点/锚点失效退 leadRecord（面板派单·可能非当前总指挥·话术须明说）
  //        →③现查 independentWindowsForMember（按配置 canAssign 成员·memberId 锁·自收发守卫 callerAgent）→④仍无→null（调用方如实报失败）。
  // 每级都验句柄 live（现查名单＋非归档）且确为队长（installed 内存 identity.canAssign===true·不认 membership.role：独立窗全 lead）。
  // 全程交给 deliverToIndependentWindow 走 followup 直送，绝不 sendMessage 给公共名 'lead'（官方自消息墙必抛 TEAM_SELF_MESSAGE）。
  // 返回 { agent, via:'anchor'|'leadRecord'|'fresh' } 或 null。
  function resolveLeaderDelivery(workOrderId, callerAgent, team) {
    let live = []
    try { live = ctx.agents?.list?.() ?? [] } catch { live = [] }
    const isLive = (a) => !!a && (live.length === 0 || live.includes(a)) && !isAgentArchived(a)
    const isCaptain = (a) => installed.get(a)?.state?.identity?.canAssign === true
    // ① 派单锚点：派这张单的那扇总指挥窗
    const anchored = leaderAgentByOrder.get(workOrderId)
    if (anchored && isLive(anchored) && isCaptain(anchored) && anchored !== callerAgent) return { agent: anchored, via: 'anchor' }
    // ② 面板派单 agent=null 无锚点（或锚点失效）：退 leadRecord（第一个 role lead·须确为队长才用·可能非当前总指挥）
    const lr = leadRecord()
    if (lr && isLive(lr.agent) && isCaptain(lr.agent) && lr.agent !== callerAgent) return { agent: lr.agent, via: 'leadRecord' }
    // ③ 现查：按配置 canAssign 成员找其在线独立窗（memberId 锁·自收发守卫）
    const leaderMember = (Array.isArray(team?.members) ? team.members : []).find(m => m && m.canAssign === true)
    if (leaderMember) {
      // ★组3 ②B（定案·投票 2:1）：候选按 lastActiveAt 降序取首——最近活跃的队长窗最可能是当前在干活那扇。
      // 无该字段者视作 0 排最后；同值时 Array.prototype.sort 稳定 → 保持 installed 插入序（退安装序），向后兼容。
      // 为什么不改「全投」：单目标队长语义＋成本敏感（全投每次通知唤醒所有队长窗，turn 翻倍）＋半径可控。
      const cands = []
      for (const w of independentWindowsForMember(leaderMember, callerAgent)) {
        if (isLive(w.agent) && isCaptain(w.agent)) {
          cands.push({ w, at: Number(installed.get(w.agent)?.state?.lastActiveAt) || 0 })
        }
      }
      cands.sort((a, b) => b.at - a.at)
      if (cands.length) return { agent: cands[0].w.agent, via: 'fresh' }
    }
    return null
  }

  // ①：延迟口径常量。followup 是秒级发出，但收件窗正在思考时消息排在其当前回合之后→可见时刻可能晚数分钟。
  // 平台排队不是插件能消除的，故只统一口径＋拆两段度量（sendAt 发出 / observedAt 收件窗读板回填）：
  // 板面留痕视为即时渠道；软阈值 ≤5 分钟只标注收件窗（约束读板验收，不约束插件发送），不触发自动补投（超时补投属后续批）。
  const NOTIFY_DELAY_NOTE = '\n说明：插件秒级发出，但本窗若正在思考会排队，可能数分钟后才显示；进度以任务板留痕为准，不承诺秒级可见。收件窗处理软阈值 ≤5 分钟（只约束读板验收，不约束插件发送）。'

  // P0 回执通知批：板面「- 回执通知：」状态行（重读最新板→原位替换不堆叠→同步写·不复活已删单）。
  // 与扫板补投行分开：补投 patch 写回跳过闭环单，而回执通知行恰恰要写闭环单（回执已写＝闭环）。板面留痕永远兜底。
  // ④：单行带「第N次·sendAt」——N 取状态账累计次数（板面只留最后一笔，全量历史进扫板状态.json，不再丢历史）。
  //   sendAt 由调用方传同一次 stamp，保证板行时刻＝通知正文时刻（旧实现两处各自 stamp 会差秒）。
  //   格式硬约束：✅/⚠️ 紧跟「回执通知：」之后、失败话术连续不断开（既有断言依赖此形态）；P1-b 起失败话术按自动扫板两键条件化（开启＝「未送达·下轮扫板自动补投」／关闭＝「未送达·自动扫板已关闭，需人工扫板补投」）。
  function markReceiptNotifyLine(team, workOrderId, ok, triggerLabel, sendAt, count) {
    const at = sendAt || stamp().full
    let n = count
    if (!Number.isFinite(n) || n <= 0) {
      try { n = loadScanState().orders?.[workOrderId]?.receiptNotifyCount ?? 0 } catch { n = 0 }
    }
    const times = n > 0 ? '第' + n + '次·' : ''
    const line = '- 回执通知：' + (ok ? '✅ ' : '⚠️ ') + at + '（' + times +
      (ok ? '已投递总指挥（对方可能排队约30秒）·请读板验收' : autoScanRetry('未送达·下轮扫板自动补投', '未送达·自动扫板已关闭，需人工扫板补投')) + (triggerLabel ? '·' + triggerLabel : '') + '）'
    const r1385 = 板读(team.taskBoardPath)
    if (r1385.error || r1385.文本 === null || !findOrderBlock(r1385.文本, workOrderId)) return
    const latest = r1385.文本
    const u = updateOrder(latest, workOrderId, block => {
      // ②（FP-26）追加渲染：新回执通知行追加在旧通知行之后（旧行保留不覆盖），限 5 条、超 5 删最旧。
      // 首行锚紧跟「- 回执：」不变（旧行保留＝第一条通知行仍紧贴回执行，v0.3.0 组1④-10/11 锚定断言零影响）。
      if (/^- 回执通知：/m.test(block)) {
        const lines = block.split('\n')
        const notifyIdxs = []
        for (let i = 0; i < lines.length; i++) if (/^- 回执通知：/.test(lines[i])) notifyIdxs.push(i)
        lines.splice(notifyIdxs[notifyIdxs.length - 1] + 1, 0, line) // 新行插在最后一条通知行之后
        if (notifyIdxs.length + 1 > 5) lines.splice(notifyIdxs[0], 1) // 超 5 条删最旧一条
        return lines.join('\n')
      }
      // 末块锚修：块范围判定只认 '### '（findOrderBlock），二级段落 '## ' 不匹配→末工单块会吞掉其后的简报段，
      // 无锚块尾追加会把状态行写到工单块外（简报段之后）。改以「- 回执：」行为锚插在其后，确保落在块内；
      // 无回执行才退回块尾追加。已用真实源码取证：末块越界成立、非末块两法结果全等（零回归）。
      // 函数 replacer 防替换串里的 $& 被展开。
      if (/^- 回执：/m.test(block)) return block.replace(/^- 回执：.*$/m, s => s + '\n' + line)
      return block.replace(/\n*$/, () => '\n' + line + '\n')
    })
    if (u !== null && u !== latest) writeText(team.taskBoardPath, u)
  }

  // ④：回执通知历史账。只 mutate 传入 state，持久化时机由调用方决定（补投路径共用外层统一 save，防各自 load/save 互相覆盖）。
  // receiptNotifyCount 累计不随截断；receiptNotifyHistory 只留最近 20 条。
  // 只记时刻/成败/原因原文/触发标签/次数，绝不落身份或凭据（FP-11）。
  function pushReceiptNotifyHistory(state, workOrderId, ok, reason, triggerLabel, sendAt) {
    if (!state.orders) state.orders = {}
    const prev = state.orders[workOrderId] ?? {}
    const count = (Number.isFinite(prev.receiptNotifyCount) ? prev.receiptNotifyCount : 0) + 1
    const entry = { at: sendAt, ok: ok === true, reason: reason || '', trigger: triggerLabel || '', count }
    const hist = Array.isArray(prev.receiptNotifyHistory) ? prev.receiptNotifyHistory : []
    state.orders[workOrderId] = { ...prev, receiptNotifyCount: count, receiptNotifyHistory: [...hist, entry].slice(-20) }
    return count
  }

  // FP-16：板面回执历史行——重写回执时旧回执原文单行存档（「▸」分段·限最近 5 段防块膨胀）；
  // 「（待写）」占位不入历史（FP-17 打回占位复用）。仅改板面文本，不碰状态机。
  const RECEIPT_HISTORY_MAX = 5
  function splitReceiptHistory(body) {
    return String(body || '').split('▸').map(s => s.trim()).filter(Boolean)
  }
  function appendReceiptHistoryLine(block, oldReceiptText, max = RECEIPT_HISTORY_MAX) {
    const histMatch = block.match(/^- 回执历史：(.*)$/m)
    const prevSegs = histMatch ? splitReceiptHistory(histMatch[1]) : []
    const segs = [...prevSegs, '[第' + (prevSegs.length + 1) + '次] ' + oldReceiptText].slice(-max)
    const line = '- 回执历史：' + segs.join(' ▸ ')
    if (histMatch) return { block: block.replace(/^- 回执历史：.*$/m, () => line), prevCount: prevSegs.length }
    // 插在「- 回执：」行之前（不是之后）：「回执：」行之后可能紧跟「回执通知」行，历史行插后会把通知行冲开（v0.3.0 组1④-11 末块锚断言）。
    if (/^- 回执：/m.test(block)) return { block: block.replace(/^- 回执：.*$/m, s => line + '\n' + s), prevCount: prevSegs.length }
    return { block: block.replace(/\n*$/, () => '\n' + line + '\n'), prevCount: prevSegs.length }
  }

  // ⑤确认感铁律模板（清单 v2 第1刀）：动作＋对象＋第N次＋通知去向＋下一步五要素按序拼接，空元素跳过；
  // 调用方完全控制各元素字面（零隐式改写，既有断言前缀安全）。只加句尾、不改断言已有前缀。
  function confirmTemplate(action, object, seqNote, delivery, next) {
    return (action || '') + (object || '') + (seqNote || '') + (delivery || '') + (next ? '\n下一步：' + next : '')
  }

  // P0 回执通知批：回执通知结果留账（writeReceipt 用）——状态账 state.orders[id].receiptNotifyFailed＋板面行。
  // 单已闭环（回执已写）→主扫板循环 isClosed 跳过→失败须另记状态供下轮补投。ok=true 清失败账·ok=false 记失败账。
  // ④：无论成败都追加历史账＋累计次数；receiptNotifyFailed 语义逐字不变（扫板补投闸依赖它判是否要补投）。
  // 只进扫板状态.json＋板面人话行，绝不落身份/凭据（FP-11）。异常不阻断（回执已上板·工不丢）。
  function recordReceiptNotify(team, workOrderId, ok, reason, triggerLabel, sendAt) {
    const at = sendAt || stamp().full
    let count = 0
    try {
      const st = loadScanState()
      const prev = st.orders[workOrderId] ?? {}
      if (ok) { if (prev.receiptNotifyFailed) delete prev.receiptNotifyFailed }
      else prev.receiptNotifyFailed = { at, reason }
      st.orders[workOrderId] = prev
      count = pushReceiptNotifyHistory(st, workOrderId, ok, reason, triggerLabel, at)
      saveScanState(st)
    } catch (e) { console.error('[fish-pond] 回执通知留账异常（不阻断）：', e?.message ?? e) }
    markReceiptNotifyLine(team, workOrderId, ok, triggerLabel, at, count)
  }

  // D 乙·复测组8：多窗同身份在线时，通知正文写明另有几扇窗＋请总指挥确认由哪扇窗干活
  // （认领以任务板为准，认领守卫防双认领；宁可多送不可漏送）。total＝该成员在线窗总数（小弟＋独立）。
  // FP-10 顺手项·多扇同身份窗「去重」规则说明：补投/回执通知「只投一扇、不群发」——
  // 投递统一走 resolveLeaderDelivery 的四级路由（①派单锚点→②leadRecord→③现查最近活跃→null），
  // 路由语义本身即单选；本函数只负责把「另有 N 扇窗在线」写进正文，不参与选窗。
  function multiWindowHint(total) {
    if (total <= 1) return ''
    return '\n⚠️ 本身份另有 ' + (total - 1) + ' 扇窗在线，请总指挥确认由哪扇窗干活；认领以任务板为准，已认领的单不必重复认领。'
  }

  // E 乙（投票③乙 3:0·板 L1609）：面板报到状态运行期 overlay——只读 installed 内存，绝不写盘。
  // 独立窗不落盘→面板只读 窗口身份.json 会显「未报到」（用户困惑根因）；小弟窗关掉后落盘仍在→反向矛盾。
  // 这里返回「在线且已报到」窗口名单：句柄须仍在现查名单（关掉/宿主替换＝不在线）。
  // 面板据此＋落盘数据区分人话三态：已报到（本窗口）／已报到（小弟窗）／离线／未报到。
  function runtimeIdentities() {
    const out = []
    let list = null
    try { list = ctx.agents?.list?.() ?? [] } catch { list = null }
    for (const [agent, record] of installed.entries()) {
      const id = record.state.identity
      if (!id) continue
      if (list && list.length && !list.includes(agent)) continue // 句柄不在现查名单＝窗口离线
      if (isAgentArchived(agent)) continue // 归档窗＝退出团：在线集合排除（谓词甲）·面板 dot 灭＋archivedOffline 态
      out.push({
        targetName: record.state.targetName,
        memberId: id.memberId ?? null,
        name: id.name,
        independent: !isUniqueWindowTarget(record.state.targetName, record.state.membership)
      })
    }
    return out
  }

  // 面板归档态数据源（live 路·R3）：同 runtimeIdentities 枚举，但只收「在现查名单＋已归档」窗（谓词甲）。
  // 与 runtimeIdentities 互补：在线集合排除归档·归档集合专收归档→面板 archivedOffline 态（dot 灭·徽章只计在线）。
  function archivedIdentities() {
    const out = []
    let list = null
    try { list = ctx.agents?.list?.() ?? [] } catch { list = null }
    for (const [agent, record] of installed.entries()) {
      const id = record.state.identity
      if (!id) continue
      if (list && list.length && !list.includes(agent)) continue
      if (!isAgentArchived(agent)) continue
      out.push({
        targetName: record.state.targetName,
        memberId: id.memberId ?? null,
        name: id.name,
        independent: !isUniqueWindowTarget(record.state.targetName, record.state.membership)
      })
    }
    return out
  }

  // R3 增强（面板归档态·落盘离线路）：重启后归档小弟窗 installed 已清＋落盘记录无 sessionId 字段→无法经句柄映射归档。
  // 经官方 roster name→id 映射（谓词乙同款）补「roster 行 id 在归档集」的成员名→面板 archivedTargetNames。
  // 只读·lead 不在线时回退空名单（面板回退落盘口径 offlineSub·诚实注：重启后离线归档窗字样不精确属既有观察项）。
  function archivedTargetNames() {
    // #19：多根并集＋spawn 名→成员名映射（旧借第一个 lead 会借错根＋返回 spawn 名前端按成员名匹配不上）。
    return [...archivedMemberNameSet()]
  }

  // ---- 任务板公共函数（工具与扫板补投共用，提升到 apply 层） ----

  // F/G2 工单精确定位：整行块头匹配，单号后必须紧跟「 ｜」或行尾（防 FP-…-1 误中 FP-…-10）
  // ①a 三式双认：### 📋 ／ ### 裸单号 ／ ## 【工单】（旧式块一个不漏扫）
  // 块范围到下一个标题行（### 或 ##）为止，工单块不会吞掉后面的简报段
  function findOrderBlock(raw, workOrderId) {
    const lines = raw.split('\n')
    const id = escapeRegExp(workOrderId)
    const headerRe = new RegExp('^### 📋 ' + id + '( ｜|$)|^### ' + id + '( ｜|$)|^## 【工单 ' + id + '】')
    let start = -1
    for (let i = 0; i < lines.length; i++) {
      if (headerRe.test(lines[i])) { start = i; break }
    }
    if (start < 0) return null
    let end = lines.length
    for (let i = start + 1; i < lines.length; i++) {
      if (lines[i].startsWith('### ') || lines[i].startsWith('## ')) { end = i; break }
    }
    return { lines, start, end, block: lines.slice(start, end).join('\n') }
  }

  function updateOrder(raw, workOrderId, mutate) {
    const found = findOrderBlock(raw, workOrderId)
    if (!found) return null
    const mutated = mutate(found.block)
    return found.lines.slice(0, found.start).concat(mutated.split('\n'), found.lines.slice(found.end)).join('\n')
  }

  // ①a 工单块头三式统一解析：新式「### 📋 <单号> ｜ <字段>」／现行「### FP-ymd-NN」／旧式「## 【工单 FP-…】」
  // 返回 { id, assignee }（assignee 可 null）；非块头返回 null。编号只取自标题行（调用方逐行喂，正文提号不算）。
  function parseOrderHeader(line) {
    if (typeof line !== 'string') return null
    let m = line.match(/^### 📋 ([^\s｜]+)( ｜|$)/)
    if (m) {
      const a = line.match(/｜\s*@([^\s｜]+)/)
      return { id: m[1], assignee: a ? a[1] : null }
    }
    // 裸式三级标题：单号形状＝<前缀>-8位日期-序号（不贪：普通「### xxx」段标题不误判）
    m = line.match(/^### ([A-Za-z0-9]+-\d{8}-\d+)( ｜|$)/)
    if (m) {
      const a = line.match(/｜\s*@([^\s｜]+)/)
      return { id: m[1], assignee: a ? a[1] : null }
    }
    m = line.match(/^## 【工单 ([^】]+)】/)
    if (m) {
      // 旧式块头被派单人提取（多策略，按主任务板实测 9 个旧式块三类子格式）：
      // ①长号标准「】时刻｜派单人派单｜被派单人｜标题」；②「】标题｜派单：X｜执行：Y」；③「】时刻｜X派给Y｜标题」。
      // 优先级：@名字 ＞ 执行：Y ＞ X派给Y ＞ 三段式第 3 段（不含冒号说明词）。提取不到＝null（不瞎猜）。
      const tail = line.slice(line.indexOf('】') + 1)
      let assignee = null
      const atM = tail.match(/｜\s*@([^\s｜]+)/)
      if (atM) assignee = atM[1]
      if (!assignee) {
        const exM = tail.match(/执行[：:]\s*([^\s｜]+)/)
        if (exM) assignee = exM[1]
      }
      if (!assignee) {
        const pgM = tail.match(/(?:派给|交给)([^\s｜]+)/)
        if (pgM) assignee = pgM[1]
      }
      if (!assignee) {
        const parts = tail.split('｜').map(s => s.trim())
        assignee = (parts.length >= 3 && parts[2] && !parts[2].includes('：') && !parts[2].includes(':')) ? parts[2] : null
      }
      return { id: m[1], assignee }
    }
    return null
  }

  // 工单块头里的 @派给谁（统一走 ①a 三式解析，兼容新式 ｜ @名字 与旧式无 @ 的第 3 段）
  function assigneeOf(block) {
    return parseOrderHeader(block.split('\n')[0])?.assignee ?? null
  }

  // ⑥ 扫板用：遍历板上全部工单块（返回 {id, block, start, end}）
  // ①a 三式枚举：### 📋 ／ ### 裸单号（形状限定，普通段标题不误判）／ ## 【工单】（旧式不漏扫）
  function allOrderBlocks(raw) {
    const lines = raw.split('\n')
    const out = []
    const headerRe = /^### 📋 ([^\s｜]+)( ｜|$)|^### ([A-Za-z0-9]+-\d{8}-\d+)( ｜|$)|^## 【工单 ([^】]+)】/
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(headerRe)
      if (!m) continue
      // 捕获组按左括号顺序编号：m1/m3/m5 是三式单号，m2/m4 是「 ｜|$」边界组
      const id = m[1] ?? m[3] ?? m[5]
      let end = lines.length
      for (let j = i + 1; j < lines.length; j++) {
        if (lines[j].startsWith('### ') || lines[j].startsWith('## ')) { end = j; break }
      }
      out.push({ id, block: lines.slice(i, end).join('\n'), start: i, end })
    }
    return out
  }

  function orderStatus(block) {
    const m = block.match(/^- 状态：(.*)$/m)
    return m ? m[1] : ''
  }

  // ⑥ 闭环判定：状态含 ✅/❌，或回执已写（非空且不是「（待写）」占位）→ 已闭环，扫板跳过
  function isClosed(block) {
    const status = orderStatus(block)
    // FP-27 ④墓碑：🗑 已删除＝终态（只加枚举判断，✅/❌/回执行分支一字不动——红线）
    if (status.includes('✅') || status.includes('❌') || status.includes('🗑')) return true
    const m = block.match(/^- 回执：(.*)$/m)
    if (m && m[1].trim() && !m[1].includes('（待写）')) return true
    return false
  }

  // ---- 组2 ⑧②A⑥bc：板面时刻解析 / 独立窗标识 / 派单通知留痕 ----

  // 解析板面「YYYY-MM-DD HH:mm:ss」为毫秒；解析不了返回 0（＝无此行/旧单 → 退回现行冷却）。
  function parseStampMs(s) {
    if (!s) return 0
    const m = String(s).trim().match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/)
    if (!m) return 0
    const ms = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6])).getTime()
    return Number.isFinite(ms) ? ms : 0
  }

  // 读工单块内某标签行的值（如「派单时间」「认领时间」）；没有返回空串。
  function boardLineValue(block, label) {
    const m = String(block).match(new RegExp('^- ' + escapeRegExp(label) + '：(.*)$', 'm'))
    return m ? m[1].trim() : ''
  }

  // ②A 收件窗标识：真名 + 句柄 id 尾 6 位（agent.id === sessionId，已实证）。
  // 拿不到 id → 退安装序号并写明局限，绝不静默假装精确；标识只进板面/报告/扫板状态，不进窗口身份.json（FP-11），不含凭据。
  function independentWindowLabel(w, index) {
    const name = w && w.targetName ? String(w.targetName) : ''
    const id = w && w.agent && typeof w.agent.id === 'string' ? w.agent.id : ''
    const tail = id.length >= 6 ? id.slice(-6) : ''
    if (name && tail) return name + '#' + tail
    if (name) return name + '（安装序号' + (index + 1) + '·无句柄id）'
    if (tail) return '独立窗' + (index + 1) + '#' + tail
    return '独立窗' + (index + 1) + '（无句柄id）'
  }

  // ⑥c 派单通知行落板（additive）：锚点优先「- 派单时间：」行后（新单必有），旧单退「- 状态：」行后；
  // 绝不用块尾追加——末块会吞后续二级段落（findOrderBlock 块尾只认 '### ' 的已知缺陷）。
  function markDispatchNotifyLine(team, workOrderId, line) {
    const r1666 = 板读(team.taskBoardPath)
    if (r1666.error || r1666.文本 === null) return false
    const raw = r1666.文本
    if (!findOrderBlock(raw, workOrderId)) return false
    const updated = updateOrder(raw, workOrderId, block => {
      if (/^- 派单通知：/m.test(block)) return block.replace(/^- 派单通知：.*$/m, () => line)
      if (/^- 派单时间：/m.test(block)) return block.replace(/^- 派单时间：.*$/m, s => s + '\n' + line)
      if (/^- 状态：/m.test(block)) return block.replace(/^- 状态：.*$/m, s => s + '\n' + line)
      return block
    })
    if (updated !== raw) writeText(team.taskBoardPath, updated)
    return true
  }

  // ---- ⑥ 扫板补投（标准 4 甲方案：官方不保证未投递消息，插件层补「不丢」保险） ----
  // 真相①：官方 sendMessage 成功＝进 inbox，未投递不补投不去重（agent-team README L68/L207、lib L1512）
  // 设计：任务板是唯一事实源（派单/回执已落板）→ 扫板找未闭环工单 → 补发通知。
  // 三触发：重启后自动（原生 setTimeout，永远可用）／定时（官方 timer 服务，可选订阅缺失降级）／人工（pond_scan_board）。
  // 双通道：lead 在线走官方 sendMessage；不在线降级 agent.followup（自构造消息，唤醒目标窗口）。
  // 幂等：冷却期内不重复补投；留痕：工单块补投行（原位替换）＋扫板状态.json（每单最近 20 次历史）。
  // 二期扩展点：认领超时释放可复用本扫板架构（遍历块时加「认领时间超过阈值→释放」分支即可），本期不做（用户拍板 YS-81）。

  function scanStateFile() {
    return path.join(团根取(), '状态', 当前团取(), '扫板状态.json')
  }

  function loadScanState() {
    const f = scanStateFile()
    let text = null
    try {
      text = fs.readFileSync(f, 'utf8')
    } catch (e) {
      if (e?.code === 'ENOENT') return { orders: {} } // 首次运行：文件不存在＝正常，静默空状态
      console.error('[fish-pond] 扫板状态读取失败：' + (e?.message ?? String(e)))
      auditSafe('扫描状态读取失败', '文件：' + f + ' ｜ 错误：' + (e?.message ?? String(e)))
      return Object.defineProperty({ orders: {} }, 'stateError', { value: '读取失败：' + (e?.message ?? String(e)) }) // 件6a：不返可信空账·标记不可枚举故不落盘·拒写闸与编号闸据此拦
    }
    try {
      const raw = JSON.parse(text)
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new Error('状态文件内容不是对象（' + (Array.isArray(raw) ? 'array' : typeof raw) + '）')
      }
      if (!raw.orders || typeof raw.orders !== 'object') raw.orders = {}
      // 批2收尾项5 O1 状态清洗：时间戳字段 Number.isFinite 不通过→删除视为缺省＋审计留痕（宽限判定侧把缺失/非法视为宽限，防 NaN 静默失效）。
      let 非法数 = 0
      for (const [id, o] of Object.entries(raw.orders)) {
        if (!o || typeof o !== 'object') continue
        for (const f of ['lastRepostAt', 'lastEventAt']) {
          if (f in o && !Number.isFinite(o[f])) { delete o[f]; 非法数++; try { auditSafe('状态字段非法·已忽略', 'field=' + id + '.' + f) } catch { /* 审计失败不影响清洗 */ } }
        }
      }
      if (非法数 > 0) console.error('[fish-pond] 扫板状态清洗：忽略非法时间戳字段 ' + 非法数 + ' 处')
      return raw
    } catch (e) {
      // FP-19（P2-1.3 升 P0）：状态文件损坏不许静默丢 48KB 历史——
      // ①损坏原文整体备份保留现场（copyFileSync 不破坏原文；同秒冲突退毫秒后缀）②审计行 ③console.error 出声 ④空状态兜底运行（功能不中断）。
      let backupPath = ''
      try {
        backupPath = f + '.corrupt-' + stamp().file
        fs.copyFileSync(f, backupPath)
      } catch (e2) {
        try {
          backupPath = f + '.corrupt-' + stamp().file + '-' + Date.now()
          fs.copyFileSync(f, backupPath)
        } catch (e3) {
          backupPath = ''
          console.error('[fish-pond] 损坏状态文件备份失败：' + (e3?.message ?? String(e3)))
        }
      }
      auditSafe('扫描状态损坏', '文件：' + f + ' ｜ 错误：' + (e?.message ?? String(e)) + ' ｜ 现场备份：' + (backupPath || '失败'))
      console.error('[fish-pond] 扫板状态文件损坏，已备份现场并以空状态重启：' + (e?.message ?? String(e)) + (backupPath ? ' ｜ 备份：' + backupPath : ' ｜ 备份失败'))
      selfCheck('故障恢复') // 令011 7.3·纲b151：故障恢复后必自检
      return Object.defineProperty({ orders: {} }, 'stateError', { value: '内容损坏：' + (e?.message ?? String(e)) }) // 件6a：备份/审计/出声/自检全保留·标记不可枚举故不落盘
    }
  }

  function saveScanState(state, base) {
    // 件6a：账不可读时拒写——否则扫板或派单会把空账覆盖真账致 idSeq 清零，此后走正常路仍撞已归档号
    if (state?.stateError) {
      console.error('[fish-pond] 扫板状态账不可读，拒绝回写以防空账覆盖真账：' + state.stateError)
      auditSafe('扫描状态拒写', '原因：' + state.stateError + ' ｜ 文件：' + scanStateFile())
      return false
    }
    try {
      writeText(scanStateFile(), JSON.stringify(state, null, 2), base)
      // FP-19：定期备份——每次成功保存后，距最近一份 .bak 超 24 小时（mtime 判断）则 copy 一份，
      // 防状态文件损坏后无史可查（首次保存也会生成首份 .bak 基线）。
      try {
        const f = scanStateFile()
        const dir = path.dirname(f)
        const base = path.basename(f)
        let latest = 0
        for (const n of fs.readdirSync(dir)) {
          if (n.startsWith(base + '.bak-')) {
            try {
              const t = fs.statSync(path.join(dir, n)).mtimeMs
              if (t > latest) latest = t
            } catch { /* 跳过不可读项 */ }
          }
        }
        if (Date.now() - latest > 24 * 60 * 60 * 1000) {
          fs.copyFileSync(f, f + '.bak-' + stamp().file)
        }
        // 令011 第2步②：一致性组备份定期触发（判定基于最近组备份代目录 mtime，与单件 .bak 判定并列）
        try {
          const br = backupRoot()
          let 名 = []
          try { 名 = fs.readdirSync(br) } catch {}
          let 最近 = 0
          for (const n of 名) {
            try { const st = fs.statSync(path.join(br, n)); if (st.isDirectory() && st.mtimeMs > 最近) 最近 = st.mtimeMs } catch {}
          }
          if (Date.now() - 最近 > 24 * 60 * 60 * 1000) {
            const 定期备 = backupGroup('定期')
            if (定期备 === null) auditSafe('定期组备份未成', '触发：定期扫板 ｜ 组备份返 null（未产出清单）｜ 扫板主功能未阻断 ｜ 下一步：人工核对备份目录与磁盘容量，重要基线请人工另存')
          }
        } catch (e) {
          console.error('[fish-pond] 一致性组备份定期触发失败：' + (e?.message ?? String(e)))
        }
      } catch (e) {
        console.error('[fish-pond] 扫板状态定期备份失败：' + (e?.message ?? String(e)))
      }
    } catch (e) {
      // 状态写失败不阻断（最多冷却丢失、下轮重复补投一次），留日志可排查
      const msg = e?.message ?? String(e)
      console.error('[fish-pond] 扫板状态保存失败（冷却可能丢失，下轮或重复补投）：' + msg)
      // 甲级必修件2：冲突必须可被调用方感知。只记日志会让派单/认领在账未落盘时继续写板
      // （idSeq 内存 +1 未持久化 ⇒ 下轮重取同号）。不用 false：上方拒写闸已用 false，复用会语义混淆。
      // 忽略返回值的调用点行为不变（additive）；消费点见 pond_assign_task / pond_claim_task。
      if (msg.startsWith('写入冲突')) return 'conflict'
    }
  }

  // ---- 令011 第2步：数据安全一致性组备份（纲12.2 b235／12.3 b237） ----
  // 组内六类件：任务板／团队配置／会议／扫板状态账／审计日志／窗口身份。
  // 诚实边界：总纲所列「人工协作板」「索引」当前源码无此件（索引状态待二期13.4），落地后纳入组。
  const backupMirrorDir = typeof config.backupMirrorDir === 'string' && config.backupMirrorDir.trim() ? config.backupMirrorDir.trim() : null
  const BACKUP_KEEP = 5
  function meetingsDirOf(team) {
    return team.meetingsDir || path.join(pondRoot, '会议')
  }
  function taskBoardPathOf(team) {
    return team?.taskBoardPath || path.join(pondRoot, '任务板.md')
  }
  function backupRoot() { return path.join(团根取(), '备份', 当前团取()) }
  function backupFingerprint(abs) {
    const b = fs.readFileSync(abs)
    let wc = 0
    for (const x of b) if (x === 10) wc++
    return { B: b.length, wc, md5: createHash('md5').update(b).digest('hex').slice(0, 8) }
  }
  function backupFiles() {
    const team = loadTeam()
    const out = []
    const add = (abs, rel) => { try { if (fs.statSync(abs).isFile()) out.push({ abs, rel }) } catch {} }
    const addDir = (dir, relDir, ext) => {
      let names = []
      try { names = fs.readdirSync(dir) } catch { return }
      for (const n of names) {
        const abs = path.join(dir, n)
        let st = null
        try { st = fs.statSync(abs) } catch { continue }
        if (st.isDirectory()) addDir(abs, relDir + '/' + n, ext)
        else if (n.endsWith(ext)) out.push({ abs, rel: relDir + '/' + n })
      }
    }
    add(taskBoardPathOf(team), '任务板.md')
    addDir(teamsDir, '团队配置', '.json')
    addDir(meetingsDirOf(team), '会议', '.md')
    for (const n of ['扫板状态.json', '审计日志.md', '窗口身份.json']) add(path.join(团根取(), '状态', 当前团取(), n), '状态/' + 当前团取() + '/' + n)
    return out
  }
  function backupPointerCheck(dir, 件) {
    const team = loadTeam()
    const 项 = []
    for (const x of 件) {
      let 一致 = false
      try { 一致 = backupFingerprint(path.join(dir, x.相对路径)).md5 === x.md5 } catch {}
      项.push({ 相对路径: x.相对路径, 一致 })
    }
    const 指针 = []
    if (件.some(x => x.相对路径 === '任务板.md')) {
      let text = ''
      try { text = fs.readFileSync(path.join(dir, '任务板.md'), 'utf8') } catch {}
      const 会目录 = meetingsDirOf(team)
      const 目录名 = path.basename(会目录).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const 前缀 = 目录名 && 目录名 !== '会议' ? 目录名 + '|会议' : '会议'
      // R6案A：指针只从行首【指针】语义行提取（回执/待裁等行的路径引用不入候选，防「共享会议室」团外路径子串误抓）；
      // 团内限定：路径左边界须行首或分隔符，紧贴字的「共享会议室/」不再命中「会议室/」。
      const 指针行 = text.split('\n').filter(行 => /^【指针】/.test(行)).join('\n')
      for (const m of 指针行.matchAll(new RegExp('(?:^|[\\s｜)）,，、])(?:' + 前缀 + ')\\/[^\\s｜)）,，、]+\\.md', 'g'))) {
        const 相对 = m[0].replace(/^[\s｜)）,，、]+/, '')
        指针.push({ 相对路径: 相对, 一致: fs.existsSync(path.join(会目录, 相对.split('/').slice(1).join('/'))) })
      }
    }
    const 悬空指针 = 指针.filter(x => !x.一致).map(x => x.相对路径)
    const 不一致 = 项.filter(x => !x.一致).map(x => x.相对路径)
    return { 项数: 项.length, 不一致, 结论: 不一致.length ? '待核对' : '一致', 指针核数: 指针.length, 悬空指针, 指针结论: 指针.length ? (悬空指针.length ? '待核对' : '一致') : '未核到指针', 指针 }
  }
  function backupCopyDir(源, 靶) {
    fs.mkdirSync(靶, { recursive: true })
    for (const n of fs.readdirSync(源)) {
      const a = path.join(源, n), b = path.join(靶, n)
      if (fs.statSync(a).isDirectory()) backupCopyDir(a, b)
      else fs.copyFileSync(a, b)
    }
  }
  function backupGroup(reason, opts = {}) {
    const root = backupRoot()
    const dir = path.join(root, stamp().file + '-' + reason)
    try {
      fs.mkdirSync(dir, { recursive: true })
      const files = backupFiles()
      let 件 = []
      const 抄 = () => {
        件 = []
        for (const f of files) {
          const fp = backupFingerprint(f.abs)
          const 备 = path.join(dir, f.rel)
          fs.mkdirSync(path.dirname(备), { recursive: true })
          fs.copyFileSync(f.abs, 备)
          件.push({ 相对路径: f.rel, ...fp })
        }
      }
      抄()
      let 核对 = backupPointerCheck(dir, 件)
      if (核对.不一致.length && opts.重备 !== false) { 抄(); 核对 = backupPointerCheck(dir, 件) }
      // P2-4 备份指针对账：悬空（以历史代副本为源）/篡改（以本次代快照为源·sha不等）→恢复会议室原位（限共享会议室域）；审计「备份指针不一致·已重写（已恢复）」
      const 恢复 = []
      const team = loadTeam()
      if (team && !team.error) {
      const 会目录 = meetingsDirOf(team)
      const 史代 = fs.readdirSync(root).filter(n => { try { return fs.statSync(path.join(root, n)).isDirectory() && n !== path.basename(dir) } catch { return false } }).sort()
      for (const 悬 of 核对.悬空指针) {
        const 尾 = 悬.split('/').slice(1).join('/')
        for (const 代名 of [...史代].reverse()) {
          const 源 = path.join(root, 代名, '会议', 尾)
          if (fs.existsSync(源)) {
            try { const 靶 = path.join(会目录, 尾); fs.mkdirSync(path.dirname(靶), { recursive: true }); fs.copyFileSync(源, 靶); 恢复.push(悬) } catch { /* 恢复失败保持悬空审计 */ }
            break
          }
        }
      }
      for (const 指 of (核对.指针 ?? [])) {
        const 尾 = 指.相对路径.split('/').slice(1).join('/')
        const 源 = path.join(dir, '会议', 尾)
        const 靶 = path.join(会目录, 尾)
        if (!fs.existsSync(源) || !fs.existsSync(靶)) continue
        if (backupFingerprint(源).md5 !== backupFingerprint(靶).md5) { try { fs.copyFileSync(源, 靶); 恢复.push(指.相对路径) } catch { /* 恢复失败不阻断 */ } }
      }
      }
      if (恢复.length) auditSafe('备份指针不一致', '团：' + 当前团取() + ' ｜ 代：' + path.basename(dir) + ' ｜ 已以备份件为源恢复会议室原位·已重写（已恢复）：' + 恢复.join('、'))
      // 件10②c：代数只计有效代（须含备份清单.json）；本次代清单写在下方尚未落盘，故显式计入，防漏计本次代
      const 本代名 = path.basename(dir)
      const 代 = fs.readdirSync(root).filter(n => { try { return fs.statSync(path.join(root, n)).isDirectory() && (n === 本代名 || fs.existsSync(path.join(root, n, '备份清单.json'))) } catch { return false } }).sort()
      const 超出 = 代.length > BACKUP_KEEP ? 代.slice(0, 代.length - BACKUP_KEEP) : []
      // P2-1 备份代数治理：超出代整体移入 归档/备份历史/（rename 不删）·清单保留全量·处置话术随改
      let 移入 = []
      if (超出.length) {
        const 史目 = path.join(root, '归档', '备份历史')
        try {
          fs.mkdirSync(史目, { recursive: true })
          for (const 代名 of 超出) {
            const 源 = path.join(root, 代名)
            const 靶 = path.join(史目, 代名)
            if (fs.existsSync(源) && !fs.existsSync(靶)) { fs.renameSync(源, 靶); 移入.push(代名) }
          }
        } catch (e) { console.error('[fish-pond] 备份历史移入失败（保留原位不删）：' + (e?.message ?? String(e))) }
      }
      let 镜像 = null
      if (backupMirrorDir) {
        try { backupCopyDir(dir, path.join(backupMirrorDir, 当前团取(), path.basename(dir))); 镜像 = backupMirrorDir } catch (e) {
          console.error('[fish-pond] 组备份第二位置写入失败（主位置仍在）：' + (e?.message ?? String(e)))
        }
      }
      const 清单 = {
        时刻: stamp().full, 原因: reason, 团: 当前团取(), 件数: 件.length, 件,
        位置: {
          主位置: root, 第二位置: 镜像,
          明说: 镜像
            ? '双份：主位置＋第二位置（' + 镜像 + '）；两处都是本地目录，插件不联网上传。'
            : '只有单位置（' + root + '）：第二位置未配置。用户可配 backupMirrorDir 指向另一磁盘或用户选定的云端同步目录；插件不擅自开付费能力。'
        },
        指针核对: 核对,
        代数: { 现有: 代.length - 移入.length, 上限: BACKUP_KEEP, 超出, 处置: 移入.length ? '超出旧代已移入备份历史（不删）：' + 移入.join('、') : (超出.length ? '超出旧代移入失败·候用户确认清理（插件不自动删真实数据）：' + 超出.join('、') : '未超出上限，无需清理') },
        恢复依据: '本备份不作唯一恢复依据：还原前须与任务板/配置/会议现状核对，重要基线另存；副本恢复演练只在沙盒副本目录上做。',
        缺件说明: '总纲所列人工协作板与索引当前源码无此件（索引状态待二期13.4），落地后纳入一致性组。'
      }
      writeText(path.join(dir, '备份清单.json'), JSON.stringify(清单, null, 2))
      if (超出.length) auditSafe('备份代数超出', '团：' + 当前团取() + ' ｜ 现有' + (代.length - 移入.length) + '代／上限' + BACKUP_KEEP + ' ｜ 超出：' + 超出.join('、') + ' ｜ 处置：' + (移入.length ? '已移入备份历史（不删）' : '移入失败·候用户确认清理（插件不自动删真实数据）'))
      if (核对.不一致.length) auditSafe('备份完整性待核对', '团：' + 当前团取() + ' ｜ 代：' + path.basename(dir) + ' ｜ 不一致：' + 核对.不一致.join('、') + ' ｜ 已重备一次仍不一致，标待核对候人工核')
      if (核对.指针核数 === 0) auditSafe('备份指针未核到', '团：' + 当前团取() + ' ｜ 代：' + path.basename(dir) + ' ｜ 板内未提取到任何会议指针，本次未核指针一致性（不是全一致·无指针·非缺陷）')
      if (核对.悬空指针.length) auditSafe('备份指针悬空', '团：' + 当前团取() + ' ｜ 代：' + path.basename(dir) + ' ｜ 悬空' + 核对.悬空指针.length + '条：' + 核对.悬空指针.join('、') + ' ｜ 已核出但目标件不存在，标待核对候人工核')
      return 清单
    } catch (e) {
      let 审计警 = ''
      try { 审计警 = auditSafe('组备份失败', '原因：' + reason + ' ｜ 错误：' + (e?.message ?? String(e)) + ' ｜ 下一步：人工核对备份目录与磁盘容量') } catch (e2) { 审计警 = '\n⚠️ 审计留痕自身抛错（备份已失败）：' + (e2?.message ?? String(e2)) + '\n下一步：报总指挥检查状态目录是否可写。' }
      console.error('[fish-pond] 一致性组备份失败（' + reason + '）：' + (e?.message ?? String(e)) + 审计警)
      return null
    }
  }
  // ---- 令011 第3步7.3：插件运行时自检（纲7.3 b150四组四态／b151自检自身失败显示故障） ----
  // 四态：正常／警告／故障／未知。检查自身抛错＝故障（绝不把「检查没跑成」当「检查通过」）；
  // 无法确证的外部事实（桌面程序版本）与未实现功能（索引状态·二期13.4）＝未知，单列不掩盖。
  // 报告落独立「自检」域：备份域本身故障时仍须产出报告，否则故障就显示不出来了。
  const selfCheckFile = () => path.join(团根取(), '自检', 当前团取(), '自检报告.json')
  function readSelfCheckReport() {
    try { return JSON.parse(readText(selfCheckFile()) ?? 'null') } catch { return null }
  }
  function selfCheckInner(trigger) {
    const 组 = [
      { 组名: '①插件与桌面程序版本·目录权限', 项: [] },
      { 组名: '②任务板读写·配置结构·共享尺子', 项: [] },
      { 组名: '③通知通道·待发送队列', 项: [] },
      { 组名: '④文件锁·备份位置·索引状态·剩余容量', 项: [] }
    ]
    const 好 = (详情, 建议 = '无需处理。') => ({ 态: '正常', 详情, 建议 })
    const 警 = (详情, 建议) => ({ 态: '警告', 详情, 建议 })
    const 坏 = (详情, 建议) => ({ 态: '故障', 详情, 建议 })
    const 不确 = (详情, 建议) => ({ 态: '未知', 详情, 建议 })
    const 查 = (i, 名, fn) => {
      try {
        const r = fn()
        组[i].项.push({ 名, 态: r.态, 详情: r.详情, 建议: r.建议 })
      } catch (e) {
        组[i].项.push({ 名, 态: '故障', 详情: '检查没跑成：' + (e?.message ?? String(e)), 建议: '这一项没能检查成功，不能当作通过。请人工核对后重试自检；反复失败报总指挥。' })
      }
    }
    const 权限 = (dir, 名) => 查(0, 名, () => {
      fs.accessSync(dir, fs.constants.R_OK | fs.constants.W_OK)
      return 好('可读写：' + dir)
    })
    // ①版本与目录权限
    查(0, '插件版本标识', () => {
      const fp = backupFingerprint(fileURLToPath(import.meta.url))
      return 好('插件自身 md5 ' + fp.md5 + '／' + fp.B + 'B／' + fp.wc + '换行')
    })
    查(0, '桌面程序版本', () => 不确('插件读不到桌面程序自身版本号（宿主未向插件暴露该事实）', '请用户在桌面程序「关于」里核对版本；插件不猜宿主版本，也不拿插件版本冒充桌面程序版本。'))
    权限(pondRoot, '鱼塘根目录读写权限')
    权限(teamsDir, '团队配置目录读写权限')
    权限(path.join(团根取(), '状态', 当前团取()), '状态目录读写权限')
    // ②任务板／配置／尺子
    查(1, '任务板可读', () => {
      const team = loadTeam()
      const p = taskBoardPathOf(team)
      const r2010 = 板读(p)
      if (r2010.error) return 坏('任务板读被拒：' + p + '｜' + r2010.error, '跨团/墙外路径统一拒读；请总指挥核对团队配置（taskBoardPath／teamRoot 归属），或切回本团。')
      if (r2010.文本 === null) return 坏('任务板读不到：' + p, '先确认团队配置 taskBoardPath 指向的板文件在不在；板丢了用备份副本人工核对后再还原，不要直接覆盖现有文件。')
      return 好('任务板可读：' + p)
    })
    查(1, '任务板可写', () => {
      const team = loadTeam()
      const p = taskBoardPathOf(team)
      fs.accessSync(p, fs.constants.W_OK)
      return 好('任务板可写：' + p)
    })
    查(1, '团队配置结构', () => {
      const team = loadTeam()
      if (team?.error) return 坏('团队配置不合形状：' + team.error, '按提示修团队配置 JSON（成员卡须有 memberId/name/role）；改前先用组备份留一份。')
      const n = Array.isArray(team?.members) ? team.members.length : 0
      if (!n) return 警('团队配置里没有任何成员卡', '用 pond_edit_member 加成员卡，或经面板「成员」添加；没有成员卡就派不了单。')
      return 好('成员卡 ' + n + ' 张，结构合法')
    })
    查(1, '共享尺子参数', () => {
      const 尺 = { 补投冷却分钟: scanCooldownMinutes, 宽限分钟: scanGraceMinutes, 补投次数上限: scanRepostLimit, 定时扫板分钟: scanIntervalMinutes }
      const 坏键 = Object.keys(尺).filter(k => !Number.isFinite(尺[k]))
      if (坏键.length) return 坏('这些尺子参数不是有限数字：' + 坏键.join('、'), '在插件配置里把它们改成数字；尺子坏了冷却与上限判定会失准。')
      return 好(Object.entries(尺).map(([k, v]) => k + '=' + v).join('／'))
    })
    查(1, '会议目录可读', () => {
      const team = loadTeam()
      const dir = meetingsDirOf(team)
      const names = fs.readdirSync(dir)
      return 好('会议目录可读，' + names.length + ' 个条目：' + dir)
    })
    // ③通知通道与待发送队列
    查(2, '官方通知通道', () => {
      if (typeof ctx.subagents?.sendMessage !== 'function' || typeof ctx.subagents?.resolveName !== 'function') return 警('宿主未提供树内官方通道（subagents.resolveName／sendMessage）', '跨独立窗通讯走插件 followup 直送（主通道）；树内成员通知不可用。')
      return 好('树内官方通道可用（subagents.resolveName／sendMessage）＋跨窗插件 followup 直送')
    })
    查(2, '宿主窗口接口存在性', () => {
      const 缺 = ['namesOf', 'rootOf'].filter(k => typeof ctx.subagents?.[k] !== 'function')
      if (缺.length) return 坏('宿主无此接口：subagents.' + 缺.join('／') + ' 不可用（rc.5 窗口名与根窗解析）', '装窗判定降级：窗口侧功能可能停用。请报总指挥；跨窗通讯仍走插件 followup 直送。')
      return 好('宿主窗口接口齐备（subagents.namesOf／rootOf）＋名单与装窗插件自有')
    })
    查(2, '团队模式启用态', () => {
  const 未启 = 通道故障.find(x => x.点 === '团未启用')
  if (未启) return 坏('团未启用（rc.5 默认 defaultEnabled=false 是常态）：' + 未启.原因, '请先在根会话的模型与推理等级菜单打开「启用智能体团队协作」；未启用时窗口侧功能停用。')
      if (typeof ctx.agentTeams?.isEnabled !== 'function') return 不确('宿主未提供 isEnabled，团队启用态查不了', '不能当作已启用；请人工在根会话的模型与推理等级菜单核对「启用智能体团队协作」开关。')
      let 现 = []
      try { 现 = ctx.agents?.list?.() ?? [] } catch (e) { 记通道故障('自检取现窗', e) }
      if (!现.length) return 不确('当前无存活窗口，团队启用态无法判定', '不能当作已启用；待有窗口报到后重跑自检。')
      // 锚242③启用态全窗分级协调：逐窗查·唯一名窗未启报坏列哪扇·独立窗未启降警告非故障·抛错坏·绝不放宽为「有窗启用即好」
      const 坏窗 = [], 警窗 = []
      for (const a of 现) {
        let 启 = null
        try { 启 = ctx.agentTeams.isEnabled(a) } catch (e) { 记通道故障('isEnabled', e); return 坏('判定团队启用态抛错：' + (e?.message ?? String(e)), '窗口侧功能可能停用：请报总指挥并在根会话的模型与推理等级菜单核对「启用智能体团队协作」开关。') }
        if (启 === true) continue
        const mem = a?.membership ?? null // 锚242③：插件自有判定直取 agent.membership（不调 tryMembership·守 rc.5 旧三接口零调用 S2/B2）
        const tn = mem?.name ?? ''
        if (isUniqueWindowTarget(tn, mem)) 坏窗.push(tn || '（未知窗）')
        else 警窗.push(tn || '（独立窗）')
      }
      if (坏窗.length) return 坏('团未启用（唯一名窗 ' + 坏窗.join('、') + '·rc.5 默认 defaultEnabled=false 是常态）', '请先在根会话的模型与推理等级菜单打开「启用智能体团队协作」；未启用时窗口侧功能停用。')
      if (警窗.length) return 警('独立窗未启 ' + 警窗.join('、') + '（直送通道不依赖团队开关·降警告非故障）', '独立窗走插件直送不受开关影响；唯一名窗须开开关。')
      return 好('团队模式已启用（全部活窗）')
    })
    查(2, '通道失败留痕', () => {
      if (!通道故障.length) return 好('本次运行无装窗／发送／解析失败记录')
      const 末 = 通道故障.slice(-3).map(x => x.点 + '：' + x.原因).join('；')
      return 坏('通道失败 ' + 通道故障.length + ' 类（末3条：' + 末 + '）', '通知发不出去：请用 send_message 手动通知或转人工；反复失败报总指挥。')
    })
    查(2, '已报到窗口', () => {
      const all = loadIdentities()
      const n = Object.keys(all ?? {}).length
      if (!n) return 警('没有任何已报到窗口', '通知只能转人工：请让成员在各自窗口说「报到」；身份按窗口会话编号保存，header.id 缺失的窗不保存、关掉后插件查不到。')
      return 好('已报到窗口身份 ' + n + ' 条（按窗口会话编号保存·含独立窗免报到）')
    })
    查(2, '身份持久化升级（P2-6）', () => {
      const all = loadIdentities()
      const 老 = Object.values(all ?? {}).filter(x => typeof x === 'string' || (x && typeof x === 'object' && x.targetName === undefined)).length
      if (老) return 警('发现老格式/老键身份记录 ' + 老 + ' 条', '升级后按窗口会话编号（header.id）保存·老格式不读不迁移·这些老窗需重新报到一次（报到即按新键保存，旧条目不影响新身份）。')
      return 好('身份保存已按窗口会话编号（免报到·无老格式残留）')
    })
    查(2, '待发送队列（扫板状态账）', () => {
      const st = loadScanState()
      const n = Object.keys(st?.orders ?? {}).length
      return 好('状态账记 ' + n + ' 单补投历史；插件无独立持久队列，未送达靠下轮扫板补投兜底（冷却期内不重复补投）')
    })
    // ④文件锁／备份位置／索引／容量
    查(3, '写入残留临时件', () => {
      // 批666：按已知写入目录集扫（非全盘递归）——治「只扫顶层」盲区：临时件落在文件所在目录，导出目等属子目录。
      const t清 = loadTeam()
      const 目集 = [团根取(), path.join(团根取(), '状态', 当前团取()), path.join(团根取(), '导出', 当前团取()), path.join(团根取(), '自检', 当前团取()), backupRoot()]
      if (t清 && !t清.error) {
        if (t清.taskBoardPath) 目集.push(path.dirname(path.resolve(t清.taskBoardPath)))
        目集.push(path.resolve(meetingsDirOf(t清)))
      }
      const 唯一目 = [...new Set(目集)]
      const 命 = []
      for (const d of 唯一目) {
        let ns = []
        try { ns = fs.readdirSync(d) } catch { continue }
        for (const n of ns) if (n.startsWith('.tmp-')) 命.push(path.join(d, n))
      }
      if (命.length) return 警('发现 ' + 命.length + ' 个写入残留临时件：' + 命.map(q => path.relative(pondRoot, q)).join('、'), '这通常是写入中断留下的；请人工核对对应正式文件完好后再清理，插件不自动删真实数据。')
      return 好('无写入残留临时件（先写临时件再改名到位，未留尾巴·已扫 ' + 唯一目.length + ' 个写入目录）')
    })
    查(3, '备份位置与代数', () => {
      const br = backupRoot()
      const 代 = fs.readdirSync(br).filter(n => { try { return fs.statSync(path.join(br, n)).isDirectory() && fs.existsSync(path.join(br, n, '备份清单.json')) } catch { return false } }).sort()
      if (!代.length) return 警('尚无任何一致性组备份', '等下一次扫板/改名/批次交付会自动备一份；也可让总指挥触发一次写操作以立刻留备份。')
      const 清p = path.join(br, 代[代.length - 1], '备份清单.json')
      const 清 = JSON.parse(fs.readFileSync(清p, 'utf8'))
      const 超 = 清?.代数?.超出 ?? []
      const 位 = String(清?.位置?.明说 ?? '')
      if (超.length) return 警('最近一代 ' + 代[代.length - 1] + '；共 ' + 代.length + ' 代超出上限' + (清?.代数?.上限 ?? 5) + '；' + 位, '超出的旧代候用户确认清理（插件不自动删）：' + 超.join('、'))
      return 好('最近一代 ' + 代[代.length - 1] + '；共 ' + 代.length + ' 代；' + 位)
    })
    查(3, '索引状态', () => 不确('索引件当前未实现（总纲13.4归二期）', '本期查不了索引，诚实标未知；待二期索引落地后纳入自检，不拿「没有索引」冒充「索引正常」。'))
    查(3, '磁盘剩余容量', () => {
      const st = fs.statfsSync(pondRoot)
      const 剩 = Number(st.bavail) * Number(st.bsize)
      const MB = Math.round(剩 / 1024 / 1024)
      if (MB < 10) return 坏('鱼塘所在磁盘只剩 ' + MB + 'MB', '立刻腾空间：写入随时可能失败丢数据。先人工清理无关大文件，再让总指挥触发一次组备份。')
      if (MB < 100) return 警('鱼塘所在磁盘只剩 ' + MB + 'MB', '建议尽快腾空间；备份代数超出时请用户确认清理旧代。')
      return 好('鱼塘所在磁盘剩余约 ' + MB + 'MB')
    })
    const 全部 = 组.flatMap(g => g.项)
    const 数 = 态 => 全部.filter(x => x.态 === 态).length
    const 结论 = 数('故障') ? '故障' : 数('警告') ? '警告' : '正常'
    return {
      时刻: stamp().full, 触发: trigger, 团: 当前团取(), 结论,
      项数: 全部.length, 故障数: 数('故障'), 警告数: 数('警告'), 未知数: 数('未知'), 组,
      人话: 结论 === '故障'
        ? '自检有故障：有项没通过。要修——请按各项建议处理后再用鱼塘。'
        : 结论 === '警告' ? '自检有警告：能用。建议按提示处理。' : '自检通过：检查项都正常。',
      未知说明: '未知项＝环境参数读不到（如桌面程序版本、索引状态待二期）。不碍用，不红（不算故障）。',
      边界: '本自检只查插件能确证的事实；宿主层真实送达与真面板显示待用户协测。'
    }
  }
  let 自检进行中 = false
  function selfCheck(trigger) {
    // 件6c：重入守卫。损坏路 loadScanState 调 selfCheck，而自检内层查(2)又调 loadScanState⇒闭环递归至栈溢出被吞，
    // 真实自检结论被污染成「自检自身没跑成」。守卫在入口拦全部嵌套触发（非只堵查2那一条已知路径）。
    // ★跳过时直接返回不落盘，否则会覆盖上层真报告。
    if (自检进行中) return { 时刻: stamp().full, 触发: trigger, 团: 当前团取(), 结论: '跳过', 项数: 0, 故障数: 0, 警告数: 0, 未知数: 0, 组: [], 人话: '跳过：上层自检进行中（防重入递归）', 未知说明: '本次为嵌套触发，未重复检查。', 边界: '以上层自检结论为准。' }
    自检进行中 = true
    let 报告
    try {
      报告 = selfCheckInner(trigger)
    } catch (e) {
      // b151：自检自身没跑成＝故障，绝不当通过
      报告 = {
        时刻: stamp().full, 触发: trigger, 团: 当前团取(), 结论: '故障',
        项数: 0, 故障数: 1, 警告数: 0, 未知数: 0, 组: [],
        人话: '自检自身没跑成：' + (e?.message ?? String(e)) + '。不能当作检查通过。',
        未知说明: '自检整体失败，四组一项都没查成。',
        边界: '请人工核对插件加载与目录权限后重试；反复失败报总指挥。'
      }
    } finally {
      自检进行中 = false
    }
    try {
      fs.mkdirSync(path.dirname(selfCheckFile()), { recursive: true })
      // 锚242①自检留史甲：append 触发记录（trigger＋时刻＋红绿摘要）保留最近5条·当前报告体不变（面板读当前体·历史 additive）
      let 旧史 = []
      try { const 旧 = JSON.parse(readText(selfCheckFile()) ?? 'null'); if (旧 && Array.isArray(旧.历史)) 旧史 = 旧.历史 } catch {}
      报告.历史 = [...旧史, { 触发: trigger, 时刻: 报告.时刻, 结论: 报告.结论, 故障数: 报告.故障数, 警告数: 报告.警告数, 未知数: 报告.未知数 }].slice(-5)
      writeText(selfCheckFile(), JSON.stringify(报告, null, 2))
    } catch (e) {
      console.error('[fish-pond] 自检报告落盘失败（结论仍返回·面板可能看不到）：' + (e?.message ?? String(e)))
    }
    return 报告
  }

  // 每开发批次结束＝交付安装后首次运行检测到插件自身指纹变化，自动组备份（首次装机仅在鱼塘已有数据时补备，空鱼塘仍不备，避免空板即备）
  try {
    const 现 = backupFingerprint(fileURLToPath(import.meta.url))
    const 版本件 = path.join(backupRoot(), '插件版本.json')
    fs.mkdirSync(backupRoot(), { recursive: true })
    let 旧 = null
    try { 旧 = JSON.parse(readText(版本件) ?? 'null') } catch {}
    // 件10⑥挂4丁：首次装机若鱼塘已有真实数据（板非空或会议有 .md）则补一次装机前备份；
    // 空鱼塘仍不备份（保留「避免空板即备」原意，不是删条件）。判定失败保守不备份并留日志。
    let 已有数据 = false
    if (!旧) {
      try {
        const 首团 = loadTeam()
        const 首板 = (((板读(taskBoardPathOf(首团)) || {}).文本) ?? null)
        let 会名 = []
        try { 会名 = fs.readdirSync(meetingsDirOf(首团)) } catch {}
        已有数据 = (首板 !== null && 首板.trim() !== '') || 会名.some(n => n.endsWith('.md'))
      } catch (e) {
        console.error('[fish-pond] 装机前已有数据判定失败（保守不备份）：' + (e?.message ?? String(e)))
      }
    }
    if (旧 && 旧.md5 && 旧.md5 !== 现.md5) {
      const 版本备 = backupGroup('版本变化')
      if (版本备 === null) auditSafe('版本变化组备份未成', '触发：插件指纹变化 ｜ 组备份返 null（未产出清单）｜ 开机主功能未阻断 ｜ 下一步：人工核对备份目录与磁盘容量，本批交付前请人工另存基线')
      selfCheck('批次交付') // 纲7.3 b151：每批交付前自检
    } else if (!旧 && 已有数据) {
      const 装机备 = backupGroup('装机前')
      if (装机备 === null) auditSafe('装机前组备份未成', '触发：首次装机且鱼塘已有数据 ｜ 组备份返 null（未产出清单）｜ 开机主功能未阻断 ｜ 下一步：人工核对备份目录与磁盘容量，重要基线请人工另存')
    }
    writeText(版本件, JSON.stringify({ ...现, 时刻: stamp().full }, null, 2))
  } catch (e) {
    console.error('[fish-pond] 批次版本指纹记录失败（不影响其他功能）：' + (e?.message ?? String(e)))
  }
  selfCheck('开机') // 纲7.3 b151：开机必自检

  const TRIGGER_LABEL = { restart: '重启扫板', timer: '定时扫板', manual: '人工扫板' }

  // 新-4 修复（FP-14·总指挥核过方案）：进程内互斥——扫板进行中再触发（定时/重启/手动）直接跳过本轮。
  // 冷却幂等保证跳过不丢通知（没补投到的单下轮扫板会补）；防两轮扫板交错 await 互相覆盖板。
  // try/finally 保证任何返回/异常路径都复位标志；skipped 报告字段齐全，formatScanReport/runAutoScan 天然兼容。
  let scanInProgress = false

  async function scanBoardCore(team, opts = {}) {
    if (scanInProgress) {
      return { trigger: opts.trigger ?? 'manual', dryRun: opts.dryRun === true, skipped: true, scanned: 0, closed: 0, reposted: [], skippedCooldown: [], skippedMuted: [], blocked: [], unreachable: [], failed: [], patchSkipped: [] }
    }
    scanInProgress = true
    try {
      return await scanBoardCoreInner(team, opts)
    } finally {
      scanInProgress = false
    }
  }

  // FP-36 会议域桥：搬运函数定义在 defineTools 作用域（复用会议公共函数），扫板趟在本作用域调用，经此常量对象转接。
  const meetingDomain = {}

  async function scanBoardCoreInner(team, { dryRun = false, trigger = 'manual', signal, callerAgent = null } = {}) {
    const r2237 = 板读(team.taskBoardPath)
    if (r2237.error) return { error: r2237.error }
    const raw = r2237.文本
    if (raw === null) {
      return { error: '🐟 扫板失败：任务板文件不存在：' + team.taskBoardPath + '\n下一步：检查团队配置里的 taskBoardPath 是否指对位置。插件不会凭空造板。' }
    }
    // A④（P0 修复）：扫板前补装漏窗——agent/created 时 tryMembership 可能因 provisioning 竞态返回 undefined 而漏装，
    // 这里重扫一遍现查名单把漏装的补上（不重启即通）；dryRun 预览不产生安装副作用。
    if (!dryRun) sweepInstall()
    const report = { trigger, dryRun, scanned: 0, closed: 0, reposted: [], skippedCooldown: [], skippedMuted: [], skippedGrace: [], graceExhausted: [], sendSkipped: [], blocked: [], unreachable: [], failed: [], patchSkipped: [], receiptReposted: [], receiptRepostFailed: [], speechTransported: 0, speechTransportUnmatched: 0, speechTransportRejected: 0, speechTransportDuplicate: 0, speechTransportOutOfScope: 0, speechTransportFailed: 0, skippedTest: [], skippedSelf: [] }
    const state = loadScanState()
    // FP-24 顺手项（writeTextSafe 低配版）：记录本轮扫描开始时状态文件磁盘原文，
    // 回写 saveScanState 时写前重读比对——期间若被其他窗口改动，本轮回写放弃（不覆盖他人更新）。
    let scanBase = null
    try { scanBase = fs.readFileSync(scanStateFile(), 'utf8') } catch { scanBase = null }
    // 组2⑧ 轮次双保险：记录本次扫板轮次。同一轮内同一单只补投一次（板面重复块/并发写时防重复刷屏）；
    // 轮次随 lastScan 一起持久化（dryRun 不推进，不误伤演练）。
    // P2-009（rc2）：重启不继承补投账——状态账记 bootId，新 boot 清零宽限/冷却/上限计数；
    // 同 boot 30s 内多轮扫板合并为同一轮（b），防防抖多扫把宽限按次累计耗尽。
    const 旧bootId = state.bootId
    const 同boot合并 = 旧bootId === bootId && Number.isFinite(state.lastScanAt) && Date.now() - state.lastScanAt < 30000
    if (旧bootId !== bootId) {
      for (const o of Object.values(state.orders)) {
        if (!o || typeof o !== 'object') continue
        delete o.graceCount
        delete o.lastGraceAt
        delete o.repostCount
        delete o.lastRepostAt
        delete o.lastRepostRound
        delete o.claimedRepostCount
      }
      state.bootId = bootId
    }
    const scanRound = 同boot合并 ? (Number.isFinite(state.roundCounter) ? state.roundCounter : 0) : (Number.isFinite(state.roundCounter) ? state.roundCounter : 0) + 1
    state.roundCounter = scanRound
    state.lastScanAt = Date.now()
    const now = Date.now()
    const cooldownMs = Math.max(0, scanCooldownMinutes) * 60000
    const triggerLabel = TRIGGER_LABEL[trigger] || trigger
    // A①（P0 修复）：官方 sendMessage 必带取消信号（lib L1518 AbortSignal.any([request.signal,…]) 遇 undefined 必抛 TypeError）。
    // 人工扫板传 exec?.signal、自动扫板传新建控制器信号；此处再兜底一层，杜绝任何路径漏传 undefined。
    const sendSignal = signal ?? new AbortController().signal
    // 新-4：收集补投行补丁（不再在入口旧快照上累积），写回前重读最新板原位补丁
    const patches = []

    for (const b of allOrderBlocks(raw)) {
      report.scanned++
      if (isClosed(b.block)) { report.closed++; continue }
      // P0-1：扫板补投测试单豁免——块首行（单行三段式「### 📋 单号 ｜ @派给 ｜ 标题」）含 CTEST- 或行尾 test:true 即测试单（双轨；test:true 仅随空白至行尾·test:trueX／备注／空格形态均不豁免），
      // 豁免计入 skippedTest，不进宽限/冷却/静音链，零通知零补投行（与判据库判据1同串 /CTEST-|test:true(?=\s*$)/ 同形态）。
      if (/CTEST-|test:true(?=\s*$)/.test(b.block.split('\n')[0])) { report.skippedTest.push(b.id); continue }
      const status = orderStatus(b.block)
      // 受阻工单不补投（受阻是等人决策，不是丢通知），列出来让总指挥处理
      if (status.includes('⚠️') || status.includes('受阻')) { report.blocked.push(b.id); continue }
      const assignee = assigneeOf(b.block)
      const member = assignee ? findMember(team, assignee) : null
      if (!member) {
        report.unreachable.push({ id: b.id, reason: assignee ? '被派单人「' + assignee + '」不在团队配置里' : '块头没有 @派给谁' })
        continue
      }
      const claimed = status.includes('已认领') || /^- 认领人：/m.test(b.block)
      const prev = state.orders[b.id]
      // 组2⑧ 宽限期：派单/认领后 grace 时长内不补投（刚派单刚认领，补投只会打扰）。
      // 旧单没有「派单时间/认领时间」行 → parseStampMs 返回 0 → 自然退回下面的时间冷却（后向兼容）。
      const dispatchAtMs = parseStampMs(boardLineValue(b.block, '派单时间'))
      const claimedAtMs = parseStampMs(boardLineValue(b.block, '认领时间'))
      const graceStartMs = Math.max(dispatchAtMs, claimedAtMs)
      const graceMs = Math.max(0, scanGraceMinutes) * 60000
      if (graceStartMs && now - graceStartMs < graceMs) {
        // P2-6 C4 宽限归并：状态账累计宽限次数·≥2次→归「未报到」类提示（审计「宽限累计N·转未报到」）·不再无限宽限
        const 宽次 = (prev?.graceCount ?? 0) + 1
        state.orders[b.id] = { ...(prev ?? {}), graceCount: 宽次, lastGraceAt: now }
        if (宽次 >= 2 && !claimed) { report.graceExhausted.push(b.id); try { auditSafe('宽限累计', '工单 ' + b.id + ' ｜ 宽限累计' + 宽次 + '·转未报到（不再补投·防无限宽限）') } catch { /* 审计失败不影响扫板 */ } continue }
        report.skippedGrace.push(b.id)
        continue
      }
      // FP-28 ⑥ 判据改造：最近状态变更超宽限无进展才补投（原判据「没回执」太松＝三误报样本根因）。
      // lastEventAt 状态账游标（认领/回执/改单/打回写点更新）；旧单无键→兜底继续走旧判据（后向兼容 FP-19）。
      // 批2收尾项5：宽限判定——字段缺失或非法（清洗后已删/残留非法）一律视为缺省走宽限（保守不催），防 NaN 静默失效
      if (prev && (prev.lastEventAt === undefined || !Number.isFinite(prev.lastEventAt) || now - prev.lastEventAt < graceMs)) {
        // P2-6 C4 宽限归并：lastEventAt 缺失/宽限内同样累计·≥2次归「未报到」
        const 宽次 = (prev?.graceCount ?? 0) + 1
        state.orders[b.id] = { ...(prev ?? {}), graceCount: 宽次, lastGraceAt: now }
        if (宽次 >= 2 && !claimed) { report.graceExhausted.push(b.id); try { auditSafe('宽限累计', '工单 ' + b.id + ' ｜ 宽限累计' + 宽次 + '·转未报到（不再补投·防无限宽限）') } catch { /* 审计失败不影响扫板 */ } continue }
        report.skippedGrace.push(b.id)
        continue
      }
      // FP-28 ⑥ 次数上限静音：同一工单补投达上限后工单级静音（防轰炸）；打回时清零重进循环。
      // P2-009 d（rc2）：已认领进度提醒与未认领补投分开计数（各受 scanRepostLimit 上限·互不挤占）。
      const repostLimit = Math.max(0, scanRepostLimit)
      const 补投计数键 = claimed ? 'claimedRepostCount' : 'repostCount'
      if (repostLimit > 0 && (prev?.[补投计数键] ?? 0) >= repostLimit) {
        report.skippedMuted.push(b.id)
        continue
      }
      // 幂等闸：冷却期内补投过的不重复补投
      if (prev?.lastRepostAt && now - prev.lastRepostAt < cooldownMs) {
        report.skippedCooldown.push(b.id)
        continue
      }
      // 组2⑧ 轮次双保险：同一轮扫板内同一单只补投一次（板面重复块/并发写时防重复刷屏）
      if (prev?.lastRepostRound === scanRound) {
        report.skippedCooldown.push(b.id)
        continue
      }
      const allTargets = targetsForMember(team, member)
      // D 乙（P0-2 修复）：独立窗运行期反查（人工扫板 callerAgent＝调用窗·自收发守卫；自动扫板 null）；独立窗已在枚举内谓词甲滤归档
      const indep = independentWindowsForMember(member, callerAgent)
      // 归档过滤①（谓词乙·根级）：#19 多根并集＋spawn→成员名映射——根被归档→该成员落盘窗全跳过（含离线窗·gate 整系拦步语义）。
      const archivedNames = archivedMemberNameSet()
      const rootArchived = archivedNames.has(member.name)
      const targets = rootArchived ? [] : allTargets
      if (!targets.length && !indep.length) {
        // 批1单1·O7：自派单话术修——调用者本人就是被派单人时（你自己派给你的单·你正在扫板），补投无意义且原话术「还没有已报到窗口」错位。
        const callerRec = callerAgent ? installed.get(callerAgent) : null
        const callerId = callerRec && callerRec.state && callerRec.state.identity ? callerRec.state.identity.memberId : null
        if (member && member.memberId && callerId && member.memberId === callerId) {
          report.skippedSelf.push(b.id)
          continue
        }
        report.unreachable.push({ id: b.id, reason: rootArchived
          ? '「' + member.name + '」的窗口都已归档（算退出团·取消归档即归队）；' + autoScanRetry('取消归档后下轮扫板自动补投', '取消归档后需人工 pond_scan_board 补投（自动扫板已关闭）')
          : '「' + member.name + '」还没有已报到窗口（' + autoScanRetry('等她报到后下轮扫板再补', '等她报到后人工扫板再补·自动扫板已关闭') + '）' })
        continue
      }
      if (dryRun) {
        report.reposted.push({ id: b.id, assignee: member.name, claimed, targets, independentWindows: indep.length, dryRun: true })
        continue
      }
      // 组2⑧ 发送前复核：重读任务板，工单已删/已闭环 → 本轮不再补投（不复活死单，也不打扰已经干完的人）。
      const r2346 = 板读(team.taskBoardPath)
      const freshRaw = r2346.文本 ?? null
      const freshFound = freshRaw === null ? null : findOrderBlock(freshRaw, b.id)
      if (!freshFound || isClosed(freshFound.block)) {
        report.sendSkipped.push(b.id)
        continue
      }
      const rejectFlag = /^- 打回说明：/m.test(b.block) // FP-28 ⑥ 打回单重新进补投循环（FP-17 打回后 isClosed 判假）
      const text = '🐟 鱼塘扫板补投（' + stamp().full + ' 发送 · ' + triggerLabel + '）\n' +
        '原因：' + (rejectFlag ? '被打回需重写回执' : claimed ? '已认领未回执' : '未认领') + '。\n' +
        '工单 ' + b.id + (rejectFlag ? ' 已被打回，请重写回执。' : claimed ? ' 已认领但还没写回执。' : ' 派了但还没认领。') + '若你已在干或已干完，忽略本条即可。\n' +
        '下一步：请用 pond_read_board 读板核对这个工单，' + (rejectFlag ? '按打回说明重写回执，干完用 pond_write_receipt 写回执。' : claimed ? '继续干活，干完用 pond_write_receipt 写回执。' : '用 pond_claim_task 认领后开工。') + '\n' +
        '（这是插件的防丢保险：消息可能没送到，板子才是唯一账本，扫板发现未闭环工单就补通知。）' + multiWindowHint(targets.length + indep.length)
      // ②失败降级 agent.followup——现查新鲜句柄优先、缓存 recordByTarget 兜底。三处失败各留报错原文（不再空 catch 静默）。
      const leadRec = leadRecord() // 仅作现查不到时的 caller 兜底（主 caller 逐目标取根，不再全局借第一个 lead）
      const okTargets = []
      const failTargets = []
      const failDetails = [] // A⑤：每目标失败原文（只进扫板状态＋工具返回·板上只写人话·核不含凭据）
      let usedFollowup = false
      let sendAborted = false // 组2⑧：发送途中发现工单已闭环/已删 → 中止剩余目标（已发出的照常留痕）
      for (const target of targets) {
        // 组2⑧ 逐目标再核：多个目标时，前一个发完可能已有人写完回执，后一个不再打扰。
        const r2367 = 板读(team.taskBoardPath)
        const reRaw = r2367.文本 ?? null
        const reFound = reRaw === null ? null : findOrderBlock(reRaw, b.id)
        if (!reFound || isClosed(reFound.block)) { sendAborted = true; break }
        let sent = false
        const reasons = []
        const fresh = freshMembershipByTarget(target) // A③：现查新鲜句柄＋membership（不靠缓存）
        // 归档过滤②（谓词甲·G7 承重）：现查新鲜句柄＋缓存 recordByTarget 兜底句柄都查——归档窗 followup 受理≠处理（gate 拦步）＝假成功丢单。
        // 跳过→sent=false→failTargets→全失败时 count 不累加＋冷却不推进→取消归档后下轮扫板补投＝可逆闭环（P1-b：两键皆0时自动扫板不跑，须人工 pond_scan_board 触发；话术已条件化）。
        const cachedAgent = recordByTarget(target)?.agent
        if (isAgentArchived(fresh?.agent) || isAgentArchived(cachedAgent)) {
          failTargets.push(target)
          failDetails.push({ target, reasons: ['窗口已归档（算退出团·取消归档即归队）；' + autoScanRetry('取消归档后下轮扫板自动补投', '取消归档后需人工 pond_scan_board 补投（自动扫板已关闭）')] })
          continue
        }
        const callerAgent = fresh?.membership?.root ?? leadRec?.agent ?? null // A②：逐目标正确 caller（官方按 caller 所属 root 查 target）
        if (callerAgent) {
          try {
            // 令011准修（纲b144）：单次发送30秒无结果即超时——把「挂起」转成「失败」，才能进既有重试降级（followup/下轮补投/转人工）。
            // 合并放在 per-send 而非 sendSignal 定义处：整轮扫板共用一个30秒截止，会把第31秒后的发送误判超时。
            await 路由发送(callerAgent, { target, content: [{ type: 'text', text }], signal: AbortSignal.any([sendSignal, AbortSignal.timeout(30000)]) })
            sent = true
          } catch (e) { reasons.push('官方通道：' + (e?.message ?? String(e))); 记通道故障('官方通道发送', e) } // A⑤：抛错原文（不再吞）
        } else {
          reasons.push('官方通道：没找到可用的发送窗口（lead 不在线）') // A⑤：没查到记录
        }
        if (!sent) {
          const wakeAgent = fresh?.agent ?? cachedAgent // A③：新鲜句柄优先·缓存兜底（归档已在循环首谓词甲跳过·此处句柄必非归档）
          if (wakeAgent && typeof wakeAgent.followup === 'function') {
            try {
              wakeAgent.followup(makeUserMessage(text))
              sent = true
              usedFollowup = true
            } catch (e) { reasons.push('直接唤醒：' + (e?.message ?? String(e))); 记通道故障('直接唤醒', e) } // A⑤：抛错原文
          } else if (wakeAgent) {
            reasons.push('直接唤醒：窗口在但不能唤醒（无 followup 能力）') // A⑤：记录在但不能唤醒
          } else {
            reasons.push('直接唤醒：没查到窗口记录（可能已关闭/漏装）') // A⑤：没查到记录
          }
        }
        if (sent) okTargets.push(target)
        else { failTargets.push(target); failDetails.push({ target, reasons }) }
      }
      // D 乙：独立窗 followup 直送（官方通道对公共名 lead 结构性走不通；三保障：写清来源／失败出声／绝不落盘）。
      // 成功计入 okTargets（板上留痕人话「独立窗N」）；失败进 failDetails 留原因原文（只进扫板状态＋工具返回）。
      const indepText = text + '\n（本消息由鱼塘插件直送到你的独立窗：你的报到身份只存内存、不落盘。）'
      if (!sendAborted) {
        for (let i = 0; i < indep.length; i++) {
          // 问题4（FP-04·组3）：逐窗再核——与官方 targets 同口径，每发一扇前重读板，
          // 防并发改板后给「已闭环/已删除」的单继续投递（不复活死单、不给刚闭环的单刷打扰）。
          // 第一扇（i=0）进入前已由 freshFound 复核过，故从 i>0 起补核，省一次读盘。
          if (i > 0) {
            const r2418 = 板读(team.taskBoardPath)
            const reRaw2 = r2418.文本 ?? null
            const reFound2 = reRaw2 === null ? null : findOrderBlock(reRaw2, b.id)
            if (!reFound2 || isClosed(reFound2.block)) { sendAborted = true; break }
          }
          // ②A：收件窗标识＝真名＋句柄 id 尾 6 位（板面/报告/扫板状态三处一致，可对账可追责）
          const label = independentWindowLabel(indep[i], i)
          const r = deliverToIndependentWindow(indep[i], indepText)
          if (r.ok) { okTargets.push(label); usedFollowup = true }
          else { failTargets.push(label); failDetails.push({ target: label, reasons: [r.reason] }) }
        }
      }
      if (sendAborted) {
        // 工单在发送过程中被写回执/删除：本轮不再补投；已发出的保留在 okTargets 里照常留痕。
        report.sendSkipped.push(b.id)
        if (!okTargets.length) continue
      }
      if (!okTargets.length) {
        // A⑥（P0 修复）全失败：count 不累加·lastRepostAt 不推进（失败不算补投·下轮重试），但不再沉默——
        // 报错原文走工具返回（report.failed.details）＋板上只写人话补投行（走新-4 同步写回）；lastRepostRound 照记防同轮重复补投。
        report.failed.push({ id: b.id, targets: failTargets, details: failDetails })
        state.orders[b.id] = { ...(prev ?? {}), lastRepostRound: scanRound }
        patches.push({ id: b.id, markLine: '- 扫板补投：' + stamp().full + '（' + triggerLabel + '，' + autoScanRetry('本次未送达，下轮自动重试', '本次未送达，自动扫板已关闭需人工再扫') + '）' })
        continue
      }
      const count = (prev?.count ?? 0) + 1
      const repostCount = (prev?.[补投计数键] ?? 0) + 1 // P2-009 d：按已认领/未认领分键计数（打回时清零重进）
      // 留痕①：工单块内补投行（原位替换，多次补投不堆叠）
      const markLine = '- 扫板补投：' + stamp().full + '（' + triggerLabel + '，第' + count + '次' + (usedFollowup ? '，直接唤醒' : '') + '）→ ' + okTargets.join('、')
      patches.push({ id: b.id, markLine })
      // 留痕②：扫板状态（冷却时间戳＋次数＋最近 20 次历史）
      const nextAcct = {
        ...(prev ?? {}),
        lastRepostAt: now,
        lastRepostRound: scanRound,
        count,
        [补投计数键]: repostCount,
        // FP-03 问题6：定案②A 要求「一并记归档状态/时刻」（与派单侧 ⑥b archivedCheckedAt 同构）——
        // 原来扫板补投只记 targets，事后查不到当时被派单人窗口是否处归档态、什么时候查的。
        archiveCheckedAt: stamp().full,
        rootArchived,
        history: [...(prev?.history ?? []), { at: stamp().full, trigger, targets: okTargets, usedFollowup }].slice(-20)
      }
      state.orders[b.id] = nextAcct
      report.reposted.push({ id: b.id, assignee: member.name, claimed, targets: okTargets, failed: failTargets, usedFollowup, count })
    }

    // 新-4 修复（命门硬要求）：写回前「重读最新板→原位补丁补投行→writeText」三步全同步，
    // 其间绝不插任何 await（Node 单线程同步读改写才原子）；通知 await 全留在上方循环里。
    // await 期间别人派的新单/写的回执/做的编辑全部保留，不再被入口旧快照静默抹掉。
    if (patches.length) {
      const r2468 = 板读(team.taskBoardPath)
      const latest = r2468.文本 ?? null
      if (latest !== null) {
        let patched = latest
        for (const p of patches) {
          const found = findOrderBlock(patched, p.id)
          // 重读发现工单已删/已闭环→跳过该单补丁（不复活死单；通知已发、冷却已记，报告如实列）
          if (!found || isClosed(found.block)) { report.patchSkipped.push(p.id); continue }
          const u = updateOrder(patched, p.id, block => {
            if (/^- 扫板补投：/m.test(block)) return block.replace(/^- 扫板补投：.*$/m, () => p.markLine)
            if (/^- 回执：/m.test(block)) return block.replace(/^- 回执：/m, () => p.markLine + '\n- 回执：')
            return block.replace(/\n*$/, () => '\n' + p.markLine + '\n')
          })
          if (u !== null) patched = u
        }
        if (patched !== latest) writeText(team.taskBoardPath, patched)
      }
    }

    // P0 回执通知批·失败补投：主循环只扫未闭环单（isClosed 跳过），回执通知失败的单已闭环→须另起一趟。
    // 重读最新板确认仍闭环（顺带修「扫描时未闭环、送达时已闭环」滞后误报：单已删/回执被清→清账不复活不误投）→
    // 解析总指挥窗→followup 直送→留痕。每轮每单只补投一次：成功清账·失败保留账下轮再试。
    // 全程同步无异步等待（deliverToIndependentWindow 是 followup）；直接 mutate 内存 state（下方 saveScanState 统一持久化·不再各自 load/save 防覆盖）。
    if (!dryRun) {
      const r2491 = 板读(team.taskBoardPath)
      const latestRaw = r2491.文本 ?? null
      if (latestRaw !== null) {
        for (const [oid, acct] of Object.entries(state.orders)) {
          if (!acct?.receiptNotifyFailed) continue
          const found = findOrderBlock(latestRaw, oid)
          if (!found || !isClosed(found.block)) { delete state.orders[oid].receiptNotifyFailed; continue } // 单已删/不再闭环→清失败账
          // 补投不设自收发守卫（传 null）：回执通知目标是总指挥，扫板调用窗可能就是总指挥本人——本人扫板也应被 followup 唤醒验收（宁多送不漏送·扫板非自动重入无循环）。
          const delivery = resolveLeaderDelivery(oid, null, team)
          const sendAt = stamp().full
          const notifyText = '📬 鱼塘回执通知·补投（' + sendAt + ' 发送 · ' + triggerLabel + ' · 来自鱼塘插件直送）\n工单 ' + oid + ' 的回执此前自动通知未送达，现补投。\n下一步：请用 pond_read_board 读板验收（看结果、核证据，不合格打回重做）。' + NOTIFY_DELAY_NOTE
          let ok = false
          let reason = '没找到在线的总指挥窗（派单锚点失效＋现查无独立窗）'
          if (delivery) {
            const r = deliverToIndependentWindow(delivery, notifyText)
            ok = r.ok
            if (!ok) reason = r.reason
          }
          if (ok) { delete state.orders[oid].receiptNotifyFailed; report.receiptReposted.push(oid) }
          else { state.orders[oid].receiptNotifyFailed = { at: sendAt, reason }; report.receiptRepostFailed.push({ id: oid, reason }) }
          // ④：补投同样进历史账（板面单行只留最后一笔，补投那笔此前完全无痕）；共用外层统一 save 防覆盖。
          const notifyCount = pushReceiptNotifyHistory(state, oid, ok, ok ? '' : reason, triggerLabel + '补投', sendAt)
          markReceiptNotifyLine(team, oid, ok, triggerLabel + '补投', sendAt, notifyCount)
        }
      }
    }
    // FP-36 发言搬运趟（宪法 v1.6 §2.5）：板尾「时间｜名字｜内容」留痕行同步搬进纪要；预览不搬不留痕。
    // 只改 state 两键，持久化由下方统一 saveScanState 承担；板只读不改。
    if (!dryRun) {
      if (meetingDomain.transportMemberSpeech) meetingDomain.transportMemberSpeech(team, report, state, { at: stamp().full })
      else report.speechTransportFailed++
    }
    const scanAt = stamp().full
    // ⑦：扫板留痕——lastScan 带 bootId（区分哪次进程重启）；lastScanHistory 留最近 20 轮带 triggerDetail，
    // 解决「来路不明扫板」无从追溯（旧实现只存 lastScan 一轮、审计不记触发源）。预览模式不留痕。
    const triggerDetail = (TRIGGER_LABEL[trigger] || trigger) + '｜装窗 ' + installed.size + ' 扇｜重启延迟 ' + scanDelaySeconds + ' 秒｜bootId ' + bootId.slice(0, 8) + '…' + bootId.slice(-4)
    state.lastScan = { at: scanAt, trigger, dryRun, bootId }
    if (!dryRun) {
      const scanHist = Array.isArray(state.lastScanHistory) ? state.lastScanHistory : []
      state.lastScanHistory = [...scanHist, {
        at: scanAt, trigger, triggerDetail, bootId,
        scanned: report.scanned, closed: report.closed,
        reposted: report.reposted.length, failed: report.failed.length,
        receiptReposted: report.receiptReposted.length, receiptRepostFailed: report.receiptRepostFailed.length
      }].slice(-20)
      saveScanState(state, scanBase)
      // ⑦：每轮扫板记一条审计（auditSafe 裹异常不阻断）——重启/定时/人工三种触发源都可回溯。
      auditSafe('扫板', triggerDetail + '｜扫描 ' + report.scanned + '·闭环 ' + report.closed + '·补投 ' + report.reposted.length + '·失败 ' + report.failed.length + '·回执补投 ' + report.receiptReposted.length + '·回执补投失败 ' + report.receiptRepostFailed.length)
      // 批1单1·改5：扫板跳过原因汇总——一行审计＋panelState 透出面板可查（防每单刷屏·只记非空）。
      const skipParts = []
      if (report.skippedSelf.length) skipParts.push('自窗 ' + report.skippedSelf.length)
      if (report.unreachable.length) skipParts.push('未报到 ' + report.unreachable.length)
      if (report.skippedCooldown.length) skipParts.push('冷却 ' + report.skippedCooldown.length)
      if (report.skippedGrace.length) skipParts.push('宽限 ' + report.skippedGrace.length)
      if (report.skippedTest.length) skipParts.push('测试单 ' + report.skippedTest.length)
      if (skipParts.length) {
        const skipSum = '扫板跳过｜' + skipParts.join('·')
        auditSafe('扫板跳过', skipSum)
        panelState.scanSkip = '🐟 最近一轮扫板跳过：' + skipParts.join('、') + '。'
      }
    }
    return report
  }

  function formatScanReport(r) {
    if (r.error) return r.error
    if (r.skipped) {
      return '🐟 扫板报告（' + (TRIGGER_LABEL[r.trigger] || r.trigger) + '）\n上一轮扫板还在进行中，本轮跳过（互斥保护，不重复发通知）。\n下一步：不用管——本轮没扫的工单下轮扫板会补通知（冷却幂等保证不重复发）；也可稍后再手动 pond_scan_board。'
    }
    const lines = ['🐟 扫板报告（' + (TRIGGER_LABEL[r.trigger] || r.trigger) + (r.dryRun ? ' · 预览模式，不发送不留痕' : '') + '）']
    lines.push('共扫描 ' + r.scanned + ' 个工单：已闭环 ' + r.closed + ' 个（跳过），补投 ' + r.reposted.length + ' 个' + (r.dryRun ? '（预览）' : '') + '。')
    if (r.reposted.length) {
      lines.push('补投明细：')
      for (const x of r.reposted) {
        lines.push('- ' + x.id + ' → ' + x.assignee + '（' + (x.claimed ? '已认领待回执' : '未认领') + '）' +
          (x.dryRun ? '' : ' → ' + x.targets.join('、') + (x.usedFollowup ? '（直接唤醒）' : '') + (x.count > 1 ? '，第' + x.count + '次' : '')))
      }
    }
    if (r.skippedCooldown.length) lines.push('冷却跳过（刚补投过，不重复发）：' + r.skippedCooldown.join('、'))
    if (r.skippedMuted?.length) lines.push('已达上限静音（补投次数达上限，已静音不打扰）：' + r.skippedMuted.join('、'))
    // FP-03 问题2：宽限期分钟数不写死——动态取 scanCooldownMinutes 实际值（总指挥把冷却改成 30 分钟时，报告文案要跟着变）
    if (r.skippedGrace?.length) lines.push('宽限期跳过（刚派单/刚认领/最近状态变更，' + Math.max(0, Number(scanGraceMinutes) || 0) + ' 分钟内不补投·免得打扰）：' + r.skippedGrace.join('、'))
    if (r.skippedTest?.length) lines.push('测试单豁免（块首行含 CTEST- 或行尾 test:true 标记，不补投不通知）：' + r.skippedTest.join('、'))
    if (r.sendSkipped?.length) lines.push('发送前复核跳过（读板发现工单已闭环或已删，本轮不补投·不复活死单）：' + r.sendSkipped.join('、'))
    if (r.patchSkipped?.length) lines.push('补投行跳过（写回前重读发现工单已删/已闭环，不复活死单）：' + r.patchSkipped.join('、'))
    if (r.blocked.length) lines.push('受阻工单（不补投，请总指挥处理）：' + r.blocked.join('、'))
    if (r.unreachable.length) {
      lines.push('无法通知：')
      for (const x of r.unreachable) lines.push('- ' + x.id + '：' + x.reason)
    }
    if (r.failed.length) {
      lines.push('补投失败（' + autoScanRetry('下轮扫板重试', '自动扫板已关闭·需人工再扫') + '）：')
      for (const x of r.failed) {
        let line = '- ' + x.id + ' → ' + x.targets.join('、')
        // A⑤：失败原文进工具返回明细（不裸报错＝带人话下一步）；板上补投行只写人话（lastFailure 状态账已按 FP-24 瘦身删除）
        if (x.details?.length) line += '\n  原因：' + x.details.map(d => d.target + '：' + d.reasons.join('；')).join(' ｜ ')
        lines.push(line)
      }
      lines.push('下一步：这些单本轮没送达（目标窗口可能关了/漏装/句柄失效），下轮扫板自动重试；急单请总指挥用 send_message 手动通知，或确认目标窗口在线后重扫。')
      lines.push('（②A 独立窗标识＝窗口名#句柄id尾6位，用于对账；写「安装序号」表示拿不到句柄id、只能按安装顺序标，不代表同一次安装。）')
    }
    if (r.receiptReposted?.length) lines.push('回执通知补投（已投递总指挥（对方可能排队约30秒）·请读板验收）：' + r.receiptReposted.join('、'))
    if (r.receiptRepostFailed?.length) {
      lines.push('回执通知补投仍未送达（' + autoScanRetry('下轮再试', '自动扫板已关闭·需人工再扫') + '）：')
      for (const x of r.receiptRepostFailed) lines.push('- ' + x.id + '：' + x.reason)
    }
    // FP-36 发言搬运计数（宪法 v1.6 §2.5（1）五类分列·不另发通知）：分母＝含分隔符的候选行数，六数之和即候选行数。
    const spSum = (r.speechTransported ?? 0) + (r.speechTransportUnmatched ?? 0) + (r.speechTransportRejected ?? 0) + (r.speechTransportDuplicate ?? 0) + (r.speechTransportOutOfScope ?? 0) + (r.speechTransportFailed ?? 0)
    if (spSum > 0) {
      lines.push('发言搬运：成功 ' + (r.speechTransported ?? 0) + ' 行（板尾留痕原文逐字追加进纪要「各成员发言」段）。')
      lines.push('发言未搬：含分隔符但格式不符 ' + (r.speechTransportUnmatched ?? 0) + ' 行；名字/内容闸拒 ' + (r.speechTransportRejected ?? 0) + ' 行；重复跳过 ' + (r.speechTransportDuplicate ?? 0) + ' 行（已搬过或纪要已有同文）；本场不收 ' + (r.speechTransportOutOfScope ?? 0) + ' 行（没有正在开的会／同时开多个会未标场次／会已收尾／场次文件不可读）；写入失败 ' + (r.speechTransportFailed ?? 0) + ' 行（会议记录写入被拒或冲突重试耗尽）。')
    }
    lines.push('下一步：' + (r.dryRun ? '确认没问题后去掉 dryRun 再跑 pond_scan_board 实际补投。' : '未闭环工单已补通知；受阻／无法通知的请总指挥人工处理。'))
    return lines.join('\n')
  }

  // 自动扫板（重启/定时）：任何异常都不抛出，只留日志（不能因扫板炸了插件）
  async function runAutoScan(trigger) {
    try {
      const team = loadTeam()
      if (!team || team.error) return
      const r = await scanBoardCore(team, { dryRun: false, trigger, signal: new AbortController().signal })
      if (r.error) {
        console.error('[fish-pond] 扫板（' + trigger + '）：' + r.error)
        return
      }
      if (r.reposted.length || r.failed.length) {
        console.log('[fish-pond] 扫板（' + trigger + '）：补投 ' + r.reposted.length + ' 个，失败 ' + r.failed.length + ' 个')
      }
    } catch (e) {
      console.error('[fish-pond] 扫板异常（' + trigger + '）：' + (e?.message ?? String(e)))
    }
  }

  // 重启扫板：原生 setTimeout（不依赖 timer 服务，永远可用）；每装好一个窗口重置计时（防抖），
  // 最后一个窗口装好 scanDelaySeconds 秒后扫一次——重启后窗口陆续创建，等装齐再扫不漏窗
  let scanTimer = null
  function scheduleScan() {
    if (scanDelaySeconds <= 0) return
    if (scanTimer) clearTimeout(scanTimer)
    scanTimer = setTimeout(() => {
      scanTimer = null
      runAutoScan('restart')
    }, scanDelaySeconds * 1000)
    if (typeof scanTimer.unref === 'function') scanTimer.unref() // 不阻止进程退出
  }
  ctx.effect(() => () => {
    if (scanTimer) { clearTimeout(scanTimer); scanTimer = null }
  }, 'fish-pond.scan-timer')

  const maybeInstall = (agent, reschedule = true) => {
    if (installed.has(agent)) return
    let membership = null
    try {
      membership = 插件成员信息(agent)
      if (typeof ctx.subagents?.namesOf !== 'function') 记通道故障('装窗', '宿主无 subagents.namesOf 接口，装窗判定降级为插件自有（取不到窗口名的窗不落盘）')
    } catch (e) {
      记通道故障('装窗成员查询', '窗' + (agent.membership?.name ?? '?') + '／会话' + (agent.session?.header?.id ?? '?') + '：' + (e?.message ?? String(e)))
      membership = null
    }
    if (membership === undefined || membership === null) {
      记通道故障('装窗', '插件自有判定也认不出该窗成员身份（不在现查名单或取不到窗口名），本窗不装')
      return // 不是 Team 成员窗口，不装（已留痕亮红·令K1a-1）
    }
    try {
      // 令K1a-1：团未启用是 rc.5 常态（defaultEnabled=false）⇒装窗即判定并留痕亮红，禁静默装窗
      if (typeof ctx.agentTeams?.isEnabled === 'function') {
        try { if (ctx.agentTeams.isEnabled(agent) !== true) { if (!isUniqueWindowTarget(membership?.name, membership)) { auditSafe('团队启用态警告', '窗口：' + independentWindowLabel({ targetName: membership?.name, agent }, 0) + '｜独立窗直送通道不依赖团队开关·开关关降为警告非故障·真机核留Mac复验4') } else 记通道故障('团未启用', '宿主团队模式未启用（rc.5 默认 defaultEnabled=false）：请先在根会话的模型与推理等级菜单打开「启用智能体团队协作」；未启用时窗口侧功能停用') } } catch (e) { 记通道故障('isEnabled', e) }
      }
      installed.set(agent, install(agent, membership))
      if (reschedule) scheduleScan() // ⑥ 重启扫板触发点：窗口装好后防抖计时（补装重试不扰防抖）
    } catch (e) {
      console.error('[fish-pond] 窗口安装失败：', e); 记通道故障('窗口安装', e)
    }
  }

  // A④（P0 修复）：漏装重试——agent/created 时窗口可能还在 provisioning，tryMembership 返回 undefined 而漏装；
  // 扫板前重扫现查名单补装（不重启即通）。reschedule:false 不重置重启防抖计时。maybeInstall 内部已裹异常，单窗失败不阻断其余。
  function sweepInstall() {
    let agents = []
    try { agents = ctx.agents?.list?.() ?? [] } catch (e) { 记通道故障('扫板取窗名单', e); return }
    for (const agent of agents) maybeInstall(agent, false)
  }

  // 处理插件加载时已存在的 agent（官方同款）
  try {
    for (const agent of ctx.agents?.list?.() ?? []) maybeInstall(agent)
  } catch { /* 忽略 */ }

  // 令K1c P2-6 升级明示（锚040①）：首启检测老格式/老键身份记录→审计留痕「老窗需重报到」一次性幂等（面板明示经 selfCheck 升级项）。
  // 老格式＝string 值；老键＝object 缺 targetName 字段（K1c 前按 targetName 落盘）。marker 幂等：审计已含明示则不重复写。
  try {
    const 老 = Object.values(loadIdentities() ?? {}).filter(x => typeof x === 'string' || (x && typeof x === 'object' && x.targetName === undefined)).length
    if (老 && !(readText(auditFile()) ?? '').includes('身份持久化升级明示')) {
      auditSafe('升级明示', '身份持久化升级明示：升级为按窗口会话编号（header.id）落盘·老格式不读不迁移·老格式/老键记录 ' + 老 + ' 条·老窗需重报到一次')
    }
  } catch { /* 升级明示失败不阻断插件主体 */ }

  ctx.on('agent/created', ({ agent }) => maybeInstall(agent))
  ctx.on('agent/disposed', ({ agent }) => {
    try {
      installed.get(agent)?.dispose()
    } catch { /* 忽略清理失败 */ }
    installed.delete(agent)
  })

  // ⑥ 定时扫板：可选订阅官方 timer 服务（cordis ctx.inject：依赖就绪才启动子插件，服务缺失不抛错）。
  // 当前 DSH 实例是否装载 timer 待核实（desktop-runtime.json sharedPackages 有 timer，profile 清单未见）——
  // 缺失时静默降级：重启扫板＋人工扫板仍可用，不阻断任何功能。interval 挂 timer 子插件 effect，卸载自动清理。
  if (scanIntervalMinutes > 0) {
    try {
      ctx.inject(['timer'], (timerCtx) => {
        timerCtx.interval(() => { runAutoScan('timer') }, scanIntervalMinutes * 60000)
      })
    } catch { /* timer 服务不可用：静默降级 */ }
  }

  // ---- 件8 三区取数（旁挂只读新增·不改既有板行解析·零写入零模型） ----
  // 第三区按行首【待裁】精确判（容全角方括号／前后空格／标签内嵌他字），禁按内容词「裁断」判。
  // 计数按「项」拆：行内以圈数字或分号分隔者拆多项；无分隔符按1项。此口径已明写报总指挥核。
  // 凭据安全：只显摘要＋原文指针；摘要本身过凭据六式，命中即整条降级为已隐去但保留指针。
  const 导出凭据式 = [
    /(password|passwd|pwd)[^\S\n\r\u2028\u2029]*[:=：＝][^\S\n\r\u2028\u2029]*\S*/gi,
    /(secret|api[_-]?key|access[_-]?token|token)[^\S\n\r\u2028\u2029]*[:=：＝][^\S\n\r\u2028\u2029]*\S*/gi,
    /Bearer[^\S\n\r\u2028\u2029]+[A-Za-z0-9._\-+/=]+/g,
    /sk-[A-Za-z0-9\-]{8,}/g,
    /[A-Za-z0-9_\-+]{32,}/g,
    /(密码|密钥|令牌)[^\S\n\r\u2028\u2029]*[:：=＝][^\S\n\r\u2028\u2029]*\S*/g
  ]
  // 面板行话词集（立法小单E项19·施工时程序取自立法件内联·改此表须走五步铁律）
  const 面板行话词集 = Object.freeze(['判据', '硬序', '硬闸', '闸值', '预锚', '反证', '反例', '正例', '先红', '后绿', '假绿', '假红', '夹具', '旁挂', '承重件', '滚存', '闭行', '指纹', '字节数', '回归', '幂等', '原子写', '乐观锁', '断言', '词面扫', '退路', '隔离四项', '拆行', '上界估', '落盘', '锚索引', '判别力', '镜像', '沙盒', '口径', '中间态', '零夹带', '还原核'])
  // 扫法硬序：先剔豁免串（文件名／技术专名）再扫，禁未剔先扫
  const 面板行话豁免 = s => String(s).replace(/[A-Za-z0-9_\-./]+\.(?:md|json|mjs|cjs|txt|docx)/g, ' ').replace(/Qoder|Win11|Mac|index\.js|client\.js/g, ' ')
  // 降级条可搜文字：原文中不含行话词与凭据形态的最长前缀（至少2字）；全隐则返空由行首标签兜底
  const 安全前缀 = s => {
    for (let n = Math.min(s.length, 40); n >= 2; n--) {
      const p = s.slice(0, n)
      if (面板行话词集.some(w => 面板行话豁免(p).includes(w))) continue
      if (导出凭据式.some(re => { re.lastIndex = 0; return re.test(p) })) continue
      return p
    }
    return ''
  }
  const 待裁行判 = l => /^\s*[【［]\s*待裁[^】］]*[】］]/.test(l)
  const 待裁正文 = l => l.replace(/^\s*[【［]\s*待裁[^】］]*[】］]\s*/, '')
  function 面板等你点头() {
    const team = loadTeam()
    if (!team || team.error) return { 态: '未知', 因: '团队配置读不到', 项: [] }
    const 板绝 = path.resolve(team.taskBoardPath)
    const r2739 = 板读(板绝)
    if (r2739.error) return { 态: '未知', 因: r2739.error, 项: [] }
    const raw = r2739.文本
    if (raw === null) return { 态: '未知', 因: '任务板读不到', 项: [] }
    const 行 = raw.split('\n')
    const 项 = []
    let 待裁序 = 0
    for (let i = 0; i < 行.length; i++) {
      if (!待裁行判(行[i])) continue
      待裁序++
      const 正文 = 待裁正文(行[i])
      const 拆 = 正文.split(/[①②③④⑤⑥⑦⑧⑨⑩；;]/).map(s => s.trim()).filter(Boolean)
      const 目 = 拆.length ? 拆 : [正文.trim() || '（这一行没写内容）']
      for (const t of 目) {
        let 敏 = 0, 净 = t
        for (const re of 导出凭据式) 净 = 净.replace(re, () => { 敏++; return '' })
        const 拟 = 净.length > 40 ? 净.slice(0, 40) + '…' : 净
        const 行话 = 面板行话词集.filter(w => 面板行话豁免(拟).includes(w))
        const 隐 = 敏 > 0 || 行话.length > 0
        const 前 = 隐 ? 安全前缀(t) : ''
        const 摘要 = !隐 ? 拟 : 前 ? 前 + '…（其余已隐去）' : 敏 > 0 ? '这一条含敏感内容，已隐去' : '有一条事项等你点头（内容含专业词已隐去）'
        const 落点 = 前 ? '搜「' + 前 + '」或找第' + 待裁序 + '条标【待裁】的行' : '找第' + 待裁序 + '条标【待裁】的行'
        const 指针 = '任务板 第' + (i + 1) + '行（' + (隐 ? 落点 : '搜「' + 拟.replace(/…$/, '') + '」可定位') + '）'
        项.push({ 摘要, 指针, 行: i + 1, 已隐去: 隐 })
      }
    }
    return { 态: 项.length ? '有' : '暂无', 项, 因: '' }
  }
  // ---- FP-06b 面板数据桥：可选注入 connection 注册 /api 只读数据＋编辑路由（与 timer 可选注入同款） ----
  // 面板编辑复用自研工具：defineTools(null, panelState) 产出一套面板专用工具表（agent=null，改派实时通知降级由扫板兜底），
  // 路由调用 execute(args, panelCaller) 经 viaPanel override 绕过窗口身份；不传 override 的普通窗口调用行为完全不变。
  // connection 缺失（纯命令行运行时）回调不触发，面板不可用但 12 工具照常；任何异常都不阻断插件主体。
  try {
    // P0-2（V3步5）：默认池归属确认话术——走默认池时注入 teamHint（经 panelHints 透出到面板）；照常载入默认池＝不硬拦保开箱体验；不自动切换（activeTeam 只从 config 取）。
    if (默认池) panelState.teamHint = '🐟 团队归属提示：本实例未配置专属团队，当前载入默认池「示例团队」。插件不会自动切换到别的团（各团数据天然隔离）。若你的团不是示例团队，请用户把插件配置里的「当前干活的团」改成你的团名，再重启。'
    const panelToolMap = Object.fromEntries(defineTools(null, panelState).map(t => [t.name, t]))
    registerPanelServer(ctx, {
      pondRoot, teamsDir, activeTeam,
      // R1（P1-010）：面板取「运行时当前团」的 getter——切/建/删团后 activeTeam 常量不再更新，面板一律用它。
      activeTeamGet: 当前团取,
      configActiveTeam: activeTeam,
      allTeamNames, validateTeam, readText,
      allOrderBlocks, assigneeOf, orderStatus, isClosed,
      leaderName,
      面板等你点头,
      version: pluginVersion, // P2-1：健康探针取版本（诚实读 package.json）
      runtimeIdentities, // E 乙：在线已报到窗口运行期 overlay（只读内存·绝不写盘）
      archivedIdentities, // 归档态 live 路：已归档窗运行期名单（谓词甲·面板 archivedOffline 态数据源）
      archivedTargetNames, // 归档态落盘离线路：roster name→id 映射（谓词乙·R3 增强·重启后离线归档窗）
      archiveAware: () => archiveAware, // 注入可见化：workspaceRegistry 是否就绪（面板头部小字提示）
      archiveFallback: () => 归档回退, // 批23（23号·F6）：回退态显式话术（未注入/注入失败·面板状态行数据源）
      selfCheck: readSelfCheckReport, // 令011 7.3：面板只读最近一次自检报告（不在每次 GET 重跑，避免频繁写盘）
      panelHints: () => ({ restoreHint: panelState.restoreHint, lockRejectHint: panelState.lockRejectHint, memberDeletedHint: panelState.memberDeletedHint, takeoverHint: panelState.takeoverHint, saveRejectHint: panelState.saveRejectHint, teamHint: panelState.teamHint, scanSkip: panelState.scanSkip }), // P1-4（V3步3）：hints 透出＝panelState 七槽预览（scanSkip＝批1单1改5·扫板跳过原因汇总·只读·非活跃团由 panel-server 置 null）
      通知账摘要: () => 通知账.slice().reverse(), // P1-3（V3步4）：通知三态账摘要（最新在前·只读内存账·面板 pendingNotifications 数据源）
      tools: panelToolMap
    })
  } catch (e) {
    // 补项甲②（降噪）：同 boot 只提示一次，多窗 install 各失败一次不刷屏
    if (!面板桥Warned) {
      面板桥Warned = true
      console.error('[fish-pond] 面板数据桥注册失败（本 boot 仅提示一次；不影响窗口工具）：', e?.message ?? e)
    }
  }

  // 报到口令：顶层订阅 agent/pre-step（官方 client-ui-forge 同款写法），按 agent 查安装记录
  // 注意：pre-step 是瀑布式事件，统一读 next() 返回的 decision.messages（官方核实 payload 也带 messages，读 decision 兼容两者，见下方 G 注释）
  // 三层防线保留（移交账本 4.3，血泪铸成）：①反向扫描找最近一条 ②发送者校验（仅 lead 的 Team 消息可触发）③剥前缀后开头匹配
  // B 锁定语义：同名（同 memberId）幂等／异名拒绝；名字表从配置动态生成（正则转义）
  // ① 锁判定增强＝内存身份 ?? 持久化身份（堵删成员后异名绕过漏洞：内存失效但持久化锁仍在）
  // ④ 报到口令可带团名（「团名·XX报到」等）：非活跃团拒绝并提示换团流程；活跃团剥掉团名继续
  // G 角色过滤（官方源码已核实 0.2.2-rc.1）：消息带 role；Team 消息经 createUserMessage 以 user 角色注入、
  // 前缀「Team message from <名字>:」独立成首个内容块（dsh-experimental-agent-team/lib/index.js L1591-1609）；
  // pre-step 的 payload 与 decision 都带 messages（dsh-agent-loop/lib/index.js L685-697），读 decision 兼容两者。
  // 保守兼容：仅当 role 明确存在且非 user 才跳过，无 role 字段的旧形态保持原行为
  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next() // 必须恰好调用一次 next()，拿到最终 decision
    try {
      const record = installed.get(payload.agent)
      if (record) {
        // ★组3 ②B：每轮刷新最近活跃时刻（谁在干活谁最新）。纯内存增量，绝不写盘（FP-11 安全）。
        record.state.lastActiveAt = Date.now()
        const wk = windowKey(payload.agent) // 令K1c 甲路编号当钥匙：本窗会话编号（落盘键·动态取防 provisioning 竞态 stale）
        const team = loadTeam()
        if (team && !team.error && Array.isArray(team.members) && team.members.length) {
          const names = team.members.map(m => escapeRegExp(m.name)).join('|')
          const checkinRe = new RegExp('^(' + names + ')\\s*(报到|报道)')
          // C 串台乙口径（投票 3:0·板 L1607/L1676·复测组5）：只拒叙述性后缀词（完毕/完成/成功）＝转述非口令，
          //   不拒一切后续字符（「报到了」「报到！」是用户日常正常打法·语气词非叙述·必须锁）。两类窗共同底线。
          const narrSuffixRe = /^(完毕|完成|成功)/
          // C 独立窗（公共名 lead／role=lead）无前缀消息＝口令独占一行：报到/报道后只允许 语气词＋句末标点（。！？~）＋空白，
          //   随即行尾（\n 或结尾）；同行接正文（「报到，工单…」）不算口令 → 拒。语气词（了/啦/呀…）属口令本身非正文
          //   （复测组5 第2b步：「队长报到了」单独一行必须锁·板 L1687；口径精化板 L1676「不允许其他任何字」＝不允许其他任何正文字）。
          //   后面可跟正文（\n 起）保开场提示词接续（第12步）。小弟窗＋队长 Team 消息＝开头匹配·同行允许正文（保派小弟初始指令）。
          const ownLineRe = /^[了啊呀哦噢呢吧嘛呗咯哈哟哩咧喽啦嘞呐喔啰]?[。！？~]?\s*(?:\n|$)/
          const teamNames = allTeamNames()
          const teamRe = new RegExp('^(?:到|在)?(' + teamNames.map(escapeRegExp).join('|') + ')[·:：\\s]+')
          const msgs = Array.isArray(decision.messages) ? decision.messages : []
          for (let i = msgs.length - 1; i >= 0; i--) {
            const msg = msgs[i]
            // G 角色过滤：官方消息带 role（user/assistant/…），只扫 user；无 role 字段的旧形态不跳过（保守兼容）
            const role = msg && typeof msg === 'object' ? (msg.role ?? msg.message?.role) : undefined
            if (typeof role === 'string' && role !== 'user') continue
            const raw = extractText([msg])
            // C 乙分流依据：是否队长 Team 消息（带 `Team message …:` 前缀·防线②已验发送者为 lead）→ 主通道·开头匹配·豁免独占一行。
            //   无前缀（派小弟初始指令／开场提示词／用户手打贴文）→ 按窗口类型分流（小弟窗开头匹配／独立窗口令独占一行）。
            const hasTeamPrefix = /^Team message[^\n]*:/im.test(raw)
            // 防线② 发送者校验（Bug⑦）：Team message 前缀里带 from 发送者，只有 lead 发来的指令才允许触发报到；
            // 成员的回报消息（如「成员报到成功」）绝不能劫持别的窗口身份
            const from = raw.match(/^Team message[^\n]*?from\s+([A-Za-z0-9_-]+):/im)
            if (from && from[1] !== leadTargetName()) continue
            // 防线③ 剥掉 Team message 前缀行（Bug⑥），成员窗口全靠这条通道报到
            let t = raw.replace(/^Team message[^\n]*:\s*/im, '').trimStart()
            // ④ 团名识别：仅当团名前缀后紧跟报到口令才处理（普通聊天提到团名不误触发）
            const tm = t.match(teamRe)
            if (tm) {
              const rest = t.slice(tm[0].length).trimStart()
              // 通用报到模式（不限活跃团成员：跨团成员名也能识别并拒绝，避免跨团报到静默漏判）
              if (/^[^\s·:：]+\s*(报到|报道)/.test(rest)) {
                if (tm[1] !== 当前团取()) {
                  record.state.teamHint = '🐟 报到被拒绝：本插件实例当前只活跃「' + 当前团取() + '」团，不能报到「' + tm[1] + '」团。\n下一步：换团是用户级操作——请用户把插件配置里的「当前干活的团」改成新团名，再重启 DSH 重新报到（旧团身份不迁移，各团数据天然隔离）。'
                  break
                }
                t = rest
              }
            }
            const m = t.match(checkinRe)
            if (!m) {
              // 批23（21号·F3）：未知名显形——形如「XX报到/报道」但非成员名非团队名→注入可见提示（本轮可见＋restoreHint 下轮兜底）·仍 continue 不挡更早有效报到
              const 未知 = t.match(/^([^\s·:：]+)\s*(报到|报道)/)
              if (未知 && 未知[1] !== 当前团取()) {
                record.state.restoreHint = '🐟 报到未识别：没有「' + 未知[1] + '」这个团队（本实例活跃团「' + 当前团取() + '」）。\n下一步：可选：' + team.members.map(x => x.name).join('、') + '。'
                if (Array.isArray(decision.messages)) decision.messages.push(makeUserMessage(record.state.restoreHint))
              }
              continue
            }
            // C 乙①（两类窗共同底线）：叙述性后缀（完毕/完成/成功）＝转述非口令 → 拒，继续反扫更早消息（不因前一条无效整批放弃·第14步）。
            const after = t.slice(m[0].length)
            if (narrSuffixRe.test(after)) continue
            // C 乙②：独立窗（公共名／role=lead）无前缀消息要求口令独占一行（同行接正文不算口令）；小弟窗＋队长 Team 消息＝开头匹配·同行允许正文。
            //   两类窗都不加「第一条消息」守卫（先聊后报到／重启后重新报到／开场接续各自落在其本轮批次·反扫必见·板 L1675）。
            const requireOwnLine = !hasTeamPrefix && !isUniqueWindowTarget(record.state.targetName, record.state.membership)
            if (requireOwnLine && !ownLineRe.test(after)) continue
            const member = findMember(team, m[1])
            if (!member) { // G/S7：名字在口令里但不在配置（无效名字），继续向前扫，不挡更早的有效报到
              // O2：无效名字不静默——回「没这个成员＋可选名单」轻提示（restoreHint 下轮可见），仍 continue 不挡更早有效报到
              record.state.restoreHint = '🐟 报到未识别：团队里没有「' + m[1] + '」。\n下一步：可选：' + team.members.map(x => x.name).join('、') + '。'
              // 批1单1·O9：提示本轮可见（注入 decision.messages；restoreHint 下轮兜底仍在）。不报错不阻断·不锁不写。
              if (Array.isArray(decision.messages)) decision.messages.push(makeUserMessage(record.state.restoreHint))
              continue
            }
            // ① 锁判定＝内存 ?? 持久化：删成员后内存身份失效，持久化锁仍挡异名（须用户重置）
            // 令K1c：按窗口会话编号读持久锁（键唯一·公共名窗亦可读·免报到）；header.id 缺失不读（内存态防串台）；旧格式不读。
            let current = record.state.identity
            if (!current && wk) {
              const persisted = loadIdentities()[wk]
              if (persisted && typeof persisted === 'object') {
                current = findMemberById(team, persisted.memberId) ?? findMember(team, persisted.name) ?? { memberId: persisted.memberId, name: persisted.name }
              }
            }
            // P1-009：在册谓词——旧身份（内存或持久化）须在「当前团」成员表在册才认锁；memberId 优先、name 兜底。
            // 切团/删团后旧身份不在当前团→不认锁放行（内存不清·本团无覆盖时切回自动恢复）；批15修1 语义保持。
            if (current) {
              const 在册 = findMemberById(team, current.memberId) ?? (current.memberId ? undefined : findMember(team, current.name))
              if (!在册) current = null
            }
            if (current && current.memberId === member.memberId) {
              // B 同名幂等（以 memberId 判定：用户改名后用新名报到，查到同 id 算同名，改名不断锁）
              record.state.identity = member
              record.state.lockRejectHint = null
              // ⑤第1刀：同名幂等不再静默——确认感（动作＋对象＋下一步）走 restoreHint 通道注入，下轮可见。
              record.state.restoreHint = confirmTemplate('🐟 报到成功（同名幂等，身份不变）', '你是「' + member.name + '」，身份保持锁定。', '', '', '照常开工干活。')
              record.state.memberDeletedHint = null
              record.state.teamHint = null
              record.state.takeoverHint = null
              record.state.saveRejectHint = null
              // G 身份不变不写盘：仅当持久化条目缺失/过期（改名、locked 缺失）时才写
              // 令K1c：按窗口会话编号落盘（键唯一·公共名窗亦落盘·免报到）；header.id 缺失不落盘（saveIdentity 内部守卫双保险）。
              if (wk) {
                const persisted = loadIdentities()[wk]
                const pid = persisted && typeof persisted === 'object' ? persisted.memberId : null
                const pname = persisted && typeof persisted === 'object' ? persisted.name : null
                if (pid !== member.memberId || pname !== member.name || persisted?.locked !== true) {
                  const r = saveIdentity(wk, member, record.state.targetName)
                  if (r && r.rejected) record.state.restoreHint = r.hint
                  if (r && r.rejected) record.state.saveRejectHint = r.hint
                }
              }
              // rc.5 首报审计两态：同名幂等/盘上 stale 匹配也可能是「该团该窗键首报」——补一行审计（已存在则跳过）
              首报补绑审计(wk, member, record)
              // O3 幂等短路：身份未变，不重复接管其他窗（不产生多余让渡留痕）；确认感已由上方 restoreHint 提供
              break
            }
            if (current && current.memberId !== member.memberId) {
              // B 异名拒绝：身份已锁定，不变；提示写进身份上下文，窗口下轮能看到并转告用户
              record.state.lockRejectHint = '🐟 报到被拒绝：本窗口身份已锁定为「' + current.name + '」，不能换成「' + member.name + '」。如确需更换，请请示用户（用户确认后由总指挥用 pond_reset_identity 重置本窗口身份）。重置须用户明示 confirm:true，成员自己换不了。'
              // 批1单1·O9：提示本轮可见（注入 decision.messages；lockRejectHint 下轮兜底仍在）。不报错不阻断·不锁不写。
              if (Array.isArray(decision.messages)) decision.messages.push(makeUserMessage(record.state.lockRejectHint))
              break
            }
            // 未报到：设定身份＋锁定＋持久化（重启不丢·令K1c 按窗口会话编号·公共名窗免报到）
            record.state.identity = member
            record.state.restoreHint = null
            record.state.lockRejectHint = null
            record.state.memberDeletedHint = null
            record.state.teamHint = null
            record.state.takeoverHint = null
            record.state.saveRejectHint = null
            if (wk) { const r = saveIdentity(wk, member, record.state.targetName); if (r && r.rejected) record.state.restoreHint = r.hint; if (r && r.rejected) record.state.saveRejectHint = r.hint }
            // P2-8 身份续用审计：报到＝启动后首操作之一（同名幂等分支不审·首锁才审）
            身份续用核()
            // F 报到审计（投票⑤乙 3:0·板 L1610/L1632/L1686·复测组5 第13步）：仅首锁写一次（同名幂等分支不写·防刷屏）；
            //   独立窗也写——真串台恰发生在独立窗（落盘零痕迹）·补重启后仍可追溯的落盘取证。写的是 审计日志.md，
            //   绝不写 窗口身份.json（FP-11 功能语义照旧·独立窗身份不落盘）；只记 窗口标识＋成员名＋memberId（时间由 audit 行首 stamp 提供）·绝不记凭据。
            //   审计失败不阻断报到（auditSafe 兜底）。
            auditSafe('报到', '窗口：' + (record.state.targetName ?? '（未知）') + ' ｜ 成员：' + member.name + '（' + member.memberId + '）｜ 窗键：' + (wk || '—') + ' ｜ ' + (wk && record.state.saveRejectHint ? '报到未落盘（身份拒写）' : '首次锁定'))
            const taken = takeoverOtherWindows(member, payload.agent)
            if (taken.length) record.state.takeoverHint = newWindowTakeoverHint(taken, member)
            break // 找到最近一条有效报到即止
          }
        }
      }
    } catch {
      // pre-step 任何异常都不能阻断轮次
    }
    return decision // 无论是否拦截，都要把 decision 原样还给上游
  })

  // 插件卸载时清理全部（官方同款）
  ctx.effect(() => () => {
    for (const record of installed.values()) {
      try {
        record.dispose()
      } catch { /* 忽略 */ }
    }
    installed.clear()
  }, 'fish-pond.install()')

  // ---- 给单个窗口装鱼塘，返回 { dispose, state }（官方 install 模式） ----
  function install(agent, membership = null) {
    const scoped = agent.ctx
    const state = {
      identity: null, // 该窗口报到的身份（成员对象），null=还没报到
      targetName: membership?.name ?? null,
      membership, // 供 leadTargetName 动态取 lead 目标名
      lastActiveAt: 0, // ★组3 ②B：最近一轮活跃时刻（纯内存·绝不落盘·FP-11 安全）。回执选窗按它降序取首
      restoreHint: null, // 重启恢复失败提示（G7：不再静默丢失）
      lockRejectHint: null, // 异名报到拒绝提示
      memberDeletedHint: null, // ① 成员被删身份失效提示
      takeoverHint: null, // 令036/039 跨窗让渡提示（老窗被让渡／新窗接管来源）
      saveRejectHint: null, // 令041 拒写提示独立通道（context两分支可见·本窗报到成功清）
      teamHint: null // ④ 跨团报到拒绝提示
    }
    const disposers = []
    const register = (disposer) => {
      if (typeof disposer === 'function') disposers.push(disposer)
    }

    // 重启后自动恢复身份（Bug⑤修复·令K1c 免报到）：按窗口会话编号读盘（键唯一·公共名窗亦可恢复），只认新格式 object，按 memberId 查（改名不断锁）。
    // header.id 缺失不恢复（内存态防串台）；旧格式（值为名字字符串）一律不读不兼容不迁移（FP-11 设计决策），视为未报到。
    const wk = windowKey(agent)
    if (wk) {
      const team = loadTeam()
      const persisted = loadIdentities()[wk]
      if (persisted && typeof persisted === 'object' && persisted.locked === false) state.takeoverHint = '身份已让给新窗，如需接回请在本窗重新报到'
      if (persisted && typeof persisted === 'object' && persisted.locked !== false && team && !team.error) {
        const member = findMemberById(team, persisted.memberId) ?? findMember(team, persisted.name)
        if (member) {
          state.identity = member
          const needUpgrade = persisted.memberId !== member.memberId || persisted.name !== member.name || persisted.locked !== true
          if (needUpgrade) { const r = saveIdentity(wk, member, state.targetName); if (r && r.rejected) state.restoreHint = r.hint; if (r && r.rejected) state.saveRejectHint = r.hint }
        } else {
          state.restoreHint = '🐟 上次的身份没能恢复（成员可能已从团队配置删除）。误删请用户恢复配置（身份自动恢复）；确删请总指挥用 pond_reset_identity 重置本窗口后重新报到。'
        }
      }
    }

    // ① 动态身份上下文：每轮组装时实时重取成员（I/S6 配置热更新传导），带锁定状态与拒绝/恢复/失效提示
    try {
      register(scoped.systemPrompt.context({
        name: 'fish-pond:identity',
        order: scoped.systemPrompt.getContextOrder('TEAM_IDENTITY'),
        text: () => {
          const team = loadTeam()
          if (state.identity) {
            const fresh = currentMember(state)
            if (!fresh) {
              // ① 删成员语义：身份失效（锁记录保留，异名报到仍被拒），工具暂停，须用户重置
              // 批13低偏1：话术分流——跨团（切团后身份属旧团）≠ 真删成员卡
              const 跨团判 = 身份跨团判(state.identity)
              if (跨团判.跨团) {
                // 批15修1：跨团不置 null——identity 原位保留每轮重判；切回主团后 currentMember 自动命中恢复（39号P1并发切团永久失效根治）
                state.memberDeletedHint = '🐟 你不在当前团：本窗口身份属于「' + 跨团判.名单.join('、') + '」，当前团成员表里没有你。\n下一步：在本窗重新报到（发「XX报到」），或由总指挥切回原团继续（切回后自动恢复·无需重启）。'
              } else if (删团判(state.identity, windowKey(agent))) {
                // 批22（10号·0.8.6 删除团）：真删团（任何团都查不到＋台账有据）≠ 删成员卡——话术分流防误报
                state.identity = null
                state.memberDeletedHint = '🐟 你的团已被删除·请重新报到：本窗口身份所属团队已被总指挥删除（删团台账有据）。\n下一步：请用户确认后由总指挥用 pond_reset_identity 重置本窗口，再报到到现存团队。'
              } else {
                state.identity = null
                state.memberDeletedHint = '🐟 你的成员卡已从团队配置里删除，身份已失效（锁记录保留，异名报到仍会被拒绝）。\n下一步：请用户确认后由总指挥用 pond_reset_identity 重置本窗口，再重新报到；如是误删，用户恢复配置后身份自动恢复。'
              }
            } else {
              state.identity = fresh
              state.memberDeletedHint = null
              let txt = buildIdentityText(fresh, team)
              if (state.lockRejectHint) txt += '\n' + state.lockRejectHint
              if (state.teamHint) txt += '\n' + state.teamHint
              if (state.takeoverHint) txt += '\n' + state.takeoverHint
              if (state.saveRejectHint) txt += '\n' + state.saveRejectHint
              return txt
            }
          }
          const hints = []
          if (state.restoreHint) hints.push(state.restoreHint)
          if (state.lockRejectHint) hints.push(state.lockRejectHint)
          if (state.memberDeletedHint) hints.push(state.memberDeletedHint)
          if (state.takeoverHint) hints.push(state.takeoverHint)
          if (state.saveRejectHint) hints.push(state.saveRejectHint)
          if (state.teamHint) hints.push(state.teamHint)
          // 批23（21号·F3）：无身份窗查台账窗键——命中加删团提示（只读零副作用·不置态）
          if (!state.identity && 删团判(null, windowKey(agent))) hints.push('🐟 你的团已被删除·请重新报到：本窗口身份所属团队已被总指挥删除（删团台账有据）。\n下一步：请用户确认后由总指挥用 pond_reset_identity 重置本窗口，再报到到现存团队。')
          return hints.join('\n')
        }
      }))
    } catch (e) {
      // P2-010（rc.5）：同 boot 只告警一次（多窗 install 各失败一次不刷屏）；web 宿主 order 缺失属宿主能力，工具/板不受影响
      if (!identityCtxWarned) {
        identityCtxWarned = true
        console.warn('[fish-pond] 身份上下文注册失败（本 boot 仅提示一次；工具/板不受影响）：', e?.message ?? e)
      }
    }

    // ② 鱼塘协作规则（B 话术称谓动态化：从配置取总指挥名；安装时快照，换团重启生效，与 activeTeam 语义一致）
    try {
      register(scoped.systemPrompt.section({
        name: 'fish-pond:policy',
        order: scoped.systemPrompt.getSectionOrder('TEAM_POLICY') - 1,
        text: buildPolicyText(loadTeam())
      }))
    } catch (e) {
      console.error('[fish-pond] 规则 section 注册失败：', e?.message ?? e)
    }

    // ③ 十二个鱼塘工具（原 7＋重置身份/编辑任务/开场提示词/编辑身份卡/扫板补投）
    for (const def of defineTools(agent, state)) {
      try {
        register(scoped.tools.register(def))
      } catch (e) {
        console.error('[fish-pond] 工具注册失败 ' + def.name + '：', e?.message ?? e)
      }
    }

    return {
      state,
      dispose: () => {
        // I 修复：reverse 会原地改数组，二次 dispose 顺序颠倒；用副本反转
        for (const fn of [...disposers].reverse()) {
          try {
            fn()
          } catch { /* 忽略清理失败 */ }
        }
      }
    }
  }

  function buildIdentityText(member, team) {
    const t = team?.teamName || 当前团取()
    const lines = [
      '【鱼塘身份】',
      `你是「${member.name}」——${t}的${member.role}。`,
      '身份已锁定：同名报到幂等、异名报到会被拒绝；如需更换身份，请请示用户（用户确认后由总指挥用 pond_reset_identity 重置）。'
    ]
    if (member.duty) lines.push(`职责：${member.duty}`)
    if (member.prompt) lines.push(`工作守则：${member.prompt}`)
    lines.push('换新窗口接续：用 pond_get_opening_prompt 取开场提示词，粘贴到新窗口发送即可无缝接续。')
    return lines.join('\n')
  }

  // B 协作规则动态化：总指挥称谓从配置 canAssign 成员取，无配置时用中性词兜底
  // ⑩ 愿景强化：主动提建议、执行中发现问题报总指挥、总指挥统一协调制定计划向用户报告、开会没有一言堂
  // ⑤ 开会新流程（六阶段）；① 身份卡编辑/重置用户级＋审计；⑥ 扫板保险；⑦ 接续指引
  function buildPolicyText(team) {
    const members = Array.isArray(team?.members) ? team.members : []
    const leader = members.find(m => m && m.canAssign === true)
    const leaderName = leader?.name || '总指挥'
    return `【鱼塘协作规则】

你是鱼塘（fish-pond）团队的一员。成员们通过鱼塘任务板和一键开会协作：

1. 身份：新窗口的第一句话如果是「XX报到」（如「${leaderName}报到」，打「报道」也认），你就是对应身份。报到即锁定：同名报到幂等、异名报到被拒绝；如需更换身份，请请示用户（用户确认后由${leaderName}用 pond_reset_identity 重置）。
2. 开工：先 pond_read_board 读任务板（板尾最新），接到自己的单先 pond_claim_task 认领。任务板是团队唯一账本：消息只负责唤醒，板子负责留痕，窗口爆炸、重启、换窗都不丢。插件还有扫板补投保险：重启后／定时／${leaderName}人工扫板，发现未闭环工单自动补通知。
3. 回执：干完活用 pond_write_receipt 写回执，格式＝【结果】＋【数据/文件】＋【一句话结论】。系统会自动通知${leaderName}来验收。
4. 派单与编辑：只有${leaderName}（总指挥）用 pond_assign_task 派单、pond_edit_task 改单（改标题/内容/派给谁/状态/删除）；其他人不派单不改单，有事报${leaderName}。派单后系统自动通知被派单人，改派也会自动通知。
5. 开会：${leaderName}用 pond_call_meeting 一键开会。没有一言堂：全员（含用户）平等发言，发表更好的意见建议与新点子，不许盲从；${leaderName}只统筹不独断，拍板权永远在用户。流程六阶段：全员发言（含用户，用户直接在${leaderName}窗口发言，由${leaderName}用 masterOpinion 记入纪要）→${leaderName}统筹→待用户决定（用户可立即拍板→通过执行；或选全员复审）→全员复审（有补充回统筹循环，无补充呈用户终拍）→待用户终拍（同意→通过执行；驳回→回全员发言新一轮）→通过执行。收到开会通知立即 pond_read_board 读板，用 pond_meeting_speak 提交发言（逐字），板尾由插件自动留痕；格式＝时间｜名字｜一句话结论＋具体建议（例：2026-11-18 00:30｜〈名字〉｜建议X，理由Y）；板尾留痕由插件写·工单回执走 pond_write_receipt。会议不产生工单号，不必用 pond_write_receipt；不要 send_message 给 ${leadTargetName()}（独立窗会被自消息墙挡掉）。复审须显式回复「无补充」或补充内容，沉默不等于无补充；开会/复审通知可能排队数分钟（收件窗思考时排队），不是没送达。
6. 建议与问题：你可以主动给${leaderName}提建议；执行中发现问题先 pond_write_receipt 写回执留痕，由${leaderName}判断。${leaderName}统一协调、制定计划、向用户报告。
7. 接续：换新窗口时用 pond_get_opening_prompt 取开场提示词（有自定义用自定义，没有自动组装＝报到口令＋身份卡＋当前任务＋读板指引），粘贴到新窗口发送→报到恢复身份→接着干。
8. 纪律：同一文件同时只许一人改；改前看任务板有没有别人在动。凭据（密码/密钥）绝不写进任务板。身份卡编辑（pond_edit_member）与身份重置（pond_reset_identity）是用户级操作，须用户明示，全部记入审计日志。
9. 说话一律中文，不用敬语，像好队友一样真诚平等；用户的话是最高指示，拿不准先请示${leaderName}。`
  }

  // ============ 工具定义 ============

  function defineTools(agent, state) {
    // FP-29 ③（裁断 A）：sendMemberNotify 提升为 defineTools 作用域公共路由（agent 命中本函数参数；
    // 函数体零改动＝仅移动与缩进 8→4；team/exec 改为显式参数）。FP-18 语义不变：
    // 枚举→归档过滤→官方通道→独立窗直送，供「改派告知原人」「删单通知原人」及后续会议域通知复用。
    async function sendMemberNotify(team, member, bodyText, exec) {
      const allTargets = targetsForMember(team, member)
      const indep = independentWindowsForMember(member, agent)
      const archivedNames = archivedMemberNameSet()
      const rootArchived = archivedNames.has(member.name)
      const targets = []
      const skippedArchived = []
      for (const target of allTargets) {
        const fresh = freshMembershipByTarget(target)
        const cached = recordByTarget(target)?.agent
        if (rootArchived || isAgentArchived(fresh?.agent) || isAgentArchived(cached)) skippedArchived.push(target)
        else targets.push(target)
      }
      const skipNote = skippedArchived.length ? '\n⚠️ 已跳过归档窗：' + skippedArchived.join('、') + '（算退出团·取消归档即归队；插件会自动补发提醒）。' : ''
      const ok = []
      const fail = []
      const failDetails = []
      const notifySignal = exec?.signal ?? new AbortController().signal
      for (const target of targets) {
        const caller = agent ?? callerForTarget(target)
        let sent = false
        const reasons = []
        if (caller) {
          try {
            await 路由发送(caller, {
              target,
              content: [{ type: 'text', text: bodyText }],
              signal: AbortSignal.any([notifySignal, AbortSignal.timeout(30000)]) // 令030 b144：per-send 30秒超时
            })
            sent = true
          } catch (e) { reasons.push('官方通道：' + (e?.message ?? String(e))); 记通道故障('官方通道发送', e) }
        } else {
          reasons.push('没找到可用的发送窗口（lead 不在线）')
        }
        if (sent) ok.push(target)
        else { fail.push(target); failDetails.push({ target, reasons }) }
      }
      const indepOk = []
      const indepFail = []
      for (let i = 0; i < indep.length; i++) {
        const label = independentWindowLabel(indep[i], i)
        const r = deliverToIndependentWindow(indep[i], bodyText)
        if (r.ok) indepOk.push(label)
        else indepFail.push({ label, reason: r.reason })
      }
      const okParts = []
      if (ok.length) okParts.push(ok.join('、'))
      if (indepOk.length) okParts.push(indepOk.join('、') + '（插件直送）')
      const failParts = [...fail]
      for (const x of indepFail) failParts.push(x.label + '（' + x.reason + '）')
      return { ok, indepOk, okParts, failParts, failDetails, indepFail, skippedArchived, skipNote, targets, indep, sent: ok.length > 0 || indepOk.length > 0 }
    }

    const textOutput = {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value ?? '') }]
    }

    // 身份检查：未报到不许用工具；需要指挥权的工具再查 canAssign
    // I/S6：每次用工具都按 memberId 从配置重取成员，改名/职责/权限热更新即时传导
    // ① 删成员语义：重取返回 null→身份失效，工具暂停，提示用户重置
    // FP-06b：可选 override（面板调用方，viaPanel:true）——面板是用户亲自操作的界面，无窗口报到身份，
    //   传 override 时直接采用，跳过 state.identity/currentMember；不传（普通窗口调用）行为完全不变。
    function requireIdentity(override) {
      if (override && override.viaPanel === true && typeof override.name === 'string' && override.name) {
        return { identity: override }
      }
      if (!state.identity) {
        // 身份失效（成员被删/用户重置）与从未报到区分：失效提示优先，引导用户重置而非重新报到
        if (state.memberDeletedHint) {
          return { error: state.memberDeletedHint + '\n（工具暂停使用。）' }
        }
        if (state.takeoverHint && state.takeoverHint.includes('身份已让给新窗')) {
          return { error: state.takeoverHint + '\n（工具暂停使用·重新报到可接回。）' }
        }
        // 批23（21号·F3）：无身份窗先查台账窗键——命中＝其团已被删除（比「你还没报到」更精确·只读零副作用）
        if (删团判(null, windowKey(agent))) {
          return { error: '🐟 你的团已被删除·请重新报到：本窗口身份所属团队已被总指挥删除（删团台账有据）。\n下一步：请用户确认后由总指挥用 pond_reset_identity 重置本窗口，再报到到现存团队。\n（工具暂停使用。）' }
        }
        const team = loadTeam()
        const names = Array.isArray(team?.members) ? team.members.map(m => m.name).join('、') : '团队成员'
        const example = Array.isArray(team?.members) && team.members[0] ? team.members[0].name : 'XX'
        return { error: `🐟 你还没报到！请先说「XX报到」确认身份（可选：${names}）。\n下一步：在本窗口发一条消息，开头写「你的名字＋报到」，比如「${example}报到」。` }
      }
      const fresh = currentMember(state)
      if (!fresh) {
        // 批13低偏1：话术分流——跨团（切团后身份属旧团）≠ 真删成员卡
        const 跨团判 = 身份跨团判(state.identity)
        if (跨团判.跨团) {
          // 批15修1（双处同款）：跨团不置 null——身份原位保留每轮重判，切回主团自动恢复（39号P1根治）
          state.memberDeletedHint = '🐟 你不在当前团：本窗口身份属于「' + 跨团判.名单.join('、') + '」，当前团成员表里没有你。\n下一步：在本窗重新报到（发「XX报到」），或由总指挥切回原团继续（切回后自动恢复·无需重启）。'
        } else if (删团判(state.identity, windowKey(agent))) {
          // 批22（10号·0.8.6 删除团）：同款分流（requireIdentity 面）
          state.identity = null
          state.memberDeletedHint = '🐟 你的团已被删除·请重新报到：本窗口身份所属团队已被总指挥删除（删团台账有据）。\n下一步：请用户确认后由总指挥用 pond_reset_identity 重置本窗口，再报到到现存团队。'
        } else {
          state.identity = null
          state.memberDeletedHint = '🐟 你的成员卡已从团队配置里删除，身份已失效。\n下一步：请用户确认后由总指挥用 pond_reset_identity 重置本窗口，再重新报到；如是误删，用户恢复配置后身份自动恢复。'
        }
        return { error: state.memberDeletedHint + '\n（工具暂停使用。）' }
      }
      state.identity = fresh
      return { identity: state.identity }
    }

    function requireLeader(override) {
      const check = requireIdentity(override)
      if (check.error) return check
      if (check.identity.canAssign !== true) {
        const lname = leaderName()
        return { error: `🐟 这个操作只有${lname}（总指挥）能用。你是「${check.identity.name}」。\n下一步：把事项报给${lname}，由她决定怎么做。` }
      }
      return { identity: check.identity }
    }

    // ---- 1. pond_read_board 读任务板 ----
    const readBoard = {
      name: 'pond_read_board',
      description: '读团队账本（任务板）：查看派单区，板尾最新为准。开工前、干完后各读一遍；板太长时按整工单块截断、保最新板尾，不会拦腰切断工单。任务板是团队唯一账本。',
      parameters: { type: 'object', properties: {}, required: [] },
      output: textOutput,
      execute: async () => {
        const check = requireIdentity()
        if (check.error) return check.error
        const team = loadTeam()
        if (team?.error) return team.error
        const r3226 = 板读(team.taskBoardPath)
        if (r3226.error) return r3226.error
        const raw = r3226.文本
        if (raw === null) return '🐟 任务板读取失败：文件不存在或不可读：' + team.taskBoardPath + '\n下一步：检查团队配置里的 taskBoardPath 是否指对位置；板子真不存在就请用户确认路径，插件不会凭空造板。'
        // P2-3 批2影子模式：read_board 回水位（板字节/上限＋当前归档模式；超上限提示滚行归档，与 writeText 板闸同常量）。
        const 板闸读 = 板闸字节()
        // P2-3 批2影子模式：read_board 回水位（板字节/上限＋当前归档模式；超上限提示滚行归档，与 writeText 板闸同常量）。批2收尾：字节口径＋标B（Buffer.byteLength 与闸口同口径）。
        const 板字节 = Buffer.byteLength(raw, 'utf8')
        const 水位 = '\n【板水位】' + 板字节 + ' B/' + 板闸读 + '（模式：' + (配置桥().autoArchiveMode ?? 'shadow') + '）' + (板字节 >= 板闸读 ? '（已超上限·请总指挥滚行归档）' : '')
        if (板字节 <= 12000) return raw + 水位
        // I/S3 整工单块截断：保板尾，从尾部第一个完整块头开始，不把工单拦腰切断
        // ①a 三式块头（### 📋／裸 ### 单号／## 【工单】）都认，板尾旧式块不拦腰切
        const tail = raw.slice(-12000)
        const headerM = tail.match(/^### 📋 [^\s｜]+( ｜|$)|^### [A-Za-z0-9]+-\d{8}-\d+( ｜|$)|^## 【工单 [^】]+】/m)
        const cut = headerM && headerM.index > 0 ? tail.slice(headerM.index) : tail
        return '…（板头省略，按整工单块截断，板尾最新为准）…\n\n' + cut + 水位
      }
    }

    // ---- 2. pond_claim_task 认领任务 ----
    const claimTask = {
      name: 'pond_claim_task',
      description: '认领派给自己的工单（workOrderId）：标记为「⏳ 进行中（已认领）」，认领人落板。只能认领 @自己 的单；认领了就要负责干完；已完成的单拒绝重新认领；已认领的单不必重复认领（直接开工/写回执即可）。',
      parameters: {
        type: 'object',
        properties: {
          workOrderId: { type: 'string', description: '工单号，如 FP-20261112-01' }
        },
        required: ['workOrderId']
      },
      output: textOutput,
      execute: async ({ workOrderId } = {}) => {
        const check = requireIdentity()
        if (check.error) return check.error
        // P2-8 身份续用审计：认领＝启动后首操作之一（校验过身份后审）
        身份续用核()
        const team = loadTeam()
        if (team?.error) return team.error
        // 甲级必修件1/3/4：板写重试循环——每轮重读板并**重跑全部校验**（他窗若已认领，「本单已认领」守卫须生效；
        // 否则重读后直接改写会覆盖他人认领标记）。两写保持既有「板先账后」；板成功后只补账，绝不重写板。
        for (let attempt = 0; attempt < 3; attempt++) {
          const r3265 = 板读(team.taskBoardPath)
          if (r3265.error) return r3265.error
          const raw = r3265.文本
          if (raw === null) return '🐟 任务板读取失败：' + team.taskBoardPath + '\n下一步：检查团队配置里的 taskBoardPath 是否指对位置。'
          const found = findOrderBlock(raw, workOrderId)
          if (!found) return '🐟 认领失败：任务板上找不到工单「' + workOrderId + '」。\n下一步：用 pond_read_board 读板核对工单号（板尾最新为准）。'
          // F/G3 归属校验：只能认领派给自己的单
          const assignee = assigneeOf(found.block)
          if (!assignee) return '🐟 认领失败：工单「' + workOrderId + '」的块头没有 @派给谁，无法校验归属。\n下一步：请总指挥补全工单格式（### 📋 单号 ｜ @名字 ｜ 标题）。'
          if (assignee !== check.identity.name) return '🐟 认领失败：工单「' + workOrderId + '」是派给「' + assignee + '」的，你是「' + check.identity.name + '」，不能认领别人的单。\n下一步：如果你觉得派错了，报总指挥调整。'
          // ①a 旧式短号块可能无「- 状态：」行：不在此拒绝，认领写入时自动补插（见下方 updateOrder 回调）
          const statusM = found.block.match(/^- 状态：(.*)$/m)
          if (statusM && statusM[1].includes('✅')) return '🐟 认领失败：工单「' + workOrderId + '」已完成，不能重新认领。\n下一步：如需返工，请总指挥调整工单状态后再认领。'
          // 批次3 认领守卫（投票②乙的前置硬条件）：状态已含「已认领」即拒绝重认领。
          // 多窗同锁同一 memberId 时若放行，两窗都会「✅ 已认领」→ 各自写回执，回执行读改写被覆盖只留一份＝数据丢失。
          // 不按窗口标识区分：独立窗身份不落盘（FP-11 红线），且同名两窗在成员名层面本就无法区分。
          // 幂等人话提示：同一成员重启后换窗对同一单重认领，得到「直接开工」提示而非报错卡死（那单本就该直接干）。
          if (statusM && statusM[1].includes('已认领')) {
            const claimerM = found.block.match(/^- 认领人：(.*)$/m)
            const claimer = claimerM ? claimerM[1].trim() : ''
            return '🐟 本单已认领' + (claimer ? '（认领人：' + claimer + '）' : '') + '，不必重复认领。\n下一步：如是你自己认领的，直接开工干活，干完用 pond_write_receipt 写回执即可；若你认为认领有误，报总指挥调整。'
          }
          const claimedAt = stamp().full // 组2⑧：认领时刻落板，扫板据此算宽限期（刚认领 10 分钟内不补投）
          const updated = updateOrder(raw, workOrderId, block => {
            let b
            if (/^- 状态：/m.test(block)) {
              b = block.replace(/^- 状态：.*$/m, () => '- 状态：' + ORDER_STATUSES.CLAIMED)
            } else {
              // ①a 旧式短号块无状态行：认领时在块头行下补插一行（不重写块头；认领后本单即带标准字段）
              b = block.replace(/\n/, () => '\n- 状态：' + ORDER_STATUSES.CLAIMED + '\n')
            }
            // F/G3 认领人落板：协作纪律「同一文件只许一人改」有了依据
            if (/^- 认领人：/m.test(b)) b = b.replace(/^- 认领人：.*$/m, () => '- 认领人：' + check.identity.name)
            else b = b.replace(/^- 状态：.*$/m, s => s + '\n- 认领人：' + check.identity.name)
            // 组2⑧ 认领时间落板（additive）：插在「- 认领人：」行后（上面保证此行必存在）；旧单无此行→扫板自动退回冷却
            if (/^- 认领时间：/m.test(b)) b = b.replace(/^- 认领时间：.*$/m, () => '- 认领时间：' + claimedAt)
            else b = b.replace(/^- 认领人：.*$/m, s => s + '\n- 认领时间：' + claimedAt)
            return b
          })
          try {
            writeText(team.taskBoardPath, updated, raw)
            // P1-3（V3步4）认领事件入账：认领无通知通道，落板即送达板面，状态恒记已发送
            记通知账('认领', workOrderId, check.identity.name, claimedAt, '已发送')
            break
          } catch (e) {
            const msg = e?.message ?? String(e)
            // 「写入冲突」可重试（下轮重读＋重跑校验）；「写入被拒」不是冲突，不重试
            if (msg.startsWith('写入冲突') && attempt < 2) continue
            auditSafe('认领写板被拒或失败', '工具：pond_claim_task ｜ 工单：' + workOrderId + ' ｜ 错误：' + msg)
            return '🐟 认领失败：任务板写入被拒或失败（' + msg + '），本次未落板。\n下一步：按上述原因处理后重试；反复失败请报总指挥。'
          }
        }
        // FP-28 ⑥ lastEventAt 写点：认领＝最近状态变更（补投判据游标；只落状态账不落板面）
        // 板已成功⇒本循环只补账、绝不重写板（防重复认领标记）；故与板循环串行而非嵌套，亦不可合成单循环。
        let 游标未落 = false
        for (let k = 0; k < 3; k++) {
          let stBase
          try {
            stBase = fs.readFileSync(scanStateFile(), 'utf8')
          } catch (e) {
            if (e?.code === 'ENOENT') stBase = ABSENT
            else {
              auditSafe('认领状态账读取失败', '文件：' + scanStateFile() + ' ｜ 错误：' + (e?.message ?? String(e)))
              游标未落 = true
              break
            }
          }
          try {
            const st = loadScanState()
            st.orders[workOrderId] = { ...(st.orders[workOrderId] ?? {}), lastEventAt: Date.now() }
            // 件4 消费哨兵：账冲突则重读重试；耗尽留痕。认领已落板是事实，禁返「认领失败」
            if (saveScanState(st, stBase) === 'conflict') {
              if (k < 2) continue
              auditSafe('认领补投游标写入冲突重试耗尽', '工具：pond_claim_task ｜ 工单：' + workOrderId + ' ｜ 重试：3 次 ｜ 认领已落板，游标未更新')
              游标未落 = true
              break
            }
            break
          } catch (e) { console.error('[fish-pond] 认领 lastEventAt 更新失败：' + (e?.message ?? String(e))); 游标未落 = true; break }
        }
        const 认领回执 = confirmTemplate('✅ 已认领：', workOrderId + '（认领人：' + check.identity.name + '，已落板）', '', '', '开工干活，干完用 pond_write_receipt 写回执。')
        // 返「认领失败」会误导用户重认领，而重认领被上方「本单已认领」守卫拒⇒卡死；故明标游标缺失而不谎报失败
        return 游标未落 ? 认领回执 + '\n⚠ 补投游标未更新（扫板状态账写入冲突或不可读），可能重复补投一次；认领本身已落板生效。' : 认领回执
      }
    }

    // ---- 3. pond_write_receipt 写回执 ----
    const writeReceipt = {
      name: 'pond_write_receipt',
      description: '给工单写回执（workOrderId＋receipt，status 可选默认✅）：更新任务状态并写回执，写完自动通知总指挥来验收。回执三段：【结果】＋【数据/文件】＋【一句话结论】。只能写自己的单（总指挥可代写）。',
      parameters: {
        type: 'object',
        properties: {
          workOrderId: { type: 'string', description: '工单号，如 FP-20261112-01' },
          status: {
            type: 'string',
            description: '新状态，默认「✅ 已完成」。可选：✅ 已完成 / ⏳ 进行中 / ❌ 失败 / ⚠️ 受阻（受阻不补投，等总指挥处理）'
          },
          receipt: { type: 'string', description: '回执内容（【结果】＋【数据/文件】＋【一句话结论】）' }
        },
        required: ['workOrderId', 'receipt']
      },
      output: textOutput,
      execute: async ({ workOrderId, status, receipt } = {}, exec) => {
        const check = requireIdentity()
        if (check.error) return check.error
        const team = loadTeam()
        if (team?.error) return team.error
        const r3371 = 板读(team.taskBoardPath)
        if (r3371.error) return r3371.error
        const raw = r3371.文本
        if (raw === null) return '🐟 任务板读取失败：' + team.taskBoardPath + '\n下一步：检查团队配置里的 taskBoardPath 是否指对位置。'
        const found = findOrderBlock(raw, workOrderId)
        if (!found) return '🐟 回执失败：任务板上找不到工单「' + workOrderId + '」。\n下一步：用 pond_read_board 读板核对工单号。'
        // F 回执归属校验：自己的单或总指挥（可代写/验收）；比旧版严格，正常流程不受影响
        const assignee = assigneeOf(found.block)
        const isLeader = check.identity.canAssign === true
        if (!isLeader && assignee !== check.identity.name) {
          return '🐟 回执失败：工单「' + workOrderId + '」是派给「' + (assignee ?? '未知') + '」的，你是「' + check.identity.name + '」，不能替别人写回执。\n下一步：让被派单人自己写，或报总指挥处理。'
        }
        const finalStatus = sanitizeBoardField(status || ORDER_STATUSES.COMPLETED)
        const finalReceipt = String(receipt).replace(/\n+/g, ' ')
        // rc.5 回执闸（批27 清零）：①纯占位/过短拒；②单行 >300B 拒（内容块可长，仅单行闸；落板仍单行）
        const 回执净 = finalReceipt.replace(/\s+/g, '')
        if (回执净.length < 3 || /^(?:done|ok|finished|完成了|已完成|做完了|已做|好的|收到)$/i.test(回执净)) {
          return '🐟 回执被拒：内容过短或纯占位（去空白后 <3 字，如「完成了」「已做」「ok」「done」）。\n下一步：按三段式重写——【结果】做了什么＋【数据/文件】证据路径与数字＋【一句话结论】。'
        }
        const 超长行 = String(receipt).split(/\r?\n/).map(x => x.trim()).filter(Boolean).find(x => Buffer.byteLength(x, 'utf8') > 300)
        if (超长行) {
          return '🐟 回执被拒：单行超过 300B（板行预检闸·单行上限 300 字节，内容块可长、仅单行闸）。\n下一步：把这一行拆成多行短句后重提（长过程放证据文件，回执给路径与数字）。'
        }
        // ⑨ 留痕三要素校验（FP-22）：回执正文是留痕写入，落板前统一过闸（成员名在团＋时刻可解析＋正文非空）。
        // 成员名/时刻在工具入口已被 requireIdentity 与 stamp() 内建保证，此处为统一闸口防线（外部不可触发）；
        // U+FFFD 由 writeText 层闸口拦截，此处不重复查。任何工具不得另起炉灶（宪法草案 v0.1 第 3 条）。
        const traceGuard = guardTraceWrite(team, check.identity.name, stamp().full, finalReceipt)
        if (traceGuard) return '🐟 回执被拒：' + traceGuard + '。下一步：重写回执正文（去掉乱码/纯空格/空内容）后重新提交。'
        // FP-16：次数以状态文件 receiptHistory 为准（不数板面行·板可被人工编辑）。
        let receiptHistory = []
        try {
          const st = loadScanState()
          const prev = st.orders[workOrderId] ?? {}
          receiptHistory = Array.isArray(prev.receiptHistory) ? prev.receiptHistory : []
        } catch { receiptHistory = [] }
        let receiptSeq = receiptHistory.length + 1
        const updated = updateOrder(raw, workOrderId, block => {
          let b
          if (/^- 状态：/m.test(block)) {
            b = block.replace(/^- 状态：.*$/m, () => '- 状态：' + finalStatus)
          } else {
            // ①a 旧式短号块无状态行：写回执时在块头行下补插状态行（不重写块头）
            b = block.replace(/\n/, () => '\n- 状态：' + finalStatus + '\n')
          }
          const curMatch = b.match(/^- 回执：(.*)$/m)
          const curText = curMatch ? curMatch[1].trim() : ''
          // FP-16：旧回执存在且非「（待写）」占位 → 先移入「- 回执历史：」行，再覆盖回执行放最新一条
          if (curText && !curText.includes('（待写）')) {
            const h = appendReceiptHistoryLine(b, curText)
            b = h.block
            receiptSeq = Math.max(receiptHistory.length + 1, h.prevCount + 2)
          } else {
            receiptSeq = receiptHistory.length + 1
          }
          if (/^- 回执：/m.test(b)) {
            b = b.replace(/^- 回执：.*$/m, () => '- 回执：' + finalReceipt)
          } else {
            b = b.replace(/\n*$/, () => '\n- 回执：' + finalReceipt + '\n')
          }
          return b
        })
        writeText(team.taskBoardPath, updated)
        // P1-3（V3步4）回执事件入账：回执落板即送达板面，状态恒记已发送（完工通知三态另记于 D 段）
        记通知账('回执', workOrderId, check.identity.name, stamp().full, '已发送')
        // FP-16：状态文件 orders[id].receiptHistory 同步追加（只留最近 10 条；P1 回执全文存档零丢失·裁断#5·slice(-10) 条数防膨胀·极端膨胀归二期归档；绝不落凭据）
        try {
          const st = loadScanState()
          const prev = st.orders[workOrderId] ?? {}
          const hist = Array.isArray(prev.receiptHistory) ? prev.receiptHistory : []
          st.orders[workOrderId] = {
            ...prev,
            receiptHistory: [...hist, { at: stamp().full, seq: receiptSeq, receipt: finalReceipt }].slice(-10),
            lastEventAt: Date.now() // FP-28 ⑥ lastEventAt 写点：回执＝最近状态变更（补投判据游标）
          }
          saveScanState(st)
        } catch (e) { console.error('[fish-pond] 回执历史留账异常（不阻断）：', e?.message ?? e) }
        // D 回执自动通知总指挥（P0 回执通知批：判等改身份＋followup 直送·不再比窗口名/不再 sendMessage 公共名 'lead'）
        let notifyLine = ''
        const lname = leaderName()
        // ①ab：同一次 stamp 作 sendAt——通知正文与板面「回执通知」行时刻严格一致（旧实现两处各自取时会差秒，两段度量对不上）。
        const sendAt = stamp().full
        // P1-3（V3步4）完工事件入账：发送前记排队中；投递成功改已发送、失败改发送失败（同一条改状态不重入账）。
        // isLeader 自写回执不通知＝不入账（上方 if 分支，账只在非自我通知路径发生）。
        let 完工账 = null
        const notifyText = '📬 鱼塘回执通知（' + sendAt + ' 发送 · 来自鱼塘插件直送）\n' + check.identity.name + ' 写好了工单 ' + workOrderId + ' 的回执，状态：' + finalStatus + '。\n下一步：请用 pond_read_board 读板验收（看结果、核证据，不合格打回重做）。' + NOTIFY_DELAY_NOTE
        // 判等改身份①：本窗 identity.canAssign===true（isLeader 现成）→总指挥自写·不自我通知。
        // 禁比窗口名（旧 leaderTarget===state.targetName）：多独立窗 targetName 全 'lead' 会恒真→队员窗误判总指挥→通知静默跳过。
        if (isLeader) {
          notifyLine = '\n（你就是总指挥，不用通知自己。）'
        } else {
          // 路由②：派单锚点→面板退 leadRecord→现查独立窗（resolveLeaderDelivery·全 followup 直送·绝不 sendMessage 'lead'）
          const delivery = resolveLeaderDelivery(workOrderId, agent, team)
          // 判等改身份②（双保险）：本窗 agent===收件人 agent→不自我通知
          if (delivery && delivery.agent === agent) {
            notifyLine = '\n（你就是总指挥，不用通知自己。）'
          } else if (delivery) {
            完工账 = 记通知账('完工', workOrderId, check.identity.name, sendAt, '排队中')
            const r = deliverToIndependentWindow(delivery, notifyText)
            if (r.ok) {
              完工账.状态 = '已发送'
              recordReceiptNotify(team, workOrderId, true, '', '', sendAt)
              // 话术纪律：followup 成功只写「已投递/已唤醒·请读板验收」，不写「已通知验收」（投递≠对方已读已验收）
              notifyLine = '\n已投递/已唤醒' + lname + '（插件 followup 投递·对方可能排队约30秒）·请读板验收。'
              // ①：延迟口径——投递只代表插件秒级发出，收件窗排队时可见时刻会晚；进度以板面留痕为准，不承诺秒级。
              notifyLine += '\n（投递＝插件秒级发出；对方窗正在思考时会排队，可能约30秒后才看到。进度以任务板「回执通知」行为准，不承诺秒级可见。）'
              notifyLine += '\n下一步：等总指挥读板验收。'
              if (delivery.via === 'leadRecord') notifyLine += '\n⚠️ 本单无派单锚点（面板派单或锚点失效），按第一个 lead 窗投递，可能非当前总指挥，请核对。'
            } else {
              // 失败必出声带原文（照旧 catch 话术）＋另记状态供下轮扫板补投（单已闭环·主扫板跳过）
              完工账.状态 = '发送失败'
              recordReceiptNotify(team, workOrderId, false, r.reason, '', sendAt)
              notifyLine = '\n⚠️ 自动通知' + lname + '失败：' + r.reason + '\n下一步：请直接在队长窗说一声「' + workOrderId + ' 回执已写，请验收」。（' + autoScanRetry('插件下轮扫板会自动补投一次。', '自动扫板已关闭，需人工 pond_scan_board 补投。') + '）'
            }
          } else {
            // 仍找不到总指挥窗→如实报失败带原文（绝不假成功）＋留账补投
            const reason = '没找到在线的总指挥窗（派单锚点失效＋现查无独立窗）'
            完工账 = 记通知账('完工', workOrderId, check.identity.name, sendAt, '排队中')
            完工账.状态 = '发送失败'
            recordReceiptNotify(team, workOrderId, false, reason, '', sendAt)
            notifyLine = '\n⚠️ 自动通知' + lname + '失败：' + reason + '\n下一步：请直接在队长窗说一声「' + workOrderId + ' 回执已写，请验收」。（' + autoScanRetry('插件下轮扫板会自动补投一次。', '自动扫板已关闭，需人工 pond_scan_board 补投。') + '）'
          }
        }
        const seqNote = receiptSeq > 1
          ? '\n说明：这是本单第 ' + receiptSeq + ' 次回执，之前内容已存档到板面「回执历史」行与扫板状态文件，未丢失。'
          : ''
        return confirmTemplate('✅ 回执已写入任务板：', workOrderId + '（第 ' + receiptSeq + ' 次回执，状态：' + finalStatus + '，回执人：' + check.identity.name + '）', seqNote, notifyLine, '')
      }
    }

    // ---- 4. pond_assign_task 派单（总指挥专用） ----
    const assignTask = {
      name: 'pond_assign_task',
      description: '总指挥专用：派单（assignee＋title＋content），在任务板上给某位成员派新任务。派成功自动通知被派单人；她没报到会提示人工通知。任务板缺失直接报错，不凭空造板。',
      parameters: {
        type: 'object',
        properties: {
          assignee: { type: 'string', description: '派给谁（成员名，须在团队配置成员里）' },
          title: { type: 'string', description: '任务名（一句话）' },
          content: { type: 'string', description: '任务内容（要求、交付物、验收标准）' }
        },
        required: ['assignee', 'title', 'content']
      },
      output: textOutput,
      execute: async ({ assignee, title, content } = {}, exec) => {
        const check = requireLeader()
        if (check.error) return check.error
        const team = loadTeam()
        if (team?.error) return team.error
        const member = findMember(team, assignee)
        if (!member) {
          return '🐟 派单失败：团队里没有「' + assignee + '」这位成员。\n下一步：可派给：' + team.members.map(m => m.name).join('、') + '；名字以团队配置为准。'
        }
        // F/G9 不静默造板：板缺失直接报错（任务板是唯一账本，路径配错时在错误位置造板是事故放大器）
        const prefix = team.workOrderPrefix || 'FP'
        const { ymd } = stamp()
        // 批410改点1（观察B既有P3）：序号取「按日持久计数」与板面当日最大之较大者 +1；持久计数落扫板状态.json 顶层 idSeq。
        // 清板/归档移块后板面 max 归零，持久计数仍接续⇒不复用旧号；跨日 ymd 变⇒从 01 起（批410裁②按日持久·号＝日期+序号组合全局唯一）。
        // 旧档缺 idSeq 字段时以板面当日 max 作初值防号倒退；只扫块标题行（不拿整板原文跑正则·防正文提到的号被算已用）；历史号一律不回改。
        const idRe = new RegExp('^' + escapeRegExp(prefix) + '-' + ymd + '-(\\d+)$')
        // 甲级必修件1/3/4：每轮重读板与账（板面 max 用本轮快照＝写前重读，防倒退在并发下有效）；
        // 账 base 先读原文再调 loadScanState，保证 base 不比 state 新（相反顺序会比对通过而用旧账覆盖他人更新）。
        // 两写保持既有「账先板后」：账冲突时板未写，重试无重复块风险；账成功而板冲突则跳号不撞号（号作废留痕）。
        let id = null
        for (let attempt = 0; attempt < 3; attempt++) {
          const r3524 = 板读(team.taskBoardPath)
          if (r3524.error) return r3524.error
          const raw = r3524.文本
          if (raw === null) return '🐟 派单失败：任务板文件不存在：' + team.taskBoardPath + '\n下一步：检查团队配置里的 taskBoardPath 是否指对位置。任务板是团队唯一账本，插件不会凭空造新板。'
          // base 三态：原文串／ENOENT⇒ABSENT（首建并发保护）／其他读失败⇒留痕＋失败话术，禁静默当首建
          let stBase
          try {
            stBase = fs.readFileSync(scanStateFile(), 'utf8')
          } catch (e) {
            if (e?.code === 'ENOENT') stBase = ABSENT
            else {
              auditSafe('派单状态账读取失败', '文件：' + scanStateFile() + ' ｜ 错误：' + (e?.message ?? String(e)))
              return '🐟 派单失败：扫板状态账读取失败（' + (e?.message ?? String(e)) + '），本次不派单、不写板。\n下一步：请核对 ' + scanStateFile() + ' 是否可读；反复失败请报总指挥。'
            }
          }
          const stSeq = loadScanState()
          if (stSeq.stateError) return '🐟 派单失败：扫板状态账' + stSeq.stateError + '。为防单号从头编号撞上已归档的旧号，本次不派单、不写板。\n下一步：请核对 ' + scanStateFile() + '（损坏原文已自动备份为同目录 .corrupt-* 文件），修好或人工确认后再派单；插件不会凭空重编号。'
          let max = Object.keys(stSeq.orders ?? {}).reduce((m, k) => Math.max(m, Number(k.match(idRe)?.[1] ?? 0)), Number(stSeq.idSeq?.[ymd]) || 0)
          for (const b of allOrderBlocks(raw)) { const mm = b.id.match(idRe); if (mm) max = Math.max(max, parseInt(mm[1], 10)) }
          id = prefix + '-' + ymd + '-' + String(max + 1).padStart(2, '0')
          stSeq.idSeq = { ...(stSeq.idSeq ?? {}), [ymd]: max + 1 }
          // 件4 消费哨兵：账冲突则中止本次派单并重读重试；耗尽先留痕再返失败话术，禁返成功
          if (saveScanState(stSeq, stBase) === 'conflict') {
            if (attempt < 2) continue
            auditSafe('派单状态账写入冲突重试耗尽', '工具：pond_assign_task ｜ 文件：' + scanStateFile() + ' ｜ 重试：3 次 ｜ 本次未派单未写板')
            return '🐟 派单失败：扫板状态账被其他窗口持续改动，重试 3 次仍冲突，本次未派单、未写板。\n下一步：稍后重派；若反复冲突，说明有两窗同时在派单（换窗期新旧窗并存），请报总指挥确认只留一扇指挥窗。'
          }
          // 新-1：块头 assignee/title 禁换行＋｜（与 content 同套净化，防注入伪造块头/截断归属）
          const safeAssignee = sanitizeBoardHeaderField(assignee)
          const safeTitle = sanitizeBoardHeaderField(title)
          // ⑨ 留痕三要素校验（FP-22）：派单内容属于留痕写入，上板前统一过闸（成员名在团＋时刻可解析＋正文非空）。
          // 名字/时刻内建保证，此处为统一闸口防线；U+FFFD 由 writeText 层闸口拦截。任何工具不得另起炉灶（宪法草案 v0.1 第 3 条）。
          const traceGuard = guardTraceWrite(team, safeAssignee, stamp().full, String(content))
          if (traceGuard) return '🐟 派单被拒：' + traceGuard + '。下一步：核对成员名（是否在团队配置成员卡里）与任务内容后重新提交。'
          const block = [
            '### 📋 ' + id + ' ｜ @' + safeAssignee + ' ｜ ' + safeTitle,
            '- 状态：' + ORDER_STATUSES.DISPATCHED,
            // 组2⑧ 派单时间落板（additive）：扫板据此算宽限期（刚派单 10 分钟内不补投）；旧单无此行自动退回冷却
            '- 派单时间：' + stamp().full,
            '- 内容：' + String(content).replace(/\n+/g, ' '),
            '- 回执：（待写）',
            ''
          ].join('\n')
          try {
            writeText(team.taskBoardPath, raw.replace(/\s*$/, '\n') + '\n' + block, raw)
            break
          } catch (e) {
            const msg = e?.message ?? String(e)
            // 「写入冲突」可重试；「写入被拒」（乱码／文件被删）不是冲突，不重试
            if (msg.startsWith('写入冲突') && attempt < 2) {
              auditSafe('派单跳号留痕', '工具：pond_assign_task ｜ 号：' + id + ' 已作废不复用（游标已推进至 ' + (max + 1) + '，单未上板）｜ 原因：板写冲突重试')
              continue
            }
            auditSafe('派单写板被拒或失败', '工具：pond_assign_task ｜ 文件：' + team.taskBoardPath + ' ｜ 错误：' + msg)
            return '🐟 派单失败：任务板写入被拒或失败（' + msg + '），本次未派单。\n下一步：按上述原因处理后重派；反复失败请报总指挥。'
          }
        }
        // P0 回执通知批：记派单锚点——这张单是本窗（总指挥）派的，回执通知优先 followup 直送回本窗。
        // 仅窗口派单（agent 非 null）记锚点；面板派单 agent=null 不记→resolveLeaderDelivery 退 leadRecord 并明说可能非当前总指挥。
        // 纯内存：窗口关闭/重启即失效→现查兜底；绝不落盘（FP-11 公共名窗身份不落盘）。
        if (agent) leaderAgentByOrder.set(id, agent)
        // D 派单自动通知被派单人（按 memberId 找其已报到窗口；未报到则提示人工通知＋扫板兜底）
        // D 乙（P0-2 修复）：独立窗不落盘 targetsForMember 查不到→运行期反查＋followup 直送（三保障：写清来源／失败出声／绝不落盘）
        const allTargets = targetsForMember(team, member)
        const indep = independentWindowsForMember(member, agent) // 独立窗已在枚举内谓词甲滤归档
        // 归档过滤（谓词乙 roster 查根＋谓词甲逐目标现查/缓存句柄）：归档窗＝退出团·跳过防假成功丢单·工单照常上板。
        // #19：多根并集＋spawn→成员名映射（旧借调用窗 agent 会借错根＋spawn 名匹配不上 member.name）。
        const archivedNames = archivedMemberNameSet()
        const rootArchived = archivedNames.has(member.name)
        const targets = []
        const skippedArchived = []
        const offlineUnknown = []
        for (const target of allTargets) {
          const fresh = freshMembershipByTarget(target)
          const cached = recordByTarget(target)?.agent
          if (rootArchived || isAgentArchived(fresh?.agent) || isAgentArchived(cached)) skippedArchived.push(target)
          else if (!fresh && !cached) offlineUnknown.push(target)
          else targets.push(target)
        }
        if (offlineUnknown.length) 记通道故障('离线归档不可查', 离线不可查因由(member.name, offlineUnknown))
        const skipNote = skippedArchived.length ? '\n⚠️ 已跳过归档窗：' + skippedArchived.join('、') + '（算退出团·取消归档即归队；插件会自动补发提醒）。' : ''
        let notifyLine
        // ⑥a：自派单特判——派给自己时唯一在线窗就是本窗，independentWindowsForMember 的自收发守卫会跳过它，
        // targets/indep 双双为空→旧逻辑落进「还没报到」分支＝误报（本人明明在线）。按稳定 memberId 判等
        // （不比窗口名：多独立窗 targetName 全同会误判），与回执侧「不用通知自己」口径对称：跳过投递、如实说明。
        if (member.memberId && check.identity.memberId && member.memberId === check.identity.memberId) {
          notifyLine = '\n（你就是被派单人，不用通知自己。）'
        } else if (!targets.length && !indep.length) {
          // FP-03 问题3：未报到／全归档也要留痕——原来只出话术、板面无行、状态无账，
          // 事后查不到「这单为什么没人收到」（与派单失败态同构补 ⑥b／⑥c）。⑥a 自派单分支已验收，不在此处动。
          const missAt = stamp().full
          const missKind = skippedArchived.length ? '全归档' : (offlineUnknown.length ? '离线归档态不可查' : '未报到')
          if (skippedArchived.length) {
            notifyLine = '\n⚠️ 被派单人的窗口都已归档（算退出团·取消归档即归队；插件扫板会自动补通知）。\n下一步：取消归档后下轮扫板自动送达；工单已照常上板，不丢单。'
          } else if (offlineUnknown.length) {
            notifyLine = '\n' + 离线不可查话术(member.name) + '\n下一步：请人工确认她的窗口状态；工单已照常上板，不丢单，她重新报到后插件扫板会自动补通知。'
          } else {
            notifyLine = '\n⚠️ 被派单人还没报到，自动通知没发出去（插件扫板也会补通知）。\n下一步：等她报到后读板开工，或用 send_message 手动通知她。'
          }
          // ⑥b 明细落盘（与派单成功/失败态同构：orders[工单号].lastDispatchNotify，含失败原因原文与归档检查时刻）
          try {
            const st = loadScanState()
            st.orders[id] = {
              ...(st.orders[id] ?? {}),
              lastDispatchNotify: {
                at: missAt,
                ok: [],
                fail: ['未送达（' + missKind + '）'],
                detail: { officialOk: [], indepOk: [], indepFail: [], skippedArchived, missKind },
                skippedArchived,
                archivedCheckedAt: missAt,
                undelivered: true
              }
            }
            saveScanState(st)
          } catch (e) {
            console.error('[fish-pond] 派单未送达明细落盘失败：' + (e?.message ?? String(e)))
          }
          // ⑥c 板面留痕（additive·块内锚，绝不在末工单块尾追加）
          try {
            markDispatchNotifyLine(team, id, '- 派单通知：⚠️ ' + missAt + '（未送达（' + missKind + '）' + (skippedArchived.length ? '；已跳过归档窗 ' + skippedArchived.length + ' 扇' : '；暂无在线窗口') + '）')
          } catch (e) {
            console.error('[fish-pond] 派单未送达板行留痕失败：' + (e?.message ?? String(e)))
          }
        } else {
          const ok = []
          const fail = []
          const hint = multiWindowHint(targets.length + indep.length)
          for (const target of targets) {
            try {
              await 路由发送(agent, {
                target,
                content: [{ type: 'text', text: '📬 鱼塘派单通知（' + stamp().full + ' 发送）\n原因：新派单。\n' + check.identity.name + ' 给你派了工单 ' + id + '：' + title + '。\n下一步：请用 pond_read_board 读板看详情，pond_claim_task 认领后开工，干完 pond_write_receipt 写回执。' + hint }],
                signal: AbortSignal.any([exec?.signal ?? new AbortController().signal, AbortSignal.timeout(30000)]) // 令030 b144：per-send 30秒超时＋兜底
              })
              ok.push(target)
            } catch (e) { 记通道故障('通知发送', e)
              fail.push(target)
            }
          }
          // D 乙：独立窗 followup 直送（官方通道对公共名 lead 结构性走不通）；失败必出声＋原因原文
          const indepOk = []
          const indepFail = []
          for (let i = 0; i < indep.length; i++) {
            // ②A：收件窗标识＝真名＋句柄 id 尾 6 位（拿不到 id 退安装序号并写明，不假装精确）
            const label = independentWindowLabel(indep[i], i)
            const r = deliverToIndependentWindow(indep[i], '📬 鱼塘派单通知（' + stamp().full + ' 发送 · 来自鱼塘插件直送）\n原因：新派单。\n' + check.identity.name + ' 给你派了工单 ' + id + '：' + title + '。\n下一步：请用 pond_read_board 读板看详情，pond_claim_task 认领后开工，干完 pond_write_receipt 写回执。' + hint)
            if (r.ok) indepOk.push(label)
            else indepFail.push({ label, reason: r.reason })
          }
          const okParts = []
          if (ok.length) okParts.push(ok.join('、'))
          if (indepOk.length) okParts.push(indepOk.join('、') + '（插件直送）')
          const failParts = [...fail]
          for (const x of indepFail) failParts.push(x.label + '（' + x.reason + '）')
          if (okParts.length) {
            notifyLine = '\n已自动通知被派单人：' + okParts.join('、') + '。'
            if (failParts.length) notifyLine += '\n⚠️ 通知失败：' + failParts.join('；') + '（插件扫板也会补通知）。\n下一步：请用 send_message 手动通知。'
          } else {
            notifyLine = '\n⚠️ 自动通知全部失败：' + failParts.join('；') + '（插件扫板也会补通知）。\n下一步：请用 send_message 手动通知，或等被派单人读板开工。'
          }
          notifyLine += skipNote
          // ⑥b 派单通知明细落扫板状态（成功/失败/原因原文＋②A 标识＋归档检查时刻），供事后对账；绝不落窗口身份.json（FP-11）
          const notifyAt = stamp().full
          try {
            const st = loadScanState()
            st.orders[id] = {
              ...(st.orders[id] ?? {}),
              lastDispatchNotify: {
                at: notifyAt,
                ok: [...ok, ...indepOk],
                fail: failParts,
                detail: { officialOk: ok, indepOk, indepFail },
                skippedArchived,
                archivedCheckedAt: notifyAt
              }
            }
            saveScanState(st)
          } catch (e) {
            console.error('[fish-pond] 派单通知明细落盘失败：' + (e?.message ?? String(e)))
          }
          // ⑥c 板面新增「- 派单通知：」行（additive·块内锚，不追加块尾，避免末块吞二级段落）
          const notifiedList = [...ok, ...indepOk]
          const dispatchLine = '- 派单通知：' + (failParts.length ? '⚠️ ' : '✅ ') + notifyAt +
            '（已通知：' + (notifiedList.length ? notifiedList.join('、') : '无') +
            (failParts.length ? '；失败：' + failParts.join('；') : '') +
            (skippedArchived.length ? '；已跳过归档窗 ' + skippedArchived.length + ' 扇' : '') + '）'
          try {
            markDispatchNotifyLine(team, id, dispatchLine)
          } catch (e) {
            console.error('[fish-pond] 派单通知行落板失败：' + (e?.message ?? String(e)))
          }
        }
        return confirmTemplate('✅ 派单成功：', id + ' → @' + assignee + '（' + title + '）', '', notifyLine, '等被派单人认领开工；用 pond_read_board 随时看进度。')
      }
    }

    // ---- 会议公共函数 ----
    // FP-10 新7 标准命名判定（⑪ A 案提取共享：原 latestMeeting 局部 isRealStamp 函数体逐字搬移·meeting_record 降级闸同源消费·单一真相源防漂移）
    function isStandardMeetingName(f) {
      const m = f.match(/^会议-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})(?:-(\d+))?\.md$/)
      if (!m) return false
      const y = +m[1], mo = +m[2], d = +m[3], h = +m[4], mi = +m[5], se = +m[6]
      const dt = new Date(y, mo - 1, d, h, mi, se)
      return dt.getFullYear() === y && dt.getMonth() === mo - 1 && dt.getDate() === d &&
        dt.getHours() === h && dt.getMinutes() === mi && dt.getSeconds() === se
    }

    // FP-36 发言搬运（宪法 v1.6 §2.5）：板尾留痕行「时间｜名字｜内容」→ 纪要「各成员发言」段原文逐字追加。
    // 检测＝全板逐行扫描（无节锚·位置不是闸）；计数候选行＝含全角｜或半角|的行，不含分隔符者不进候选不计数。
    // 同步执行：只改 state 两键（transported 行指纹／transportHistory 审计元数据），持久化由调用方统一承担；板只读不改。
    function transportMemberSpeech(team, report, state, opts) {
      const r3734 = 板读(team.taskBoardPath)
      if (r3734.error) return
      const boardRaw = r3734.文本
      if (boardRaw === null) return
      const at = opts?.at ?? stamp().full
      const dir = meetingsDirOf(team)
      const live = []
      try {
        for (const f of fs.readdirSync(dir)) {
          if (!f.startsWith('会议-') || !f.endsWith('.md')) continue
          const raw = readText(path.join(dir, f))
          if (raw === null) continue
          const cur = currentPhase(raw)
          if (cur && cur !== '通过执行') live.push(f)
        }
      } catch {}
      const cache = new Map()
      const openMeeting = (name) => {
        if (cache.has(name)) return cache.get(name)
        const file = resolveMeetingFile(team, path.join(dir, name))
        const rec = { file, raw: file ? readText(file) : null }
        cache.set(name, rec)
        return rec
      }
      const speechBlocks = (raw) => {
        const out = []
        let cur = null
        for (const l of sectionBody(raw, '各成员发言').split('\n')) {
          const bm = l.match(/^### (.+) 第(\d+)轮(发言|复审)（(.+)）$/)
          if (bm) { cur = { name: bm[1], round: Number(bm[2]), kind: bm[3], content: '' }; out.push(cur); continue }
          if (cur) cur.content += (cur.content ? '\n' : '') + l
        }
        for (const b of out) b.content = b.content.replace(/\n+$/, '')
        return out
      }
      const LINE_RE = /^(?:- )?(\d{4}-\d{2}-\d{2} \d{2}:\d{2}(?::\d{2})?|\d{2}:\d{2}(?::\d{2})?)\s*[｜|]\s*([^｜|]+?)\s*[｜|]\s*(.*)$/
      let mark = null
      for (const line of boardRaw.split('\n')) {
        if (!line.includes('｜') && !line.includes('|')) {
          const sm = line.match(/^###\s*场次：\s*(\S+)\s*$/)
          if (sm) mark = sm[1]
          continue
        }
        const m = line.match(LINE_RE)
        if (!m) { report.speechTransportUnmatched++; continue }
        const speechAt = m[1], name = m[2], third = m[3]
        const mem = findMember(team, name)
        if (!mem || mem.canAssign || !third.trim() || line.includes('\uFFFD')) { report.speechTransportRejected++; continue }
        let bn = null
        if (mark) { const f0 = resolveMeetingFile(team, path.join(dir, mark)); if (f0) bn = path.basename(f0) }
        else if (live.length === 1) bn = live[0]
        let rec = null, outReason = ''
        if (mark) {
          rec = openMeeting(mark)
          if (!rec.file || rec.raw === null) { outReason = '显式场次不可读：' + mark; rec = null }
        } else if (live.length === 1) {
          rec = openMeeting(live[0])
          if (rec.raw === null) { outReason = '兜底场次不可读：' + live[0]; rec = null }
        } else {
          outReason = live.length ? '多会同时进行中且无显式场次标记' : '无进行中会议'
        }
        let cur = null
        if (rec) {
          cur = currentPhase(rec.raw)
          if (!cur || cur === '通过执行') { outReason = '场次已终态或阶段不可识别'; rec = null }
        }
        if (!rec) {
          report.speechTransportOutOfScope++
          if (bn) {
            state.meetings ??= {}
            state.meetings[bn] ??= {}
            const m0 = state.meetings[bn]
            m0.transportHistory ??= []
            m0.transportHistory.push({ at, meeting: bn, name, speechAt, ok: false, reason: outReason })
          }
          continue
        }
        state.meetings ??= {}
        state.meetings[bn] ??= {}
        const mk = state.meetings[bn]
        mk.transported ??= []
        mk.transportHistory ??= []
        const fp = createHash('sha256').update(line, 'utf8').digest('hex')
        if (mk.transported.includes(fp)) { report.speechTransportDuplicate++; continue }
        const kind = cur === '全员复审中' ? '复审' : '发言'
        const round = cur === '全员复审中' ? (reviewRound(rec.raw) || 1) : (parseInt((rec.raw.match(/^- 轮次：(\d+)$/m) ?? [])[1], 10) || 1)
        const meta = { at, meeting: bn, name, round, kind, speechAt }
        if (speechBlocks(rec.raw).some(b => b.name === name && b.round === round && b.kind === kind && b.content === third)) {
          report.speechTransportDuplicate++
          mk.transportHistory.push({ ...meta, ok: false, reason: '双通道重复（闸2）' })
          continue
        }
        const w = appendMemberSpeech(rec.file, name, round, kind, line)
        if (w.ok) {
          mk.transported.push(fp)
          mk.transportHistory.push({ ...meta, ok: true, seq: mk.transportHistory.length + 1 })
          report.speechTransported++
          rec.raw = readText(rec.file)
        } else {
          mk.transportHistory.push({ ...meta, ok: false, reason: w.reason })
          report.speechTransportFailed++
        }
      }
    }
    meetingDomain.transportMemberSpeech = transportMemberSpeech

    // I/S4 读操作不建目录：目录不存在直接返回 null，不再凭空建目录
    function latestMeeting(team, out) {
      try {
        const dir = meetingsDirOf(team)
        if (!fs.existsSync(dir)) return null
        const all = fs.readdirSync(dir).filter(f => f.startsWith('会议-') && f.endsWith('.md'))
        // FP-10 新7 修复：只认标准命名「会议-YYYYMMDD-HHMMSS[-序号].md」。
        // 根因实据：不规范旧纪要（如「会议-…-兜底会.md」）排序 key 会回退成原始文件名，
        // 中文「会」码点(0x4F1A)大于数字「2」(0x32)，.reverse() 后排第一 → 被误当「最新会议」
        // 读进去（其状态=✅ 通过执行）→ 触发终态守卫，报「已是终态」而实际文件只是「全员发言中」。
        // FP-12 边界4：格式对还不够，日期/时刻也要真实（20261332、20266699 这类假日期不当最新场）。
        const standard = all.filter(isStandardMeetingName)
        // 兼容兜底：目录里一个合法命名文件都没有时，按 mtime 取最新——旧纪要仍可读（不倒退）。
        // FP-12 边界1：兜底行为一行不动，只通过 out.fallback 把「这是兜底选的」告诉调用方，
        // 由调用方在返回值里注明（避免用户以为读的是标准命名的最新一场）。
        if (!standard.length) {
          if (!all.length) return null
          const byMtime = all.slice().sort((a, b) => {
            try { return fs.statSync(path.join(dir, b)).mtimeMs - fs.statSync(path.join(dir, a)).mtimeMs } catch { return 0 }
          })
          if (out) out.fallback = true
          return path.join(dir, byMtime[0])
        }
        // E/G6 按「时间戳＋同秒序号」排序：纯字典序会把 -2 后缀排到无后缀前面，误判新旧
        const key = f => {
          const m = f.match(/^会议-(\d{8}-\d{6})(?:-(\d+))?\.md$/)
          return m ? m[1] + '#' + String(parseInt(m[2] ?? '1', 10)).padStart(6, '0') : f
        }
        const files = standard.slice().sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0)).reverse()
        return files.length ? path.join(dir, files[0]) : null
      } catch {
        return null
      }
    }

    // I/S2 会议路径限制：meetingFile 必须在本团会议目录内（resolve 后前缀判断），防借工具读写任意文件
    function resolveMeetingFile(team, meetingFile) {
      const dir = path.resolve(meetingsDirOf(team))
      const file = path.resolve(meetingFile.includes(path.sep) ? meetingFile : path.join(dir, meetingFile)) // 锚241黄灯5甲：裸文件名（无分隔符）按会目录 join 后走原 containment 守卫·目录外与 .. 仍拒·守卫不放宽
      if (file !== dir && !file.startsWith(dir + path.sep)) return null
      return file
    }

    // ⑤ 新纪要模板：参加者含用户、轮次字段、六段（各成员发言/用户意见/总指挥统筹/用户拍板/全员复审/结论）
    // FP-12 F 议程序号去重：议程元素本身常自带「1.」「1、」编号，外层再拼一次会渲染成
    // 「1. 1. xxx」。这里先看元素有没有自带编号，有就原样用，没有才补外层序号。
    function formatAgenda(agenda) {
      return (Array.isArray(agenda) ? agenda : []).map((a, i) => {
        const s = String(a ?? '').trim()
        return /^\d+\s*[.、)）]/.test(s) ? s : (i + 1) + '. ' + s
      }).join('；')
    }

    // FP-32 会议纪要协议常量（会议域地基·⑪坏会议判据消费）：头部五字段＋正文六段＝十一项名。
    // 字面与模板逐字一致；段序即数组顺序。改此常量必同步模板与自测「逐字一致」断言。
    const MEETING_SECTIONS = {
      header: ['议题', '议程', '参加', '轮次', '状态'],
      body: ['各成员发言', '用户意见', '总指挥统筹', '用户拍板', '全员复审', '结论']
    }

    function createMeetingRecord(team, subject, agenda, participantNames) {
      const dir = meetingsDirOf(team)
      const { full, file } = stamp()
      // E/G6 文件名精确到秒＋同名后缀双保险，同一秒两次开会也不覆盖
      let filePath = path.join(dir, '会议-' + file + '.md')
      let n = 2
      while (fs.existsSync(filePath)) {
        filePath = path.join(dir, '会议-' + file + '-' + n + '.md')
        n++
      }
      // FP-32 模板写入点引用协议常量（解构命名局部量；占位正文与段结构原样不动＝字面零变化）
      const [hTopic, hAgenda, hAttend, hRound, hStatus] = MEETING_SECTIONS.header
      const [sSpeech, sOpinion, sCoord, sDecision, sReview, sConclusion] = MEETING_SECTIONS.body
      const lines = [
        '# 🐟 鱼塘会议 · ' + full,
        '',
        '- ' + hTopic + '：' + subject
      ]
      if (agenda && agenda.length) {
        lines.push('- ' + hAgenda + '：' + formatAgenda(agenda))
      }
      lines.push(
        '- ' + hAttend + '：' + participantNames.join('、'),
        '- ' + hRound + '：1',
        '- ' + hStatus + '：🗣️ 全员发言中',
        '',
        '## ' + sSpeech,
        '（等待中……）',
        '',
        '## ' + sOpinion,
        '（用户在会议期间的发言由总指挥记在这里）',
        '',
        '## ' + sCoord,
        '（待写）',
        '',
        '## ' + sDecision,
        '（待用户拍板）',
        '',
        '## ' + sReview,
        '（待写）',
        '',
        '## ' + sConclusion,
        '（待写）',
        ''
      )
      writeText(filePath, lines.join('\n'))
      return filePath
    }

    // ---- 5. pond_call_meeting 一键开会（总指挥专用） ----
    const callMeeting = {
      name: 'pond_call_meeting',
      description: '总指挥专用：一键开会（subject 必填），通知全体成员（或指定成员）。点名认中文成员名或窗口目标名。全员平等发言、不许盲从，拍板权在用户；通知全部发送失败时不建会议记录。各成员发言陆续回到本窗口，收齐后用 pond_meeting_summarize 统筹成纪要。',
      parameters: {
        type: 'object',
        properties: {
          subject: { type: 'string', description: '会议议题（一句话）' },
          agenda: { type: 'array', items: { type: 'string' }, description: '议程列表（可选）' },
          participants: { type: 'array', items: { type: 'string' }, description: '参加成员名单（可选，默认全体成员）。中文成员名与窗口目标名都认（双轨）。' }
        },
        required: ['subject']
      },
      output: textOutput,
      execute: async (args = {}, exec) => {
        const check = requireLeader()
        if (check.error) return check.error
        const { subject } = args
        const agenda = Array.isArray(args.agenda) ? args.agenda : []
        const participants = Array.isArray(args.participants) ? args.participants : []
        const team = loadTeam()
        if (team?.error) return team.error

        let roster = []
        try {
          roster = 插件成员名单(agent)
        } catch {
          roster = []
        }
        // 归档过滤（谓词乙 roster 一跳查根/自身 id）：归档窗＝退出团·开会跳过防假成功丢单·跳过必出声。
        const archivedNames = rosterArchivedNames(roster)
        const skippedArchived = roster.filter(x => x && x.role === 'teammate' && archivedNames.has(x.name)).map(x => x.name)
        const mates = roster.filter(x => x && x.role === 'teammate' && !archivedNames.has(x.name))
        // 组3 ⑤（FP-04）：官方名单对公共名独立窗恒空 → 补一路 installed 内存表候选（见 independentCandidates 注释）
        const indepMates = independentCandidates(agent)
        // E/G1 双轨点名：participants 认中文成员名（经身份文件映射）与窗口目标名
        const identityMap = loadIdentities()
        const nameOfTarget = (target) => {
          // 令K1c 甲路解耦：落盘键＝header.id·经值 targetName 反查成员名（旧格式 string 不读）
          for (const info of Object.values(identityMap)) {
            if (info && typeof info === 'object' && info.targetName === target) return info.name ?? null
          }
          return null
        }
        const targets = participants.length
          ? mates.filter(x => participants.includes(x.name) || (nameOfTarget(x.name) && participants.includes(nameOfTarget(x.name))))
          : mates
        // 独立窗点名：按「已报到真名」或窗口目标名认（targetName 对独立窗恒为 lead，真名才认得出人）
        const indepTargets = participants.length
          ? indepMates.filter(x => participants.includes(x.name) || participants.includes(x.targetName))
          : indepMates
        const 命中集 = new Set([...targets.flatMap(x => [x.name, nameOfTarget(x.name)]), ...indepTargets.flatMap(x => [x.name, x.targetName])].filter(Boolean))
        const unmatched = participants.filter(p => !命中集.has(p) && !skippedArchived.includes(p))
        if (unmatched.length) auditSafe('开会缺席', '点名未找到在线窗：' + unmatched.join('、') + '｜会议：' + subject)
        if (!targets.length && !indepTargets.length) {
          if (skippedArchived.length && !mates.length) {
            return '🐟 开会失败：成员窗口都已归档（算退出团·取消归档即归队），没有可通知的在线成员。\n下一步：取消归档后重试；插件不会给归档窗发通知（防假成功丢单）。'
          }
          return '🐟 开会失败：没有可通知的成员。\n下一步：先确认成员窗口已创建并已报到；用中文名点名须该窗口已报到（身份文件里有记录），否则请用窗口目标名。' + (skippedArchived.length ? '\n⚠️ 已跳过归档窗：' + skippedArchived.join('、') + '（算退出团·取消归档即归队）。' : '')
        }

        const noticeLines = ['📢 鱼塘开会通知（' + stamp().full + ' 发送）', '议题：' + subject]
        if (agenda.length) noticeLines.push('议程：' + formatAgenda(agenda))
        noticeLines.push(
          '请立即发言（一句话结论＋具体建议）：收到通知后先 pond_read_board 读板，用 pond_meeting_speak 提交发言（逐字），板尾由插件自动留痕；格式＝时间｜名字｜一句话结论＋具体建议（例：2026-11-18 00:30｜〈名字〉｜建议X，理由Y）；板尾留痕由插件写·工单回执走 pond_write_receipt。会议不产生工单号，不必用 pond_write_receipt；也不要 send_message 给 ' + leadTargetName() + '（独立窗 send_message 会被自消息墙挡掉，板尾留痕才是唯一账本；开会/复审通知可能排队数分钟（收件窗思考时排队），不是没送达）。',
          '没有一言堂：全员（含用户）平等发言，发表更好的意见建议与新点子，不许盲从；' + leaderName() + '只统筹不独断，拍板权永远在用户。',
          '新流程：全员发言→' + leaderName() + '统筹→用户决定（立即拍板或选全员复审）→复审（有补充回统筹循环，无补充呈用户终拍）→通过执行。'
        )
        const notice = noticeLines.join('\n')

        // 组3 ⑤（FP-04）双通道发送：官方唯一名窗走 sendMessage；公共名独立窗走插件直送（followup 注入）。
        // 官方 sendMessage 对公共名 'lead' 必撞自消息墙（TEAM_SELF_MESSAGE），故独立窗只能直送。
        const notified = []   // 显示名：官方窗用人名，独立窗用「真名#句柄尾6位」（与②A 对账口径一致）
        const failed = []
        for (const mate of targets) {
          try {
            await 路由发送(agent, {
              target: mate.name,
              content: [{ type: 'text', text: notice }],
              signal: AbortSignal.any([exec?.signal ?? new AbortController().signal, AbortSignal.timeout(30000)]) // 令030 b144：per-send 30秒超时＋兜底
            })
            notified.push(mate.name)
          } catch (e) { 记通道故障('通知发送', e)
            failed.push(mate.name)
          }
        }
        // 独立窗通道：入参直接传 agent 句柄本身（w.agent 就是 installed 的 key），勿再包 {id:...}（包了尾6位取不到）
        const indepLabelOf = (w) => independentWindowLabel({ agent: w.agent, targetName: w.name }, w.order - 1)
        for (const w of indepTargets) {
          const label = indepLabelOf(w)
          const r = deliverToIndependentWindow({ agent: w.agent, targetName: w.targetName }, notice)
          if (r.ok) notified.push(label)
          else failed.push(label + '（' + r.reason + '）')
        }
        // I/S4 全部发送失败不建档：不再出现「没人收到通知的会议」
        if (!notified.length) {
          return '🐟 开会失败：通知全部发送失败（' + failed.join('、') + '），会议记录未创建。\n下一步：检查成员窗口是否在线，稍后重试；仍失败报用户。\n（降级提示：独立窗走的是插件直送通道，窗口刚关闭也会失败；可先用 pond_read_board 确认谁在线，再让成员手动读板、各自发言写回执。）'
        }

        // ⑤ 参加者＝召集人＋实际收到通知的成员＋用户（不写死人数）；
        // 复测组3③：参加名单须与实际收到通知的窗口一致——没送达的不列（召集人发起会议天然在场）。
        // 组3 ⑤：独立窗标签是「真名#尾6位」，落参加者名单要还原成真名（否则纪要里出现「鱼老二#a1b2c3」）。
        const indepNameByLabel = new Map()
        for (const w of indepTargets) indepNameByLabel.set(indepLabelOf(w), w.name)
        const participantNames = [check.identity.name]
        for (const target of notified) {
          const n = indepNameByLabel.get(target) ?? nameOfTarget(target) ?? target
          if (!participantNames.includes(n)) participantNames.push(n)
        }
        if (!participantNames.includes('用户')) participantNames.push('用户')
        const filePath = createMeetingRecord(team, subject, agenda, participantNames)
        if (notified.length) { const stN0 = loadScanState(); stN0.lastNotifiedMeeting = path.basename(filePath); saveScanState(stN0, readText(scanStateFile())) }
        let result = '✅ 已通知开会：' + notified.join('、')
        if (unmatched.length) result += '\n⚠️ 以下点名成员未找到在线窗，未通知：' + unmatched.join('、') + '（先确认已创建并报到，或用窗口目标名）'
        if (skippedArchived.length) result += '\n⚠️ 已跳过归档窗：' + skippedArchived.join('、') + '（算退出团·取消归档即归队；插件不会给归档窗发通知）。'
        if (failed.length) result += '\n⚠️ 通知失败：' + failed.join('、') + '\n下一步：请用 send_message 手动补通知。'
        result += '\n会议记录：' + filePath + '\n下一步：收齐各成员显式发言（沉默不等于发言，不发言先催；用户在本窗口发言用 masterOpinion 记入）后，用 pond_meeting_summarize 统筹并推进阶段。'
        return result
      }
    }

    // ---- 6. pond_meeting_record 读会议记录 ----
    const meetingRecord = {
      name: 'pond_meeting_record',
      description: '读会议记录（meetingFile 可选，不填读最新一场）：查看议题、各成员发言、用户意见、统筹与拍板状态。只能读本团会议目录内的文件，越界拒绝。',
      parameters: {
        type: 'object',
        properties: {
          meetingFile: { type: 'string', description: '会议记录文件路径（可选，不填读最新一场；必须在本团会议目录内）' }
        },
        required: []
      },
      output: textOutput,
      execute: async ({ meetingFile } = {}) => {
        const check = requireIdentity()
        if (check.error) return check.error
        const team = loadTeam()
        if (team?.error) return team.error
        let file = meetingFile
        let pickMeta = { fallback: false }
        if (file) {
          file = resolveMeetingFile(team, file)
          if (!file) return '🐟 为安全起见，会议工具只能读会议目录内的文件：' + meetingsDirOf(team) + '\n下一步：不填 meetingFile（读最新一场），或传会议目录内的文件路径。'
          pickMeta = null   // 显式指定文件时不谈「兜底选取」
        } else {
          const out = { fallback: false }
          file = latestMeeting(team, out)
          pickMeta = out
          if (!file) return '还没有会议记录。\n下一步：请总指挥用 pond_call_meeting 发起会议。'
        }
        const raw = readText(file)
        if (raw === null) return '🐟 会议记录读取失败：' + file + '\n下一步：确认文件存在；不填 meetingFile 可读最新一场。'
        // ⑪坏会议提示：消费 validateMeetingStructure（FP-32 地基·本体零改动）返回缺项人话提示。
        // C 降级闸只看实际文件名标准命名（非 pickMeta.fallback：显式 meetingFile→pickMeta=null→只读 fallback 会误伤旧纪要）；
        // 降级唯一条件＝非标准命名·新纪要缺头部仍严判坏（防漏网）·旧纪要温和不判坏。
        let structureLine = ''
        if (isStandardMeetingName(path.basename(file))) {
          const missing = validateMeetingStructure(raw)
          if (missing.length) structureLine = '⚠️ 这份纪要有结构缺项（新式纪要严格检查）：' + missing.join('、') + '\n下一步：请总指挥按七段模板（头部五字段＋正文六段）补齐；会议进度用 pond_read_board 读板查看。'
        } else {
          structureLine = 'ℹ️ 旧式纪要（非标准命名），结构可能不完整，不判坏；阅读使用不受影响。'
        }
        // FP-12 边界6：返回值带「文件路径＋mtime」，便于事后核对读的到底是哪一份；
        // FP-12 边界1：兜底选中的场合显式注明「按 mtime 兜底选取，非标准命名」，避免误以为是标准最新场。
        let metaLine = ''
        try {
          const st = fs.statSync(file)
          metaLine = '（文件：' + path.basename(file) + ' ｜ 修改时间：' + new Date(st.mtimeMs).toLocaleString('zh-CN', { hour12: false }) + (pickMeta?.fallback ? ' ｜ ⚠️ 按 mtime 兜底选取，非标准命名' : '') + '）'
        } catch { metaLine = '' }
        return raw + (structureLine ? '\n\n' + structureLine : '') + (metaLine ? '\n\n——' + metaLine : '')
      }
    }

    // ---- 7. pond_meeting_summarize 汇总会议（总指挥专用） ----
    // ⑤ 六阶段状态机（用户 2026-11-12 终拍；FP-15 阶段名通用化，旧名经 OLD_PHASE_MAP 兼容）：
    //   全员发言中→总指挥统筹中（发言到齐）；总指挥统筹中→待用户决定（统筹完成）；
    //   待用户决定→通过执行（用户立即拍板）／全员复审中（用户选复审）；
    //   全员复审中→总指挥统筹中（有补充循环）／待用户终拍（无补充）；
    //   待用户终拍→通过执行（终拍）／全员发言中（驳回，记录理由，新一轮）；非法转移报错。
    // 旧阶段名兼容：待主人审批／待主人决定→待用户决定、大姐统筹中→总指挥统筹中、
    //   待主人终拍→待用户终拍、全员复审→全员复审中（读旧纪要不断链；命门：旧条目值必须同步新键名）
    const PHASES = {
      '全员发言中': '🗣️ 全员发言中',
      '总指挥统筹中': '🧭 总指挥统筹中',
      '待用户决定': '👑 待用户决定',
      '全员复审中': '🔁 全员复审中',
      '待用户终拍': '👑 待用户终拍',
      '通过执行': '✅ 通过执行'
    }
    const TRANSITIONS = {
      '全员发言中': ['总指挥统筹中'],
      '总指挥统筹中': ['待用户决定'],
      '待用户决定': ['通过执行', '全员复审中'],
      '全员复审中': ['总指挥统筹中', '待用户终拍'],
      '待用户终拍': ['通过执行', '全员发言中'],
      '通过执行': []
    }
    const OLD_PHASE_MAP = {
      '待主人审批': '待用户决定',
      '全员复审': '全员复审中',
      '大姐统筹中': '总指挥统筹中',
      '待主人决定': '待用户决定',
      '待主人终拍': '待用户终拍'
    }

    function normalizePhase(p) {
      if (PHASES[p]) return p
      if (OLD_PHASE_MAP[p]) return OLD_PHASE_MAP[p]
      return null
    }

    // FP-10 新7 加固：优先在头部区（前 30 行）取「第一个能识别出阶段的状态行」，
    // 防异常文件在「结论/用户拍板」段写入终态行时被误判；头部找不到再退回全文件扫描（旧纪要兼容不倒退）。
    // 注意：不能用 normalizePhase(m[1]) !== null 当判据——状态行值形如「✅ 通过执行」带装饰符，
    // 直接查 PHASES 表会返回 null；必须用 includes 匹配（与原 currentPhase 语义一致）。
    function matchPhaseValue(v) {
      for (const name of Object.keys(PHASES)) if (v.includes(name)) return name
      for (const [old, mapped] of Object.entries(OLD_PHASE_MAP)) if (v.includes(old)) return mapped
      return null
    }

    function currentPhase(raw) {
      const lines = String(raw).split('\n')
      const scan = (subset) => {
        for (const line of subset) {
          const m = line.match(/^- 状态：(.*)$/)
          if (!m) continue
          const hit = matchPhaseValue(m[1])
          if (hit !== null) return hit
        }
        return null
      }
      // 快路径：文件头部区（前 30 行）。会议模板把状态行写在最前，正常文件命中这里。
      const headHit = scan(lines.slice(0, 30))
      if (headHit !== null) return headHit
      // 兜底：旧格式/头部无状态行的文件，退回全文件扫描（保持修复前行为）。
      return scan(lines)
    }

    // FP-15 段名通用化＋旧纪要兼容（方案B）：新段名→旧段名别名表。
    // 读：sectionBody 先找新名段，找不到回退旧名段（读旧纪要不断链）。
    // 写：replaceSection 新名段存在→原位替换；仅旧名段存在→旧段标题改新名＋内容替换（自动迁移）；都不存在→追加。
    const SECTION_ALIASES = {
      '总指挥统筹': ['大姐统筹', '千大姐统筹'],
      '用户意见': ['主人意见'],
      '用户拍板': ['主人拍板'],
      '各成员发言': ['各姐妹发言']
    }
    // FP-30：别名值数组化（支持多旧名）；「千大姐统筹」＝老三第二实锤旧段名（千问团历史纪要）。
    function sectionAliases(title) {
      const v = SECTION_ALIASES[title]
      if (!v) return []
      return Array.isArray(v) ? v : [v]
    }

    // E/G5 段原位替换（多次写入不产生重复段），段不存在则追加；FP-15 旧段名自动迁移
    function replaceSection(text, title, body) {
      const lines = text.split('\n')
      let start = -1
      for (let i = 0; i < lines.length; i++) {
        if (lines[i] === '## ' + title) { start = i; break }
      }
      // 新名段未找到→试旧名段（自动迁移：旧段标题改新名，旧轮次内容保留在 body 里）
      let migrated = false
      if (start < 0) {
        for (const oldTitle of sectionAliases(title)) {
          for (let i = 0; i < lines.length; i++) {
            if (lines[i] === '## ' + oldTitle) { start = i; migrated = true; break }
          }
          if (start >= 0) break
        }
      }
      if (start < 0) {
        return text.replace(/\n*$/, () => '\n\n## ' + title + '\n' + body + '\n')
      }
      let end = lines.length
      for (let i = start + 1; i < lines.length; i++) {
        if (lines[i].startsWith('## ')) { end = i; break }
      }
      const head = migrated ? '## ' + title : lines[start]
      return lines.slice(0, start).concat(head, body.split('\n'), lines.slice(end)).join('\n')
    }

    function sectionBody(text, title) {
      const lines = text.split('\n')
      let start = -1
      for (let i = 0; i < lines.length; i++) {
        if (lines[i] === '## ' + title) { start = i; break }
      }
      // 新名段未找到→回退旧名段（读旧纪要不断链）
      if (start < 0) {
        for (const oldTitle of sectionAliases(title)) {
          for (let i = 0; i < lines.length; i++) {
            if (lines[i] === '## ' + oldTitle) { start = i; break }
          }
          if (start >= 0) break
        }
      }
      if (start < 0) return ''
      let end = lines.length
      for (let i = start + 1; i < lines.length; i++) {
        if (lines[i].startsWith('## ')) { end = i; break }
      }
      return lines.slice(start + 1, end).join('\n').trim()
    }

    // FP-32 ⑪坏会议判据地基：按协议检查纪要结构（头部字段＋段名＋段序），返回缺项字符串数组。
    // 空数组＝符合协议。只判结构不判正文内容；段名认旧别名（FP-30 兼容，旧纪要不误判缺段）。
    // 返回稳定结构供⑪单直接消费；本单只实现＋组件级自测，不接入工具错误提示。
    function validateMeetingStructure(text) {
      const missing = []
      const lines = String(text).split('\n')
      // 头部五字段只在首段前头部区查（议程可选：agenda 为空模板不写，其余四字段必备）
      const firstSec = lines.findIndex(l => l.startsWith('## '))
      const headLines = firstSec < 0 ? lines : lines.slice(0, firstSec)
      for (const field of MEETING_SECTIONS.header) {
        if (field === '议程') continue
        if (!headLines.some(l => l.startsWith('- ' + field + '：'))) missing.push('头部缺「' + field + '」')
      }
      // 正文六段：段名存在性（新名优先，回退旧别名）＋首次出现位置
      const pos = []
      for (const sec of MEETING_SECTIONS.body) {
        let idx = lines.findIndex(l => l === '## ' + sec)
        if (idx < 0) {
          for (const old of sectionAliases(sec)) {
            idx = lines.findIndex(l => l === '## ' + old)
            if (idx >= 0) break
          }
        }
        if (idx < 0) missing.push('缺段「' + sec + '」')
        pos.push(idx)
      }
      // 段序：存在的段首次出现位置应按协议顺序递增，首个错位段报缺项
      let lastPos = -1
      for (let i = 0; i < pos.length; i++) {
        if (pos[i] < 0) continue
        if (pos[i] < lastPos) { missing.push('段序错位「' + MEETING_SECTIONS.body[i] + '」'); break }
        lastPos = pos[i]
      }
      return missing
    }

    // ⑤ 统筹多轮留痕：按轮归档「### 统筹第N轮（时间）」，最新在段首，旧轮保留
    // FP-30 ①：剥离 summary 自带标题行（防「### 统筹第N轮」等自带头被归档器再包一层→双标题/旧标签混入）。
    // 只剥段首连续标题行（/#{1,6}\s+/）与紧随空行；正文中间的行一律不动（防误删内容）。
    function stripSelfTitle(s) {
      const lines = String(s).split('\n')
      let i = 0
      while (i < lines.length && /^#{1,6}\s+/.test(lines[i].trim())) i++
      while (i < lines.length && lines[i].trim() === '') i++
      return lines.slice(i).join('\n').trim()
    }

    function archiveSummary(text, summary) {
      const old = sectionBody(text, '总指挥统筹')
      // FP-30 ①：统一按清洗后正文归档（自带标题只剥离、不并入旧轮——老大 18:16/18:24 裁断）
      const raw = stripSelfTitle(summary)
      // FP-12 A 判重：同一份 summary 连传时不再重复归档（防「统筹第N轮」多出一段）。
      // FP-12补（鱼老三复核第1条）：判据不能只用 includes —— 那会让「新 summary 恰为旧段子串」
      // 被误判成已归档，整轮统筹被静默丢掉（丢内容比重复写严重）。改为**只比对最近一轮正文完全相等**：
      // 切出第一段「### 统筹第N轮（…）」之后的正文，与 raw 精确 === 比较。
      if (old && raw) {
        const m = old.match(/^### 统筹第[^\n]*\n([\s\S]*?)(?=\n### 统筹第|$)/)
        const latest = m ? m[1].trim() : ''
        if (latest && latest === raw) return text
      }
      // FP-30 ②：只有标题没有正文→拒绝（不写段；调用点话术明示）
      if (!raw) return text
      // FP-30 ①：round 计数两式（统筹第＋大姐统筹旧标签块都算一轮）→旧块编号连续不重号（治编号撞车）
      const round = (old.match(/### (统筹第|大姐统筹)/g) ?? []).length + 1
      const entry = '### 统筹第' + round + '轮（' + stamp().full + '）\n' + raw
      const body = old && !old.startsWith('（') ? entry + '\n\n' + old : entry
      return replaceSection(text, '总指挥统筹', body)
    }

    // ⑤ 复审按轮追加（不覆盖旧轮）
    function appendReview(text, line) {
      const old = sectionBody(text, '全员复审')
      const body = old && !old.startsWith('（') ? old + '\n' + line : line
      return replaceSection(text, '全员复审', body)
    }

    function reviewRound(text) {
      return (sectionBody(text, '全员复审').match(/### 复审第/g) ?? []).length
    }

    // ②a #5 下行推＋拉双保险：会议推进板尾公告行（拉通道）。复用派单板尾追加成熟模式（readText→null 不造板→去尾空白＋换行＋行→writeText）。
    // 会议无工单号＝板尾独立行（非 markReceiptNotifyLine 块内行）。📢下行推进前缀（与②b ✅上行完成公告区分）。
    // 公告行拼接用字符串 +（议题含 $ 不展开·防夹带·不用 replace 第二参插用户文本）。板缺失/写失败返回 {ok:false} 诚实报不假成功（纪要已落盘推进成功·公告是拉附加）。
    function appendMeetingProgressLine(team, file, targetPhase, text) {
      const r4337 = 板读(team.taskBoardPath)
      if (r4337.error) return { ok: false, reason: r4337.error }
      const boardRaw = r4337.文本
      if (boardRaw === null) return { ok: false, reason: '任务板文件不存在（' + team.taskBoardPath + '），插件不凭空造板' }
      const subjM = text.match(/^- 议题：(.+)$/m)
      const subjectTxt = subjM ? subjM[1].trim() : '（议题未记录）'
      const line = '📢 会议推进公告（' + stamp().full + '）：会议「' + subjectTxt + '」（' + path.basename(file) + '）推进到「' + PHASES[targetPhase] + '」·请读板。'
      try {
        writeText(team.taskBoardPath, boardRaw.replace(/\s*$/, '\n') + '\n' + line)
      } catch (e) {
        return { ok: false, reason: '任务板写入被拒或失败（' + (e?.message ?? String(e)) + '）' }
      }
      return { ok: true }
    }

    // ②b 上行 speak＋全员检测（立法协议 v1.0 §二-§七＋§十一裁断·成员侧直写取代队长侧搬运·挂账③闭环）
    // 会议议题解析（②b 专用·②a appendMeetingProgressLine 内部逻辑原样不动防夹带）
    function meetingSubject(raw) {
      const m = raw.match(/^- 议题：(.+)$/m)
      return m ? m[1].trim() : '（议题未记录）'
    }

    // 板尾追加安全闸（复用②a 成熟模式：readText→null 不造板→去尾空白＋换行＋行→writeText try-catch 诚实报）。②b speak 留痕/催办公告/全员完成公告共用。
    function appendBoardLineSafe(team, line) {
      const r4359 = 板读(team.taskBoardPath)
      if (r4359.error) return { ok: false, reason: r4359.error }
      const boardRaw = r4359.文本
      if (boardRaw === null) return { ok: false, reason: '任务板文件不存在（' + team.taskBoardPath + '），插件不凭空造板' }
      try {
        writeText(team.taskBoardPath, boardRaw.replace(/\s*$/, '\n') + '\n' + line)
        return { ok: true }
      } catch (e) {
        return { ok: false, reason: '任务板写入被拒或失败：' + (e?.message ?? String(e)) }
      }
    }

    // ★防覆盖段内追加（立法§3：非 replaceSection 整段替换·读现有段 body＋追加自己块＋写回·驳回重议同款）。
    // 并发＝FP-24 低配 writeText base 写前重读比对（L72 disk!==base throw）→冲突重读最新 raw＋重追加＋重写≤3 次（§十一开放点 1·每次重读非基于 stale old）。
    // 块标题与检测解析正则逐字同口径无空格「第N轮发言/复审」（§十一开放点 2 附带·立法裁断钉死正则 bug 修正）。
    function appendMemberSpeech(file, name, round, kind, content, isUpdate) {
      const block = '### ' + name + ' 第' + round + '轮' + kind + (isUpdate ? '（同轮更新稿·前笔保留）' : '') + '（' + stamp().full + '）\n' + content
      for (let attempt = 0; attempt < 3; attempt++) {
        const raw = readText(file)
        if (raw === null) return { ok: false, reason: '会议记录读取失败：' + file }
        const old = sectionBody(raw, '各成员发言')
        const body = (old && !old.startsWith('（') ? old + '\n\n' : '') + block
        const text = replaceSection(raw, '各成员发言', body)
        try {
          writeText(file, text, raw)
          return { ok: true }
        } catch (e) {
          const msg = e?.message ?? String(e)
          if (msg.includes('写入冲突') && attempt < 2) continue
          return { ok: false, reason: '会议记录写入被拒或失败：' + msg }
        }
      }
      return { ok: false, reason: '会议记录写入冲突重试 3 次仍失败（其他窗口持续改动）' }
    }

    // ★全员检测闸（立法§6＋§十一开放点 3：恒交叉验证·completions 标记集∪发言段当前轮块解析集＝最终判定·发言段真相源·completions 仅加速信号·写失败不漏检）。
    // 轮次口径（§十一开放点 2）：发言轮＝「- 轮次：」字段（驳回+1）；复审轮＝reviewRound（区分多循环·防旧轮标记误判齐）。
    // 驳回占位「### 第N轮发言（驳回重议…）」无成员名·正则 (.+) 第 结构不匹配占位（正确不误计·§十一钉死）。
    function checkAllSpoken(raw, file, cur, leaderNameStr, team) {
      const partM = raw.match(/^- 参加：(.+)$/m)
      const rawNames = partM ? partM[1].split('、') : []
      const all = [...new Set(rawNames.map(s => s.trim()).filter(s => s && s !== leaderNameStr && s !== '用户'))]
      // ★边界守卫（立法§十二.4）：team 不可用→绝不过滤·保守全名单（闸不失效·未齐仍拒·防补强变放松检测）。
      const teamUsable = team && !team.error && Array.isArray(team.members)
      const required = teamUsable ? all.filter(n => findMember(team, n)) : all
      const skipped = teamUsable ? all.filter(n => !findMember(team, n)) : []
      const kind = cur === '全员发言中' ? '发言' : '复审'
      const round = cur === '全员发言中' ? (parseInt((raw.match(/^- 轮次：(\d+)$/m) ?? [])[1], 10) || 1) : (reviewRound(raw) || 1)
      const marked = new Set()
      try {
        const comp = loadScanState().meetings?.[path.basename(file)]?.completions?.[cur]?.[round]
        if (comp && typeof comp === 'object') for (const n of Object.keys(comp)) marked.add(n)
      } catch { /* 状态账读失败→回退发言段真相源兜底 */ }
      const spoken = new Set()
      const body = sectionBody(raw, '各成员发言')
      for (const m of body.matchAll(/^### (.+) 第(\d+)轮(发言|复审)（/gm)) {
        if (m[2] === String(round) && m[3] === kind) spoken.add(m[1].trim())
      }
      const union = new Set([...marked, ...spoken])
      const missing = required.filter(n => !union.has(n))
      return { complete: missing.length === 0, missing, required, round, kind, skipped }
    }

    // 聚合视图（立法§7：原文按成员/轮逐字呈现·不做 AI 摘要·插件机械活备原文·队长 AI 智力活归纳裁断）。
    function aggregateSpeech(raw, cur, round) {
      const kind = cur === '全员发言中' ? '发言' : '复审'
      const lines = sectionBody(raw, '各成员发言').split('\n')
      const blocks = []
      let curBlock = null
      for (const line of lines) {
        const m = line.match(/^### (.+) 第(\d+)轮(发言|复审)（/)
        if (m) {
          if (curBlock) blocks.push(curBlock)
          curBlock = (m[2] === String(round) && m[3] === kind) ? { header: line, content: [] } : null
        } else if (curBlock) {
          curBlock.content.push(line)
        }
      }
      if (curBlock) blocks.push(curBlock)
      return blocks.map(b => b.header + '\n' + b.content.join('\n').trim()).join('\n\n') || '（本轮暂无发言原文）'
    }

    const meetingSummarize = {
      name: 'pond_meeting_summarize',
      description: '总指挥专用：汇总会议并推进阶段。写统筹纪要（summary，按轮归档最新在段首）、记用户意见（masterOpinion，幂等原位替换）、记用户拍板（decision）。六阶段守卫：非法转移报错并告诉你合法去向；不传 phase 时带 summary 沿单去向自然推进（全员发言中→总指挥统筹中→待用户决定），分支处必须显式传 phase；推进到「全员复审中」自动广播复审通知；「通过执行」须 confirm:true（代表用户已拍板）；驳回回「全员发言中」须 rejectReason。',
      parameters: {
        type: 'object',
        properties: {
          meetingFile: { type: 'string', description: '会议记录文件路径（可选，默认最新一场；必须在本团会议目录内）' },
          summary: { type: 'string', description: '统筹内容（按成员名分段的完整纪要）。按轮归档，最新在段首。' },
          masterOpinion: { type: 'string', description: '用户意见（会议期间用户在总指挥窗口发言，由总指挥记入；幂等原位替换）。' },
          decision: { type: 'string', description: '用户拍板内容（写入「用户拍板」段）。' },
          rejectReason: { type: 'string', description: '驳回理由（用户在「待用户终拍」驳回回「全员发言中」时必填，记录并开始新一轮）。' },
          phase: {
            type: 'string',
            description: '推进到哪个阶段（可选）。可选：全员发言中 / 总指挥统筹中 / 待用户决定 / 全员复审中 / 待用户终拍 / 通过执行。不传时带 summary 自然推进；分支处必须显式。非法转移报错。'
          },
          confirm: { type: 'boolean', description: '推进到「通过执行」时必须传 true，表示用户已拍板同意。' }
        },
        required: []
      },
      output: textOutput,
      execute: async ({ meetingFile, summary, masterOpinion, decision, rejectReason, phase, confirm } = {}, exec) => {
        const check = requireLeader()
        if (check.error) return check.error
        if (!summary && !masterOpinion && !decision && !phase) {
          return '🐟 没东西可写：至少传 summary（统筹）/ masterOpinion（用户意见）/ decision（用户拍板）/ phase（推进阶段）之一。\n下一步：统筹发言传 summary；记用户发言传 masterOpinion；推进阶段传 phase。'
        }
        const team = loadTeam()
        if (team?.error) return team.error
        let file = meetingFile
        if (file) {
          file = resolveMeetingFile(team, file)
          if (!file) return '🐟 为安全起见，会议工具只能写会议目录内的文件：' + meetingsDirOf(team) + '\n下一步：不填 meetingFile（默认最新一场），或传会议目录内的文件路径。'
        } else {
          file = latestMeeting(team)
          if (!file) return '还没有会议记录。\n下一步：请先用 pond_call_meeting 发起会议。'
        }
        const raw = readText(file)
        if (raw === null) return '🐟 会议记录读取失败：' + file + '\n下一步：确认文件存在。'

        const cur = currentPhase(raw)
        if (!cur) {
          return '🐟 无法识别会议当前阶段（状态行缺失或格式不对），不能推进。\n下一步：检查会议记录头部「- 状态：」行是否完整。'
        }

        // 目标阶段：显式传 phase 优先（旧阶段名兼容映射）；不传时带 summary 沿单去向自然推进；否则只写内容不推进
        let targetPhase
        if (phase) {
          targetPhase = normalizePhase(phase)
          if (!targetPhase) {
            return '🐟 不认识的阶段：「' + phase + '」。\n下一步：可选阶段＝' + Object.keys(PHASES).join(' / ') + '。'
          }
        } else if (summary && cur === '全员发言中') {
          targetPhase = '总指挥统筹中'
        } else if (summary && cur === '总指挥统筹中') {
          targetPhase = '待用户决定'
        } else {
          targetPhase = cur
        }

        // FP-12 A 终态幂等：当前已是终态「通过执行」时，任何推进一律拒绝——不写段、不重复归档。
        // 根因实据：下面守卫首句 cur !== targetPhase 让「终态→终态」整个短路绕过
        //（TRANSITIONS['通过执行'] = [] 本可拦住，被前半句短路了），导致重复推进时
        // archiveSummary 又写一段「统筹第N轮」（鱼大实测同 summary 出现两次）。
        if (cur === '通过执行' && targetPhase === '通过执行') {
          return '🐟 会议已在终态「' + cur + '」，无需重复推进。本次未写入任何内容。\n下一步：如需补充说明请直接改会议记录文件；用 pond_meeting_record 可查看纪要。'
        }
        // E/G5 阶段守卫：非法转移报错、同阶段幂等允许
        if (cur !== targetPhase && !TRANSITIONS[cur].includes(targetPhase)) {
          return '🐟 阶段推进被拒绝：当前是「' + cur + '」，不能直接跳到「' + targetPhase + '」。\n下一步：「' + cur + '」的合法去向＝' + (TRANSITIONS[cur].length ? TRANSITIONS[cur].join(' / ') : '无（已是终态）') + '。请按流程走。'
        }
        if (targetPhase === '通过执行' && confirm !== true) {
          return '🐟 推进到「通过执行」代表用户已拍板同意。\n下一步：请确认用户已拍板，再传 confirm:true 重试。'
        }
        const isReject = cur === '待用户终拍' && targetPhase === '全员发言中'
        if (isReject && !rejectReason) {
          return '🐟 用户驳回必须带理由。\n下一步：传 rejectReason（用户的驳回理由），让成员知道重议什么。'
        }

        // ②b 全员检测闸（立法§6＋§十一裁断：真实推进离开全员阶段才触发·恒交叉验证发言段真相源·未齐拒绝＋列缺＋自动催办·齐返回聚合视图＋板尾✅公告）。
        // 插入位：阶段守卫/confirm/isReject 校验后·段写入前（text 未改·检测读 raw 原始纪要）。驳回 cur＝待用户终拍不触发（与 isReject 不冲突）。
        // 齐「通知队长」＝返回附聚合视图（调用者队长直接收＝推）＋板尾✅全员完成公告（拉）·不调 resolveLeaderDelivery 通知自己（§十一开放点 4·自收发守卫必 null）。
        let speakGateNote = ''
        let speakGateRound = 0
        let speakGateSkipped = ''
        if ((cur === '全员发言中' || cur === '全员复审中') && targetPhase !== cur) {
          const gate = checkAllSpoken(raw, file, cur, check.identity.name, team)
          const kind = gate.kind
          if (gate.skipped.length) speakGateSkipped = gate.skipped.join('、') + ' 已不在团（删卡/改名）·已跳过检测·请人工确认其发言是否计入。'
          if (!gate.complete) {
            const missingStr = gate.missing.join('、')
            const urgeNotes = []
            for (const mName of gate.missing) {
              const gateNow = checkAllSpoken(readText(file), file, cur, leaderName(), team); if (!gateNow.missing.includes(mName)) { urgeNotes.push(mName + '（投递前现查已完成·跳过催办·若已完成请忽略）'); continue }
              const member = findMember(team, mName)
              if (member) {
                const nr = await sendMemberNotify(team, member, '🔔 会议催办：会议文件：' + path.basename(file) + '·会议「' + meetingSubject(raw) + '」当前「' + PHASES[cur] + '」第' + gate.round + '轮，你尚未' + kind + '。请用 pond_meeting_speak 提交' + kind + '原文（逐字·不总结），全员齐后队长才能汇总推进。若已完成请忽略。', exec)
                urgeNotes.push(mName + (nr.sent ? '已催办' : '催办未送达（' + (nr.failParts.join('、') || '无可用窗口') + '）'))
              } else {
                urgeNotes.push(mName + '（没找到成员档案·无法催办）')
              }
            }
            const urgeLine = '🔔 会议催办公告（' + stamp().full + '）：会议「' + meetingSubject(raw) + '」（' + path.basename(file) + '）「' + PHASES[cur] + '」第' + gate.round + '轮还差 ' + missingStr + ' 未' + kind + '·已催办·请读板。'
            const ur = appendBoardLineSafe(team, urgeLine)
            const urgeBoardNote = ur.ok ? '' : '\n⚠️ 板尾催办公告写入失败：' + ur.reason + '。'
            return '🐟 全员' + kind + '未齐，不能推进到「' + PHASES[targetPhase] + '」。\n还差：' + missingStr + ' 未' + kind + '。\n已自动催办：' + urgeNotes.join('；') + '。' + urgeBoardNote + '\n下一步：等缺成员用 pond_meeting_speak 提交' + kind + '原文，全员齐后再推进（插件恒交叉验证发言段·完成标记写失败也不漏检）。' + (speakGateSkipped ? '\n⚠️ ' + speakGateSkipped : '')
          }
          speakGateRound = gate.round
          speakGateNote = '\n✅ 全员' + kind + '已齐（' + gate.required.join('、') + '·第' + gate.round + '轮）·请队长汇总。\n【全员' + kind + '聚合视图·第' + gate.round + '轮·原文逐字·无 AI 摘要】\n' + aggregateSpeech(raw, cur, gate.round) + (speakGateSkipped ? '\n⚠️ ' + speakGateSkipped : '')
        }

        let text = raw
        // 用户意见：独立段幂等原位替换
        if (masterOpinion) text = replaceSection(text, '用户意见', masterOpinion)
        // 统筹：按轮归档，最新在段首
        // FP-30 ②：summary 只有标题没有正文→拒绝写并明示（防只贴「### 统筹第N轮」标题占位）
        if (summary) {
          if (!stripSelfTitle(summary)) return '🐟 统筹内容只有标题没有正文：未归档。\n下一步：summary 里写实际统筹内容（不要只贴「### 统筹第N轮」标题）。'
          text = archiveSummary(text, summary)
        }
        // 用户拍板
        if (decision) text = replaceSection(text, '用户拍板', decision + '\n（拍板时间：' + stamp().full + '）')
        // 驳回：拍板段追加驳回行＋发言段开新一轮＋轮次字段 +1
        if (isReject) {
          const oldDecision = sectionBody(text, '用户拍板')
          text = replaceSection(text, '用户拍板', (oldDecision && !oldDecision.startsWith('（') ? oldDecision + '\n' : '') + '- ❌ 驳回（' + stamp().full + '）：' + rejectReason + ' → 回全员发言，开始新一轮')
          const roundM = text.match(/^- 轮次：(\d+)$/m)
          const round = roundM ? parseInt(roundM[1], 10) + 1 : 2
          const oldSpeech = sectionBody(text, '各成员发言')
          text = replaceSection(text, '各成员发言', (oldSpeech && !oldSpeech.startsWith('（') ? oldSpeech + '\n\n' : '') + '### 第' + round + '轮发言（驳回重议 ' + stamp().full + '，理由：' + rejectReason + '）\n（等待全员重新发言……）')
          if (roundM) text = text.replace(/^- 轮次：.*$/m, () => '- 轮次：' + round)
          else text = text.replace(/^- 状态：/m, () => '- 轮次：' + round + '\n- 状态：')
        }
        // 复审轮记录（按轮追加，不覆盖旧轮）
        if (targetPhase === '全员复审中' && cur !== '全员复审中') {
          const n = reviewRound(text) + 1
          text = appendReview(text, '### 复审第' + n + '轮（' + stamp().full + '）\n' + '统筹内容进入全员复审，等待显式回复（沉默不等于无补充；通知送达情况见工具返回）。')
        } else if (cur === '全员复审中' && targetPhase === '总指挥统筹中') {
          text = appendReview(text, '- 有补充（' + stamp().full + '），' + leaderName() + '统筹（循环）。')
        } else if (cur === '全员复审中' && targetPhase === '待用户终拍') {
          // FP-12 C 复审如实记录：只写总指挥做了什么，**不替成员发言**。
          // 原实现写「- 全员显式回复无补充（时间），呈用户终拍。」＝代码替成员断言了
          // 他们没说过的话（鱼大实测该行比两队员真实回复早约 2 分钟），纪要失真、事后无法判断
          // 成员到底复没复审。改成如实记录动作主体。
          text = appendReview(text, '- ' + leaderName() + '推进至待用户终拍（' + stamp().full + '），流程进入用户终拍。')
        }
        // 通过执行→结论段（已有结论不覆盖）
        if (targetPhase === '通过执行' && cur !== '通过执行') {
          const oldConclusion = sectionBody(text, '结论')
          if (!oldConclusion || oldConclusion.startsWith('（')) {
            text = replaceSection(text, '结论', '✅ 用户已拍板，通过执行（' + stamp().full + '）。' + leaderName() + '用 pond_assign_task 派单落实。')
          }
        }
        // 状态行更新
        text = text.replace(/^- 状态：.*$/m, () => '- 状态：' + PHASES[targetPhase])
        writeText(file, text)

        // ②a #5 下行推＋拉双保险：纪要落盘成功后，凡真实推进（targetPhase≠cur）板尾追加📢推进公告行（拉通道·pond_read_board/scanBoard 可见·收件窗思考排队时读板取公告信息不丢）。
        // 同阶段幂等（targetPhase===cur 只写内容不推进）不写公告防重复。板缺失/写失败诚实报不假成功（纪要已落盘推进成功·公告是拉附加非推进本身·参照复审广播不假成功语义）。
        let progressLine = ''
        if (targetPhase !== cur) {
          const pr = appendMeetingProgressLine(team, file, targetPhase, text)
          if (pr.ok) progressLine = '\n已板尾📢推进公告（拉通道·成员读板可见，不依赖通知送达）'
          else progressLine = '\n⚠️ 板尾推进公告写入失败：' + pr.reason + '。纪要已落盘、推进成功；请手动 pond_read_board 读板或补通知成员。'
        }

        // ②b 检测闸齐：板尾✅全员完成公告（拉通道·§十一开放点 4·纪要落盘成功后才写·与②a 公告同语义·不调 resolveLeaderDelivery 通知自己）。
        if (speakGateNote) {
          const gateKind = cur === '全员发言中' ? '发言' : '复审'
          const gr = appendBoardLineSafe(team, '✅ 全员完成会议' + gateKind + '（' + stamp().full + '）：会议「' + meetingSubject(raw) + '」（' + path.basename(file) + '）第' + speakGateRound + '轮全员' + gateKind + '已齐·请队长读板汇总。')
          if (!gr.ok) speakGateNote += '\n⚠️ 板尾全员完成公告写入失败：' + gr.reason + '（纪要已落盘推进成功·请手动读板或补通知）。'
          // §十二.3 skipped 诚实报板尾独立行（紧邻✅公告·✅行逐字不动保原44断言·仅齐路径写·失败诚实报不假成功）。
          if (speakGateSkipped) {
            const sr = appendBoardLineSafe(team, '⚠️ 会议检测诚实报（' + stamp().full + '）：会议「' + meetingSubject(raw) + '」（' + path.basename(file) + '）' + speakGateSkipped)
            if (!sr.ok) speakGateNote += '\n⚠️ 板尾检测诚实报写入失败：' + sr.reason + '（纪要已落盘推进成功·请手动读板）。'
          }
        }

        // FP-29 ③ 驳回通知（裁断二：writeText 成功落盘后才发通知——纪要落盘失败＝零通知，与复审广播段同语义）。
        // 名单从纪要「- 参加：」行解析（组3③口径：召集人＋实际送达成员＋用户）；排除推进者与「用户」；trim＋去空＋去重（补强 2）。
        let rejectLine = ''
        if (isReject) {
          const partM = text.match(/^- 参加：(.+)$/m)
          const rawNames = partM ? partM[1].split('、') : []
          const names = []
          for (const n of rawNames) {
            const t = String(n).trim()
            if (t && t !== check.identity.name && t !== '用户' && !names.includes(t)) names.push(t)
          }
          const subjM = text.match(/^- 议题：(.+)$/m)
          const subjectTxt = subjM ? subjM[1].trim() : '（议题未记录）'
          const rejectNotice = '📢 鱼塘驳回通知（' + stamp().full + ' 发送）\n会议文件：' + path.basename(file) + '\n会议「' + subjectTxt + '」被驳回重新开始一轮发言，驳回理由：' + String(rejectReason).replace(/。$/, '') + '。请读板发言。板尾另有📢推进公告行·读板可见。\n下一步：收到通知后先 pond_read_board 读板，用 pond_meeting_speak 提交发言（逐字），板尾由插件自动留痕；格式＝时间｜名字｜一句话结论＋具体建议（例：2026-11-18 00:30｜〈名字〉｜建议X，理由Y）；板尾留痕由插件写·工单回执走 pond_write_receipt。（会议不产生工单号，不必用 pond_write_receipt；不要 send_message 给 ' + leadTargetName() + '）\n一切以会议板面为准。'
          const okNames = []
          const failNames = []
          const missingNames = []
          for (const n of names) {
            const mem = findMember(team, n)
            if (!mem) { missingNames.push(n); continue }
            const r = await sendMemberNotify(team, mem, rejectNotice, exec)
            if (r.sent) okNames.push(n)
            else failNames.push(n + (r.failParts?.length ? '（' + r.failParts.join('；') + '）' : ''))
          }
          if (okNames.length) rejectLine = '\n已自动通知驳回重议：' + okNames.join('、')
          if (failNames.length) rejectLine += '\n⚠️ 驳回通知失败：' + failNames.join('、') + '，请手动补通知。'
          if (missingNames.length) rejectLine += '\n⚠️ 没找到成员「' + missingNames.join('」「') + '」的团队档案（可能已改名/删卡），请人工转达。'
          if (!names.length) rejectLine = '\n⚠️ 无其他参会成员可通知（参会名单里只有推进者本人）。'
        }

        // E 复审广播：推进到「全员复审中」时自动把统筹结果广播给全体成员（复用开会的 sendMessage 通道）
        let broadcastLine = ''
        if (targetPhase === '全员复审中' && cur !== '全员复审中') {
          let roster = []
          try {
            roster = 插件成员名单(agent)
          } catch {
            roster = []
          }
          // 归档过滤（谓词乙 roster 一跳查根/自身 id）：归档窗＝退出团·复审广播跳过防假成功丢单·跳过必出声。
          const archivedNames = rosterArchivedNames(roster)
          const skippedArchived = roster.filter(x => x && x.role === 'teammate' && archivedNames.has(x.name)).map(x => x.name)
          const mates = roster.filter(x => x && x.role === 'teammate' && !archivedNames.has(x.name))
          // 组3 ⑤（FP-04）：复审同源同批——与开会共用 installed 内存表候选（否则一边能开会、一边复审哑掉）
          const indepMates = independentCandidates(agent)
          // 组3 ⑤ 文案收口：复审发言改回执化，不再引导 send_message 给总指挥
          const reviewNotice = '📢 鱼塘会议复审通知（' + stamp().full + ' 发送）\n会议文件：' + path.basename(file) + '\n' + leaderName() + '统筹已完成，请复审以下统筹内容：\n' + (summary || '（请用 pond_meeting_record 读会议记录的最新统筹段）') + '\n请先 pond_read_board 读板，再显式回复「无补充」或补充内容——用 pond_meeting_speak 提交复审回复（逐字），板尾由插件自动留痕；格式＝时间｜名字｜一句话结论＋具体建议（例：2026-11-18 00:30｜〈名字〉｜建议X，理由Y）；板尾留痕由插件写·工单回执走 pond_write_receipt。（会议不产生工单号，不必用 pond_write_receipt）；不要 send_message 给 ' + leadTargetName() + '（独立窗会被自消息墙挡掉）。沉默不等于无补充；通知可能排队数分钟（收件窗思考时排队）。板尾另有📢推进公告行·读板可见。\n有补充→' + leaderName() + '统筹（可循环多轮）；无补充→呈用户终拍。'
          const ok = []
          const fail = []
          for (const mate of mates) {
            try {
              await 路由发送(agent, {
                target: mate.name,
                content: [{ type: 'text', text: reviewNotice }],
                signal: AbortSignal.any([exec?.signal ?? new AbortController().signal, AbortSignal.timeout(30000)]) // 令030 b144：per-send 30秒超时＋兜底
              })
              ok.push(mate.name)
            } catch (e) { 记通道故障('通知发送', e)
              fail.push(mate.name)
            }
          }
          // 组3 ⑤ 独立窗通道（与开会同构：入参直接传 agent 句柄本身）
          for (const w of indepMates) {
            const label = independentWindowLabel({ agent: w.agent, targetName: w.name }, w.order - 1)
            const r = deliverToIndependentWindow({ agent: w.agent, targetName: w.targetName }, reviewNotice)
            if (r.ok) ok.push(label)
            else fail.push(label + '（' + r.reason + '）')
          }
          // 复测组8（不假成功）：一个都没送到时不许出现「已自动广播」字样，诚实报失败＋下一步
          if (ok.length) {
            broadcastLine = '\n已自动广播复审通知：' + ok.join('、')
            if (fail.length) broadcastLine += '\n⚠️ 广播失败：' + fail.join('、') + '，请手动补通知。'
          } else if (fail.length) {
            broadcastLine = '\n⚠️ 复审通知全部发送失败：' + fail.join('、') + '。\n下一步：请用 send_message 手动通知，或确认成员窗口在线后重试。\n（降级提示：独立窗走插件直送通道，窗口刚关闭也会失败；可先用 pond_read_board 确认谁在线。）'
          } else if (skippedArchived.length) {
            broadcastLine = '\n⚠️ 成员窗口都已归档（算退出团·取消归档即归队），没有可广播的在线成员。\n下一步：取消归档后重试；插件不会给归档窗发通知（防假成功丢单）。'
          } else {
            broadcastLine = '\n⚠️ 没有可广播的成员窗口（官方名单里没有 teammate）。\n下一步：先创建成员窗口并报到，再推进复审。'
          }
          if (skippedArchived.length && (ok.length || fail.length)) broadcastLine += '\n⚠️ 已跳过归档窗：' + skippedArchived.join('、') + '（算退出团·取消归档即归队）。'
        }

        // ②c #7 终态广播：纪要落盘成功后·真实推进到「通过执行」（终态）时主动广播终态通知给全体成员（推通道·复用复审广播成熟模式·治理方案共识）。
        // 独立新块零修改既有（立法§七）：复审 broadcastLine／驳回 rejectLine 不动·板尾零写入（拉公告已由②a progressLine 写·防重复）。
        let terminalLine = ''
        if (targetPhase === '通过执行' && cur !== '通过执行') {
          let roster = []
          try {
            roster = 插件成员名单(agent)
          } catch {
            roster = []
          }
          // 归档过滤（与复审同源：归档窗＝退出团·跳过防假成功丢单·跳过必出声）。
          const archivedNames = rosterArchivedNames(roster)
          const skippedArchived = roster.filter(x => x && x.role === 'teammate' && archivedNames.has(x.name)).map(x => x.name)
          const mates = roster.filter(x => x && x.role === 'teammate' && !archivedNames.has(x.name))
          // 与开会/复审同源同批（FP-04）：installed 内存表公共名独立窗候选。
          const indepMates = independentCandidates(agent)
          const terminalNotice = '📢 鱼塘会议终态通知（' + stamp().full + ' 发送）\n会议「' + meetingSubject(text) + '」已通过执行（用户已拍板·终态·会议结束）。\n请先 pond_read_board 读板查看纪要结论段（结论原文已在纪要·本通知只给指针不总结）。板尾另有📢推进公告行·读板可见。\n下一步：队长用 pond_assign_task 派单落实·成员等派单（不要 send_message 给 ' + leadTargetName() + '）。\n一切以会议板面为准。'
          const ok = []
          const fail = []
          for (const mate of mates) {
            try {
              await 路由发送(agent, {
                target: mate.name,
                content: [{ type: 'text', text: terminalNotice }],
                signal: AbortSignal.any([exec?.signal ?? new AbortController().signal, AbortSignal.timeout(30000)]) // 令030 b144：per-send 30秒超时＋兜底
              })
              ok.push(mate.name)
            } catch (e) { 记通道故障('通知发送', e)
              fail.push(mate.name)
            }
          }
          for (const w of indepMates) {
            const label = independentWindowLabel({ agent: w.agent, targetName: w.name }, w.order - 1)
            const r = deliverToIndependentWindow({ agent: w.agent, targetName: w.targetName }, terminalNotice)
            if (r.ok) ok.push(label)
            else fail.push(label + '（' + r.reason + '）')
          }
          // 不假成功（与复审四分支逐字同语义·字样「终态通知」区别复审）：一个都没送到不许出现「已自动广播」字样。
          if (ok.length) {
            terminalLine = '\n已自动广播终态通知：' + ok.join('、')
            if (fail.length) terminalLine += '\n⚠️ 广播失败：' + fail.join('、') + '，请手动补通知。'
          } else if (fail.length) {
            terminalLine = '\n⚠️ 终态通知全部发送失败：' + fail.join('、') + '。\n下一步：请用 send_message 手动通知，或确认成员窗口在线后重试。\n（降级提示：独立窗走插件直送通道，窗口刚关闭也会失败；可先用 pond_read_board 确认谁在线。）'
          } else if (skippedArchived.length) {
            terminalLine = '\n⚠️ 成员窗口都已归档（算退出团·取消归档即归队），没有可广播的在线成员。\n下一步：取消归档后重试；插件不会给归档窗发通知（防假成功丢单）。'
          } else {
            terminalLine = '\n⚠️ 没有可广播的成员窗口（官方名单里没有 teammate）。\n下一步：先创建成员窗口并报到，再推进终态。'
          }
          if (skippedArchived.length && (ok.length || fail.length)) terminalLine += '\n⚠️ 已跳过归档窗：' + skippedArchived.join('、') + '（算退出团·取消归档即归队）。'
        }

        const nextStep = {
          '全员发言中': '继续收齐各成员显式发言（含用户；沉默不等于发言，不发言先催）。收齐后传 summary 推进到统筹。',
          '总指挥统筹中': '统筹完成后传 summary 推进到「待用户决定」，把纪要向用户汇报。',
          '待用户决定': '等用户决定：立即拍板→phase:"通过执行"＋confirm:true＋decision；选复审→phase:"全员复审中"。用户发言用 masterOpinion 记入。',
          '全员复审中': '等全员显式回复「无补充」或补充（沉默不等于无补充，不回复先催，催不动报用户）。有补充→phase:"总指挥统筹中"＋新 summary；无补充→phase:"待用户终拍"。',
          '待用户终拍': '等用户终拍：同意→phase:"通过执行"＋confirm:true＋decision；驳回→phase:"全员发言中"＋rejectReason（开始新一轮）。',
          '通过执行': '用户已拍板，请用 pond_assign_task 派单落实。'
        }[targetPhase]
        return '✅ 会议纪要已更新，状态：' + PHASES[targetPhase] + '\n会议记录：' + file + broadcastLine + rejectLine + progressLine + terminalLine + speakGateNote + '\n下一步：' + nextStep
      }
    }

    // ---- 7b. pond_meeting_speak 成员发言/复审统一入口（②b 上行·成员侧·挂账③闭环） ----
    // 立法§二：原子四件事顺序诚实报（①写纪要发言段防覆盖失败 abort ②板尾留痕 ③完成信号入状态账 ④自动上行通知队长推＋拉）。
    // 非 requireLeader（成员窗调用）·身份 requireIdentity 自动取防冒名·轮次自动取防篡改·content 必填非空·不接受 phase/round/memberName（§十一开放点 5）。
    const meetingSpeak = {
      name: 'pond_meeting_speak',
      description: '成员专用：会议发言/复审统一入口。仅「全员发言中」「全员复审中」阶段可用——提交你的发言或复审原文（逐字写入纪要「各成员发言」段·按成员按轮自包含·只搬不总结）。自动板尾留痕＋完成标记＋上行通知队长（推＋拉双保险·队长不再需要你手动通知）。其他阶段拒绝。队长汇总推进用 pond_meeting_summarize（全员齐才能推进·未齐自动催办）。',
      parameters: {
        type: 'object',
        properties: {
          meetingFile: { type: 'string', description: '会议记录文件路径（可选·默认最新一场·须本团会议目录内）' },
          content: { type: 'string', description: '你的发言/复审原文（必填非空·逐字写入不总结）' }
        },
        required: ['content']
      },
      output: textOutput,
      execute: async ({ meetingFile, content } = {}) => {
        const check = requireIdentity()
        if (check.error) return check.error
        if (typeof content !== 'string' || !content.trim()) return '🐟 发言内容不能为空。\n下一步：content 传你的发言/复审原文（逐字·不总结）。'
        const team = loadTeam()
        if (team?.error) return team.error
        let file = meetingFile
        if (file) {
          file = resolveMeetingFile(team, file)
          if (!file) return '🐟 为安全起见，会议工具只能写会议目录内的文件：' + meetingsDirOf(team) + '\n下一步：不填 meetingFile（默认最新一场），或传会议目录内的文件路径。'
        } else {
          const 活跃场 = fs.readdirSync(meetingsDirOf(team)).filter(f => { if (!f.startsWith('会议-') || !f.endsWith('.md')) return false; const f绝 = path.join(meetingsDirOf(team), f); if (!墙内校验(f绝)) return false; const r0 = readText(f绝); return r0 !== null && (currentPhase(r0) === '全员发言中' || currentPhase(r0) === '全员复审中'); });
          if (!meetingFile && 活跃场.length > 1) return '🐟 同时开着几场会。为避免记错场，请带上会议文件名（meetingFile）再操作（文件名在通知里）。';
          const 活跃0 = 活跃场 // 锚241件4：并一次 readdir 复用活跃场（同条件同结果·行为等价·多场拒/单活跃直取/lastNotified 兜底三路回归证）
          if (!meetingFile && 活跃0.length === 1) { file = path.join(meetingsDirOf(team), 活跃0[0]); } else {
          const stN = loadScanState(); const bnN = stN && stN.lastNotifiedMeeting; const cand = bnN ? path.join(meetingsDirOf(team), bnN) : null; const candRaw = cand && 墙内校验(cand) ? readText(cand) : null; file = (candRaw !== null && (currentPhase(candRaw) === '全员发言中' || currentPhase(candRaw) === '全员复审中')) ? cand : latestMeeting(team)
          }
          if (!file) return '还没有会议记录。\n下一步：请先用 pond_call_meeting 发起会议。'
        }
        const raw = 墙内校验(file) ? readText(file) : null
        if (raw === null) return '🐟 会议记录读取失败：' + file + '\n下一步：确认文件存在。'
        const cur = currentPhase(raw)
        if (cur !== '全员发言中' && cur !== '全员复审中') {
          return '🐟 当前阶段「' + (cur ? PHASES[cur] : '无法识别') + '」不接受发言。\n下一步：仅「🗣️ 全员发言中」「🔁 全员复审中」可用 pond_meeting_speak；其他阶段请把事项报给' + leaderName() + '。'
        }
        const kind = cur === '全员发言中' ? '发言' : '复审'
        const round = cur === '全员发言中' ? (parseInt((raw.match(/^- 轮次：(\d+)$/m) ?? [])[1], 10) || 1) : (reviewRound(raw) || 1)
        const name = check.identity.name
        const at = stamp().full
        // ① 写纪要「各成员发言」段（防覆盖段内追加·base 并发重试≤3·失败 abort 不标记不通知）
        const 前笔 = raw.split('### ' + name + ' 第' + round + '轮' + kind + '（').length - 1
        const w = appendMemberSpeech(file, name, round, kind, content, 前笔 > 0)
        if (!w.ok) return '🐟 发言写入失败（未标记完成·未通知队长）：' + w.reason + '\n下一步：重试 pond_meeting_speak；若持续失败请报' + leaderName() + '。'
        // ② 板尾留痕（拉通道·失败诚实报不 abort③④）
        const br = appendBoardLineSafe(team, '✅ 成员 ' + name + ' 已完成会议' + kind + '（' + at + '）' + (前笔 > 0 ? '（更新稿）' : '') + '·请队长读板汇总。')
        const boardNote = br.ok ? '✅ 板尾留痕成功（拉通道·队长读板可见）。' : '⚠️ 板尾留痕失败：' + br.reason + '。'
        // ③ 完成信号入状态账（只改 meetings 键·orders 原样保留零行为变化·saveScanState 写失败 swallowed 不重试→检测闸恒回退发言段兜底不漏检）
        let compNote = ''
        try {
          const base = readText(scanStateFile())
          const state = loadScanState()
          const bn = path.basename(file)
          state.meetings ??= {}
          state.meetings[bn] ??= {}
          state.meetings[bn].completions ??= {}
          state.meetings[bn].completions[cur] ??= {}
          state.meetings[bn].completions[cur][round] ??= {}
          state.meetings[bn].completions[cur][round][name] = at
          if (前笔 > 0) { state.meetings[bn].updateCounts ??= {}; state.meetings[bn].updateCounts[cur] ??= {}; state.meetings[bn].updateCounts[cur][round] = (state.meetings[bn].updateCounts[cur][round] ?? 0) + 1 }
          saveScanState(state, base)
          compNote = '✅ 完成标记已提交状态账（第' + round + '轮' + kind + '·检测闸恒回退发言段真相源·写失败不漏检）。' + (前笔 > 0 ? '⚠️ 检测到同轮前笔 ' + 前笔 + ' 笔，本笔标为更新稿（前笔保留不删）。' : '')
        } catch (e) {
          compNote = '⚠️ 完成标记提交失败：' + (e?.message ?? String(e)) + '（检测闸回退发言段兜底·不漏检）。'
        }
        // ④ 自动上行通知队长（推·resolveLeaderDelivery(null) 四级判定一字不动只换输入·followup 直送绝不 sendMessage lead·null 诚实报＋板尾拉兜底）
        let notifyNote = ''
        const lr = resolveLeaderDelivery(null, agent, team)
        if (!lr) {
          // 锚249④裁乙措辞校准：队长即本窗（callerAgent 为 canAssign 队长）⇒无需上行·路由四级本体一字不动
          notifyNote = installed.get(agent)?.state?.identity?.canAssign === true
            ? '✅ 队长即本窗·无需上行通知·板尾留痕即可。'
            : '⚠️ 队长不在线（四级路由未定位到队长窗）·未推送。板尾✅完成行已留痕（拉兜底·队长读板可见）。'
        } else {
          const dr = deliverToIndependentWindow({ agent: lr.agent }, '✅ 成员 ' + name + ' 已完成会议' + kind + '（' + at + '）·请队长读板汇总。\n板尾另有✅完成公告行·读板可见（不依赖本通知送达）。')
          notifyNote = dr.ok ? '✅ 已上行通知队长（' + lr.via + '·followup 直送）。' : '⚠️ 上行通知队长失败：' + dr.reason + '。板尾✅完成行已留痕（拉兜底）。'
        }
        return '✅ ' + name + ' 第' + round + '轮' + kind + '已写入纪要「各成员发言」段（逐字·自包含）。\n' + boardNote + '\n' + compNote + '\n' + notifyNote + '\n下一步：队长用 pond_meeting_summarize 汇总（全员齐才能推进）。'
      }
    }

    // ---- 8. pond_reset_identity 重置窗口身份（总指挥专用，用户级） ----
    // ① 诚实边界：代码无法验证用户意志，confirm:true 是总指挥的承诺＋审计留痕，靠纪律不靠假装
    const resetIdentity = {
      name: 'pond_reset_identity',
      description: '总指挥专用·用户级：重置某窗口身份（targetName＋confirm:true；公共名 lead 独立窗须加 memberId 消歧定向某一扇），清掉指定窗口的报到锁让它重新报到。confirm:true 代表用户明示同意——代码无法验证用户意志，成员自己不能重置。重置全部记入审计日志。',
      parameters: {
        type: 'object',
        properties: {
          targetName: { type: 'string', description: '要重置的窗口目标名（以你 DSH 官方窗口名单里的名字为准；不是中文成员名）' },
          memberId: { type: 'string', description: '公共名（lead）独立窗专用消歧：要重置的那一扇当前锁定身份的成员编号（memberId）。lead 可能对应多扇独立窗，须指定是哪一扇（按它当前报到的身份匹配·只清本窗不误清他窗）；唯一名窗（小弟窗）无需传。' },
          confirm: { type: 'boolean', description: '必须传 true，表示用户已明示同意重置。' }
        },
        required: ['targetName', 'confirm']
      },
      output: textOutput,
      execute: async ({ targetName, confirm, memberId } = {}) => {
        const check = requireLeader()
        if (check.error) return check.error
        if (confirm !== true) {
          return '🐟 重置身份是用户级操作，须用户明示。\n下一步：确认用户已同意重置窗口「' + targetName + '」后，传 confirm:true 重试。（代码无法验证用户意志，此操作会记入审计日志，总指挥对 confirm 的真实性负责。）'
        }
        // C③ 拒公共名（投票乙·板 L1607·组6）：公共名 lead 可能对应多扇独立窗，无消歧时插件分不清要重置哪一扇，
        //   贸然重置可能清错窗（绝不串台＝用户最高命令）。令AT：lead 身份已按窗口会话编号落盘、重启不再自动清空（免报到），
        //   故须传 memberId 定向某一扇（按当前身份匹配唯一键·只清本窗）；无 memberId 仍拒（闸保留·组6保绿）。
        const rec0 = recordByTarget(targetName)
        const unique = isUniqueWindowTarget(targetName, rec0?.state?.membership ?? null)
        if (!unique && !memberId) {
          return '🐟 不能重置公共名窗口「' + (targetName || '（空）') + '」的身份——公共名（lead）可能对应多扇独立窗，须指定要重置哪一扇（绝不串台是最高红线）。\n下一步：\n① 要重置的是小弟窗（派生窗）：请改用它的窗口唯一名（DSH 官方窗口名单里的名字，例如 ceshi-xiaodi），重新执行重置。\n② 要重置的是独立窗（lead 窗）：身份现已按窗口会话编号落盘、重启 DSH 不再自动清空（免报到）；请传 memberId＝该窗当前锁定身份的成员编号，定向重置那一扇（只清本窗、不误清他窗）。'
        }
        // 令AT：定向解析目标窗唯一键（header.id）——唯一名窗原路径首匹配；lead 按 memberId 消歧定位唯一扇（歧义即拒）。
        const 目标 = resolveResetTarget(targetName, memberId, unique)
        if (目标.error) return 目标.error
        const { key, rec } = 目标
        const old = clearIdentity(key)
        if (rec) {
          rec.state.identity = null
          rec.state.lockRejectHint = null
          rec.state.restoreHint = null
          rec.state.memberDeletedHint = '🐟 本窗口身份已由用户指示重置。请重新报到（「XX报到」，XX 换成新身份名）。'
        }
        // FP-11：此处 string 分支仅为审计显示「被删的旧值」，非用旧格式重建身份（重置已 format-agnostic 删条目＋清内存）。
        // 用户级清理（confirm:true）须能优雅显示遗留旧格式条目；与设计决策「旧格式不读不兼容不迁移」（指身份恢复/锁定）不冲突。
        const oldDesc = old ? (typeof old === 'string' ? old : (old.name + '（' + old.memberId + '）')) : '无（该窗口没有持久化身份）'
        const 窗描述 = targetName + (!unique && memberId ? '（身份' + memberId + '）' : '')
        const auditWarn = auditSafe('重置身份', '操作人：' + check.identity.name + ' ｜ 窗口：' + 窗描述 + ' ｜ 原身份：' + oldDesc + ' ｜ 用户明示 confirm:true（代码无法验证用户意志，总指挥承诺）')
        let onlineLine = rec ? '该窗口在线，重置提示已送达，下轮可重新报到。' : '该窗口当前不在线（或未安装），持久化身份已清，上线后可直接报到。'
        if (!old && !rec) onlineLine = '注意：该窗口没有持久化身份也不在线，本来就没有可重置的身份。'
        return '✅ 已重置窗口「' + 窗描述 + '」的身份（原身份：' + oldDesc + '）。\n' + onlineLine + auditWarn + '\n下一步：请转告该窗口重新报到（「XX报到」）。重置已记入审计日志。'
      }
    }

    // ---- 9. pond_edit_task 编辑工单（总指挥专用） ----
    const editTask = {
      name: 'pond_edit_task',
      description: '总指挥专用：编辑工单（workOrderId，title/assignee/content/status 至少传一个，delete:true 删除）。改派自动通知新被派单人；删除不可逆（原块存档审计日志可人工找回），删已派单务必告诉她取消。',
      parameters: {
        type: 'object',
        properties: {
          workOrderId: { type: 'string', description: '工单号' },
          title: { type: 'string', description: '新标题（可选）' },
          assignee: { type: 'string', description: '改派给谁（可选，须在团队配置成员里）' },
          content: { type: 'string', description: '新内容（可选）' },
          status: { type: 'string', description: '新状态（可选，如 ⏳ 进行中 / ✅ 已完成 / ❌ 失败 / ⚠️ 受阻）' },
          delete: { type: 'boolean', description: '传 true 删除整个工单（不可逆，谨慎；原块存档审计日志）' }
        },
        required: ['workOrderId']
      },
      output: textOutput,
      execute: async ({ workOrderId, title, assignee, content, status, delete: del } = {}, exec) => {
        // FP-06b：面板调用时第二参 exec 即 panelCaller（viaPanel override）；普通调用 exec 是官方执行上下文（无 viaPanel），行为不变
        const check = requireLeader(exec)
        if (check.error) return check.error
        const team = loadTeam()
        if (team?.error) return team.error
        const r4920 = 板读(team.taskBoardPath)
        if (r4920.error) return r4920.error
        const raw = r4920.文本
        if (raw === null) return '🐟 编辑失败：任务板文件不存在：' + team.taskBoardPath + '\n下一步：检查团队配置里的 taskBoardPath。'
        const found = findOrderBlock(raw, workOrderId)
        if (!found) return '🐟 编辑失败：任务板上找不到工单「' + workOrderId + '」。\n下一步：用 pond_read_board 读板核对工单号。'


        // 删除：存档审计→墓碑化（FP-27 ④：单号只生不死——块保留、状态行改🗑已删除（墓碑）、追加删除说明行）→通知原被派单人
        if (del === true) {
          const delAssignee = assigneeOf(found.block)
          const auditWarn = auditSafe('删除工单', '操作人：' + check.identity.name + ' ｜ 工单：' + workOrderId + ' ｜ 原块存档：\n' + found.block)
          // FP-27 ④墓碑：删单不删块——工单块保留（墓碑随归档联动归二期⑥；编号不做历史最大号+1）。
          // 状态行改「🗑 已删除（墓碑）」＋块内追加删除说明行；无状态行旧式块补插（FP-23 同口径）；原块存档审计照旧。
          const delLine = '- 删除：' + stamp().full + '｜' + check.identity.name + '｜原块已存档审计日志（可人工找回）'
          const updated = updateOrder(raw, workOrderId, block => {
            let b = block
            if (/^- 状态：/m.test(b)) {
              b = b.replace(/^- 状态：.*$/m, () => '- 状态：' + ORDER_STATUSES.DELETED + '（墓碑）')
            } else {
              b = b.replace(/\n/, () => '\n- 状态：' + ORDER_STATUSES.DELETED + '（墓碑）\n')
            }
            if (!/^- 删除：/m.test(b)) b = b + delLine + '\n'
            return b
          })
          writeText(team.taskBoardPath, updated)
          let delNote = ''
          if (delAssignee) {
            const delMember = findMember(team, delAssignee)
            if (!delMember) {
              // 原人已改名/移除：失败出声，绝不静默
              delNote = '\n⚠️ 删单通知没发出去：团队里找不到原被派单人「' + delAssignee + '」（可能已改名或移出团队）。\n下一步：请总指挥人工转达；一切以任务板板面为准。'
              try {
                const st = loadScanState()
                if (st.orders[workOrderId]) { delete st.orders[workOrderId].lastRepostAt; saveScanState(st) }
              } catch (e) { console.error('[fish-pond] 删单冷却重置失败：' + (e?.message ?? String(e))) }
            } else {
              const delBody = '📬 鱼塘删单通知（' + stamp().full + ' 发送）\n' + check.identity.name + ' 删除了工单 ' + workOrderId + '（你之前被派到该单）。\n该单已删除，不用再做了（原块已存档审计日志，可人工找回）。\n一切以任务板板面为准。'
              const d = await sendMemberNotify(team, delMember, delBody, exec)
              if (d.okParts.length) {
                delNote = '\n已通知原被派单人「' + delAssignee + '」：' + d.okParts.join('、') + '。'
                if (d.failParts.length) delNote += '\n⚠️ 部分窗口通知失败：' + d.failParts.join('、') + '。'
              } else if (d.targets.length || d.indep.length || d.skippedArchived.length) {
                delNote = '\n⚠️ 删单通知没发出去（所有目标窗口都发送失败）。'
                const allDetails = [...d.failDetails, ...d.indepFail.map(x => ({ target: x.label, reasons: [x.reason] }))]
                if (allDetails.length) delNote += '\n原因：' + allDetails.map(x => x.target + '：' + x.reasons.join('；')).join(' ｜ ')
              } else {
                delNote = '\n⚠️ 删单通知没发出去：插件没找到「' + delAssignee + '」的已报到窗口（独立窗口身份不落盘，窗口关掉后插件也查不到）。\n下一步：请总指挥人工转达；一切以任务板板面为准。'
              }
              // FP-18 冷却与 FP-17 同口径：至少一窗成功不清 lastRepostAt；全失败才清（保状态文件干净）
              if (!d.sent) {
                try {
                  const st = loadScanState()
                  if (st.orders[workOrderId]) { delete st.orders[workOrderId].lastRepostAt; saveScanState(st) }
                } catch (e) { console.error('[fish-pond] 删单冷却重置失败：' + (e?.message ?? String(e))) }
              }
              delNote += d.skipNote
            }
          }
          return '🗑️ 已删除工单（墓碑保留）：' + workOrderId + delNote + '\n⚠️ 删除不可逆（原块已存档审计日志，可人工找回）。\n一切以任务板板面为准。' + auditWarn
        }

        if (title === undefined && assignee === undefined && content === undefined && status === undefined) {
          return '🐟 没东西可改：至少传 title / assignee / content / status 之一，或 delete:true 删除。\n下一步：想改什么就传什么字段。'
        }

        let newAssigneeMember = null
        // FP-17：打回信息（回调内三件套产出·回调外发通知）——只记纯文本字段，绝不落凭据
        let rejectInfo = null
        if (assignee !== undefined) {
          newAssigneeMember = findMember(team, assignee)
          if (!newAssigneeMember) {
            return '🐟 改派失败：团队里没有「' + assignee + '」。\n下一步：可派给：' + team.members.map(m => m.name).join('、') + '。'
          }
        }
        const oldAssignee = assigneeOf(found.block)
        // 新-1：块头字段（assignee/title）禁换行＋｜，状态行（status）禁换行——与 content 同套净化，防损坏块结构/注入伪造块头
        const safeAssignee = assignee !== undefined ? sanitizeBoardHeaderField(assignee) : undefined
        const safeTitle = title !== undefined ? sanitizeBoardHeaderField(title) : undefined
        const safeStatus = status !== undefined ? sanitizeBoardField(status) : undefined
        const changes = []
        const updated = updateOrder(raw, workOrderId, block => {
          let b = block
          const nl = b.indexOf('\n')
          let header = nl >= 0 ? b.slice(0, nl) : b
          const rest = nl >= 0 ? b.slice(nl) : ''
          if (assignee !== undefined) {
            if (/｜\s*@[^\s｜]+/.test(header)) {
              header = header.replace(/｜\s*@[^\s｜]+/, () => '｜ @' + safeAssignee)
            } else {
              header = header.replace(/^(### 📋 [^\s｜]+)/, (m, p1) => p1 + ' ｜ @' + safeAssignee)
            }
            changes.push('派给：' + (oldAssignee ?? '无') + ' → ' + safeAssignee)
          }
          if (title !== undefined) {
            const parts = header.split('｜')
            const oldTitle = parts.slice(2).join('｜').trim()
            if (parts.length >= 3) {
              parts[2] = ' ' + safeTitle
              parts.length = 3
              header = parts.join('｜')
            } else {
              header = header + ' ｜ ' + safeTitle
            }
            changes.push('标题：' + (oldTitle || '无') + ' → ' + safeTitle)
          }
          b = header + rest
          if (content !== undefined) {
            const newContent = String(content).replace(/\n+/g, ' ')
            if (/^- 内容：/m.test(b)) {
              const oldM = b.match(/^- 内容：(.*)$/m)
              changes.push('内容：' + oldM[1] + ' → ' + newContent)
              b = b.replace(/^- 内容：.*$/m, () => '- 内容：' + newContent)
            } else {
              b = b.replace(/^- 状态：.*$/m, s => s + '\n- 内容：' + newContent)
              changes.push('内容：无 → ' + newContent)
            }
          }
          if (status !== undefined) {
            const oldStatusText = orderStatus(b)
            const wasClosed = isClosed(b)
            const isTerminal = safeStatus.includes('✅') || safeStatus.includes('❌')
            if (/^- 状态：/m.test(b)) {
              const oldM = b.match(/^- 状态：(.*)$/m)
              changes.push('状态：' + oldM[1] + ' → ' + safeStatus)
              b = b.replace(/^- 状态：.*$/m, () => '- 状态：' + safeStatus)
            } else {
              b = b.replace(/^(### 📋 .*?)$/m, (m, p1) => p1 + '\n- 状态：' + safeStatus)
              changes.push('状态：无 → ' + safeStatus)
            }
            // FP-17：打回三件套（闭环→未闭环）。判定复用 isClosed（兼容脏数据：状态⏳但回执非空也判闭环）；
            // 回执占位化复用 FP-16 的 appendReceiptHistoryLine；isClosed 函数体不改、summarize 不碰。
            if (wasClosed && !isTerminal) {
              const rejectReason = content !== undefined ? String(content).replace(/\n+/g, ' ') : '状态由「' + oldStatusText + '」调整为「' + safeStatus + '」'
              const curM = b.match(/^- 回执：(.*)$/m)
              const curText = curM ? curM[1].trim() : ''
              if (curText && !curText.includes('（待写）')) {
                b = appendReceiptHistoryLine(b, curText).block
              }
              if (/^- 回执：/m.test(b)) {
                b = b.replace(/^- 回执：.*$/m, '- 回执：（待写）')
              } else {
                b = b.replace(/^- 状态：.*$/m, s => s + '\n- 回执：（待写）')
              }
              // 打回说明行紧跟「- 回执：（待写）」行之后（不新增字段·块结构稳定；「（待写）」字面与 isClosed 豁免逐字一致）
              b = b.replace(/^- 回执：（待写）$/m, s => s + '\n- 打回说明：' + stamp().full.slice(11) + ' 打回，要求：' + rejectReason)
              rejectInfo = { oldStatus: oldStatusText, newStatus: safeStatus, reason: rejectReason }
            }
          }
          return b
        })
        writeText(team.taskBoardPath, updated)
        // FP-28 ⑥ lastEventAt 写点：改单＝最近状态变更（补投判据游标；只落状态账不落板面）
        try {
          const st = loadScanState()
          st.orders[workOrderId] = { ...(st.orders[workOrderId] ?? {}), lastEventAt: Date.now() }
          saveScanState(st)
        } catch (e) { console.error('[fish-pond] 改单 lastEventAt 更新失败：' + (e?.message ?? String(e))) }

        // 改派自动通知新被派单人（B②③④ P0 修复）
        let notifyLine = ''
        if (assignee !== undefined && newAssigneeMember && assignee !== oldAssignee) {
          // B③：改派重置该单扫板冷却——否则改派前刚补投过，冷却闸（lastRepostAt）抑制扫板兜底，新被派单人收不到补通知
          try {
            const st = loadScanState()
            if (st.orders[workOrderId]?.lastRepostAt) { delete st.orders[workOrderId].lastRepostAt; saveScanState(st) }
          } catch (e) { console.error('[fish-pond] 改派重置冷却失败（扫板兜底可能延迟）：' + (e?.message ?? String(e))) }
          const allTargets = targetsForMember(team, newAssigneeMember)
          // D 乙（P0-2 修复）：独立窗运行期反查＋followup 直送（面板调用 agent=null→无自收发可跳）；独立窗已在枚举内谓词甲滤归档
          const indep = independentWindowsForMember(newAssigneeMember, agent)
          // 归档过滤：#19 多根并集＋spawn→成员名映射（旧借调用窗/第一个 lead 会借错根＋spawn 名匹配不上成员名）；取不到回退谓词甲逐目标现查/缓存。
          const archivedNames = archivedMemberNameSet()
          const rootArchived = archivedNames.has(newAssigneeMember.name)
          const targets = []
          const skippedArchived = []
          const offlineUnknown = []
          for (const target of allTargets) {
            const fresh = freshMembershipByTarget(target)
            const cached = recordByTarget(target)?.agent
            if (rootArchived || isAgentArchived(fresh?.agent) || isAgentArchived(cached)) skippedArchived.push(target)
            else if (!fresh && !cached) offlineUnknown.push(target)
            else targets.push(target)
          }
          if (offlineUnknown.length) 记通道故障('离线归档不可查', 离线不可查因由(newAssigneeMember.name, offlineUnknown))
          const skipNote = skippedArchived.length ? '\n⚠️ 已跳过归档窗：' + skippedArchived.join('、') + '（算退出团·取消归档即归队；插件会自动补发提醒）。' : ''
          if (!targets.length && !indep.length) {
            if (skippedArchived.length) {
              // 全归档专话术：不许谎报「还没报到」——归档＝退出团·取消归档即归队·工单照常上板·扫板兜底
              notifyLine = '\n⚠️ 改派通知没发出去：「' + newAssigneeMember.name + '」的窗口都已归档（算退出团·取消归档即归队；插件扫板会自动补通知）。\n下一步：取消归档后下轮扫板自动送达；工单已照常上板，不丢单。'
            } else if (offlineUnknown.length) {
              notifyLine = '\n改派通知没发出去：' + 离线不可查话术(newAssigneeMember.name) + '\n下一步：请人工确认她的窗口状态；工单已照常上板，不丢单，她重新报到后插件扫板会自动补通知。'
            } else {
              // B④：不许谎报「还没报到」——D 乙反查后仍找不到＝真没报到（或独立窗已离线）；诚实说明＋人工转达下一步
              notifyLine = '\n⚠️ 改派通知没发出去：插件没找到「' + newAssigneeMember.name + '」的已报到窗口（可能她还没报到；独立窗口身份不落盘，窗口关掉后插件也查不到）。\n下一步：等她报到后读板开工；独立窗口请总指挥人工转达，或用 send_message 手动通知（插件扫板也会补通知）。'
            }
          } else {
            const ok = []
            const fail = []
            const failDetails = []
            const hint = multiWindowHint(targets.length + indep.length)
            // B①：面板调用 exec 即带 signal 的 panelCaller；窗口调用 exec 是官方上下文。兜底新建控制器杜绝 undefined（官方 AbortSignal.any 遇 undefined 必抛）
            const notifySignal = exec?.signal ?? new AbortController().signal
            for (const target of targets) {
              // B②：修 caller=null——面板无窗口上下文（agent=null），官方 membership(null) 必抛；逐目标取正确 caller（窗口路径仍用本窗 agent）
              const caller = agent ?? callerForTarget(target)
              let sent = false
              const reasons = []
              if (caller) {
                try {
                  await 路由发送(caller, {
                    target,
                    content: [{ type: 'text', text: '📬 鱼塘改派通知（' + stamp().full + ' 发送）\n' + check.identity.name + ' 把工单 ' + workOrderId + ' 改派给你了。\n下一步：请用 pond_read_board 读板看详情，pond_claim_task 认领后开工，干完 pond_write_receipt 写回执。\n一切以任务板板面为准。' + hint }],
                    signal: AbortSignal.any([notifySignal, AbortSignal.timeout(30000)]) // 令030 b144：per-send 30秒超时
                  })
                  sent = true
                } catch (e) { reasons.push('官方通道：' + (e?.message ?? String(e))); 记通道故障('官方通道发送', e) }
              } else {
                reasons.push('没找到可用的发送窗口（lead 不在线）')
              }
              if (sent) ok.push(target)
              else { fail.push(target); failDetails.push({ target, reasons }) }
            }
            // D 乙：独立窗 followup 直送（三保障：写清来源／失败出声／绝不落盘）
            const indepOk = []
            const indepFail = []
            for (let i = 0; i < indep.length; i++) {
              // ②A：收件窗标识＝真名＋句柄 id 尾 6 位（拿不到 id 退安装序号并写明，不假装精确）
              const label = independentWindowLabel(indep[i], i)
              const r = deliverToIndependentWindow(indep[i], '📬 鱼塘改派通知（' + stamp().full + ' 发送 · 来自鱼塘插件直送）\n' + check.identity.name + ' 把工单 ' + workOrderId + ' 改派给你了。\n下一步：请用 pond_read_board 读板看详情，pond_claim_task 认领后开工，干完 pond_write_receipt 写回执。\n一切以任务板板面为准。' + hint)
              if (r.ok) indepOk.push(label)
              else indepFail.push({ label, reason: r.reason })
            }
            // B④：空名单不许出现「已自动通知」（假成功）；全失败诚实报＋原文留痕（工具返回·不裸报错）
            const okParts = []
            if (ok.length) okParts.push(ok.join('、'))
            if (indepOk.length) okParts.push(indepOk.join('、') + '（插件直送）')
            const failParts = [...fail]
            for (const x of indepFail) failParts.push(x.label + '（' + x.reason + '）')
            if (okParts.length) {
              notifyLine = '\n已自动通知新被派单人：' + okParts.join('、') + '。'
              if (failParts.length) notifyLine += '\n⚠️ 部分窗口通知失败：' + failParts.join('、') + '（插件扫板也会补通知）。'
            } else {
              notifyLine = '\n⚠️ 改派通知没发出去（所有目标窗口都发送失败，插件扫板会补通知）。\n下一步：急单请总指挥用 send_message 手动通知，或确认目标窗口在线。'
              const allDetails = [...failDetails, ...indepFail.map(x => ({ target: x.label, reasons: [x.reason] }))]
              if (allDetails.length) notifyLine += '\n原因：' + allDetails.map(d => d.target + '：' + d.reasons.join('；')).join(' ｜ ')
            }
            notifyLine += skipNote
            // ⑥b 改派通知明细落扫板状态（成功/失败/原因原文＋②A 标识＋归档检查时刻）；⑥c 板面「- 派单通知：」行同步更新
            const notifyAt = stamp().full
            const notifiedList = [...ok, ...indepOk]
            const dispatchLine = '- 派单通知：' + (failParts.length ? '⚠️ ' : '✅ ') + notifyAt +
              '（改派；已通知：' + (notifiedList.length ? notifiedList.join('、') : '无') +
              (failParts.length ? '；失败：' + failParts.join('；') : '') +
              (skippedArchived.length ? '；已跳过归档窗 ' + skippedArchived.length + ' 扇' : '') + '）'
            try {
              const st = loadScanState()
              st.orders[workOrderId] = {
                ...(st.orders[workOrderId] ?? {}),
                lastDispatchNotify: {
                  at: notifyAt,
                  ok: notifiedList,
                  fail: failParts,
                  detail: { officialOk: ok, indepOk, indepFail },
                  skippedArchived,
                  archivedCheckedAt: notifyAt,
                  reassign: true
                }
              }
              saveScanState(st)
            } catch (e) {
              console.error('[fish-pond] 改派通知明细落盘失败：' + (e?.message ?? String(e)))
            }
            try {
              markDispatchNotifyLine(team, workOrderId, dispatchLine)
            } catch (e) {
              console.error('[fish-pond] 改派通知行落板失败：' + (e?.message ?? String(e)))
            }
          }
        }

        // FP-18：改派告知原被派单人（补发：原人不丢单不白干；找不到原人出声不静默）。
        // 冷却说明：改派 B③ 已无条件重置该单冷却（保新人扫板补投），故此处成功/失败都不写回 lastRepostAt——
        // 与方案「至少一窗成功不清」同口径；全失败靠返回话术出声＋扫板对新 assignee 补投兜底。
        if (assignee !== undefined && newAssigneeMember && assignee !== oldAssignee && oldAssignee) {
          const oldMember = findMember(team, oldAssignee)
          if (!oldMember) {
            notifyLine += '\n⚠️ 改派告知没发出去：团队里找不到原被派单人「' + oldAssignee + '」（可能已改名或移出团队）。\n下一步：请总指挥人工转达；一切以任务板板面为准。'
          } else {
            const oldBody = '📬 鱼塘改派告知（' + stamp().full + ' 发送）\n原因：改派。\n' + check.identity.name + ' 把工单 ' + workOrderId + ' 从你这里改派给了「' + safeAssignee + '」。\n你不再负责该单，可以停下相关工作。\n一切以任务板板面为准。'
            const o = await sendMemberNotify(team, oldMember, oldBody, exec)
            if (o.okParts.length) {
              notifyLine += '\n已告知原被派单人「' + oldAssignee + '」：' + o.okParts.join('、') + '。'
              if (o.failParts.length) notifyLine += '\n⚠️ 部分窗口告知失败：' + o.failParts.join('、') + '（插件扫板也会补通知）。'
            } else if (o.targets.length || o.indep.length || o.skippedArchived.length) {
              notifyLine += '\n⚠️ 改派告知没发出去（所有目标窗口都发送失败，插件扫板会补通知）。'
              const allDetails = [...o.failDetails, ...o.indepFail.map(x => ({ target: x.label, reasons: [x.reason] }))]
              if (allDetails.length) notifyLine += '\n原因：' + allDetails.map(x => x.target + '：' + x.reasons.join('；')).join(' ｜ ')
            } else {
              notifyLine += '\n⚠️ 改派告知没发出去：插件没找到「' + oldAssignee + '」的已报到窗口（独立窗口身份不落盘，窗口关掉后插件也查不到）。\n下一步：请总指挥人工转达；一切以任务板板面为准。'
            }
            notifyLine += o.skipNote
          }
        }

        // FP-17：打回通知（发给原被派单人）——路由复用改派通知全套（枚举/归档过滤/官方通道/独立窗直送/明细落盘）。
        // 冷却策略：至少一个目标发送成功→不动 lastRepostAt（防同轮扫板补投双通知）；全失败/无人可发→清（保下轮补投兜底）。
        if (rejectInfo) {
          const rejectMember = oldAssignee ? findMember(team, oldAssignee) : null
          if (!rejectMember) {
            // 原人已改名/移除：失败出声，绝不静默
            notifyLine = '\n⚠️ 打回通知没发出去：团队里找不到原被派单人「' + (oldAssignee ?? '（无）') + '」（可能已改名或移出团队）。\n下一步：请总指挥人工转达打回要求；工单已打回上板（回执已置「（待写）」，插件扫板会补投提醒）。'
            try {
              const st = loadScanState()
              // FP-28 ⑥ 打回重进补投循环：清补投冷却/轮次/上限计数三键＋更新最近状态变更游标
              if (st.orders[workOrderId]) {
                delete st.orders[workOrderId].lastRepostAt
                delete st.orders[workOrderId].lastRepostRound
                delete st.orders[workOrderId].repostCount
                delete st.orders[workOrderId].claimedRepostCount
                st.orders[workOrderId].lastEventAt = Date.now()
                saveScanState(st)
              }
            } catch (e) { console.error('[fish-pond] 打回冷却重置失败：' + (e?.message ?? String(e))) }
          } else {
            const allTargets = targetsForMember(team, rejectMember)
            const indep = independentWindowsForMember(rejectMember, agent)
            const archivedNames = archivedMemberNameSet()
            const rootArchived = archivedNames.has(rejectMember.name)
            const targets = []
            const skippedArchived = []
            for (const target of allTargets) {
              const fresh = freshMembershipByTarget(target)
              const cached = recordByTarget(target)?.agent
              if (rootArchived || isAgentArchived(fresh?.agent) || isAgentArchived(cached)) skippedArchived.push(target)
              else targets.push(target)
            }
            const skipNote = skippedArchived.length ? '\n⚠️ 已跳过归档窗：' + skippedArchived.join('、') + '（算退出团·取消归档即归队；插件会自动补发提醒）。' : ''
            const hint = multiWindowHint(targets.length + indep.length)
            const bodyText = '📬 鱼塘打回通知（' + stamp().full + ' 发送）\n' + check.identity.name + ' 把你的工单 ' + workOrderId + ' 打回了（状态：' + rejectInfo.oldStatus + ' → ' + rejectInfo.newStatus + '）。\n打回要求：' + rejectInfo.reason + '\n下一步：请用 pond_read_board 读板看「打回说明」行，整改后用 pond_write_receipt 重新写回执。\n一切以任务板板面为准。' + hint
            const ok = []
            const fail = []
            const failDetails = []
            const notifySignal = exec?.signal ?? new AbortController().signal
            for (const target of targets) {
              const caller = agent ?? callerForTarget(target)
              let sent = false
              const reasons = []
              if (caller) {
                try {
                  await 路由发送(caller, {
                    target,
                    content: [{ type: 'text', text: bodyText }],
                    signal: AbortSignal.any([notifySignal, AbortSignal.timeout(30000)]) // 令030 b144：per-send 30秒超时
                  })
                  sent = true
                } catch (e) { reasons.push('官方通道：' + (e?.message ?? String(e))); 记通道故障('官方通道发送', e) }
              } else {
                reasons.push('没找到可用的发送窗口（lead 不在线）')
              }
              if (sent) ok.push(target)
              else { fail.push(target); failDetails.push({ target, reasons }) }
            }
            const indepOk = []
            const indepFail = []
            for (let i = 0; i < indep.length; i++) {
              const label = independentWindowLabel(indep[i], i)
              const r = deliverToIndependentWindow(indep[i], bodyText)
              if (r.ok) indepOk.push(label)
              else indepFail.push({ label, reason: r.reason })
            }
            const okParts = []
            if (ok.length) okParts.push(ok.join('、'))
            if (indepOk.length) okParts.push(indepOk.join('、') + '（插件直送）')
            const failParts = [...fail]
            for (const x of indepFail) failParts.push(x.label + '（' + x.reason + '）')
            const rejectSent = ok.length > 0 || indepOk.length > 0
            if (okParts.length) {
              notifyLine = '\n已自动通知原被派单人（打回）：' + okParts.join('、') + '。'
              if (failParts.length) notifyLine += '\n⚠️ 部分窗口通知失败：' + failParts.join('、') + '（插件扫板也会补通知）。'
            } else if (targets.length || indep.length || skippedArchived.length) {
              notifyLine = '\n⚠️ 打回通知没发出去（所有目标窗口都发送失败，插件扫板会补通知）。'
              const allDetails = [...failDetails, ...indepFail.map(x => ({ target: x.label, reasons: [x.reason] }))]
              if (allDetails.length) notifyLine += '\n原因：' + allDetails.map(d => d.target + '：' + d.reasons.join('；')).join(' ｜ ')
              if (skippedArchived.length) notifyLine += skipNote
            } else {
              notifyLine = '\n⚠️ 打回通知没发出去：插件没找到「' + rejectMember.name + '」的已报到窗口（可能她还没报到；独立窗口身份不落盘，窗口关掉后插件也查不到）。\n下一步：等她报到后读板整改；独立窗口请总指挥人工转达（插件扫板也会补通知）。'
            }
            // 状态文件：打回通知明细落盘（与改派通知同构·reject:true 区分）；冷却策略：失败才清 lastRepostAt
            const notifyAt = stamp().full
            const notifiedList = [...ok, ...indepOk]
            const dispatchLine = '- 派单通知：' + (failParts.length ? '⚠️ ' : '✅ ') + notifyAt +
              '（打回；已通知：' + (notifiedList.length ? notifiedList.join('、') : '无') +
              (failParts.length ? '；失败：' + failParts.join('；') : '') +
              (skippedArchived.length ? '；已跳过归档窗 ' + skippedArchived.length + ' 扇' : '') + '）'
            try {
              const st = loadScanState()
              st.orders[workOrderId] = {
                ...(st.orders[workOrderId] ?? {}),
                lastDispatchNotify: {
                  at: notifyAt,
                  ok: notifiedList,
                  fail: failParts,
                  detail: { officialOk: ok, indepOk, indepFail },
                  skippedArchived,
                  archivedCheckedAt: notifyAt,
                  reject: true
                }
              }
              // FP-28 ⑥ 打回重进补投循环：清补投冷却/轮次/上限计数三键＋更新最近状态变更游标（无论通知成败都清——打回本身就是新起点）
              delete st.orders[workOrderId].lastRepostAt
              delete st.orders[workOrderId].lastRepostRound
              delete st.orders[workOrderId].repostCount
              delete st.orders[workOrderId].claimedRepostCount
              st.orders[workOrderId].lastEventAt = Date.now()
              saveScanState(st)
            } catch (e) {
              console.error('[fish-pond] 打回通知明细落盘失败：' + (e?.message ?? String(e)))
            }
            try {
              markDispatchNotifyLine(team, workOrderId, dispatchLine)
            } catch (e) {
              console.error('[fish-pond] 打回通知行落板失败：' + (e?.message ?? String(e)))
            }
          }
        }

        // ②d #6：改单更新通知（纯内容/标题/普通状态改·未触发改派/打回/删除）——复用 sendMemberNotify 公共路由（FP-29 ③裁断 A·只换 bodyText）。
        // 触发＝板面实质改动（updated!==raw：幂等改/同人改派板面不变→不通知不打扰）＋有当前被派单人；与改派/打回/删除通知互斥防重复。
        // 冷却照 FP-18 同口径：至少一窗成功不清 lastRepostAt（防同轮扫板补投双通知）；全失败/无人可发才清（保下轮补投兜底）。
        // 明细落独立键 lastContentUpdateNotify（contentUpdate:true）·绝不碰 lastDispatchNotify（reject/reassign/undelivered 审计标记保留）·不落板面行（改动本体已上板＝拉留痕）。
        if (updated !== raw && changes.length && (assignee === undefined || assignee === oldAssignee) && !rejectInfo && oldAssignee) {
          const updMember = findMember(team, oldAssignee)
          if (!updMember) {
            // 被派单人已改名/移除：失败出声，绝不静默（照删单模式）
            notifyLine += '\n⚠️ 改单通知没发出去：团队里找不到被派单人「' + oldAssignee + '」（可能已改名或移出团队）。\n下一步：请总指挥人工转达；一切以任务板板面为准。'
            try {
              const st = loadScanState()
              if (st.orders[workOrderId]) { delete st.orders[workOrderId].lastRepostAt; saveScanState(st) }
            } catch (e) { console.error('[fish-pond] 改单冷却重置失败：' + (e?.message ?? String(e))) }
          } else {
            const updBody = '📬 鱼塘改单通知（' + stamp().full + ' 发送）\n' + check.identity.name + ' 更新了工单 ' + workOrderId + '（你被派到该单）。\n改动：' + changes.join('；') + '\n下一步：请用 pond_read_board 读板看最新内容，一切以任务板板面为准。'
            const u = await sendMemberNotify(team, updMember, updBody, exec)
            if (u.okParts.length) {
              notifyLine += '\n已通知被派单人「' + oldAssignee + '」：' + u.okParts.join('、') + '。'
              if (u.failParts.length) notifyLine += '\n⚠️ 部分窗口通知失败：' + u.failParts.join('、') + '（插件扫板也会补通知）。'
            } else if (u.targets.length || u.indep.length || u.skippedArchived.length) {
              notifyLine += '\n⚠️ 改单通知没发出去（所有目标窗口都发送失败，插件扫板会补通知）。'
              const allDetails = [...u.failDetails, ...u.indepFail.map(x => ({ target: x.label, reasons: [x.reason] }))]
              if (allDetails.length) notifyLine += '\n原因：' + allDetails.map(x => x.target + '：' + x.reasons.join('；')).join(' ｜ ')
            } else {
              notifyLine += '\n⚠️ 改单通知没发出去：插件没找到「' + oldAssignee + '」的已报到窗口（独立窗口身份不落盘，窗口关掉后插件也查不到）。\n下一步：请总指挥人工转达；一切以任务板板面为准。'
            }
            notifyLine += u.skipNote
            if (!u.sent) {
              try {
                const st = loadScanState()
                if (st.orders[workOrderId]) { delete st.orders[workOrderId].lastRepostAt; saveScanState(st) }
              } catch (e) { console.error('[fish-pond] 改单冷却重置失败：' + (e?.message ?? String(e))) }
            }
            // 明细落独立键（与改派/打回同构·contentUpdate:true 区分）·绝不碰 lastDispatchNotify
            const notifyAt = stamp().full
            try {
              const st = loadScanState()
              st.orders[workOrderId] = {
                ...(st.orders[workOrderId] ?? {}),
                lastContentUpdateNotify: {
                  at: notifyAt,
                  ok: [...u.ok, ...u.indepOk],
                  fail: u.failParts,
                  detail: { officialOk: u.ok, indepOk: u.indepOk, indepFail: u.indepFail },
                  skippedArchived: u.skippedArchived,
                  archivedCheckedAt: notifyAt,
                  contentUpdate: true
                }
              }
              saveScanState(st)
            } catch (e) { console.error('[fish-pond] 改单通知明细落盘失败：' + (e?.message ?? String(e))) }
          }
        }
        const auditWarn = auditSafe('编辑工单', '操作人：' + check.identity.name + ' ｜ 工单：' + workOrderId + ' ｜ ' + changes.join('；'))
        return '✅ 工单已编辑：' + workOrderId + '\n改动：' + changes.join('；') + notifyLine + auditWarn + '\n下一步：用 pond_read_board 核对板面。'
      }
    }

    // ---- 10. pond_get_opening_prompt 取开场提示词 ----
    // ③ 无缝接续：有 openingPrompt 用之，无则自动组装；报到口令自动前置（代码保障）；
    //   当前任务只取 @该成员且进行中；必带读板认领指引
    const getOpeningPrompt = {
      name: 'pond_get_opening_prompt',
      description: '取某成员的开场提示词（member 可选默认自己）：有自定义 openingPrompt 用它，否则自动组装（报到口令＋身份卡＋当前任务＋读板指引），报到口令自动前置第一行。复制分隔线内全部内容粘贴到新窗口发送，即可无缝接续。',
      parameters: {
        type: 'object',
        properties: {
          member: { type: 'string', description: '成员名（可选，默认自己）' }
        },
        required: []
      },
      output: textOutput,
      execute: async ({ member: memberName } = {}, override) => {
        // FP-06b：面板调用传 panelCaller（viaPanel override）；普通窗口调用 override 为官方执行上下文（无 viaPanel），行为不变
        const check = requireIdentity(override)
        if (check.error) return check.error
        const team = loadTeam()
        if (team?.error) return team.error
        // FP-15：读开场提示词越权守卫——非总指挥成员只能取自己的卡；总指挥（canAssign）保持可读团内卡
        if (check.identity.canAssign !== true && memberName && memberName !== check.identity.name) {
          const lname = leaderName()
          return '🐟 这个操作只有' + lname + '（总指挥）能查看其他成员的开场提示词。你是「' + check.identity.name + '」，只能取自己的：pond_get_opening_prompt（省略 member，或传「' + check.identity.name + '」）。\n下一步：先 pond_read_board 读板，按自己的工单开工。'
        }
        const member = memberName ? findMember(team, memberName) : check.identity
        if (!member) return '🐟 团队里没有「' + memberName + '」。\n下一步：可选：' + team.members.map(m => m.name).join('、') + '。'
        const custom = typeof member.openingPrompt === 'string' && member.openingPrompt.trim()
        let prompt
        if (custom) {
          // 自定义开场提示词：报到口令自动前置（代码保障，接续永远先报到）
          prompt = member.name + '报到\n' + member.openingPrompt
        } else {
          const lines = [member.name + '报到']
          lines.push('你是「' + member.name + '」——' + (team.teamName || 当前团取()) + '的' + member.role + '。')
          if (member.duty) lines.push('职责：' + member.duty)
          if (member.prompt) lines.push('工作守则：' + member.prompt)
          // 当前任务：只取 @该成员且进行中（未闭环）的工单
          const r5438 = 板读(team.taskBoardPath)
          const raw = r5438.文本 ?? null
          if (raw === null) {
            lines.push('当前任务：任务板暂时读不到，开工后自己读板核对。')
          } else {
            const mine = allOrderBlocks(raw).filter(b => assigneeOf(b.block) === member.name && orderStatus(b.block).includes('⏳') && !isClosed(b.block))
            if (mine.length) {
              lines.push('当前任务：' + mine.map(b => {
                const title = b.block.split('\n')[0].split('｜').slice(2).join('｜').trim()
                return b.id + (title ? '（' + title + '，进行中）' : '（进行中）')
              }).join('；') + '。')
            } else {
              lines.push('当前任务：暂无进行中工单。')
            }
          }
          lines.push('开工第一件事：先 pond_read_board 读板（任务板是唯一账本，板尾最新为准），接到自己的单先 pond_claim_task 认领再开工，干完 pond_write_receipt 写回执。')
          prompt = lines.join('\n')
        }
        return '🐟 「' + member.name + '」的开场提示词（复制分隔线内全部内容，粘贴到新窗口发送即可无缝接续）：\n──────────\n' + prompt + '\n──────────\n说明：第一行是报到口令（代码自动前置），发送即恢复并锁定身份；' + (custom ? '内容来自成员卡自定义 openingPrompt。' : '内容由成员卡＋任务板当前任务自动组装。')
      }
    }

    // ---- 11. pond_edit_member 编辑身份卡（总指挥专用，用户级） ----
    // ① 身份卡可自定义：name/role/duty/prompt/openingPrompt 全可改；memberId 与 canAssign 不暴露（不可编辑）。
    //   保存即生效（绕过缓存读最新配置＋写后主动失效）；改名不断锁（memberId 不变）；
    //   删成员＝其锁定身份失效（锁记录保留），须用户重置；删除/编辑全记审计。
    const editMember = {
      name: 'pond_edit_member',
      description: '总指挥专用·用户级：编辑/新增/移除成员卡（add:true 新增，自动生成唯一 memberId、先未报到；delete:true 移除，身份锁失效须用户重置）。保存即生效不用重启；改名不断锁（memberId 不变）；memberId 与 canAssign 不可编辑；移除会扫其未闭环工单提示改派、结构位与最后一位拒绝移除；全部记入审计日志。',
      parameters: {
        type: 'object',
        properties: {
          member: { type: 'string', description: '要编辑的成员名或 memberId' },
          name: { type: 'string', description: '新名字（可选，改名不断锁）' },
          role: { type: 'string', description: '新角色（可选）' },
          duty: { type: 'string', description: '新职责（可选）' },
          prompt: { type: 'string', description: '新工作守则（可选）' },
          openingPrompt: { type: 'string', description: '自定义开场提示词（可选；传空串清除，恢复自动组装）' },
          add: { type: 'boolean', description: '传 true 新增成员（须同时传 name；自动生成唯一 memberId，新成员先未报到，开场提示词自动组装可用）' },
          delete: { type: 'boolean', description: '传 true 移除该成员（其锁定身份失效，须用户用 pond_reset_identity 重置相关窗口；扫其未闭环工单提示改派；总指挥结构位拒绝移除；谨慎）' }
        },
        required: ['member']
      },
      output: textOutput,
      execute: async ({ member: memberKey, name, role, duty, prompt, openingPrompt, add, delete: del } = {}, override) => {
        // FP-06b：面板调用传 panelCaller（viaPanel override）；普通窗口调用 override 为官方执行上下文（无 viaPanel），行为不变
        const check = requireLeader(override)
        if (check.error) return check.error
        // 绕过缓存直接读最新配置（防拿旧缓存覆盖别人的改动）
        const file = path.join(teamsDir, 当前团取() + '.json')
        let team
        try {
          team = JSON.parse(fs.readFileSync(file, 'utf8'))
        } catch (e) {
          return '🐟 团队配置读取失败：' + (e?.message ?? String(e)) + '\n文件：' + file + '\n下一步：检查该文件是否存在、JSON 格式是否正确。'
        }
        const shapeError = validateTeam(team, file)
        if (shapeError) return shapeError

        // add 模式：新增成员（用户人数之问→设计变更，成员自由增删；自动生成唯一 memberId、先未报到）
        if (add === true) {
          if (typeof name !== 'string' || !name.trim()) return '🐟 新增成员必须传 name（名字）。\n下一步：传一个非空、不重名的名字。'
          const newName = name.trim()
          if (team.members.some(m => m.name === newName)) return '🐟 新增失败：团队里已有成员叫「' + newName + '」，重名会串身份。\n下一步：换个不重名的名字。'
          // 自动生成唯一 memberId（复用 C 唯一校验；中性稳定串，定了不改；零依赖无拼音库，用随机串保唯一）
          let memberId
          do { memberId = 'm-' + randomUUID().slice(0, 8) } while (team.members.some(m => m.memberId === memberId))
          const newMember = { memberId, name: newName, role: (typeof role === 'string' && role.trim()) ? role : '成员', canAssign: false }
          if (duty !== undefined) newMember.duty = duty
          if (prompt !== undefined) newMember.prompt = prompt
          if (typeof openingPrompt === 'string' && openingPrompt.trim()) newMember.openingPrompt = openingPrompt
          const newTeam = { ...team, members: [...team.members, newMember] }
          const err = validateTeam(newTeam, file)
          if (err) return err
          writeText(file, JSON.stringify(newTeam, null, 2))
          invalidateTeamCache()
          const auditWarn = auditSafe('新增成员', '操作人：' + check.identity.name + ' ｜ 新成员：' + newName + '（' + memberId + '）｜ 角色：' + newMember.role)
          return '✅ 已新增成员：' + newName + '（' + memberId + '）\n⚪ 先未报到：让她在新窗口第一句说「' + newName + '报到」即可锁定身份开工。\n下一步：用 pond_get_opening_prompt（member:' + newName + '）取她的开场提示词（自动组装可用）；派单用 pond_assign_task。memberId 自动生成、定了不要改。' + auditWarn
        }

        const target = team.members.find(m => m.name === memberKey || m.memberId === memberKey)
        if (!target) return '🐟 团队里没有「' + memberKey + '」。\n下一步：可选：' + team.members.map(m => m.name + '（' + m.memberId + '）').join('、') + '。'

        // 删除成员：最后一位拒绝；存档审计；锁记录保留（身份失效须用户重置）
        if (del === true) {
          if (team.members.length <= 1) return '🐟 不能删除最后一位成员：团队至少要有一位成员。\n下一步：如确要解散团队，请用户直接处理配置文件。'
          if (target.canAssign === true) return '🐟 不能移除总指挥「' + target.name + '」：指挥是结构位，移除会断派单/开会/验收线。\n下一步：如确要换总指挥，请用户直接改配置文件里的 canAssign 归属。'
          // 扫其未闭环工单，提示改派（不自动丢单，板子留着）
          let reassignHint = ''
          const r5526 = 板读(team.taskBoardPath)
          const boardRaw = r5526.文本 ?? null
          if (boardRaw !== null) {
            const open = allOrderBlocks(boardRaw).filter(b => assigneeOf(b.block) === target.name && !isClosed(b.block))
            if (open.length) reassignHint = '\n⚠️ 她还有未闭环工单：' + open.map(b => b.id).join('、') + '。请用 pond_edit_task 改派给别人，避免丢单（板子留着，不会自动删）。'
          }
          const auditWarn = auditSafe('删除成员', '操作人：' + check.identity.name + ' ｜ 成员：' + target.name + '（' + target.memberId + '）｜ 身份卡存档：\n' + JSON.stringify(target, null, 2))
          const newTeam = { ...team, members: team.members.filter(m => m.memberId !== target.memberId) }
          const err = validateTeam(newTeam, file)
          if (err) return err
          writeText(file, JSON.stringify(newTeam, null, 2))
          invalidateTeamCache()
          return '🗑️ 已删除成员：' + target.name + '（' + target.memberId + '）\n⚠️ 其已锁定身份失效：已报到该成员的窗口工具暂停使用；锁记录保留（异名报到仍被拒绝）。' + reassignHint + '\n下一步：请用户确认后用 pond_reset_identity 重置相关窗口，再重新报到新身份；如误删，可从审计日志找回身份卡恢复配置。' + auditWarn
        }

        if (name === undefined && role === undefined && duty === undefined && prompt === undefined && openingPrompt === undefined) {
          return '🐟 没东西可改：至少传 name / role / duty / prompt / openingPrompt 之一，或 delete:true 删除。\n下一步：想改什么就传什么字段。'
        }

        const changes = []
        const updated = { ...target }
        if (name !== undefined) {
          if (typeof name !== 'string' || !name.trim()) return '🐟 新名字不能为空。\n下一步：传一个非空名字。'
          if (name !== target.name && team.members.some(m => m.memberId !== target.memberId && m.name === name)) {
            return '🐟 改名失败：团队里已有成员叫「' + name + '」，重名会串身份。\n下一步：换个不重名的名字。'
          }
          if (name !== target.name) {
            changes.push('名字：' + target.name + ' → ' + name + '（改名不断锁，memberId 不变）')
            updated.name = name
          }
        }
        if (role !== undefined && role !== target.role) {
          changes.push('角色：' + (target.role ?? '无') + ' → ' + role)
          updated.role = role
        }
        if (duty !== undefined && duty !== target.duty) {
          changes.push('职责已更新')
          updated.duty = duty
        }
        if (prompt !== undefined && prompt !== target.prompt) {
          changes.push('工作守则已更新')
          updated.prompt = prompt
        }
        if (openingPrompt !== undefined) {
          if (openingPrompt === '') {
            if ('openingPrompt' in target) {
              delete updated.openingPrompt
              changes.push('自定义开场提示词已清除（恢复自动组装）')
            }
          } else if (openingPrompt !== target.openingPrompt) {
            updated.openingPrompt = openingPrompt
            changes.push('自定义开场提示词已更新')
          }
        }
        if (!changes.length) return '🐟 没有变化：传入的值和现在一样。下一步：改一个不同的值再保存，或直接取消。'

        const newTeam = { ...team, members: team.members.map(m => m.memberId === target.memberId ? updated : m) }
        const err = validateTeam(newTeam, file)
        if (err) return err
        writeText(file, JSON.stringify(newTeam, null, 2))
        invalidateTeamCache() // 保存即生效：已报到窗口下轮重取身份即传导

        // 改名同步身份文件里的 name（锁按 memberId 判定不受影响，同步只为显示一致）
        let identitySyncNote = ''
        if (name !== undefined && name !== target.name) {
          try {
            const all = loadIdentities()
            let touched = false
            for (const [t, info] of Object.entries(all)) {
              if (info && typeof info === 'object' && info.memberId === target.memberId) {
                all[t] = { ...info, name }
                touched = true
              }
            }
            if (touched) {
              const 迁移备 = backupGroup('迁移前') // 令011 第2步②：身份文件批量改写前组备份（数据迁移）
              // 件10①c：前置保护失败即拒绝破坏性改写——无基线可回时不动身份文件，并明示下一步（禁静默失败）
              if (迁移备 === null) {
                identitySyncNote = '\n⚠️ 身份文件名字同步已拒绝执行：改名前组备份未产出，为免无基线可回，身份文件一字未动（改名本身已生效，锁按 memberId 判定不受影响）。\n下一步：人工核对备份目录（' + backupRoot() + '）与磁盘容量后重试改名；反复失败请报总指挥。'
                auditSafe('迁移前备份失败拒改写', '成员：' + target.name + ' → ' + name + '（' + target.memberId + '）｜ 组备份返 null ｜ 身份文件一字未动 ｜ 下一步：人工核对备份目录与磁盘容量')
              } else {
                writeText(identityFile(), JSON.stringify(all, null, 2))
              }
            }
          } catch (e) {
            console.error('[fish-pond] 改名后同步身份文件名字失败（不影响锁，memberId 不变）：' + (e?.message ?? String(e)))
          }
        }

        // N2 修复（FP-14·总指挥核过方案A＋2硬要求）：改名同步板面未闭环工单 @旧名→@新名。
        // 根因：归属按 name 比对（claimTask/writeReceipt/getOpeningPrompt/面板 myTasks），改名后板面留旧名
        // 会致旧单认领/回执被拒、成员卡当前任务消失、开场提示词漏单。
        // 硬要求①：锚定块头行、逐单 updateOrder 只改首行名字值，不做全板盲替换（防标题/内容同样式误伤）；
        //          两侧定界符＋escapeRegExp 精确匹配，子串名不误伤（assigneeOf 全名比对前置过滤）。
        // 硬要求②：认领人整行精确匹配只动未闭环单；回执正文旧名不动；已闭环单一字不动（历史事实不改写）。
        // 失败不阻断改名本身（配置＋身份文件已写成功），返回串附 ⚠️＋下一步（N1 口径）；审计留痕。
        const 改名备 = backupGroup('改名前') // 令011 第2步②：板面＠名批量改写前组备份（搬移类动作）
        let boardSyncNote = ''
        // 件10①c：前置保护失败即拒绝板面破坏性改写——任务板一字未动，改名本身已生效，明示下一步（禁静默失败）
        if (改名备 === null) {
          boardSyncNote = '\n⚠️ 任务板＠名同步已拒绝执行：改名前组备份未产出，为免无基线可回，任务板一字未动（改名本身已生效）。\n下一步：人工核对备份目录（' + backupRoot() + '）与磁盘容量；板面 @' + target.name + ' 的未闭环工单请用 pond_edit_task 改派或报总指挥处理。'
          auditSafe('改名前备份失败拒改写', '成员：' + target.name + ' → ' + (name ?? target.name) + '（' + target.memberId + '）｜ 组备份返 null ｜ 任务板一字未动 ｜ 下一步：人工核对备份目录与磁盘容量')
        }
        if (改名备 !== null && name !== undefined && name !== target.name) {
          const oldName = target.name
          try {
            const r5631 = 板读(team.taskBoardPath)
            const boardRaw = r5631.文本 ?? null
            if (boardRaw === null) {
              boardSyncNote = '\n⚠️ 任务板同步失败：板文件不存在（' + team.taskBoardPath + '），改名本身已生效。\n下一步：用 pond_read_board 读板核对；板面 @' + oldName + ' 的工单请用 pond_edit_task 改派或报总指挥处理。'
            } else {
              const headerNameRe = new RegExp('｜\\s*@' + escapeRegExp(oldName) + '\\s*｜')
              const claimerRe = new RegExp('^- 认领人：' + escapeRegExp(oldName) + '$', 'm')
              const synced = []
              let updatedBoard = boardRaw
              for (const b of allOrderBlocks(boardRaw)) {
                if (isClosed(b.block)) continue // 已闭环单一字不动
                if (assigneeOf(b.block) !== oldName) continue // 只处理派给旧名的单（全名比对，子串名天然过滤）
                const u = updateOrder(updatedBoard, b.id, block => {
                  const lines = block.split('\n')
                  // 只改块头首行名字位：第一个 ｜ @旧名 ｜ 即派单位（assigneeOf 已校验），
                  // 非全局 replace 只命中第一处，标题里同样式不会误伤；函数 replacer 防新名含 $ 的特殊替换模式
                  lines[0] = lines[0].replace(headerNameRe, () => '｜ @' + name + ' ｜')
                  let nb = lines.join('\n')
                  nb = nb.replace(claimerRe, () => '- 认领人：' + name) // 认领人整行精确匹配
                  return nb
                })
                if (u !== null) { updatedBoard = u; synced.push(b.id) }
              }
              if (synced.length) {
                writeText(team.taskBoardPath, updatedBoard)
                const syncAuditWarn = auditSafe('改名板面同步', '操作人：' + check.identity.name + ' ｜ 成员：' + oldName + ' → ' + name + '（' + target.memberId + '）｜ 同步未闭环工单 ' + synced.length + ' 张：' + synced.join('、') + '（块头@名字＋认领人；已闭环单未动）')
                boardSyncNote = '\n任务板已同步：' + synced.length + ' 张未闭环工单 @' + oldName + ' → @' + name + '（' + synced.join('、') + '），认领/回执/面板视图不受改名影响。' + syncAuditWarn
              }
            }
          } catch (e) {
            boardSyncNote = '\n⚠️ 任务板同步失败：' + (e?.message ?? String(e)) + '。改名本身已生效。\n下一步：用 pond_read_board 读板核对；板面 @' + oldName + ' 的工单报总指挥处理。'
          }
        }
        const auditWarn = auditSafe('编辑身份卡', '操作人：' + check.identity.name + ' ｜ 成员：' + target.name + '（' + target.memberId + '）｜ ' + changes.join('；'))
        return '✅ 身份卡已保存即生效：' + updated.name + '（' + target.memberId + '）\n改动：' + changes.join('；') + auditWarn + identitySyncNote + boardSyncNote + '\n说明：只改团队配置 JSON，官方窗口地址名（roster）绝不去改；memberId 与 canAssign 不可编辑。已报到窗口下轮自动取新身份卡，不用重新报到。'
      }
    }

    // ---- 12. pond_scan_board 扫板补投（总指挥专用） ----
    const scanBoard = {
      name: 'pond_scan_board',
      description: '总指挥专用：自动检查漏掉的任务并补发提醒（扫板补投）：扫描未闭环工单（已派未认领/已认领未回执），补通知给被派单人已报到窗口。dryRun:true 只预览不发送。冷却期内不重复补投；补投行落板留痕。插件也会自动扫（重启后延迟＋定时）。',
      parameters: {
        type: 'object',
        properties: {
          dryRun: { type: 'boolean', description: '传 true 只预览：列出会补投哪些工单，不实际发送不留痕。' }
        },
        required: []
      },
      output: textOutput,
      execute: async ({ dryRun } = {}, exec) => {
        const check = requireLeader()
        if (check.error) return check.error
        const team = loadTeam()
        if (team?.error) return team.error
        const report = await scanBoardCore(team, { dryRun: dryRun === true, trigger: 'manual', signal: exec?.signal, callerAgent: agent })
        return formatScanReport(report)
      }
    }

    // ---- 13. pond_search_archive 搜老账检索（件1底座·纯旁挂只读·零落盘每次现扫·零模型调用） ----
    // 底座由件1先造，件9与件8复用（批561裁3改原裁）。范围与排除面＝定稿§十「件1范围四项裁定」。
    // ★检索目标由团队配置动态推导（板同目录递归＋纪要目录），禁硬编码工作区路径与片号。
    // 词表（停用词／同义词／滑窗分词）候大姐复核后另接，本阶段只收关键词。
    const 检索排除面 = [/^任务板-改前备份-/, /^残留tmp-/, /^\.tmp-/]
    const 检索纳入面 = [/^片\d+/, /^任务板-归档-历史段-/]
    const 检索另可查 = /^锚索引/
    const 检索句读 = /[。！？；，、\n]/
    const 检索片段上限 = 80
    function 检索截片段(s) {
      if (s.length <= 检索片段上限) return s
      const 头 = s.slice(0, 检索片段上限)
      let 位 = -1
      for (let i = 头.length - 1; i >= 0; i--) if (检索句读.test(头[i])) { 位 = i; break }
      return 位 > 0 ? 头.slice(0, 位 + 1) : 头 + '…'
    }
    function 检索扫目录(根目, 判纳入) {
      const 纳 = [], 排 = [], 另 = []
      const 走 = d => {
        let 项 = []
        try { 项 = fs.readdirSync(d, { withFileTypes: true }) } catch { return }
        for (const e of 项) {
          const q = path.join(d, e.name)
          if (e.isDirectory()) { 走(q); continue }
          if (!e.isFile()) continue
          if (检索排除面.some(r => r.test(e.name))) { 排.push(q); continue }
          if (检索另可查.test(e.name)) { 另.push(q); continue }
          if (判纳入(e.name)) 纳.push(q)
        }
      }
      走(根目)
      return { 纳, 排, 另 }
    }
    // ★检索词表：集中一处常量，禁散落。**改此表须走五步铁律（报备→获批→建锁→改→测→删锁→回执）**
    // 范围＝大姐批567逐项核＋批571复核通过（板行22／23）。映射组16＋扩展组1＝17组。
    // ★类型须分辨：映射组＝一对一（口语→术语）；扩展组＝一对多（总称→子步骤逐个入候选）。
    //   把扩展组当一对一映射会把子步骤串成整串去搜⇒必零命中（大姐批571附实现口径）。
    const 检索词表 = {
      停用词: ["的","了","是","在","我","你","她","他","它","们","和","与","或","把","被","给","对","从","到","就","都","也","还","要","会","能","吗","呢","啊","吧","么","什么","怎么","哪","哪些","一下","帮我","请","看看","找找","查一下","之前","上次","那个","这个"],
      映射组: [{ 类型: '映射', 口: ["回报","交活","完工报告","干完了"], 术: "回执" }, { 类型: '映射', 口: ["派活","分工","安排任务","谁做"], 术: "派单" }, { 类型: '映射', 口: ["等点头","等拍板","待决","要我定的"], 术: "待裁" }, { 类型: '映射', 口: ["指路","在哪","去哪看"], 术: "指针" }, { 类型: '映射', 口: ["挂起","暂停","先不动"], 术: "冻结" }, { 类型: '映射', 口: ["决定","结论","裁了"], 术: "裁断" }, { 类型: '映射', 口: ["尺子","考卷","验收标准"], 术: "判据" }, { 类型: '映射', 口: ["老账","以前","历史","搬走的"], 术: "归档" }, { 类型: '映射', 口: ["开会记录","会议记录"], 术: "会议纪要" }, { 类型: '映射', 口: ["账本","板子"], 术: "任务板" }, { 类型: '映射', 口: ["重号","号重复","号撞了"], 术: "撞号" }, { 类型: '映射', 口: ["空账","返空"], 术: "兜底返空" }, { 类型: '映射', 口: ["打码","去凭据"], 术: "脱敏" }, { 类型: '映射', 口: ["灾备","存档","存一份"], 术: "备份" }, { 类型: '映射', 口: ["恢复","还原","回退"], 术: "回滚" }, { 类型: '映射', 口: ["老板说","主人说"], 术: "主人令" }],
      扩展组: [{ 类型: '扩展', 口: ["五步铁律","改码流程"], 展: ["报备","获批","建锁","改","测","删锁","回执"] }]
    }
    function 检索分词(q) {
      const 段 = String(q ?? '').split(/[\s,，、;；。！？!?]+/).map(s => s.trim()).filter(Boolean)
      const 候 = new Set()
      for (const s of 段) {
        if (!检索词表.停用词.includes(s)) 候.add(s)
        for (let i = 0; i + 2 <= s.length; i++) {
          const g = s.slice(i, i + 2)
          if (!检索词表.停用词.includes(g)) 候.add(g)
        }
      }
      const 出 = new Set(候)
      for (const w of 候) {
        for (const g of 检索词表.映射组) if (g.口.includes(w) || g.术 === w) 出.add(g.术)
        for (const g of 检索词表.扩展组) if (g.口.includes(w)) for (const z of g.展) 出.add(z)
      }
      return [...出].filter(w => w.length > 0 && !检索词表.停用词.includes(w))
    }
    const searchArchive = {
      name: 'pond_search_archive',
      description: '搜老账：在团队归档片与会议纪要里找旧决定与旧记录——可直接说人话（query），也可给关键词（keywords），二选一（只读·不改任何文件·每次现扫不建索引）。返回命中件名＋行号＋原文片段＋坐标，可据坐标读全文。没搜到会给建议和可搜范围。',
      parameters: {
        type: 'object',
        properties: {
          keywords: { type: 'string', description: '关键词，多个用空格或逗号分隔（任一命中即算，命中词多的排前面）。' },
          query: { type: 'string', description: '直接说人话（例：上次那个决定）。本地分词转关键词，不调模型不花额度。与 keywords 二选一，都给时以 keywords 为准。' },
          maxHits: { type: 'number', description: '最多返回几条命中（默认20，上限100）。' }
        },
        required: []
      },
      output: textOutput,
      execute: async ({ keywords, query, maxHits } = {}) => {
        const check = requireIdentity()
        if (check.error) return check.error
        const team = loadTeam()
        if (team?.error) return team.error
        const 用关键词路 = String(keywords ?? '').trim() !== ''
        const 词 = 用关键词路 ? String(keywords).split(/[\s,，、;；]+/).map(s => s.trim()).filter(Boolean) : 检索分词(query)
        const 板目 = path.dirname(path.resolve(team.taskBoardPath))
        const 纪目 = path.resolve(meetingsDirOf(team))
        const 板扫 = 检索扫目录(板目, n => 检索纳入面.some(r => r.test(n)))
        const 纪扫 = 检索扫目录(纪目, () => true)
        const 一眼 = '可搜范围（本次现扫·零落盘）：\n'
          + '  ' + 板目 + '：纳入 ' + 板扫.纳.length + ' 件／排除 ' + 板扫.排.length + ' 件\n'
          + '  ' + 纪目 + '：纳入 ' + 纪扫.纳.length + ' 件／排除 ' + 纪扫.排.length + ' 件\n'
          + (板扫.另.length + 纪扫.另.length ? '  另可查·不默认搜：' + [...板扫.另, ...纪扫.另].map(q => path.basename(q)).join('、') + '（索引非账）\n' : '')
        if (!词.length) {
          const 给query = String(query ?? '').trim() !== ''
          // ★主语按实际取词来源判（用关键词路与取词行同一判据），禁先判给没给问句
          return 用关键词路
            ? '🐟 关键词里没有有效词。\n下一步：关键词用空格分隔，别只给标点（例：撞号 兜底）。\n' + 一眼
            : 给query
            ? '🐟 问句里没有有效关键词。\n下一步：换更短的词，或去掉口语只留关键词（例：撞号 兜底）。\n' + 一眼
            : '🐟 没给关键词也没给问句。\n下一步：传 keywords（多个词用空格分隔），或传 query 直接说人话。\n' + 一眼
        }
        const 命中 = []
        for (const q of [...板扫.纳, ...纪扫.纳]) {
          const 文 = readText(q)
          if (文 === null) continue
          const 行 = 文.split('\n')
          for (let i = 0; i < 行.length; i++) {
            const 中 = 词.filter(w => 行[i].includes(w))
            if (中.length) 命中.push({ 件: q, 行: i + 1, 原: 行[i].trim(), 词: 中 })
          }
        }
        命中.sort((a, b) => b.词.length - a.词.length || (a.件 < b.件 ? -1 : a.件 > b.件 ? 1 : 0) || a.行 - b.行)
        const 限 = Math.min(Math.max(Number(maxHits) || 20, 1), 100)
        if (!命中.length) return '没搜到「' + 词.join(' ') + '」。\n下一步：①换更短的词②只留关键词去掉口语③看下面可搜范围，确认要找的账在不在里面。\n' + 一眼
        const 出 = 命中.slice(0, 限).map(h => '📎 ' + path.relative(pondRoot, h.件) + ':' + h.行 + ' ｜ ' + 检索截片段(h.原) + ' ｜ 命中：' + h.词.join(' '))
        return '搜到 ' + 命中.length + ' 条（显示前 ' + 出.length + ' 条·按命中词数排序）：\n' + 出.join('\n') + '\n' + 一眼
      }
    }
    // ---- 15. pond_export_sanitized 导出脱敏（件9·旁挂新增写入·五道保护＋落点白名单） ----
    // 定稿§十件9行＋§二：导出属新增写入⇒原子写／基准版本比较／按消息前缀区分冲突限次重试／耗尽可见话术加审计禁返成功／禁直覆写。
    // 第四来源闸＝写入落点越界：只许写导出目录，越界（板或纪要路径）须拒＋诚实话术。
    // ★脱敏只管导出面，不覆盖面展示（定稿风险一）。
    function 导出脱敏(t) {
      let n = 0
      let s = String(t ?? '')
      for (const re of 导出凭据式) s = s.replace(re, m => { n++; return '[已脱敏·' + m.length + '字符]' })
      return { 文: s, 处数: n }
    }
    const exportSanitized = {
      name: 'pond_export_sanitized',
      description: '把任务板导出成一份脱敏副本给外部协测者看（只读原板·脱敏后另存到导出目录·绝不改原板与纪要）。凭据形态串会被替换为[已脱敏]。',
      parameters: {
        type: 'object',
        properties: {
          fileName: { type: 'string', description: '导出文件名（可选，默认 板-脱敏-<时刻>.md）。只给纯文件名，不许含路径分隔符或上跳。' }
        },
        required: []
      },
      output: textOutput,
      execute: async ({ fileName } = {}) => {
        const check = requireIdentity()
        if (check.error) return check.error
        const team = loadTeam()
        if (team?.error) return team.error
        const r5829 = 板读(team.taskBoardPath)
        if (r5829.error) return r5829.error
        const 原 = r5829.文本
        if (原 === null) return '🐟 导出失败：任务板读不到：' + team.taskBoardPath + '\n下一步：核对团队配置 taskBoardPath 是否指对位置。'
        const 名 = String(fileName ?? '').trim() || ('板-脱敏-' + stamp().file + '.md')
        if (/[\\/]/.test(名) || 名.includes('..')) return '🐟 导出被拒：文件名不许含路径分隔符或上跳（防落点越界覆盖既有件）。\n下一步：只给纯文件名，例 板-脱敏.md。'
        const 导出目 = path.join(团根取(), '导出', 当前团取())
        const 落 = path.resolve(导出目, 名)
        const 板绝 = path.resolve(team.taskBoardPath)
        const 纪绝 = path.resolve(meetingsDirOf(team))
        const 在导出目内 = 落.startsWith(path.resolve(导出目) + path.sep)
        const 指板或纪要 = 落 === 板绝 || 落 === 纪绝 || 落.startsWith(纪绝 + path.sep)
        if (!在导出目内 || 指板或纪要) { auditSafe('导出落点越界被拒', '落点：' + 落); return '🐟 导出被拒：落点越界（只许写导出目录，禁写任务板或纪要）。\n下一步：改用纯文件名让副本落在导出目录；反复出现请报总指挥。' }
        const d = 导出脱敏(原)
        const 头 = '# 脱敏导出副本\n原件：' + team.taskBoardPath + '\n导出时刻：' + stamp().full + '\n脱敏 ' + d.处数 + ' 处（每处保留掩码位数可追溯）\n\n'
        const 拟 = 头 + d.文
        let 成 = false, 末错 = '', 试 = 0, 复用 = false
        // 款4幂等put：目标已存在先核内容——全等则复用不写（本路径未创建临时件故无残留可删），不等则拒覆盖禁静默覆盖。
        // ★同时治「比对恒过」：原取写前即时读当base⇒与写入闸内部重读必然相等⇒保护窗口几近于无。改用ABSENT期望不存在。
        const 现存 = readText(落)
        if (现存 !== null && 现存 === 拟) { 成 = true; 复用 = true }
        else if (现存 !== null) {
          auditSafe('导出拒覆盖', '落点：' + 落 + ' ｜ 目标已存在且内容不同（幂等保护）')
          return '🐟 导出被拒：目标件已存在且内容不同，按幂等保护拒绝覆盖（禁静默覆盖既有导出物）。\n下一步：换一个文件名，或先人工确认旧副本可弃后再导。'
        } else {
          for (let i = 0; i < 3; i++) {
            试++
            try { writeText(落, 拟, ABSENT); 成 = true; break }
            catch (e) {
              const m = String(e?.message ?? e)
              if (m.startsWith('写入冲突：')) { 末错 = m; continue }
              末错 = m; break
            }
          }
        }
        if (!成) {
          // 款1写失败后立即取实际字节与指纹判态（禁由抛错推断未变）；款2零字节判中间态；款6实际态进可见话术非只日志
          let 态 = '目标件读不到（可能未创建）'
          try {
            const b = fs.readFileSync(落)
            态 = b.length === 0 ? '0字节＝中间态（禁判成功也禁判未写）' : (b.length + '字节·指纹' + createHash('md5').update(b).digest('hex').slice(0, 8))
          } catch { }
          auditSafe('导出失败', '落点：' + 落 + ' ｜ 重试' + 试 + '次 ｜ 实际态：' + 态 + ' ｜ 原因：' + 末错)
          return '🐟 导出失败（未写成，绝不报成功）：' + 末错 + '\n目标件实际态：' + 态 + '\n下一步：稍后重试；反复失败报总指挥。原板与纪要未动。'
        }
        auditSafe(复用 ? '导出复用' : '导出脱敏', '落点：' + 落 + ' ｜ 脱敏' + d.处数 + '处' + (复用 ? ' ｜ 内容全等复用未重写' : ''))
        return '✅ 已导出脱敏副本：' + 落 + '\n脱敏 ' + d.处数 + ' 处凭据形态串。' + (复用 ? '内容与既有副本全等⇒复用未重写。' : '') + '原板与纪要未动。\n下一步：把该副本交协测者；原件仍在团队目录。'
      }
    }
    // ---- 16. pond_leader_absence 队长缺位提醒（件9第二步·旁挂只读·零写入·丙案纯内存去重） ----
    // 定稿L34–37批620重裁：队长新增行＝【派单】行，或【回执】以裁断／认纠／校准／记功开头者（这两类只有大姐落）。
    // 批口径＝锚索引批号（只认锚头·项25），连续两批＝最近两个锚批号。复用件1底座禁重造，现板显式纳入（批621裁准）。
    // ★行→批归属：以行内批号为分界，无批号行归前方最近批号（裁断行常无批号）。局限：某批全部行皆无批号时会被归入前批。
    // ★去重丙案纯内存：同一最新批号本进程内只提醒一次；局限＝重启后会再提醒一次（大姐批628裁准）。
    const 队长行判 = l => /^【派单】/.test(l) || /^【回执】\s*(裁断|认纠|校准|记功)/.test(l)
    const 行批号 = l => { const m = l.match(/批(\d{3})/); return m ? Number(m[1]) : null }
    let 缺位已提醒 = null
    const leaderAbsence = {
      name: 'pond_leader_absence',
      description: '查队长（总指挥）是否连续两批没在任务板上新增派单或裁断类回执。只读不改任何文件。确实缺位会提醒用户一次，由用户决定是否换窗；插件不自动换窗也不搬板。',
      parameters: { type: 'object', properties: {}, required: [] },
      output: textOutput,
      execute: async () => {
        const check = requireIdentity()
        if (check.error) return check.error
        const team = loadTeam()
        if (team?.error) return team.error
        const 板绝 = path.resolve(team.taskBoardPath)
        const 板目 = path.dirname(板绝)
        const 锚路 = path.join(板目, '锚索引.md')
        const 锚文 = readText(锚路)
        if (锚文 === null) {
          // P2-013（rc.4）：锚索引缺失＝尚未积累锚，不是故障——降级为不打扰提示（本功能需两个锚批号）。
          return '🐟 未缺位（不打扰）：尚未积累锚——未生成 锚索引.md（' + 锚路 + '）。\n本功能需两个锚批号才能判「连续两批」；建团时生成锚索引、首次滚行归档后带出，之后可用。\n下一步：无需处理；有锚后再查即可。'
        }
        const 批序 = [...new Set([...锚文.matchAll(/【锚:\d{8}-\d{3}】\s*批(\d{3})/g)].map(m => Number(m[1])))].sort((a, b) => a - b)
        if (批序.length < 2) return '🐟 查不了：锚批号不足两个（现 ' + 批序.length + ' 个），无法判「连续两批」。\n下一步：等积累两批后再查。'
        const 近两 = 批序.slice(-2)
        // 复用件1底座（禁重造）＋现板显式纳入
        const 底 = 检索扫目录(板目, n => 检索纳入面.some(r => r.test(n)))
        const 件集 = [...底.纳.map(q => path.resolve(q)).filter(q => q !== 板绝).sort(), 板绝]
        const 计 = {}
        近两.forEach(b => { 计[b] = 0 })
        let 当前批 = null, 无批队长行 = 0, 扫件数 = 0
        for (const q of 件集) {
          const t = readText(q)
          if (t === null) continue
          扫件数++
          for (const l of t.split('\n')) {
            const b = 行批号(l)
            if (b !== null) 当前批 = b
            if (!队长行判(l)) continue
            if (b === null) 无批队长行++
            if (当前批 !== null && Object.prototype.hasOwnProperty.call(计, 当前批)) 计[当前批]++
          }
        }
        // 老键排除（批618补判据）：锁标假或带让渡标记者不算在册
        let 身份 = null
        try { 身份 = JSON.parse(readText(identityFile()) ?? 'null') } catch { 身份 = null }
        const 队长卡 = (team.members || []).find(m => m && m.canAssign === true)
        const 活键 = 身份 && typeof 身份 === "object" ? Object.entries(身份).filter(([, v]) => v && typeof v === "object" && v.locked !== false && !v.supersededBy) : []
        const 队长活键 = 队长卡 ? 活键.filter(([, v]) => v.memberId === 队长卡.memberId) : []
        const 缺位 = 计[近两[0]] === 0 && 计[近两[1]] === 0
        const 局限 = '\n口径与局限：批＝锚索引批号（只认锚头）；行→批以行内批号为分界，无批号行归前方最近批号（本批无批号队长行 ' + 无批队长行 + ' 条）；只落【指针】的批不计入队长活动；去重为同一进程内，重启后会再提醒一次。'
        const 面 = '\n最近两批队长新增行：批' + 近两[0] + '＝' + 计[近两[0]] + ' 条，批' + 近两[1] + '＝' + 计[近两[1]] + ' 条（扫 ' + 扫件数 + ' 件含归档片与现板）。\n队长在册活窗 ' + 队长活键.length + ' 扇（已排除锁标假与让渡老键）。'
        if (!缺位) return '✅ 队长在岗：最近两批均有新增行。' + 面 + 局限
        if (缺位已提醒 === 近两[1]) return '⚠️ 队长仍缺位（本进程内已提醒过，不重复打扰）。' + 面 + 局限
        缺位已提醒 = 近两[1]
        auditSafe('队长缺位提醒', '最近两批：' + 近两.join('／') + ' ｜ 队长行皆0 ｜ 在册活窗' + 队长活键.length)
        return '⚠️ 队长可能缺位：最近两批（批' + 近两[0] + '／批' + 近两[1] + '）任务板上都没有队长的派单或裁断类回执。\n下一步：请用户确认是否换一扇总指挥窗；插件不自动换窗、不搬板。' + 面 + 局限
      }
    }
    // ---- 17. pond_switch_team 切团（批10蓝图批6·G8）：总指挥专用。冷生效＋双审计＋缓存失效＋面板随切重置＋旧窗天然拒止。 ----
    const switchTeam = {
      name: 'pond_switch_team',
      description: '切团（总指挥）：把当前团切到另一已建团（写状态/当前团.json·本窗口即时生效）＋双审计（旧团账记切出·新团账记切入）＋团队缓存与身份缓存失效＋面板随切重置。切团为全局操作：其他窗口的成员工具会提示「你不在当前团」，切回后自动恢复（无需重启）。建团测试建议加 noSwitch 只建不切。',
      parameters: { type: 'object', properties: { teamName: { type: 'string', description: '目标团队名（须已建团·团队 JSON 含 teamTag）' }, confirm: { type: 'boolean', description: '批20·R6 无身份窗自救通道：本窗从未报到时传 true 表示用户明示同意切回（审计留痕「切团（无身份窗自救·用户明示）」）；有身份窗此参数不扩大权限（仍走总指挥判定）' } }, required: ['teamName'] },
      output: textOutput,
      execute: async ({ teamName, confirm }, exec) => {
        // 批20（29号·项6·R6）：死锁破除——切团后重启＝新会话键→全窗无身份→无窗能切回。无身份＋用户明示（confirm:true）＝自救放行。
        // 曾报到身份失效（成员被删/身份让渡）不算「从未报到」：仍走 requireIdentity 拒（防绕过删成员/让渡语义）。
        // 批20（29号·项5·R5）：面板调用（exec.viaPanel）＝用户操作面板＝用户明示，跳过窗口身份与总指挥判定（PANEL_CALLER 自带 canAssign）。
        const 自救 = confirm === true && !state.identity && !state.memberDeletedHint && !state.takeoverHint && !(exec && exec.viaPanel === true)
        const check = 自救 ? null : requireIdentity(exec)
        if (!自救) {
          if (check.error) return check.error
          const 经面板 = exec && exec.viaPanel === true
          const leader = leaderName()
          if (!经面板 && (!leader || check.identity.name !== leader)) {
            return '🐟 这个操作只有' + (leader ?? '总指挥') + '（总指挥）能用。你是「' + check.identity.name + '」。\n下一步：把切团事项报给' + (leader ?? '总指挥') + '，由她决定。'
          }
        }
        const 旧团 = 当前团取()
        const 新团 = String(teamName || '').trim()
        if (!新团) return '🐟 切团失败：没给目标团队名。\n下一步：先 pond_switch_team teamName=目标团名（先建好目标团）。'
        if (新团 === 旧团) return '🐟 切团失败：当前团已是「' + 旧团 + '」。\n下一步：目标团必须与当前团不同。'
        const 目标件 = path.join(teamsDir, 新团 + '.json')
        let 目标
        try { 目标 = JSON.parse(fs.readFileSync(目标件, 'utf8')) } catch { return '🐟 切团失败：目标团「' + 新团 + '」不存在（' + 目标件 + ' 读不到）。\n下一步：先建团再切。' }
        if (!目标 || typeof 目标.teamTag !== 'string' || !目标.teamTag.trim()) return '🐟 切团失败：目标团「' + 新团 + '」缺团标记 teamTag（无标记拒启）。\n下一步：给目标团队 JSON 补 teamTag 再切。'
        // 批20（29号·项3）：切入审计落目标团根——目标团团档 teamRoot 非空则用之；空＝无teamRoot团根即全局根（pondRoot·老团零迁移语义·与其自身审计日志落点一致）。
        const 目标根 = (typeof 目标.teamRoot === 'string' && 目标.teamRoot.trim()) ? path.resolve(目标.teamRoot) : path.resolve(pondRoot)
        const 审计动作 = 自救 ? '切团（无身份窗自救·用户明示）' : (exec && exec.viaPanel === true ? '切团（经面板·用户操作）' : '切团')
        // 双审计第一步：切入落新团账（显式目标团·此刻状态未切）。失败即阻断＝零痕（宁切不成不单边·鱼大批10终核裁③）。
        try { audit(审计动作, '切入：' + 旧团 + ' → ' + 新团, 新团, 目标根) } catch (e) { return '🐟 切团失败（切入审计未落·切团未发生）：' + (e?.message ?? String(e)) + '\n下一步：重试；反复失败报总指挥。' }
        // 双审计第二步：切出落旧团账（此刻 当前团取() 仍是旧团）
        try { audit(审计动作, '切出：' + 旧团 + ' → ' + 新团) } catch (e) { return '🐟 切团失败（切出审计未落·状态未切）：' + (e?.message ?? String(e)) + '\n下一步：报总指挥人工核对（新团账已有切入记录）。' }
        // 写当前团件（原子写·冷生效）
        const 件 = 当前团件()
        try {
          fs.mkdirSync(path.dirname(件), { recursive: true })
          const tmp = path.join(path.dirname(件), '.tmp-' + path.basename(件) + '-' + process.pid + '-' + Date.now())
          fs.writeFileSync(tmp, JSON.stringify({ activeTeam: 新团 }, null, 2), 'utf8')
          fs.renameSync(tmp, 件)
        } catch (e) { return '🐟 切团失败（当前团件未写成）：' + (e?.message ?? String(e)) + '\n下一步：重试；反复失败报总指挥。' }
        invalidateTeamCache()
        // 身份无缓存（loadIdentities 每次读盘·identityFile 随当前团取自动切换）＝旧窗天然失效
        // 面板随切重置：hints 清空（旧团提示不适用于新团）
        panelState = { identity: null, targetName: null, membership: null, restoreHint: null, lockRejectHint: null, memberDeletedHint: null, takeoverHint: null, saveRejectHint: null, teamHint: null, scanSkip: null }
        return '✅ 已切团：' + 旧团 + ' → ' + 新团 + '（本窗口即时生效·其他窗口切回后自动恢复·双审计已落两团账·面板已重置）' + (自救 ? '（无身份窗自救·用户明示·审计已留痕）' : '') + '。\n下一步：新团各窗口重新报到；旧团窗口身份按团隔离（切回原团自动恢复），需要时切回原团续跑（回切续跑：原团身份文件未动）。'
      }
    }
    // 批11（蓝图批7·P0-3 建团向导 MVP）：pond_create_team＝面板「创建第一个团队」按钮走后端（只经面板显式确认）。
    // 原子创建＋守卫（重名/非法名/墙根非空拒·空目录可建）＋零残留回滚＋切新团（当前团件进程内直写·与切团同特例）。
    const createTeam = {
      name: 'pond_create_team',
      description: '建团向导（面板「创建第一个团队」按钮走此工具·只经面板显式确认）：新建团队＝原子创建（围墙文件夹下任务板/会议室/状态/<团>＋团队 JSON＋任务板首行＋审计）＋切到新团。成员必填至少一位（首位任团长；窗口直调可省·自动含创建者）。守卫：重名/非法名/墙根非空拒（空目录可建）/不可写→拒绝且零残留。',
      parameters: { type: 'object', properties: {
        teamName: { type: 'string', description: '团队名（必填·唯一·不含 / \\ | ｜ .. 与首尾空格）' },
        wallPath: { type: 'string', description: '围墙文件夹（必填·新团数据根：任务板/会议室/状态落此；不存在则自动创建；已存在须为空目录否则拒）' },
        members: { type: 'array', description: '成员名列表（面板向导必填至少一位·首位任团长；窗口直调可省·留空自动含创建者）', items: { type: 'string' } },
        noSwitch: { type: 'boolean', description: '只建不切（true 时建团后不写当前团.json·不失效缓存·返回未切换话术；隔离测试/演示用，不误伤全团）' }
      }, required: ['teamName', 'wallPath'] },
      output: textOutput,
      execute: async ({ teamName, wallPath, members, noSwitch } = {}, override) => {
        // FP-06b：面板调用传 panelCaller（viaPanel override）；普通窗口调用 override 为官方执行上下文（无 viaPanel），行为不变
        const check = requireIdentity(override)
        if (check.error) return check.error
        const 名原 = String(teamName || '')
        const 名 = 名原.trim()
        if (名原 !== 名) return '🐟 建团失败：团队名首尾不能有空格。\n下一步：去掉首尾空格再建（或换不带首尾空格的团队名）。'
        const 面板态 = !!(check.identity && check.identity.viaPanel === true)
        // P1-012（rc.4）：建团是总指挥级操作——非面板直调须总指挥；面板向导＝用户亲自操作，保持可用。
        if (!面板态) {
          const 指挥 = requireLeader(override)
          if (指挥.error) return 指挥.error
        }
        const 成员表0 = Array.isArray(members) ? members.map(m => String(m).trim()).filter(Boolean) : []
        if (面板态 && 成员表0.length === 0) return '🐟 成员名必填：至少一位（首位任团长）。\n下一步：填成员名再建（面板建团·首位自动任团长·总指挥·逗号分隔）。'
        if (!名) return '🐟 建团失败：没给团队名。\n下一步：团队名必填（唯一·不含 / \\ | ｜ ..）。'
        if (/[/\\]/.test(名) || 名.includes('..') || 名.includes('｜') || 名.includes('|')) return '🐟 建团失败：团队名含非法字符（/ \\ | ｜ ..）。\n下一步：换个纯中文或字母数字团队名。'
        const 墙文 = String(wallPath || '').trim()
        if (!墙文) return '🐟 建团失败：没给围墙文件夹路径。\n下一步：第一步指定围墙文件夹＝新团数据根（任务板/会议室/状态落此），路径必填。'
        const 墙 = path.resolve(墙文)
        if (墙 === path.resolve(path.parse(墙).root) || 墙 === path.resolve('/')) return '🐟 建团失败：围墙文件夹指向系统根（' + 墙 + '）。\n下一步：指定具体目录。'
        // R1（P1-008）：teamsDir 空/相对路径时建团会把团队 JSON 写到 cwd——硬拒并指路（墙根正常仍走原校验）。
        if (!teamsDir || !path.isAbsolute(teamsDir)) {
          return '🐟 建团失败：插件配置的团队配置目录不可用（teamsDir=' + String(teamsDir || '(空)') + '·非绝对路径或未配）。\n下一步：在插件配置里把 pondRoot 设为绝对路径（默认 ~/Desktop/鱼塘 亦可显式写），重启 DSH 后再建团。'
        }
        const 团件 = path.join(teamsDir, 名 + '.json')
        if (fs.existsSync(团件)) return '🐟 建团失败：团队「' + 名 + '」已存在（' + 团件 + '）。\n下一步：换团队名。'
        const 已建 = []
        const 清 = () => { for (const p of 已建.slice().reverse()) { try { fs.rmSync(p, { recursive: true, force: true }) } catch { /* 尽力回滚 */ } } }
        try {
          if (fs.existsSync(墙)) {
            const st = fs.statSync(墙)
            if (!st.isDirectory()) return '🐟 建团失败：围墙路径已存在但不是目录（' + 墙 + '）。\n下一步：换路径。'
            if (fs.readdirSync(墙).length > 0) return '🐟 建团失败：围墙文件夹非空（' + 墙 + '）。\n下一步：指定空目录或新路径（向导自动创建）。'
          } else {
            fs.mkdirSync(墙, { recursive: true })
            已建.push(墙)
          }
          const 板目 = path.join(墙, '任务板')
          const 会目 = path.join(墙, '会议室')
          const 态目 = path.join(墙, '状态', 名)
          const 归目 = path.join(墙, '归档')
          for (const d of [板目, 会目, 态目, 归目]) { if (!fs.existsSync(d)) { fs.mkdirSync(d, { recursive: true }); 已建.push(d) } }
          const 身盘 = path.join(态目, '窗口身份.json')
          if (!fs.existsSync(身盘)) { fs.writeFileSync(身盘, '{}', 'utf8'); 已建.push(身盘) }
          const 创建者 = check.identity.name
          const 成员们 = 成员表0
          const 团长名 = 面板态 ? 成员们[0] : 创建者
          const 名单 = 面板态 ? [...new Set(成员们)] : [...new Set([创建者, ...成员们])]
          const 成员行 = 名单.map(n => ({ memberId: 'm-' + n + '-' + 名, name: n, role: n === 团长名 ? '团长·总指挥' : '成员', duty: '', canAssign: n === 团长名, prompt: '' }))
          const 板路 = path.join(板目, '任务板.md')
          // 批19（27v2 三.1）：建团团档记录 teamRoot＝墙根——团根取() 优先读此字段，新团各住各家；老团无字段回退 pondRoot 零迁移。
          const 团 = { teamName: 名, teamTag: '团-' + 名, teamRoot: 墙, taskBoardPath: 板路, workOrderPrefix: 'FP', meetingsDir: 会目, members: 成员行 }
          // P1-013（08.07 热修）：首装无「团队配置」目录时，写团件前先确保 teamsDir 存在（否则 ENOENT）；异常由外层回滚零残留
          fs.mkdirSync(teamsDir, { recursive: true })
          const tmp = path.join(teamsDir, '.tmp-' + 名 + '-' + process.pid + '-' + Date.now())
          fs.writeFileSync(tmp, JSON.stringify(团, null, 2), 'utf8')
          fs.renameSync(tmp, 团件)
          已建.push(团件)
          const 首行 = '【指针】团队「' + 名 + '」任务板已建（建团向导）——团队唯一账本。开工前先读板尾；新成员先报到。'
          fs.writeFileSync(板路, 首行 + '\n', 'utf8')
          已建.push(板路)
          if (noSwitch) {
            try { audit('建团', '建团向导（noSwitch·只建不切）：' + 名 + '→墙=' + 墙) } catch { /* 审计失败不阻断建团 */ }
            return '✅ 已建团：' + 名 + '（团队 JSON ' + 团件 + '·任务板 ' + 板路 + '·未切换·noSwitch）。\n下一步：需要切换时由总指挥用 pond_switch_team 切到「' + 名 + '」；当前团不受影响。'
          }
          const 件 = 当前团件()
          const t2 = path.join(path.dirname(件), '.tmp-' + path.basename(件) + '-' + process.pid + '-' + Date.now())
          fs.writeFileSync(t2, JSON.stringify({ activeTeam: 名 }, null, 2), 'utf8')
          fs.renameSync(t2, 件)
          invalidateTeamCache()
          panelState = { identity: null, targetName: null, membership: null, restoreHint: null, lockRejectHint: null, memberDeletedHint: null, takeoverHint: null, saveRejectHint: null, teamHint: null, scanSkip: null }
          try { audit('建团', '建团向导：' + 名 + '→墙=' + 墙) } catch { /* 审计失败不阻断建团 */ }
          return '✅ 已建团：' + 名 + '（团队 JSON ' + 团件 + '·任务板 ' + 板路 + '·已切到新团·面板随切重置）。\n下一步：新团各窗口重新报到；总指挥可立即派单（任务板首行已建）。'
        } catch (e) {
          清()
          return '🐟 建团失败（已回滚零残留）：' + (e?.message ?? String(e)) + '\n下一步：检查路径权限后重试。'
        }
      }
    }
    // 批22（10号·0.8.6 删除团）：删除团队工具——总指挥/面板专用·破坏性不可恢复。删前强制快照（teamsDir/删团快照/<团>-<时刻>/·tgz 以团根为根＋manifest 含 SHA 与成员表）＋写删团台账（第五要素「成员：」供删团判）；清团档＋团根八白名单目录；当前团/最后一团/无 confirm 拒；白名单外一律保留并提示；缓存全失效。
    const deleteTeam = {
      name: 'pond_delete_team',
      description: '删除一个团队（破坏性·不可恢复）：删前强制快照留档（teamsDir/删团快照/<团>-<时刻>/）＋写删团台账；清团档与团根白名单目录；当前团/最后一团拒绝；须 confirm:true（用户明示）；白名单外一律保留。',
      parameters: { type: 'object', properties: {
        teamName: { type: 'string', description: '要删除的团队名（必填）' },
        confirm: { type: 'boolean', description: '必须传 true（用户已明示确认删除·面板打字确认后也传 true）' },
        confirmName: { type: 'string', description: '批23（22号·F2）面板打字确认的团队名·服务端双校验（须===teamName）' }
      }, required: ['teamName', 'confirm'] },
      output: textOutput,
      execute: async (args, exec) => {
        try {
          const check = requireIdentity(exec)
          if (check.error) return check.error
          const 面板态 = !!(check.identity && check.identity.viaPanel === true)
          if (!面板态 && check.identity && check.identity.canAssign !== true) { const lname = leaderName(); return '🐟 只有' + lname + '（总指挥）能删除团队。\n下一步：报' + lname + '删除，或经面板（团队管理）操作。' }
          const 团名原 = String(args?.teamName ?? '')
          const 团名 = 团名原.trim()
          if (!团名) return '🐟 团队名必填：pond_delete_team(teamName, confirm:true)。'
          if (团名 === '当前团') return '🐟 团队名非法：当前团（该名与当前团指针件重名）。'
          if (args?.confirm !== true) return '🐟 删除团队须用户明示：confirm:true 才执行（零删除零快照）。\n下一步：确认后再传 confirm:true。'
          // 批23（22号·F2）：服务端双校验——confirm===true 且 confirmName 完整等于 teamName（面板打字确认防误删）
          if ((args?.confirmName ?? '') !== 团名) return '🐟 删除被拒：确认未完成（须完整输入团队名确认·confirmName===teamName）。零删除零快照。\n下一步：在面板输入框完整输入「' + 团名 + '」后再确认删除。'
          const 现团 = 当前团取()
          const 档绝 = path.join(path.resolve(teamsDir), 团名 + '.json')
          if (墙内校验真(档绝, path.resolve(teamsDir)) !== true) return '🐟 团队名非法：' + 团名 + '。'
          let 目标 = null
          try { 目标 = JSON.parse(fs.readFileSync(档绝, 'utf8')) } catch { return '🐟 团队不存在：' + 团名 + '（幂等·零副作用）。' }
          let 团数 = 0
          for (const f of fs.readdirSync(path.resolve(teamsDir))) { if (f.endsWith('.json') && f !== '当前团.json') 团数++ }
          if (团数 <= 1) return '🐟 不能删除最后一个团队：' + 团名 + '（最后一团必须保留·防全团清空）。\n下一步：先建新团再删。'
          if (团名 === 现团) return '🐟 不能删除当前团：' + 现团 + '。\n下一步：先切到其他团再删（当前团数据完好）。'
          const 目标根 = (typeof 目标.teamRoot === 'string' && 目标.teamRoot.trim()) ? path.resolve(目标.teamRoot) : path.resolve(pondRoot)
          const 时刻 = stamp().full
          const 时刻紧 = 时刻.replace(/[^\d]/g, '')
          const 快照目录 = path.join(path.resolve(teamsDir), '删团快照', 团名 + '-' + 时刻紧)
          let 成员表 = []
          // ① 快照（失败→删除中止·零删除）
          try {
            fs.mkdirSync(快照目录, { recursive: true })
            fs.copyFileSync(档绝, path.join(快照目录, 团名 + '.json'))
            const 目录清单 = []
            for (const 白 of 白名单目录) {
              const 白绝 = path.join(目标根, 白)
              if (fs.existsSync(白绝)) {
                const tgz = 白 + '.tgz'
                execSync('tar -czf ' + JSON.stringify(path.join(快照目录, tgz)) + ' -C ' + JSON.stringify(目标根) + ' ' + JSON.stringify(白), { stdio: 'ignore' })
                const sha = createHash('sha256').update(fs.readFileSync(path.join(快照目录, tgz))).digest('hex')
                目录清单.push({ 目录: 白, 文件: tgz, sha256: sha })
              }
            }
            成员表 = Array.isArray(目标.members) ? 目标.members.map(m => m?.memberId).filter(Boolean) : []
            fs.writeFileSync(path.join(快照目录, 'manifest.json'), JSON.stringify({
              团名, 时刻, 打包根: 目标根, 团档SHA256: createHash('sha256').update(fs.readFileSync(档绝)).digest('hex'), 目录清单, 成员表
            }, null, 2) + '\n')
          } catch (e) {
            return '🐟 删除中止：快照失败（' + (e?.message ?? String(e)) + '）——零删除。\n下一步：检查权限后重试。'
          }
          // ② 台账（第五要素「成员：」供删团判查窗）
          // 批23（21号·F3）：先取窗键后删状态——删状态目录前读 目标根/状态/<团>/窗口身份.json 的键集（header.id）并入台账「窗键：」段（供未报到窗判「团已删除」）。
          const 窗键集 = []
          try {
            const 身份文 = readText(path.join(目标根, '状态', 团名, '窗口身份.json'))
            if (身份文) 窗键集.push(...Object.keys(JSON.parse(身份文)))
          } catch { /* 身份件读不动＝无窗键可记（不阻断删团） */ }
          const 台账绝 = path.join(path.resolve(teamsDir), '删团台账.md')
          fs.appendFileSync(台账绝, '- ' + 时刻 + ' ｜ ' + 团名 + ' ｜ 操作者：' + (面板态 ? '用户（经面板）' : (check.identity?.name || '总指挥')) + ' ｜ 快照：' + 快照目录 + ' ｜ 成员：' + (成员表.join(',') || '无') + ' ｜ 窗键：' + (窗键集.join(',') || '无') + '\n')
          // ③ 删除（白名单目录逐个删·白名单外保留）
          let 删白 = 0
          for (const 白 of 白名单目录) {
            const 白绝 = path.join(目标根, 白)
            if (fs.existsSync(白绝)) { fs.rmSync(白绝, { recursive: true, force: true }); 删白++ }
          }
          try { fs.rmSync(档绝, { force: true }) } catch { /* 团档删除异常由外层 catch 报 */ }
          // ④ 缓存失效（loadTeam＋团根集）
          invalidateTeamCache()
          团根集缓存 = null; 团根集缓存刻 = 0
          // 批23（20号·F4）：删团审计补甲账（当前团账）——留痕四要素·audit 第四参缺省＝当前团取()＋团根取()
          audit('删除团队', '团名：' + 团名 + ' ｜ 快照：' + 快照目录 + ' ｜ 操作者：' + (面板态 ? '用户（经面板）' : (check.identity?.name || '总指挥')))
          // ⑤ 白名单外提示（未动清单）
          const 保留清单 = []
          try { for (const f of fs.readdirSync(目标根)) { if (!白名单目录.includes(f) && f !== '.DS_Store') 保留清单.push(f) } } catch { /* 根不可读＝不提示 */ }
          return '✅ 已删除团队：' + 团名 + '（白名单目录清 ' + 删白 + ' 个·快照 ' + 快照目录 + '·台账已记）' + (保留清单.length ? '\n⚠️ 白名单外保留（未动）：' + 保留清单.join('、') + '——人工确认后自行清理。' : '')
        } catch (e) {
          return '🐟 删除失败：' + (e?.message ?? String(e)) + '\n下一步：报总指挥核对（快照/台账已落则人工续清）。'
        }
      }
    }
    // F 统一错误处理：所有工具 execute 包 guard，异常转可读中文
    return [readBoard, claimTask, writeReceipt, assignTask, callMeeting, meetingRecord, meetingSummarize, meetingSpeak, resetIdentity, editTask, getOpeningPrompt, editMember, scanBoard, searchArchive, exportSanitized, leaderAbsence, switchTeam, createTeam, deleteTeam]
      .map(def => ({ ...def, execute: guard(def.execute) }))
  }
}