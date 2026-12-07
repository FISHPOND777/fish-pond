// ============ 鱼塘面板数据桥（FP-06b · Host 侧独立模块） ============
// 职责：给浏览器面板（client.js）提供两条 /api 路由——
//   GET  /api/pond-panel.data?team=X  只读数据（团队列表＋指定团配置/成员＋任务板工单＋窗口身份）
//   POST /api/pond-panel.action       编辑入口（复用自研 pond_ 工具 execute，身份用「用户（经面板）」override）
//
// 设计要点（全部经包内官方材料 0.2.2-rc.1 核实）：
//   ① 可选注入 connection：ctx.inject(['connection'], scope=>…) —— 服务就绪才注册路由，缺失静默降级，
//      绝不阻断插件 12 工具（与 index.js 里 timer 可选注入同款写法；官方 plugin-manager/plugin-market 同款）。
//   ② 路由注册走 scope.connection.fetch.register，返回 disposer 由 scope.effect 包裹，插件卸载自动清理。
//   ③ 路径必须 /api 前缀、单段点分命名（endpointFromPath 约束 [A-Za-z0-9_$.-]+，官方 liveshare.ownerCredential 同款）。
//   ④ 数据全只读：团队配置 JSON＋任务板.md＋状态/<团>/窗口身份.json；读任意团绕开 loadTeam 的 activeTeam 限制与缓存。
//   ⑤ 编辑只作用于 activeTeam（工具内部闭包常量）；面板看非活跃团时 editable:false，客户端禁用编辑，多团不串。
//   ⑥ 编辑复用工具逻辑：requireIdentity/requireLeader 加 viaPanel override，面板调用传 panelCaller 绕过窗口身份；
//      不传 override 时工具行为完全不变（原 12 工具回归不受影响）。
//   ⑦ 面板改派通知（B①② P0 修复）：edit_task 改派经面板调用时 agent=null，原先 sendMessage(null) 必抛＋漏 signal；
//      现 POST 路由给 panelCaller 补 request.signal（B①），工具内 caller=agent??callerForTarget(target) 逐目标取正确根窗口（B②），
//      面板改派也能真送达；仍失败由工具自身 try/catch 兜底提示「插件扫板也会补通知」，板已写入不丢单。
//   ⑧ 面板报到状态（E 乙 P1 修复·投票③乙）：GET 增 runtimeIdentities 字段＝在线已报到窗口运行期 overlay
//      （api.runtimeIdentities 只读 installed 内存·绝不写盘·句柄须在现查名单才算在线）；仅活跃团提供（跨团报到被拒）。
//      客户端据此＋落盘 identities 区分人话三态：已报到（本窗口）／已报到（小弟窗·重启自动认回）／离线／未报到。
//   ⑨ 接管痕透出＋未加载警示（P1-4＋P0-3·V3步3）：GET 增 hints 字段＝api.panelHints() 透出 panelState 六槽预览
//      （takeoverHint/restoreHint 等·只读；非活跃团 null·键仍在）；增 memberWarnings＝落盘身份与运行期名单差集
//      的 per-member 警示字段（老键 locked===false 或 supersededBy 存在＝接管痕文案·活键离线＝未加载警示文案）。
//      纯数据判定（非 UI 渲染行）——客户端 MemberCard 只读渲染警示子行，不新造状态机（复用五态链）。

import fs from 'node:fs'
import path from 'node:path'

// 面板调用方身份（override）：用户经面板操作，具备指挥权；viaPanel 标记供 requireIdentity 识别。
// 代码无法验证用户意志——面板是用户亲自操作的界面，此身份是面板编辑的承诺，全部操作记入审计日志。
const PANEL_CALLER = Object.freeze({
  name: '用户（经面板）',
  canAssign: true,
  memberId: '__panel__',
  viaPanel: true
})

// 允许的面板编辑动作 → 自研工具名映射（白名单，杜绝任意工具调用）
const ACTION_TOOLS = Object.freeze({
  edit_member: 'pond_edit_member',
  edit_task: 'pond_edit_task',
  get_opening_prompt: 'pond_get_opening_prompt',
  create_team: 'pond_create_team',
  // 批20（29号·项5·R5）：面板真切团入口——复用 pond_switch_team（PANEL_CALLER viaPanel＝用户操作面板＝用户明示·confirm 由面板二次确认后传 true）。
  switch_team: 'pond_switch_team',
  // 批22（10号·0.8.6 删除团）：面板删团入口——复用 pond_delete_team（打字确认后传 confirm:true·面板不可绕过 confirm）。
  delete_team: 'pond_delete_team'
})

function jsonResponse(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
  })
}

// 从工单块里预解析面板要用的字段（客户端免再解析）
function parseOrder(api, b) {
  const block = b.block
  const grab = (re) => { const m = block.match(re); return m ? m[1] : '' }
  return {
    id: b.id,
    title: block.split('\n')[0].split('｜').slice(2).join('｜').trim(),
    assignee: api.assigneeOf(block),
    status: api.orderStatus(block),
    closed: api.isClosed(block),
    content: grab(/^- 内容：(.*)$/m),
    claimer: grab(/^- 认领人：(.*)$/m),
    receipt: grab(/^- 回执：(.*)$/m),
    block
  }
}

// 读指定团的全套只读数据（绕开 loadTeam 的 activeTeam 限制与 10 秒缓存，直接读盘取最新）
function readTeamData(api, teamName) {
  const file = path.join(api.teamsDir, teamName + '.json')
  let team
  try {
    team = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (e) {
    return { error: '🐟 团队配置读取失败：' + (e?.message ?? String(e)) + '\n文件：' + file + '\n下一步：确认该文件存在且为合法 JSON（团队配置/<团名>.json），修正后点面板「刷新」重试。' }
  }
  const shapeError = api.validateTeam(team, file)
  if (shapeError) return { error: shapeError }

  // 任务板工单（板尾最新为准；读不到板不报错，标记 boardExists:false）
  // P2-010（rc2）：工单解析失败不连坐身份上下文——兜底为空清单并记 orderError（面板黄字），团队配置/身份照常。
  let orders = []
  let orderError = ''
  const boardRaw = api.readText(team.taskBoardPath)
  try {
    orders = boardRaw === null ? [] : api.allOrderBlocks(boardRaw).map(b => parseOrder(api, b))
  } catch (e) {
    orderError = '工单清单解析异常：' + (e?.message ?? String(e)) + '（身份上下文与团队配置仍可用）'
  }

  // 窗口身份（按团隔离：pondRoot/状态/<团>/窗口身份.json；读不到视为空）
  let identities = {}
  try {
    const idFile = path.join(api.pondRoot, '状态', teamName, '窗口身份.json')
    const raw = JSON.parse(fs.readFileSync(idFile, 'utf8'))
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) identities = raw
  } catch { /* 身份文件不存在/损坏：视为无人报到 */ }

  return { team, orders, identities, boardExists: boardRaw !== null, orderError }
}

// P0-3（FP-20261203-V3 步3）：落盘身份与运行期名单差集→per-member 警示字段（纯数据判定·非 UI 渲染行）。
// 口径与判据库「未加载警示」同串：成员键＝memberId 优先 name 兜底；差集＝落盘活键成员不在运行期名单。
// 老键（locked===false 或 supersededBy 存在）＝接管痕文案；活键离线＝未加载警示文案。键集合即判据4 差集。
function memberWarningsOf(identities, runtime) {
  const out = {}
  if (!identities || typeof identities !== 'object') return out
  const run = (runtime || []).filter(r => r && typeof r === 'object')
  for (const k of Object.keys(identities)) {
    const v = identities[k]
    if (!v || typeof v !== 'object') continue
    const key = v.memberId || v.name
    if (!key) continue
    if (v.locked === false || v.supersededBy) {
      out[key] = '身份已让给新窗（接管痕：' + (v.supersededBy ?? '未知新窗') + '）'
      continue
    }
    const online = run.some(r => (r.memberId && r.memberId === key) || (!r.memberId && r.name && r.name === key))
    if (!online) out[key] = '落盘身份在但窗口未在线（未加载警示）'
  }
  return out
}

/**
 * 注册面板数据桥。
 * @param ctx 插件上下文（apply 的 ctx）
 * @param api 内部闭包桥：{ pondRoot, teamsDir, activeTeam, allTeamNames, validateTeam, readText,
 *                         allOrderBlocks, assigneeOf, orderStatus, isClosed, leaderName, tools }
 *            tools 为 defineTools(null, panelState) 产出的工具表（已 guard 包裹），按工具名索引。
 */
export function registerPanelServer(ctx, api) {
  // 可选注入：connection 就绪才注册；缺失（如纯命令行运行时）回调不触发，面板不可用但 12 工具照常。
  ctx.inject(['connection'], (scope) => {
    // ---- GET 数据路由 ----
    scope.effect(() => scope.connection.fetch.register({
      path: '/api/pond-panel.data',
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: (request) => {
        try {
          const 运行时团 = typeof api.activeTeamGet === 'function' ? api.activeTeamGet() : ''
          const teams = api.allTeamNames()
          const url = new URL(request.url, 'http://dsh.internal')
          const requested = url.searchParams.get('team')
          // 只接受名单内的团名，防路径穿越；缺省/非法回退活跃团
          if (requested && !teams.includes(requested)) {
            return jsonResponse({ ok: false, error: '🐟 请求的团「' + requested + '」不存在（可能已被删除或改名）。\n下一步：点面板「刷新」重新取团队列表后再选。' }, 404)
          }
          if (teams.length === 0) {
            // R1（P1-008）：真无团＝给空态（ok:true＋empty:true），前端无团块才可渲染建团向导；不是错误。
            return jsonResponse({
              ok: true, empty: true, teams: [], activeTeam: 运行时团,
              configActiveTeam: api.configActiveTeam, staleConfig: 运行时团 !== api.configActiveTeam,
              team: '', teamName: '', members: [], taskBoardPath: '', orders: [], identities: {},
              runtimeIdentities: [], hints: null, memberWarnings: {}, pendingNotifications: [],
              archivedIdentities: [], archivedTargetNames: {}, archiveAware: false, boardExists: false,
              selfCheck: null, pending: { 态: '无团', 因: '尚未建团', 项: [] }, editable: false,
              leaderName: '',
              // #5（119）：面板渲染版本号——与 health 路由同口径读自身 package.json
              version: (typeof api.version === 'function' ? api.version() : '未知')
            })
          }
          const teamName = requested || 运行时团
          const data = readTeamData(api, teamName)
          if (data.error) {
            return jsonResponse({ ok: false, error: data.error, teams, activeTeam: 运行时团, team: teamName })
          }
          return jsonResponse({
            ok: true,
            teams,
            activeTeam: 运行时团,
            configActiveTeam: api.configActiveTeam,
            staleConfig: 运行时团 !== api.configActiveTeam,
            team: teamName,
            teamName: data.team.teamName || teamName,
            members: data.team.members,
            taskBoardPath: data.team.taskBoardPath,
            orders: data.orders,
            orderError: data.orderError || '',
            identities: data.identities,
            // E 乙（投票③乙·板 L1609）：在线已报到窗口运行期 overlay（只读 installed 内存·绝不写盘）。
            // 独立窗身份不落盘→只读 identities 会显「未报到」（用户困惑根因）；小弟窗关掉后落盘仍在→须区分在线/已报到。
            // 运行期身份只属活跃团（跨团报到被拒）；看非活跃团时给空名单，面板回退落盘口径。
            runtimeIdentities: (teamName === 运行时团 && typeof api.runtimeIdentities === 'function') ? api.runtimeIdentities() : [],
            // P1-4＋P0-3（V3步3）：hints＝panelState 六槽预览（仅活跃团·非活跃团 null 键仍在）＋
            //   memberWarnings＝落盘与运行期差集 per-member 警示字段（纯数据判定·客户端只读渲染）。
            hints: (teamName === 运行时团 && typeof api.panelHints === 'function') ? api.panelHints() : null,
            memberWarnings: (teamName === 运行时团 && typeof api.runtimeIdentities === 'function') ? memberWarningsOf(data.identities, api.runtimeIdentities()) : {},
            // P1-3（V3步4）：pendingNotifications＝通知三态账摘要（认领/回执/完工·排队中/已发送/发送失败；仅活跃团·非活跃团空数组键仍在）。
            // 只读内存账（绝不落盘·FP-11），最新在前；观测量供面板与考卷锚定。
            pendingNotifications: (teamName === 运行时团 && typeof api.通知账摘要 === 'function') ? api.通知账摘要() : [],
            // 归档退出团（加性3字段·仅活跃团·与 runtimeIdentities 同款闸）：
            //   archivedIdentities＝live 已归档窗运行期名单（谓词甲）；archivedTargetNames＝落盘离线路 roster name→id 映射（谓词乙·R3）；
            //   archiveAware＝workspaceRegistry 注入是否就绪（false→面板头部小字提示归档判定未启用·注入可见化）。
            archivedIdentities: (teamName === 运行时团 && typeof api.archivedIdentities === 'function') ? api.archivedIdentities() : [],
            archivedTargetNames: (teamName === 运行时团 && typeof api.archivedTargetNames === 'function') ? api.archivedTargetNames() : [],
            archiveAware: (teamName === 运行时团 && typeof api.archiveAware === 'function') ? api.archiveAware() : false,
            boardExists: data.boardExists,
            // 令011 7.3：最近一次运行时自检报告（只读·仅活跃团·与归档字段同款闸）。
            // 报告由 index 侧开机/批次交付/故障恢复时产出并落盘；这里不重跑自检，避免每次 GET 写盘。
            selfCheck: (teamName === 运行时团 && typeof api.selfCheck === 'function') ? api.selfCheck() : null,
            pending: (teamName === 运行时团 && typeof api.面板等你点头 === 'function') ? api.面板等你点头() : { 态: '未知', 因: '非当前团或取数未就绪', 项: [] },
            editable: teamName === 运行时团,
            leaderName: api.leaderName(),
            // #5（119）：面板渲染版本号——与 health 路由同口径读自身 package.json
            version: (typeof api.version === 'function' ? api.version() : '未知')
          })
        } catch (e) {
          return jsonResponse({ ok: false, error: '🐟 面板数据读取异常：' + (e?.message ?? String(e)) + '\n下一步：点面板「刷新」重试；若持续失败，确认插件已正常加载（窗口 pond_ 工具不受影响）。' }, 500)
        }
      }
    }), 'fish-pond: 面板数据路由 /api/pond-panel.data')

    // ---- GET 健康探针路由（P2-1：登录态自证挂载，不麻烦用户截图取证）----
    // 只读：挂载状态／版本／活跃团队名；不重跑自检、不写盘、不暴露敏感数据。
    // 鉴权语义（前置核结论·官方 0.2.2-rc.1 材料 dsh-client-connection 源码级证据）：
    //   fetch.register 路由不豁免鉴权——connection 层 admission（requestRejection）要求已认证 live Peer，
    //   路由 dispatch 也只放行 owner peer（非 owner 403）。未登录访问仍 401（鉴权先于路由，与 B6 观察一致），
    //   这是安全语义不改；探针价值＝GUI 已登录时一键自证挂载/版本/团队，B6 类门不再需要截图。
    scope.effect(() => scope.connection.fetch.register({
      path: '/api/pond-panel.health',
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: () => {
        try {
          const 运行时团 = typeof api.activeTeamGet === 'function' ? api.activeTeamGet() : ''
          const teams = api.allTeamNames()
          const version = typeof api.version === 'function' ? api.version() : '未知'
          return jsonResponse({ ok: true, mounted: true, version, teamName: 运行时团, teams })
        } catch (e) {
          return jsonResponse({ ok: false, mounted: false, error: '🐟 健康探针异常：' + (e?.message ?? String(e)) + '（口径：始终 200 JSON，ok:false 表示探针未就绪）' }, 200)
        }
      }
    }), 'fish-pond: 健康探针路由 /api/pond-panel.health')

    // ---- POST 编辑路由 ----
    scope.effect(() => scope.connection.fetch.register({
      path: '/api/pond-panel.action',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        try {
          let body
          try {
            body = await request.json()
          } catch {
            return jsonResponse({ ok: false, error: '🐟 面板操作请求体不是合法 JSON。\n下一步：点面板「刷新」重新加载后再试；若仍失败，重启 DSH 恢复面板。' }, 400)
          }
          const 运行时团 = typeof api.activeTeamGet === 'function' ? api.activeTeamGet() : ''
          // rc.3（P1-010 补）：动作先解析；切换/建团/删团是跨团动作（自身带目标团），豁免视图团校验。
          const action = body && body.action
          const args = (body && body.args && typeof body.args === 'object') ? body.args : {}
          const 跨团动作 = action === 'switch_team' || action === 'delete_team' || action === 'create_team'
          const 请求团 = body && body.team
          if (!跨团动作 && 请求团 && 请求团 !== 运行时团) {
            return jsonResponse({ ok: false, error: '🐟 当前面板视图是查看团「' + 请求团 + '」，运行时当前团是「' + 运行时团 + '」：非当前团视图只读，不能编辑。\n下一步：在面板顶部切回当前团（或点刷新）后再操作。' }, 409)
          }
          const toolName = ACTION_TOOLS[action]
          if (!toolName) {
            // N12 修复（FP-14）：话术两要素（发生了什么＋下一步），内部动作名不暴露给用户
            return jsonResponse({ ok: false, error: '🐟 未知面板操作。下一步：点「刷新」重新加载后再试。' }, 400)
          }
          const tool = api.tools && api.tools[toolName]
          if (!tool || typeof tool.execute !== 'function') {
            return jsonResponse({ ok: false, error: '🐟 工具不可用：' + toolName + '\n下一步：插件可能未完整加载，请重启 DSH 后重试；窗口内 pond_ 工具如常可用。' }, 500)
          }
          // 复用工具 execute：第二参传 panelCaller（viaPanel override），绕过窗口身份检查；
          // 工具内部 activeTeam 闭包决定编辑只作用活跃团（与面板 editable 闸一致）。
          // B①（P0 修复）：补 request.signal——官方 sendMessage 的 AbortSignal.any([request.signal,…]) 遇 undefined 必抛 TypeError；
          //   spread 保留 viaPanel/name/canAssign/memberId（requireIdentity override 仍识别）；signal 缺失时工具内再兜底新建控制器。
          const result = await tool.execute(args, { ...PANEL_CALLER, signal: request.signal })
          const text = String(result ?? '')
          // N1 修复（FP-14）：区分错误串/成功串，杜绝假成功（原先任何返回串一律 ok:true，
          // 错误被当 ✅ 展示、甚至被当开场提示词显示）。判别契约（经 index.js 返回路径逐一核实）：
          // 工具错误话术一律 🐟 开头且不含分隔线；唯一 🐟 开头的成功串是开场提示词（含 '──────────' 分隔线）。
          if (text.startsWith('🐟') && !text.includes('──────────')) {
            return jsonResponse({ ok: false, action, error: text })
          }
          return jsonResponse({ ok: true, action, result: text })
        } catch (e) {
          return jsonResponse({ ok: false, error: '🐟 面板操作异常：' + (e?.message ?? String(e)) + '\n下一步：点面板「刷新」重试；若持续失败，查看审计日志（状态/<团>/审计日志.md）定位原因。' }, 500)
        }
      }
    }), 'fish-pond: 面板操作路由 /api/pond-panel.action')
  })
}