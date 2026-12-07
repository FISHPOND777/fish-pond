// 🐟 鱼塘面板（fish-pond panel · FP-06b · 浏览器侧独立模块）
// 形态：React 组件＋slot 注入（conversation.session.header.actions），纯 JS＋React.createElement，无需编译。
// 绝不 HTML/iframe；绝不 require primitives（第三方插件禁令，practices.md L34-35）——定位/关闭全自写。
// 数据：fetch('api/pond-panel.data')（document-relative URL，与官方 client.browser.js L1221 同款）读只读数据；
//       fetch('api/pond-panel.action') POST 编辑，复用 Host 侧自研 pond_ 工具（panel-server.js 桥接）。
// 颜值硬验收：矩阵对齐——同排同宽同高顶对齐／卡内四区固定行高逐行同水平线／任务不足两行虚线占位补齐／
//       结构位📌徽章／hover 不位移。参照《面板预览-思维导图美化版.html》矩阵版（参照≠硬像素，硬标准是对齐）。
// 主题：--dsw-alias-* 令牌，夜塘/白昼双主题自动适配。
// 写法范本：decoration 模板 client.js＋官方 dsh-experimental-client-ui-agent-team/lib/client.js（只读核实）。

window.__ModuleLoader__.load({
  id: 'fish-pond-dsh',
  factory(require) {
    const React = require('react')
    const ReactDOM = require('react-dom')
    const h = React.createElement
    const { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo } = React

    // ============ FP-11：logo 资源（data URL 内嵌） ============
    // 为什么内嵌：本模块由宿主按 package.json exports["./client"] 直接加载，浏览器侧没有打包链，
    // 图片文件不会被打包/托管，`import './logo.png'` 或 `new URL(..., import.meta.url)` 都不可靠。
    // 两个尺寸是刻意分开的：顶栏/页脚显示 16px、触发按钮 14px，各用 2 倍图，缩小不糊。
    const FP_LOGO_48 = 'data:image/png;base64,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'
    const FP_LOGO_32 = 'data:image/png;base64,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'

    // ============ CSS（自写控件，只留主题令牌引用；fp- 前缀防冲突） ============
    const CSS = `
.fp-root{position:relative;display:inline-flex}
.fp-trigger{min-height:28px;color:var(--dsw-alias-label-tertiary);cursor:pointer;background:0 0;border:0;border-radius:6px;align-items:center;gap:5px;padding:3px 7px;font-size:12px;display:inline-flex;transition:color .12s}
.fp-trigger:focus-visible{color:var(--dsw-alias-label-primary);outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:1px}
@media (hover:hover){.fp-trigger:hover{color:var(--dsw-alias-label-primary)}}
.fp-triggerIcon{font-size:14px;line-height:1}
.fp-logoSm{width:14px;height:14px;object-fit:contain;display:block;flex:none}
.fp-panel{z-index:100;box-sizing:border-box;width:min(620px,100vw - 32px);max-height:min(760px,calc(100vh - 32px));--dsw-elevation-stroke-color:var(--dsw-alias-border-l1);--fp-font-title:"Songti SC","STSong","Noto Serif CJK SC","Source Han Serif SC",serif;--fp-font-body:"Kaiti SC","STKaiti","KaiTi","DFKai-SB",serif;box-shadow:var(--dsw-elevation-prominent);border:0;border-radius:12px;flex-direction:column;padding:0;display:flex;position:fixed;overflow:hidden;color:var(--dsw-alias-label-primary);font-size:13px;font-family:var(--fp-font-body);line-height:1.7}
.fp-panel:before{content:"";z-index:-1;background:var(--dsw-specific-menu);backdrop-filter:var(--dsw-menu-backdrop-filter);border-radius:12px;position:absolute;inset:0}
.fp-header{align-items:center;gap:8px;padding:12px 14px 8px;display:flex;border-bottom:1px solid var(--dsw-alias-border-l1);flex:none;flex-wrap:wrap}
.fp-health{padding:6px 14px;font-size:12px;line-height:1.5;border-bottom:1px solid var(--dsw-alias-border-l1);flex:none}
.fp-healthOk{color:var(--dsw-alias-text-l2)}
.fp-healthWarn{color:#b8860b}
.fp-healthBad{color:#c0392b;font-weight:600}
.fp-healthUnknown{color:var(--dsw-alias-text-l2)}
.fp-healthDetails{margin-top:4px}
.fp-healthDetails ul{margin:4px 0 0;padding-left:18px}
.fp-title{font-size:14px;font-weight:700;font-family:var(--fp-font-title);display:inline-flex;align-items:center;gap:6px;min-width:0}
.fp-logo{width:16px;height:16px;object-fit:contain;display:block;flex:none}
.fp-titleText{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.fp-teamSelect{margin-left:auto;max-width:160px;min-width:90px}
.fp-body{flex:auto;min-height:0;overflow-y:auto;overflow-x:hidden;padding:14px;scrollbar-gutter:stable}
.fp-iconBtn{cursor:pointer;background:0 0;border:0;border-radius:6px;color:var(--dsw-alias-label-tertiary);width:26px;height:26px;display:inline-flex;align-items:center;justify-content:center;font-size:14px;flex:none;transition:color .12s,background .12s}
.fp-iconBtn:hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}
.fp-section{margin:0 0 18px}
.fp-sectionTitle{font-size:13px;font-weight:700;font-family:var(--fp-font-title);color:var(--dsw-alias-label-primary);margin:0 0 10px;display:flex;align-items:center;gap:8px}
.fp-count{color:var(--dsw-alias-label-caption);font-size:12px;font-weight:400;font-variant-numeric:tabular-nums}
.fp-mindmap{display:flex;flex-direction:column;align-items:center}
.fp-master{display:inline-flex;align-items:center;gap:6px;padding:6px 16px;border-radius:20px;background:var(--dsw-alias-bg-layer-2);box-shadow:var(--dsw-elevation-stroke);--dsw-elevation-stroke-color:var(--dsw-alias-border-l2);font-size:13px;font-weight:700;font-family:var(--fp-font-title)}
.fp-trunk{width:2px;height:16px;background:var(--dsw-alias-border-l2);flex:none}
.fp-leadWrap{display:flex;justify-content:center;width:100%}
.fp-branch{height:2px;background:var(--dsw-alias-border-l2);width:calc(100% - 40px);margin:0 auto;flex:none}
.fp-matrix{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(220px,100%),1fr));gap:12px;width:100%;align-items:start;justify-content:center}
.fp-card{box-sizing:border-box;width:100%;min-width:0;height:242px;display:grid;grid-template-rows:24px 40px 22px 18px 1fr;gap:6px;padding:12px;border-radius:10px;background:var(--dsw-alias-bg-layer-2);box-shadow:var(--dsw-elevation-stroke);--dsw-elevation-stroke-color:var(--dsw-alias-border-l2);text-align:left;cursor:pointer;border:0;color:var(--dsw-alias-label-primary);font:inherit;transition:box-shadow .12s;overflow:hidden}
.fp-card:focus-visible{--dsw-elevation-stroke-color:var(--dsw-alias-border-l3);box-shadow:var(--dsw-elevation-panel);outline:none}
@media (hover:hover){.fp-card:hover{--dsw-elevation-stroke-color:var(--dsw-alias-border-l3);box-shadow:var(--dsw-elevation-panel)}}
.fp-cardLead{--dsw-elevation-stroke-color:color-mix(in srgb,var(--dsw-alias-state-business-primary) 45%,transparent);box-shadow:var(--dsw-elevation-stroke),inset 0 0 0 1px color-mix(in srgb,var(--dsw-alias-state-business-primary) 45%,transparent)}
.fp-cardName{display:flex;align-items:center;gap:6px;min-width:0;height:24px}
.fp-nameText{font-size:14px;font-weight:700;font-family:var(--fp-font-title);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0;flex:auto}
.fp-cardPromptBtn{flex:none;cursor:pointer;background:0 0;border:0;border-radius:5px;color:var(--dsw-alias-label-tertiary);width:22px;height:22px;display:inline-flex;align-items:center;justify-content:center;font-size:12px;padding:0;transition:color .12s,background .12s}
.fp-cardPromptBtn:hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}
.fp-cardPromptBtn:disabled{cursor:not-allowed;opacity:.4}
.fp-cardDuty{height:40px;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:20px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;word-break:break-word}
.fp-cardDutyEmpty{color:var(--dsw-alias-label-caption)}
.fp-cardBadges{display:flex;align-items:center;gap:6px;height:22px;overflow:hidden}
.fp-cardWarn{display:flex;align-items:center;height:18px;overflow:hidden;color:#b8860b;font-size:11px;white-space:nowrap;text-overflow:ellipsis;min-width:0}
.fp-cardWarnText{display:block;min-width:0;flex:1 1 auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fp-badge{display:inline-flex;align-items:center;gap:3px;padding:1px 7px;border-radius:10px;font-size:11px;line-height:18px;background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary);white-space:nowrap;flex:none}
.fp-badgeLead{background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 16%,transparent);color:var(--dsw-alias-state-business-primary);font-weight:600}
.fp-cardTasks{display:grid;grid-template-rows:1fr 1fr;gap:4px;min-height:0}
.fp-taskRow{display:flex;align-items:center;gap:5px;min-width:0;height:100%;padding:0 8px;border-radius:6px;background:var(--dsw-alias-bg-base);font-size:11px;color:var(--dsw-alias-label-secondary);cursor:pointer;border:0;font:inherit;text-align:left;transition:background .12s}
.fp-taskRow:hover{background:var(--dsw-alias-interactive-bg-hover)}
.fp-taskId{font-weight:600;color:var(--dsw-alias-label-primary);white-space:nowrap;flex:none;font-variant-numeric:tabular-nums}
.fp-taskTitle{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.fp-taskPlaceholder{display:flex;align-items:center;justify-content:center;height:100%;border:1px dashed var(--dsw-alias-border-l2);border-radius:6px;font-size:11px;color:var(--dsw-alias-label-secondary);background:0 0;cursor:default}
.fp-dot{width:8px;height:8px;border-radius:50%;flex:none;display:inline-block}
.fp-dotOn{background:var(--dsw-alias-state-business-primary);box-shadow:0 0 0 2px color-mix(in srgb,var(--dsw-alias-state-business-primary) 22%,transparent)}
.fp-dotOff{background:var(--dsw-alias-label-caption)}
.fp-statusText{font-size:11px;color:var(--dsw-alias-label-tertiary);white-space:nowrap;min-width:0;overflow:hidden;text-overflow:ellipsis;flex:0 1 auto}
.fp-toolbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:0 0 14px}
.fp-btn{cursor:pointer;border:0;border-radius:8px;padding:7px 14px;font-size:12px;font-weight:500;display:inline-flex;align-items:center;gap:5px;font:inherit;transition:background .12s,opacity .12s;background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);flex:none;white-space:nowrap}
.fp-btn:hover{background:var(--dsw-alias-border-l1)}
.fp-btn:disabled{cursor:not-allowed;opacity:.45}
.fp-btnPrimary{background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 62%,#000);color:#fff;box-shadow:0 1px 0 rgba(255,255,255,.16) inset,0 2px 5px rgba(0,0,0,.30)}
.fp-btnPrimary:hover{background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 85%,#000);box-shadow:0 1px 0 rgba(255,255,255,.12) inset,0 3px 7px rgba(0,0,0,.32)}
.fp-btnDanger{background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 14%,transparent);color:var(--dsw-alias-state-error-primary)}
.fp-btnDanger:hover{background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 24%,transparent)}
/* 批23（22号·F2）：删团两步自绘模态（去 window.prompt 依赖·DSH Web GUI 拦 prompt） */
.fp-dltMsk{position:fixed;inset:0;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;z-index:9999}
/* 批23（25号·F2-V）：主题变量显式兜底深底白字（对比度≥4.5:1）·变量缺失不再白底浅字 */
.fp-dltBox{background:var(--dsw-alias-bg-base,#1e2634);color:var(--dsw-alias-label-primary,#e8edf2);border-radius:8px;padding:16px;width:min(420px,90vw);box-shadow:0 8px 32px rgba(0,0,0,.25)}
.fp-dltBox h4{margin:0 0 8px;font-size:14px}
.fp-dltInp{width:100%;box-sizing:border-box;padding:8px;margin:4px 0 12px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-primary,#12181f);color:var(--dsw-alias-label-primary,#e8edf2)}
.fp-dltHint{font-size:12px;color:var(--dsw-alias-state-error-primary,#ff6b6b);margin:0 0 4px}
.fp-dltBtns{display:flex;justify-content:flex-end;gap:8px}
.fp-btnGhost{background:0 0;color:var(--dsw-alias-label-secondary)}
.fp-btnGhost:hover{background:var(--dsw-alias-interactive-bg-hover)}
.fp-orderList{display:flex;flex-direction:column;gap:7px}
.fp-order{box-sizing:border-box;width:100%;min-width:0;overflow:hidden;display:flex;align-items:center;gap:8px;padding:9px 12px;border-radius:9px;border:.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);cursor:pointer;transition:box-shadow .12s;border-left:3px solid var(--dsw-alias-border-l2)}
.fp-order:hover{box-shadow:var(--dsw-elevation-panel)}
.fp-orderOpen{border-left-color:var(--dsw-alias-state-business-primary)}
.fp-orderClosed{border-left-color:var(--dsw-alias-label-caption);opacity:.72}
.fp-orderId{font-weight:600;font-size:12px;white-space:nowrap;flex:none;font-variant-numeric:tabular-nums}
.fp-orderTitle{font-size:12px;color:var(--dsw-alias-label-secondary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0;flex:auto}
.fp-orderMeta{display:flex;align-items:center;gap:6px;flex:none;font-size:11px;color:var(--dsw-alias-label-tertiary)}
.fp-empty{color:var(--dsw-alias-label-tertiary);font-size:12px;padding:14px 4px;text-align:center}
/* 批11（蓝图批7·P0-3 建团向导 MVP）：无团空态块（按钮＋内联表单）——守 242px 矩阵不增行高（块内紧凑·表单展开不撑卡片）。 */
.fp-createTeam{border:1px solid var(--dsw-alias-border,#e5e0d5);border-left-width:3px;border-left-color:#b8860b;border-radius:6px;padding:8px 10px;margin:0 0 8px;background:var(--dsw-alias-bg-layer-2)}
.fp-ctRow{display:flex;flex-direction:column;gap:4px;margin:6px 0}
.fp-ctLabel{font-size:11px;color:var(--dsw-alias-label-secondary,#8a6d3b)}
.fp-ctInput{font-size:12px;padding:5px 7px;border:1px solid var(--dsw-alias-border,#e5e0d5);border-radius:4px;min-width:0;width:100%;box-sizing:border-box;background:var(--dsw-alias-bg,#fffdf7);color:var(--dsw-alias-text,#2c2a26)}
.fp-ctInputBad{border-color:#d93025;box-shadow:0 0 0 1px #d93025}
.fp-ctActions{display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-top:6px}
.fp-notice{display:flex;align-items:center;gap:7px;padding:9px 12px;border-radius:8px;font-size:12px;background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary);margin:0 0 12px}
.fp-error{display:flex;align-items:flex-start;gap:7px;padding:9px 12px;border-radius:8px;font-size:12px;background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 12%,transparent);color:var(--dsw-alias-state-error-primary);margin:0 0 12px;white-space:pre-wrap;word-break:break-word}
.fp-footer{flex:none;padding:8px 14px;border-top:1px solid var(--dsw-alias-border-l1);font-size:11px;color:var(--dsw-alias-label-caption);display:flex;align-items:center;gap:6px}
.fp-overlay{position:fixed;inset:0;z-index:200;background:color-mix(in srgb,#000 45%,transparent);display:flex;align-items:center;justify-content:center;padding:20px}
.fp-modal{box-sizing:border-box;width:min(480px,100%);max-height:calc(100vh - 40px);overflow-y:auto;background:var(--dsw-alias-bg-base,#1e2634);border-radius:12px;box-shadow:var(--dsw-elevation-prominent);--dsw-elevation-stroke-color:var(--dsw-alias-border-l1);padding:18px;display:flex;flex-direction:column;gap:12px;color:var(--dsw-alias-label-primary,#e8edf2)}
.fp-modalTitle{font-size:15px;font-weight:700;font-family:var(--fp-font-title);display:flex;align-items:center;gap:8px;margin:0}
.fp-modalSub{font-size:12px;color:var(--dsw-alias-label-tertiary);margin:-6px 0 0}
.fp-field{display:flex;flex-direction:column;gap:5px}
.fp-label{font-size:12px;font-weight:500;color:var(--dsw-alias-label-secondary)}
.fp-input,.fp-textarea,.fp-select{box-sizing:border-box;width:100%;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;padding:8px 10px;transition:border-color .12s}
.fp-input:focus,.fp-textarea:focus,.fp-select:focus{outline:none;border-color:var(--dsw-alias-state-business-primary)}
.fp-textarea{resize:vertical;min-height:64px;line-height:1.5}
.fp-modalActions{display:flex;align-items:center;gap:8px;justify-content:flex-end;margin-top:4px}
.fp-modalActions .fp-spacer{flex:auto}
.fp-promptBox{box-sizing:border-box;width:100%;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-2);padding:12px;font-size:12px;line-height:1.6;white-space:pre-wrap;word-break:break-word;max-height:320px;overflow-y:auto;color:var(--dsw-alias-label-primary);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;margin:0}
.fp-toast{position:fixed;left:50%;bottom:28px;transform:translateX(-50%);z-index:300;max-width:min(560px,calc(100vw - 40px));box-sizing:border-box;padding:11px 16px;border-radius:10px;background:var(--dsw-alias-bg-base);box-shadow:var(--dsw-elevation-prominent);--dsw-elevation-stroke-color:var(--dsw-alias-border-l2);font-size:12px;line-height:1.5;color:var(--dsw-alias-label-primary);white-space:pre-wrap;word-break:break-word;display:flex;align-items:flex-start;gap:8px}
.fp-toastOk{border-left:3px solid var(--dsw-alias-state-business-primary)}
.fp-toastErr{border-left:3px solid var(--dsw-alias-state-error-primary)}
.fp-spin{display:inline-block;width:14px;height:14px;border:2px solid var(--dsw-alias-border-l2);border-top-color:var(--dsw-alias-state-business-primary);border-radius:50%;animation:fp-rot .7s linear infinite;flex:none}
@keyframes fp-rot{to{transform:rotate(360deg)}}
.fp-hint{font-size:11px;color:var(--dsw-alias-label-caption);line-height:1.5}
.fp-titleCol{display:flex;flex-direction:column;min-width:0;gap:1px}
.fp-subtitle{font-size:11px;font-weight:400;color:var(--dsw-alias-label-tertiary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.fp-sectionHint{font-size:11px;color:var(--dsw-alias-label-tertiary);line-height:1.5;margin:-4px 0 10px}
.fp-masterHint{font-size:11px;color:var(--dsw-alias-label-tertiary);margin:4px 0 0;text-align:center}
.fp-fieldHint{font-size:11px;color:var(--dsw-alias-label-caption);line-height:1.5}
.fp-guide{display:flex;align-items:center;gap:8px;padding:8px 12px;border-radius:8px;font-size:12px;background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary);margin:0 0 12px}
.fp-guideText{flex:auto;min-width:0}
.fp-ov{border:1px solid var(--dsw-alias-border-l1);border-radius:8px;padding:8px 10px;margin:0 0 12px;display:flex;flex-direction:column;gap:6px}
.fp-ov .fp-health{padding:0;border:0}
.fp-ovHead{display:flex;align-items:baseline;gap:8px;font-size:12px;font-weight:700;font-family:var(--fp-font-title)}
.fp-ovToggle{margin-left:auto;cursor:pointer;border:0;background:0 0;padding:0 4px;font-size:11px;color:var(--dsw-alias-label-caption);flex:none}
.fp-ovSrc{font-size:11px;font-weight:400;color:var(--dsw-alias-label-caption)}
.fp-ovZone{display:flex;flex-direction:column;gap:2px}
.fp-ovZoneTitle{font-size:12px;color:var(--dsw-alias-label-secondary)}
.fp-ovLine{font-size:12px;line-height:1.6;color:var(--dsw-alias-label-primary);word-break:break-word}
.fp-ovFoot{font-size:11px;line-height:1.5;color:var(--dsw-alias-label-caption)}
.fp-ovSkip{font-size:11px;line-height:1.5;color:var(--dsw-alias-label-caption);margin-top:4px}
.fp-ovGrid{display:grid;grid-template-columns:1fr;gap:10px}
.fp-ovCard{box-sizing:border-box;min-width:0;overflow:hidden;display:flex;flex-direction:column;gap:6px;padding:10px 12px;border:1px solid var(--dsw-alias-border-l1);border-left-width:3px;border-radius:9px;background:var(--dsw-alias-bg-layer-2)}
.fp-ovCardTitle{font-family:var(--fp-font-title);font-weight:700;font-size:14px;line-height:1.4}
.fp-ovCardBody{font-family:var(--fp-font-body);font-weight:400;font-size:13px;line-height:1.7;color:var(--dsw-alias-label-primary);word-break:break-word;min-width:0;overflow-y:auto}
.fp-ovCardOk{border-left-color:var(--dsw-alias-state-business-primary)}
.fp-ovCardWarn{border-left-color:#b8860b}
.fp-ovCardBad{border-left-color:#c0392b}
.fp-ovCardUnknown{border-left-color:var(--dsw-alias-label-caption)}
`
    const CSS_TAG_ID = 'fish-pond-dsh/panel.css'
    if (typeof document !== 'undefined' && document.querySelector('style[data-plugin-css=' + JSON.stringify(CSS_TAG_ID) + ']') === null) {
      const tag = document.createElement('style')
      tag.dataset.plugin = 'fish-pond-dsh'
      tag.dataset.pluginCss = CSS_TAG_ID
      tag.textContent = CSS
      document.head.appendChild(tag)
    }

    // ============ 文案（locale 字典，slot locale:NS → props.t；纯中文锁法：zh/en 值一致全中文） ============
    const NS = 'fish-pond-panel'
    const zh = {
      trigger: '鱼塘',
      title: '鱼塘指挥台',
      subtitle: '看团队、派任务、追进度——点成员卡改资料，点工单改任务。',
      refresh: '刷新',
      refreshHint: '重新读一遍最新数据',
      close: '关闭',
      team: '团队',
      teamStarHint: '★＝当前干活的团',
      mindmap: '团队成员',
      mindmapHint: '点卡片编辑这位成员；点 📋 取她的开场提示词。圆点亮＝在线已报到（归档或删除会灭·取消归档自动归队）。',
      master: '用户',
      masterHint: '用户拍板 → 总指挥派单 → 成员们干活',
      leader: '总指挥',
      noLeader: '还没有总指挥。下一步：在团队配置文件里给一位成员设派单权（canAssign: true）。',
      members: '成员矩阵',
      memberCount: '{n} 位',
      dutyEmpty: '还没写职责，点卡片补一句',
      checkedIn: '已报到',
      // E 乙（投票③乙·板 L1609/L1687）：在线已报到人话三态＋离线态（纯中文锁 en={...zh} 自动继承）。
      // 判据原文：已报到（本窗口）＝独立窗在线／已报到（小弟窗·重启自动认回）＝小弟窗在线；
      // 窗关掉不许仍显已报到：小弟窗离线＝落盘还在但灰（offlineSub）·独立窗离线＝回未报到（身份不落盘）。
      checkedInIndependent: '已报到（本窗口）',
      checkedInIndependentHint: '她正在一个单独窗口里报到干活；这种窗口的身份不保存，重启后要重新报到',
      checkedInSub: '已报到（小弟窗·重启自动认回）',
      checkedInSubHint: '她在小弟窗里在线报到；小弟窗的身份会保存，重启后自动认回',
      offlineSub: '离线（小弟窗·重开自动认回）',
      offlineSubHint: '小弟窗的身份还保存着，但窗口现在关掉了；重开窗口会自动认回，不是未报到',
      notCheckedIn: '未报到',
      notCheckedInHint: '还没在窗口说「名字＋报到」；报到后才能接任务',
      // 归档退出团（设计变更甲·补充令）：归档＝暂停成员活动（算退出团）·取消归档即归队·不需重新报到。
      // 新态插在在线判定后、offlineSub 前（statusKey 链 4→5）；live 归档窗经 archivedIdentities、重启后离线归档落盘窗经 archivedTargetNames 两路归入。
      archivedOffline: '离线（已归档）',
      archivedOfflineHint: '窗口被用户归档＝暂停成员活动（算退出团）；取消归档即归队·不需重新报到',
      archiveAwareOff: '归档判定未启用（缺归档服务）',
      archiveAwareOffHint: '本机未提供归档服务（workspaceRegistry）：已归档的窗口暂按在线处理；服务就绪后自动生效，点 ⟳ 可重试。',
      windows: '{n} 窗',
      windowsHint: '她当前在 {n} 个窗口在线报到（接续新窗口是允许的）',
      leadBadge: '📌 总指挥',
      noOtherTask: '还没派任务，派单后显示',
      taskboard: '任务板',
      taskboardHint: '团队的账本：派了哪些活、谁在干、干完没。点工单可编辑或改派。',
      orderCount: '{n} 单',
      noOrders: '还没有任务。总指挥说声「派单」派一个，这里马上出现。',
      noBoard: '任务板文件没找到。下一步：检查团队配置里的任务板文件路径（taskBoardPath）是不是指对了地方。',
      createTeam: '创建第一个团队',
      createTeamHint: '还没有团队。点「创建第一个团队」：填团队名＋指定围墙文件夹（团队数据都放这里），成员至少填一位（第一位自动任团长）。',
      ctName: '团队名（必填·唯一）',
      ctPath: '围墙文件夹（必填·新团数据根）',
      ctMembers: '成员名（必填·逗号分隔·首位任团长）',
      ctRecommend: '推荐位置',
      ctRecommendConfirm: '确定用推荐位置吗？将填入一个中性建议路径（不指向默认池）。',
      ctSubmit: '创建团队',
      ctBusy: '创建中…',
      ctPlaceholderName: '例如：鱼塘插件开发团',
      ctPlaceholderPath: '例如：/Users/你的名字/Documents/鱼塘/团队一',
      ctPlaceholderMembers: '例如：鱼三、鱼四（必填·至少一位）',
      switchTeamShort: '切团',
      switchTeamHint: '把当前干活的团切到所选团（全局生效·需二次确认）。',
      switchTeamConfirm: '确定把当前团切到「{n}」吗？这是用户级操作：全插件切到新团，其他窗口按新团校验身份；目标团已存在才会成功。',
      switchTeamBusy: '切团中…',
      // 批22（10号·0.8.6 删除团）：面板删团按钮＋二次确认（警示＋打字确认）＋busy 文案
      deleteTeamShort: '删除团',
      deleteTeamHint: '删除所选团队（破坏性·不可恢复·删前自动快照留档）。',
      deleteTeamWarn: '⚠️ 删团不可逆：确定删除「{n}」吗？将删前自动快照留档（删团快照目录）并写删团台账；当前团/最后一团不能删。',
      deleteTeamInput: '请输入团名',
      deleteTeamBusy: '删除中…',
      // 批23（22号·F2）：自绘模态两步（去 window.prompt 依赖）
      dltStep: '删除后无法恢复。请在下方完整输入团队名以确认：',
      dltCancel: '取消',
      dltOk: '确认删除',
      orderHint: '点这条可以编辑任务或改派给别人',
      addMember: '＋ 加成员',
      addMemberHint: '加完让她在新窗口第一句说「名字＋报到」即可开工',
      editMember: '编辑身份卡',
      removeMember: '移除成员',
      openingPrompt: '开场提示词',
      openingPromptHint: '取她的开场提示词：复制到新窗口发送，她就能接着干',
      editTask: '编辑工单',
      loading: '加载中…',
      loadFail: '数据没读出来。下一步：点「重试」；还不行就重启 DSH。',
      unavailable: '面板暂时没连上数据。下一步：点「重试」；还不行请在 DSH 团队窗口里打开面板（其他聊天窗够不到面板数据）。窗口里照常说话干活，不受影响。也可以直接在团队窗口里问总指挥「现在谁在做什么、哪里坏了、哪些等我点头」，或打开任务板文件自己看。',
      retry: '重试',
      readonlyHint: '现在看的是「{team}」（只能看、不能改）。要编辑请切回当前干活的团「{active}」。',
      editableHint: '改动都会自动记录（审计日志），随时能查。',
      footerHint: '所有任务都存在这个文件里：',
      firstOpenGuide: '第一次用？先看 README 快速上手',
      save: '保存',
      cancel: '取消',
      copy: '一键复制',
      copied: '已复制到剪贴板',
      copyFail: '复制失败，请手动选择文本复制',
      confirm: '确认',
      fieldName: '名字',
      fieldRole: '角色',
      // rc.5（批27 清零）：成员卡权限徽章文案
      permLeader: '总指挥',
      permMember: '成员',
      permHint: '权限徽章＝派单权（canAssign）：总指挥可派单/开会/验收；该权限不可在面板修改',
      permNote: '派单权（canAssign）不可在面板修改：由总指挥按团队需要分配；成员卡上的徽章只读展示。',
      fieldDuty: '职责',
      fieldPrompt: '工作守则',
      fieldPromptHint: '写给她的工作要求，比如「说话一律中文」「干完写回执」',
      fieldOpening: '自定义开场提示词（留空＝插件按她的资料＋当前任务自动写）',
      fieldNamePh: '如：队员甲（报到时说的名字）',
      fieldRolePh: '如：测试工程师',
      fieldDutyPh: '一句话职责',
      fieldPromptPh: '如：说话一律中文；干完写回执（可选）',
      fieldOpeningPh: '留空则由成员卡＋当前任务自动组装',
      addMemberTitle: '新增成员',
      addMemberSub: '系统会自动给她一个唯一编号（memberId）。加完后让她在新窗口第一句说「名字＋报到」就能开工。',
      editMemberTitle: '编辑身份卡 · {name}',
      editMemberSub: '保存后马上生效，不用重启；改名不影响她已报到的身份。编号（memberId）和指挥权不能改。',
      removeTitle: '移除成员 · {name}',
      removeWarn: '移除后她的报到身份失效（相关窗口须用户重置）；她手上没干完的任务要改派给别人。即时生效、没有撤销；身份卡会记入审计日志，误删能找回。',
      removeLeadWarn: '总指挥是结构位，不能移除（移除会断派单/开会/验收线）。如确要换总指挥，请用户直接改配置文件。',
      removeLastWarn: '团队至少要有一位成员，不能移除最后一位。',
      taskTitle: '工单标题',
      taskAssignee: '派给谁',
      taskContent: '内容',
      taskStatus: '状态',
      taskDelete: '删除工单',
      taskDeleteWarn: '删除后不能撤销（原内容存档在审计日志，可人工找回）。如果已派给某人，务必告诉她取消了。',
      editTaskTitle: '编辑工单 · {id}',
      editTaskSub: '改完点保存立即生效；改派会自动通知新接手的人。',
      unassigned: '未派单',
      // N5/N6（FP-14）：改派语义提示＋旧派单人标注（纯中文锁 en={...zh} 自动继承）
      reassignHint: '改派只能换人、不能清空：要取消派单请删除工单，或改派给其他成员。',
      staleAssignee: '{name}（已离队/旧名）',
      promptTitle: '开场提示词 · {name}',
      promptSub: '点「一键复制」，粘贴到新窗口发送，她就能接着干（第一行是报到口令，别删）。',
      promptLoading: '正在生成开场提示词…',
      statusPending: '⏳ 进行中',
      statusDone: '✅ 已完成',
      statusFail: '❌ 失败',
      statusBlocked: '⚠️ 受阻',
      busy: '处理中…',
      actionFail: '操作失败',
      // 件8 三区速览：首屏答三问（谁在做什么／哪里坏了／哪些等你点头），纯展示不写任何文件
      countUnknown: '未知',
      ovTitle: '一眼看三件事',
      ovWho: '谁在做什么',
      ovBroken: '哪里坏了',
      ovPending: '哪些等你点头',
      ovSource: '数据来自另设的只读查看，不改账本',
      ovWhoUnknown: '未知：成员名单没读到。下一步：点 ⟳ 重新读一遍；还不行就看团队配置文件里的成员表。',
      ovWhoEmpty: '现在没有成员。下一步：点下面「＋ 加成员」先加一位。',
      ovWhoIdle: '{name}：手上没活。下一步：点下面的工单派给她。',
      ovSolo: '单人用不到团队插件：团队里只有一位成员。下一步：点下面「＋ 加成员」拉满至少两位；或把活跃团队切到真有多人的那个。',
      ovWhoBusy: '{name}：在做 {id}「{title}」→ 点下面这条工单可改内容或改派',
      ovWhoBusyMore: '{name}：在做 {n} 件，头一件是 {id}「{title}」→ 点下面这条工单可改内容或改派',
      ovBrokenUnknown: '未知：还没拿到检查报告，不能当作没问题。下一步：点 ⟳ 重新读一遍；仍未知就在团队窗口里让总指挥跑一次检查。',
      ovBrokenNone: '没发现坏的地方（查了 {n} 项）→ 要复查请在团队窗口里让总指挥再跑一次检查',
      ovBrokenItem: '{name}：{state} → 下一步：{advice}',
      ovBrokenAdviceFallback: '看本区结论行与下列各项',
      ovBrokenTail: '　→ 逐项见本区下列各行',
      ovBrokenNoBoard: '任务板文件没找到 → 下一步：核对团队配置里的任务板路径（taskBoardPath）',
      ovPendingUnknown: '未知：{reason}。下一步：点 ⟳ 重新读一遍；仍未知就直接打开任务板文件自己看。',
      ovPendingNone: '暂无等你点头的事',
      ovPendingNoneHint: '下一步：这一区不用管；有新的事等你定，会自动出现在这里。',
      ovPendingCount: '{n} 件等你点头',
      ovPendingItem: '{summary} → 看原文：{pointer}',
      ovNoProxy: '这些事只有你能定，插件不替你拍板。下一步：打开任务板，在那一行下面写你的决定。',
      ovFallback: '面板打不开时还有两条路：一是在团队窗口里直接问总指挥「现在谁在做什么、哪里坏了、哪些等我点头」；二是直接打开任务板文件自己看。'
    }
    // 纯中文锁法（2026-11-13 拍板）：en 字典不删、值全换中文（与 zh 完全一致），
    // 宿主无论选 zh 还是 en 都显示中文；跟随宿主语言的注册机制不动（ctx.locale.register(NS,{zh,en})＋slot locale:NS）。
    const en = { ...zh }

    // ============ 数据层（document-relative URL，与官方 client.browser.js L1221 同款） ============
    async function fetchData(team) {
      const qs = team ? '?team=' + encodeURIComponent(team) : ''
      const res = await fetch('api/pond-panel.data' + qs, { method: 'GET', headers: { accept: 'application/json' } })
      if (!res.ok) throw new Error('HTTP ' + res.status)
      return await res.json()
    }
    async function postAction(action, args, team) {
      const res = await fetch('api/pond-panel.action', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action, args, team: team || '' })
      })
      const data = await res.json().catch(() => null)
      if (!data) throw new Error('HTTP ' + res.status)
      return data
    }
    async function copyText(text) {
      try {
        if (navigator.clipboard && window.isSecureContext) {
          await navigator.clipboard.writeText(text)
          return true
        }
      } catch { /* 回退 */ }
      try {
        const ta = document.createElement('textarea')
        ta.value = text
        ta.style.position = 'fixed'
        ta.style.opacity = '0'
        document.body.appendChild(ta)
        ta.focus()
        ta.select()
        const ok = document.execCommand('copy')
        document.body.removeChild(ta)
        return ok
      } catch { return false }
    }
    // 从工具返回里提取分隔线内的开场提示词正文（供一键复制粘贴到新窗口）
    function extractPrompt(result) {
      const parts = String(result).split('──────────')
      if (parts.length >= 3) return parts[1].trim()
      return String(result).trim()
    }
    function fmt(template, vars) {
      return String(template).replace(/\{(\w+)\}/g, (_, k) => (vars && vars[k] != null ? vars[k] : ''))
    }

    // 首开一行引导（#47 第八节）：面板首开显示一行「第一次用？先看 README 快速上手」＋关闭按钮，
    // localStorage 记关闭状态、刷新/重开不再重复弹；不放长教程（保矩阵首屏）。宿主限制存储时降级为仅本次会话隐藏。
    // 诚实边界：组件级用 localStorage mock 测逻辑；宿主层真实 localStorage 待真机协测（不拿组件级冒充宿主级）。
    const GUIDE_KEY = 'fish-pond-panel-guide-dismissed'
    function guideDismissed() {
      try { return typeof localStorage !== 'undefined' && localStorage.getItem(GUIDE_KEY) === '1' } catch { return false }
    }
    function markGuideDismissed() {
      try { if (typeof localStorage !== 'undefined') localStorage.setItem(GUIDE_KEY, '1') } catch { /* 宿主限制存储：忽略，仅本次会话隐藏 */ }
    }

    // ============ 自写定位（替代 primitives.useAnchoredPosition，第三方禁 require primitives） ============
    function useAnchoredPosition({ open, anchorRef, panelRef, gap = 6, margin = 16, topSafe = 40 }) {
      const MIN_USABLE_H = 120 // 最小可用高度（header≈50＋footer≈30＋内容≈40）：低于此值向上翻会压扁不可见→回退向下开
      const [pos, setPos] = useState(null)
      useLayoutEffect(() => {
        if (!open) { setPos(null); return }
        // 防闪烁：闭包记忆面板自然高度＋上次输出（effect 生命周期内持久·重开重置·不依赖额外 hook）。
        let naturalH = 0
        let lastPos = null
        const compute = () => {
          const anchor = anchorRef.current
          const panel = panelRef.current
          if (!anchor || !panel) return
          const ar = anchor.getBoundingClientRect()
          const pr = panel.getBoundingClientRect()
          const vw = window.innerWidth
          const vh = window.innerHeight
          // 自然高度采样：仅在面板未被向上翻 maxHeight 压缩时更新（lastPos 空或 maxHeight=null）。
          // 向上翻把 maxHeight 写进 inline style 会压小 pr.height；判定若仍用 pr.height，会
          // 「向下开放得下↔放不下」来回翻转→面板高度/顶高频振荡＝闪烁。故判定改用记忆的自然高度。
          if (lastPos === null || lastPos.maxHeight === null) naturalH = pr.height
          const H = naturalH || pr.height
          let top = ar.bottom + gap
          let maxHeight = null
          if (top + H > vh - margin) {
            const availUp = Math.max(0, ar.top - gap - topSafe)
            if (availUp >= MIN_USABLE_H) {
              // 向上翻：顶部安全留白避开宿主标题栏控制区（红黄绿）；可用高度同步收进防底部出血。
              // maxHeight 只依赖 ar.top/gap/topSafe/vh（锚点＋视口）；判定用 naturalH 不受压缩反馈→收敛无振荡；向下开分支不动。
              maxHeight = Math.min(availUp, Math.min(760, vh - 32)) // 与 CSS .fp-panel max-height:min(760px,calc(100vh - 32px)) 口径同步
              top = Math.max(topSafe, ar.top - gap - Math.min(pr.height, maxHeight))
            } else {
              // 向上可用高度不足（锚点落头部窄带）：确定性回退向下开＋钳底（不压扁·底部不溢出·零振荡）。
              maxHeight = Math.min(Math.max(0, vh - margin - top), Math.min(760, vh - 32))
            }
          }
          let left = ar.right - pr.width
          if (left < margin) left = margin
          if (left + pr.width > vw - margin) left = Math.max(margin, vw - margin - pr.width)
          const next = { left: Math.round(left), top: Math.round(top), maxHeight: maxHeight === null ? null : Math.round(maxHeight) }
          // 等值比较：值未变不 setPos（防 RO 高频回调下无谓重渲染）；值变才更新记忆＋输出。
          if (lastPos === null || lastPos.left !== next.left || lastPos.top !== next.top || lastPos.maxHeight !== next.maxHeight) {
            lastPos = next
            setPos(next)
          }
        }
        compute()
        let ro = null
        if (typeof ResizeObserver !== 'undefined' && panelRef.current) {
          ro = new ResizeObserver(compute)
          ro.observe(panelRef.current)
        }
        window.addEventListener('resize', compute)
        window.addEventListener('scroll', compute, true)
        return () => {
          if (ro) ro.disconnect()
          window.removeEventListener('resize', compute)
          window.removeEventListener('scroll', compute, true)
        }
      }, [open, anchorRef, panelRef, gap, margin, topSafe])
      return pos
    }

    // ============ 自写外部点击关闭（替代 primitives.useDismissOnOutsidePointer） ============
    function useDismissOnOutsidePointer(rootRef, open, onClose, panelRef) {
      useEffect(() => {
        if (!open) return
        const handler = (e) => {
          const target = e.target
          if (rootRef.current && rootRef.current.contains(target)) return
          if (panelRef.current && panelRef.current.contains(target)) return
          onClose()
        }
        document.addEventListener('pointerdown', handler)
        return () => document.removeEventListener('pointerdown', handler)
      }, [open, rootRef, panelRef, onClose])
    }

    // ============ 小组件 ============
    function Dot({ on }) {
      return h('span', { className: 'fp-dot ' + (on ? 'fp-dotOn' : 'fp-dotOff'), 'aria-hidden': true })
    }

    // 成员卡五区固定行高：名字行(24)·职责(40)·徽章(22)·警示(18)·任务区(1fr 两行)。
    // 矩阵对齐硬标准：同排同宽同高顶对齐（grid＋固定卡高），逐行同水平线（固定 grid-template-rows），
    // 任务不足两行虚线占位「暂无其他任务」补齐，结构位📌徽章，hover 只改阴影不位移。
    function MemberCard({ member, orders, identities, runtimeIdentities, archivedIdentities, archivedTargetNames, memberWarnings, isLead, editable, t, onEdit, onPrompt, onTask }) {
      // 落盘窗口数（窗口身份.json）：小弟窗身份会落盘·独立窗绝不落盘（FP-11）。仅用于「离线但落盘还在」判定。
      const persisted = useMemo(() => {
        let n = 0
        for (const info of Object.values(identities || {})) {
          // FP-11：旧格式 string 一律不读不兼容（与 index.js 身份恢复一致），只认 object
          if (!info || typeof info !== 'object') continue
          const id = info.memberId
          const name = info.name
          if ((id && id === member.memberId) || (!id && name && name === member.name)) n++
        }
        return n
      }, [identities, member])
      // E 乙（投票③乙·板 L1609）：在线已报到窗口运行期 overlay（panel GET runtimeIdentities·只读内存·句柄须在现查名单才算在线）。
      // 区分在线与已报到：窗关掉不显已报到——独立窗离线＝未报到（身份不落盘）·小弟窗离线＝落盘还在但灰（offlineSub）。
      const online = useMemo(() => {
        let indep = 0, sub = 0
        for (const r of runtimeIdentities || []) {
          if (!r || typeof r !== 'object') continue
          if ((r.memberId && r.memberId === member.memberId) || (!r.memberId && r.name && r.name === member.name)) {
            if (r.independent) indep++; else sub++
          }
        }
        return { indep, sub, total: indep + sub }
      }, [runtimeIdentities, member])
      // 归档退出团：统计该成员的归档窗（两路互补）——①archivedIdentities＝live 已归档窗运行期名单（谓词甲）；
      // ②archivedTargetNames＝重启后离线归档落盘窗经 roster name→id 映射（谓词乙·R3）。dot 灭（checkedIn 只认在线）·徽章只计在线。
      const archived = useMemo(() => {
        let n = 0
        for (const r of archivedIdentities || []) {
          if (!r || typeof r !== 'object') continue
          if ((r.memberId && r.memberId === member.memberId) || (!r.memberId && r.name && r.name === member.name)) n++
        }
        if ((archivedTargetNames || []).includes(member.name)) n++
        return { total: n }
      }, [archivedIdentities, archivedTargetNames, member])
      const checkedIn = online.total > 0
      const offlinePersisted = !checkedIn && persisted > 0
      // P0-3（V3步3）：警示子行＝面板 memberWarnings per-member 警示字段（纯数据透出·非 UI 判定）；
      // 取值同 MemberCard 口径（memberId 优先 name 兜底），无警示渲染空占位保矩阵对齐。
      // 批1单1·O10：窗口名≠配置名双标——identities 值含 targetName（窗口身份.json），两者不一致时名字行加「?」标（总指挥可在配置里核对）。
      const winName = useMemo(() => {
        for (const info of Object.values(identities || {})) {
          if (!info || typeof info !== 'object') continue
          if ((info.memberId && info.memberId === member.memberId) || (!info.memberId && info.name && info.name === member.name)) {
            if (info.targetName && info.targetName !== member.name) return info.targetName
          }
        }
        return null
      }, [identities, member])
      const warn = (memberWarnings && typeof memberWarnings === 'object' ? (memberWarnings[member.memberId] || memberWarnings[member.name] || '') : '')
      // 批6·21号路B返工：整串前12＝纯前缀·值零露出不合规→露「值」（supersededBy）前12位（session-外壳保留·uuid前5位可见）；值本身短（≤12）不截不添'…'；完整值仍在 title（悬浮可见）。判据⑥锚在 server 侧前缀本串·panel-server 零动。
      const 接管前缀 = '身份已让给新窗（接管痕：'
      const warnText = (() => {
        if (!warn || warn.length <= 16) return warn
        if (warn.startsWith(接管前缀)) {
          const 值 = warn.slice(接管前缀.length).replace(/）$/, '')
          if (值.length) return 值.length > 12 ? 接管前缀 + 值.slice(0, 12) + '…' : 接管前缀 + 值
        }
        return warn.slice(0, 12) + '…'
      })()
      // 状态人话：独立窗在线优先（本窗口）→小弟窗在线→已归档（退出团）→小弟窗离线（落盘还在）→未报到。dot 只认在线（窗关掉/归档灭）。
      const statusKey = online.indep > 0 ? 'checkedInIndependent' : (online.sub > 0 ? 'checkedInSub' : (archived.total > 0 ? 'archivedOffline' : (offlinePersisted ? 'offlineSub' : 'notCheckedIn')))
      const onlineWindows = online.total
      const myTasks = useMemo(() => {
        return (orders || []).filter(o => o.assignee === member.name && !o.closed).slice(0, 2)
      }, [orders, member])
      const taskRows = []
      for (let i = 0; i < 2; i++) {
        const task = myTasks[i]
        if (task) {
          taskRows.push(h('button', {
            key: 'task-' + i,
            type: 'button',
            className: 'fp-taskRow',
            title: task.id + (task.title ? ' · ' + task.title : '') + (task.status ? ' · ' + task.status : ''),
            'aria-label': task.id + (task.title ? ' · ' + task.title : '') + (task.status ? ' · ' + task.status : ''),
            disabled: !editable,
            onClick: (e) => { e.stopPropagation(); onTask(task) }
          }, [
            h('span', { className: 'fp-taskId', key: 'id' }, task.id),
            h('span', { className: 'fp-taskTitle', key: 'ti' }, task.title || task.status || '')
          ]))
        } else {
          taskRows.push(h('div', { key: 'ph-' + i, className: 'fp-taskPlaceholder' }, t('noOtherTask')))
        }
      }
      return h('div', {
        className: 'fp-card' + (isLead ? ' fp-cardLead' : ''),
        role: 'button',
        tabIndex: 0,
        'aria-label': member.name,
        onClick: () => editable && onEdit(member),
        // N3（FP-14）：仅当焦点在卡本身（e.target===e.currentTarget）才响应 Enter/Space 开编辑；
        // 焦点落内层📋/任务行按钮时按键目标不是卡，交还按钮原生激活，杜绝键盘双触发/错误动作。
        onKeyDown: (e) => { if (editable && e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onEdit(member) } }
      }, [
        // 区一：名字行（报到 dot＋名字＋📌＋开场提示词入口）
        h('div', { className: 'fp-cardName', key: 'name' }, [
          h(Dot, { on: checkedIn, key: 'dot' }),
          h('span', { className: 'fp-nameText', key: 'n' }, member.name),
          winName ? h('span', { className: 'fp-badge', key: 'wn', title: '窗口名「' + winName + '」与配置名「' + member.name + '」不一致——总指挥可在配置里核对' }, '?') : null,
          isLead ? h('span', { className: 'fp-badge fp-badgeLead', key: 'lead' }, '📌') : null,
          h('button', {
            type: 'button',
            key: 'prompt',
            className: 'fp-cardPromptBtn',
            title: t('openingPromptHint'),
            'aria-label': t('openingPromptHint') + ' · ' + member.name,
            disabled: !editable,
            onClick: (e) => { e.stopPropagation(); onPrompt(member) }
          }, '📋')
        ]),
        // 区二：职责（两行截断）
        h('div', { className: 'fp-cardDuty' + (member.duty ? '' : ' fp-cardDutyEmpty'), key: 'duty' }, member.duty || t('dutyEmpty')),
        // 区三：徽章（角色＋报到状态＋窗口数）
        h('div', { className: 'fp-cardBadges', key: 'badges' }, [
          h('span', { className: 'fp-badge', key: 'role' }, member.role || '成员'),
          // rc.5（批27 清零）：权限徽章显式化——canAssign=true「总指挥」否则「成员」，与 role 文本分离；不可在面板编辑
          h('span', { className: 'fp-badge' + (member.canAssign === true ? ' fp-badgeLead' : ''), key: 'perm', title: t('permHint') }, member.canAssign === true ? t('permLeader') : t('permMember')),
          h('span', { className: 'fp-statusText', key: 'st', title: t(statusKey + 'Hint') }, t(statusKey)),
          checkedIn && onlineWindows > 1 ? h('span', { className: 'fp-statusText', key: 'win', title: fmt(t('windowsHint'), { n: onlineWindows }) }, fmt(t('windows'), { n: onlineWindows })) : null
        ]),
        // 区四：警示子行（接管痕/未加载警示·纯数据透出：有警示显文案·无警示空 div 占位保矩阵对齐）
        h('div', { className: 'fp-cardWarn' + (warn ? '' : ' fp-cardWarnEmpty'), key: 'warn', title: warn || '' }, warn ? h('span', { className: 'fp-cardWarnText' }, warnText) : ''),
        // 区五：任务区（固定两行，不足虚线占位）
        h('div', { className: 'fp-cardTasks', key: 'tasks' }, taskRows)
      ])
    }

    // 思维导图：用户 → 总指挥 → 成员矩阵（连线用树干＋分支横线）
    function MindMap({ data, editable, t, onEdit, onPrompt, onTask }) {
      const members = data.members || []
      const leader = members.find(m => m.canAssign === true) || null
      const sisters = members.filter(m => m.canAssign !== true)
      const cardProps = (m, isLead) => ({
        member: m, orders: data.orders, identities: data.identities, runtimeIdentities: data.runtimeIdentities, archivedIdentities: data.archivedIdentities, archivedTargetNames: data.archivedTargetNames, memberWarnings: data.memberWarnings, isLead, editable, t, onEdit, onPrompt, onTask
      })
      return h('div', { className: 'fp-mindmap' }, [
        h('div', { className: 'fp-master', key: 'master' }, ['👑 ', t('master')]),
        h('div', { className: 'fp-masterHint', key: 'mh' }, t('masterHint')),
        h('div', { className: 'fp-trunk', key: 't1' }),
        h('div', { className: 'fp-leadWrap', key: 'lead' }, leader
          ? h('div', { style: { width: 'min(236px,100%)' } }, h(MemberCard, cardProps(leader, true)))
          : h('div', { className: 'fp-empty' }, t('noLeader'))),
        h('div', { className: 'fp-trunk', key: 't2' }),
        sisters.length ? h('div', { className: 'fp-branch', key: 'branch' }) : null,
        sisters.length ? h('div', { className: 'fp-matrix', key: 'matrix', style: { marginTop: '10px' } },
          sisters.map(m => h(MemberCard, { ...cardProps(m, false), key: m.memberId }))) : null
      ])
    }

    // 通用模态框
    function Modal({ title, sub, onClose, children, t }) {
      useEffect(() => {
        const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); onClose() } }
        document.addEventListener('keydown', onKey)
        return () => document.removeEventListener('keydown', onKey)
      }, [onClose])
      return h('div', { className: 'fp-overlay', onPointerDown: (e) => { if (e.target === e.currentTarget) onClose() } },
        h('div', { className: 'fp-modal', role: 'dialog', 'aria-modal': true, 'aria-label': title }, [
          h('h2', { className: 'fp-modalTitle', key: 'ti' }, title),
          sub ? h('p', { className: 'fp-modalSub', key: 'sub' }, sub) : null,
          children
        ]))
    }

    function Field({ label, children }) {
      return h('label', { className: 'fp-field' }, [
        h('span', { className: 'fp-label', key: 'lb' }, label),
        h(React.Fragment, { key: 'ctl' }, children)
      ])
    }

    // 身份卡编辑／新增成员
    function MemberEditor({ mode, member, t, busy, onSave, onRemove, onClose }) {
      const [name, setName] = useState(member ? member.name : '')
      const [role, setRole] = useState(member ? (member.role || '') : '')
      const [duty, setDuty] = useState(member ? (member.duty || '') : '')
      const [prompt, setPrompt] = useState(member ? (member.prompt || '') : '')
      const [opening, setOpening] = useState(member ? (member.openingPrompt || '') : '')
      const isAdd = mode === 'add'
      const save = () => {
        const args = isAdd ? { add: true, name: name.trim() } : { member: member.memberId }
        if (isAdd) {
          if (role.trim()) args.role = role.trim()
          if (duty.trim()) args.duty = duty
          if (prompt.trim()) args.prompt = prompt
          if (opening.trim()) args.openingPrompt = opening
        } else {
          args.name = name.trim()
          args.role = role
          args.duty = duty
          args.prompt = prompt
          args.openingPrompt = opening // 空串＝清除自定义（工具语义）
        }
        onSave(args)
      }
      return h(Modal, {
        title: isAdd ? t('addMemberTitle') : fmt(t('editMemberTitle'), { name: member.name }),
        sub: isAdd ? t('addMemberSub') : t('editMemberSub'),
        onClose, t
      }, [
        h(Field, { label: t('fieldName'), key: 'name' }, h('input', { className: 'fp-input', value: name, placeholder: t('fieldNamePh'), onChange: e => setName(e.target.value) })),
        h(Field, { label: t('fieldRole'), key: 'role' }, h('input', { className: 'fp-input', value: role, placeholder: t('fieldRolePh'), onChange: e => setRole(e.target.value) })),
        h('div', { className: 'fp-fieldHint', key: 'permNote' }, t('permNote')),
        h(Field, { label: t('fieldDuty'), key: 'duty' }, h('textarea', { className: 'fp-textarea', value: duty, placeholder: t('fieldDutyPh'), onChange: e => setDuty(e.target.value) })),
        h(Field, { label: t('fieldPrompt'), key: 'prompt' }, [
          h('textarea', { className: 'fp-textarea', value: prompt, placeholder: t('fieldPromptPh'), onChange: e => setPrompt(e.target.value), key: 'ta' }),
          h('span', { className: 'fp-fieldHint', key: 'fh' }, t('fieldPromptHint'))
        ]),
        h(Field, { label: t('fieldOpening'), key: 'opening' }, h('textarea', { className: 'fp-textarea', value: opening, placeholder: t('fieldOpeningPh'), onChange: e => setOpening(e.target.value) })),
        h('div', { className: 'fp-modalActions', key: 'act' }, [
          !isAdd && member.canAssign !== true ? h('button', { type: 'button', className: 'fp-btn fp-btnDanger', disabled: busy, onClick: onRemove, key: 'rm' }, t('removeMember')) : null,
          h('span', { className: 'fp-spacer', key: 'sp' }),
          h('button', { type: 'button', className: 'fp-btn fp-btnGhost', disabled: busy, onClick: onClose, key: 'cc' }, t('cancel')),
          h('button', { type: 'button', className: 'fp-btn fp-btnPrimary', disabled: busy || !name.trim(), onClick: save, key: 'sv' }, busy ? t('busy') : t('save'))
        ])
      ])
    }

    // 工单编辑
    function TaskEditor({ order, members, t, busy, onSave, onDelete, onClose }) {
      const [title, setTitle] = useState(order.title || '')
      const [assignee, setAssignee] = useState(order.assignee || '')
      const [content, setContent] = useState(order.content || '')
      const [status, setStatus] = useState(order.status || '⏳ 进行中')
      // N6（FP-14）：旧派单人可能已改名/离队、不在当前成员表——保留为选项并标注「已离队/旧名」，
      // 避免 select 显示第一项却与实际 state 不符（不动 select 直接保存不再误提交旧名）。
      const memberNames = members.map(m => m.name)
      const staleAssignee = order.assignee && !memberNames.includes(order.assignee) ? order.assignee : ''
      const save = () => {
        const args = { workOrderId: order.id, title, content, status }
        // N5（FP-14）：改派只能换人不能清空——仅当选中当前成员才提交 assignee；旧名（已离队）保持不动＝不提交
        //（工具缺省保持原派单），避免只改标题却被旧名 findMember 失败拖累；空串永不提交（无静默无效选项）。
        if (assignee && memberNames.includes(assignee)) args.assignee = assignee
        onSave(args)
      }
      // N5：去掉「未派单」空选项（工具不支持清空 assignee，留着静默无效）；N6：旧派单人不在成员表时补标注选项
      const assigneeOptions = (staleAssignee ? [h('option', { value: staleAssignee, key: '__stale' }, fmt(t('staleAssignee'), { name: staleAssignee }))] : [])
        .concat(members.map(m => h('option', { value: m.name, key: m.memberId }, m.name)))
      return h(Modal, { title: fmt(t('editTaskTitle'), { id: order.id }), sub: t('editTaskSub'), onClose, t }, [
        h(Field, { label: t('taskTitle'), key: 'ti' }, h('input', { className: 'fp-input', value: title, onChange: e => setTitle(e.target.value) })),
        h(Field, { label: t('taskAssignee'), key: 'as' }, [
          h('select', { className: 'fp-select', value: assignee, onChange: e => setAssignee(e.target.value), key: 'sel' }, assigneeOptions),
          h('p', { className: 'fp-hint', key: 'rh' }, t('reassignHint'))
        ]),
        h(Field, { label: t('taskContent'), key: 'co' }, h('textarea', { className: 'fp-textarea', value: content, onChange: e => setContent(e.target.value) })),
        h(Field, { label: t('taskStatus'), key: 'st' }, h('select', { className: 'fp-select', value: status, onChange: e => setStatus(e.target.value) },
          (status && ![t('statusPending'), t('statusDone'), t('statusFail'), t('statusBlocked')].includes(status) ? [status] : [])
            .concat([t('statusPending'), t('statusDone'), t('statusFail'), t('statusBlocked')])
            .map(s => h('option', { value: s, key: s }, s)))),
        h('p', { className: 'fp-hint', key: 'hint' }, t('taskDeleteWarn')),
        h('div', { className: 'fp-modalActions', key: 'act' }, [
          h('button', { type: 'button', className: 'fp-btn fp-btnDanger', disabled: busy, onClick: onDelete, key: 'del' }, t('taskDelete')),
          h('span', { className: 'fp-spacer', key: 'sp' }),
          h('button', { type: 'button', className: 'fp-btn fp-btnGhost', disabled: busy, onClick: onClose, key: 'cc' }, t('cancel')),
          h('button', { type: 'button', className: 'fp-btn fp-btnPrimary', disabled: busy, onClick: save, key: 'sv' }, busy ? t('busy') : t('save'))
        ])
      ])
    }

    // 开场提示词查看＋一键复制
    function PromptViewer({ member, t, onClose, onToast }) {
      const [text, setText] = useState(null)
      const [err, setErr] = useState(null)
      const [loading, setLoading] = useState(true)
      useEffect(() => {
        let alive = true
        setLoading(true)
        postAction('get_opening_prompt', { member: member.name }).then(data => {
          if (!alive) return
          if (data.ok) {
            const raw = String(data.result || '')
            // N1 纵深防御（FP-14）：开场提示词必含分隔线（index.js 返回契约）；
            // 错误串（🐟 开头、无分隔线）绝不当提示词展示/复制——即使 Host 侧判别漏了，这里也拦住。
            if (raw.includes('──────────')) setText(extractPrompt(raw))
            else setErr(raw.startsWith('🐟') ? raw : t('actionFail'))
          } else setErr(data.error || t('actionFail'))
        }).catch(e => { if (alive) setErr(String(e && e.message || e)) }).finally(() => { if (alive) setLoading(false) })
        return () => { alive = false }
      }, [member, t])
      const doCopy = async () => {
        const ok = await copyText(text || '')
        onToast(ok ? t('copied') : t('copyFail'), ok)
      }
      return h(Modal, { title: fmt(t('promptTitle'), { name: member.name }), sub: t('promptSub'), onClose, t }, [
        loading ? h('div', { className: 'fp-notice', key: 'ld' }, [h('span', { className: 'fp-spin', key: 's' }), t('promptLoading')])
          : err ? h('div', { className: 'fp-error', key: 'err' }, err)
            : h('pre', { className: 'fp-promptBox', key: 'box' }, text),
        h('div', { className: 'fp-modalActions', key: 'act' }, [
          h('span', { className: 'fp-spacer', key: 'sp' }),
          h('button', { type: 'button', className: 'fp-btn fp-btnGhost', onClick: onClose, key: 'cc' }, t('close')),
          h('button', { type: 'button', className: 'fp-btn fp-btnPrimary', disabled: loading || !!err || !text, onClick: doCopy, key: 'cp' }, t('copy'))
        ])
      ])
    }

    // 确认对话框（移除成员／删除工单）；blocked=true 时禁用确认按钮（结构位/最后一位保护），warn 说明原因
    function ConfirmDialog({ title, warn, t, busy, blocked, onConfirm, onClose }) {
      return h(Modal, { title, onClose, t }, [
        h('div', { className: 'fp-error', key: 'w' }, warn),
        h('div', { className: 'fp-modalActions', key: 'act' }, [
          h('span', { className: 'fp-spacer', key: 'sp' }),
          h('button', { type: 'button', className: 'fp-btn fp-btnGhost', disabled: busy, onClick: onClose, key: 'cc' }, t('cancel')),
          h('button', { type: 'button', className: 'fp-btn fp-btnDanger', disabled: busy || blocked, title: blocked ? warn : undefined, onClick: onConfirm, key: 'ok' }, busy ? t('busy') : t('confirm'))
        ])
      ])
    }

    function Toast({ toast, t }) {
      if (!toast) return null
      return h('div', { className: 'fp-toast ' + (toast.ok ? 'fp-toastOk' : 'fp-toastErr'), role: 'status' }, [
        h('span', { key: 'i' }, toast.ok ? '✅' : '⚠️'),
        h('span', { key: 'm' }, toast.msg)
      ])
    }

    // ============ 件8 三区速览（首屏答三问·纯展示·模板化拼装不调模型） ============
    function Overview({ data, t }) {
      const d = data || {}
      // 三事卡折叠：默认折叠（首屏只露头行），点按钮切展开/收起；偏好记 localStorage——组件级 mock 可测，宿主层真实 localStorage 待真机协测（同 guideDismissed 诚实边界）
      const OV_KEY = 'fish-pond-panel-ov-expanded'
      const [折, set折] = useState(() => {
        try { return !(typeof localStorage !== 'undefined' && localStorage.getItem(OV_KEY) === '1') } catch { return true }
      })
      const 切折 = () => set折(v => {
        const nv = !v
        try { if (typeof localStorage !== 'undefined') localStorage.setItem(OV_KEY, nv ? '0' : '1') } catch { /* 宿主限制存储：忽略，仅本次会话 */ }
        return nv
      })
      // 区一 谁在做什么：成员名单缺失显未知（禁拿空名单当「没有成员」）
      let 谁
      if (!Array.isArray(d.members)) 谁 = [t('ovWhoUnknown')]
      else if (!d.members.length) 谁 = [t('ovWhoEmpty')]
      else {
        const 未闭 = (Array.isArray(d.orders) ? d.orders : []).filter(o => !o.closed)
        谁 = d.members.map(m => {
          const 手 = 未闭.filter(o => o.assignee === m.name)
          if (!手.length) return fmt(t('ovWhoIdle'), { name: m.name })
          const 首 = 手[0]
          const 变 = { name: m.name, id: 首.id, title: 首.title || 首.content || '', n: 手.length }
          return fmt(t(手.length > 1 ? 'ovWhoBusyMore' : 'ovWhoBusy'), 变)
        })
        if (d.members.length === 1) 谁.unshift(t('ovSolo')) // P2-3：单窗无价值提示——团队仅一位成员时区一首行提醒
      }
      // 区二 哪里坏了＝既有健康条提升为一区（复用同一自检数据面·不新造自检）
      const sc = d.selfCheck || null
      const sc态 = sc ? sc.结论 : '未知'
      const sc色 = { 正常: 'fp-healthOk', 警告: 'fp-healthWarn', 故障: 'fp-healthBad', 未知: 'fp-healthUnknown' }[sc态] || 'fp-healthUnknown'
      const sc文 = !sc
        ? t('ovBrokenUnknown')
        : sc.结论 === '故障'
          ? '自检故障（' + (sc.故障数 ?? 0) + '项）：' + (sc.人话 || '') + '　触发：' + (sc.触发 || '') + '　' + (sc.时刻 || '')
          : sc.结论 === '警告'
            ? '自检有警告（' + (sc.警告数 ?? 0) + '项）：' + (sc.人话 || '') + '　触发：' + (sc.触发 || '')
            : '自检通过（' + (sc.项数 ?? 0) + '项）' + (sc.未知数 ? '，另有' + sc.未知数 + '项未知（不算通过）' : '') + '　触发：' + (sc.触发 || '')
      const 坏 = []
      let 查项 = 0
      if (d.boardExists === false) 坏.push(t('ovBrokenNoBoard'))
      if (sc) {
        for (const g of (sc.组 ?? [])) for (const x of (g.项 ?? [])) {
          查项++
          if (x.态 !== '正常') 坏.push(fmt(t('ovBrokenItem'), { name: x.名, state: x.态, advice: x.建议 || t('ovBrokenAdviceFallback') }))
        }
      }
      const 哪里坏 = !sc
        ? [sc文]
        : [sc文 + t('ovBrokenTail')].concat(坏.length ? 坏 : [fmt(t('ovBrokenNone'), { n: sc.项数 != null ? sc.项数 : 查项 })])
      // 区三 哪些等你点头：取不到显未知；确实没有显暂无（两面不可互替）；计数按项不按行
      const p = d.pending
      const 有项 = !!(p && Array.isArray(p.项))
      const 待 = 有项 ? p.项 : []
      const 点头 = (!有项 || p.态 === '未知')
        ? [fmt(t('ovPendingUnknown'), { reason: (p && p.因) || '取数没就绪' })]
        : 待.length ? 待.map(x => fmt(t('ovPendingItem'), { summary: x.摘要, pointer: x.指针 })).concat([t('ovNoProxy')])
          : [t('ovPendingNone'), t('ovPendingNoneHint')]
      // 批6·UI三卡：三区各成独立小卡——标题宋体700（Songti SC 栈·合成粗）、正文楷体400（Kaiti SC 栈）、
      // 语义色复用既有 fp-health 四态（标题文字）＋左缘色条（fp-ovCardXxx）双通道；折叠开关与默认折态维持现状。
      const 卡缘 = { 正常: 'fp-ovCardOk', 警告: 'fp-ovCardWarn', 故障: 'fp-ovCardBad', 未知: 'fp-ovCardUnknown' }[sc态] || 'fp-ovCardUnknown'
      const 卡 = (题, 行, 键, 标题色, 缘色) => h('div', { className: 'fp-ovCard' + (缘色 ? ' ' + 缘色 : ''), key: 键 }, [
        h('div', { className: 'fp-ovCardTitle' + (标题色 ? ' ' + 标题色 : ''), key: 't' }, 题),
        h('div', { className: 'fp-ovCardBody', key: 'b' }, 行.map((x, i) => h('div', { key: 'l' + i }, x)))
      ])
      return h('div', { className: 'fp-ov', key: 'ov' }, [
        h('div', { className: 'fp-ovHead', key: 'hd' }, [
          h('span', { key: 't' }, t('ovTitle')),
          h('span', { className: 'fp-ovSrc', key: 's' }, t('ovSource')),
          待.length ? h('span', { className: 'fp-count', key: 'c' }, fmt(t('ovPendingCount'), { n: 待.length })) : null,
          h('button', { type: 'button', className: 'fp-ovToggle', key: 'tg', onClick: 切折 }, 折 ? '▸ 展开' : '▾ 收起')
        ]),
        ...(折 ? [] : [
          h('div', { className: 'fp-ovGrid', key: 'grid' }, [
            卡(t('ovWho'), 谁, 'c1'),
            卡(t('ovBroken'), 哪里坏, 'c2', sc色, 卡缘),
            卡(t('ovPending'), 点头, 'c3')
          ]),
          (d && d.hints && d.hints.scanSkip) ? h('div', { className: 'fp-ovSkip', key: 'sk', title: '扫板跳过原因审计汇总（最近一轮·来源审计盘）' }, d.hints.scanSkip) : null,
          h('div', { className: 'fp-ovFoot', key: 'ft' }, t('ovFallback'))
        ])
      ])
    }

    // ============ 面板主体 ============
    function PanelBody({ data, loading, error, team, setTeam, reload, t, onToast }) {
      const [modal, setModal] = useState(null) // {type, ...}
      // 批23（22号·F2）：删团两步自绘模态状态（'input' 时显输入框·目标团名在 dltName 旁缓存）
      const [dlt, setDlt] = useState(null)
      const [dltName, setDltName] = useState('')
      const [dltTarget, setDltTarget] = useState('')
      const [busy, setBusy] = useState(false)
      const editable = !!(data && data.editable)
      const members = (data && data.members) || []
      const orders = (data && data.orders) || []
      // 首开一行引导：localStorage 记关闭状态，刷新/重开不再重复弹（组件级 mock 可测，宿主层真实 localStorage 待真机验证）
      const [showGuide, setShowGuide] = useState(() => !guideDismissed())
      const closeGuide = useCallback(() => { markGuideDismissed(); setShowGuide(false) }, [])
      // 批11（蓝图批7·P0-3 建团向导 MVP）：无团空态建团块（按钮显隐＋内联表单）
      // #3（119）：状态声明前移到 runAction 之前——建团成功后可在 runAction 里收起表单（no-use-before-define 合规）
      const [showCt, setShowCt] = useState(false)
      const [ctForm, setCtForm] = useState({ name: '', path: '', members: '' })

      const runAction = useCallback(async (action, args, okMsg) => {
        setBusy(true)
        try {
          // R1（P1-010）：带上面板当前显示团——服务端校验 team≠运行时团即拒写（防串团编辑）。
          const res = await postAction(action, args, team || (data && data.team) || '')
          if (res.ok) {
            // N13 修复（FP-14）：成功只弹简短结果（首行摘要），不再倾倒整段工具输出
            const brief = String(res.result || '').split('\n')[0].trim()
            onToast(okMsg || brief || t('copied'), true)
            setModal(null)
            // rc.3（P1-010 补）：跨团动作成功后先切到目标/新团视图再重载，避免重载后仍看旧团。
            if (action === 'switch_team') setTeam(args && args.teamName ? args.teamName : '')
            if (action === 'create_team') setTeam(args && args.teamName ? args.teamName : '')
            if (action === 'delete_team') setTeam('')
            // #3（119）：建团成功后收起表单并清空（失败保持展开可改错重试）
            if (action === 'create_team') { setShowCt(false); setCtForm({ name: '', path: '', members: '' }) }
            reload()
          } else {
            // N1：失败弹 ⚠️＋错误原文（工具话术自带下一步），不再假成功
            onToast(res.error || t('actionFail'), false)
          }
        } catch (e) {
          onToast(t('actionFail') + '：' + String(e && e.message || e), false)
        } finally {
          setBusy(false)
        }
      }, [onToast, reload, t])

      const openEdit = (member) => setModal({ type: 'member', mode: 'edit', member })
      const openAdd = () => setModal({ type: 'member', mode: 'add' })
      const openPrompt = (member) => setModal({ type: 'prompt', member })
      const openTask = (order) => setModal({ type: 'task', order })
      const openRemove = (member) => setModal({ type: 'remove', member })
      const openDeleteTask = (order) => setModal({ type: 'deleteTask', order })
      // R1（P1-008）：服务端空态显式 empty:true；兼容旧版 teams 空数组判定。
      const 无团 = data && (data.empty === true || (Array.isArray(data.teams) && data.teams.length === 0))

      // 头部：标题＋团队选择器＋刷新＋关闭由外层 FishPondAction 提供关闭；这里放团队选择与刷新
      const header = h('div', { className: 'fp-header', key: 'hd' }, [
        h('span', { className: 'fp-title', key: 'ti' }, [h('img', { className: 'fp-logo', src: FP_LOGO_48, alt: '', key: 'lg' }), h('span', { className: 'fp-titleCol', key: 'tc' }, [
          h('span', { className: 'fp-titleText', key: 'tt' }, data ? (data.teamName || t('title')) : t('title')),
          h('span', { className: 'fp-subtitle', key: 'sub' }, t('subtitle')),
          data && data.version ? h('span', { className: 'fp-subtitle fp-version', key: 'ver' }, '\u00a0· v' + data.version) : null
        ])]),
        data && data.teams && data.teams.length > 0 ? h('select', {
          className: 'fp-select fp-teamSelect', key: 'team', value: team || (data && data.team) || '',
          'aria-label': t('team'), title: t('teamStarHint'),
          onChange: e => setTeam(e.target.value)
        }, data.teams.map(tm => h('option', { value: tm, key: tm }, tm + (tm === data.activeTeam ? ' ★' : '')))) : null,
        // 批20（29号·项5·R5）：真切团按钮——查看切换只是「看」，点「切团」才真正切（二次确认＋confirm:true 走 viaPanel 通道）。
        // 批22（16号·主人12:29三纠）：切团按钮保持头部原位不动·仅刷新按钮移至其正下方（绝对定位悬浮·不占流位）。
        h('div', { key: 'swtCol', style: { position: 'relative', display: 'inline-flex', flex: 'none' } }, [
          data && data.teams && data.teams.length > 0 ? h('button', {
            type: 'button', className: 'fp-btn fp-btnSmall', key: 'swt', title: t('switchTeamHint'),
            disabled: busy || !(team || (data && data.activeTeam)) || (team || (data && data.activeTeam)) === (data && data.activeTeam),
            onClick: () => {
              const 目标 = team || (data && data.activeTeam) || ''
              if (!目标 || 目标 === (data && data.activeTeam)) return
              if (window.confirm(fmt(t('switchTeamConfirm'), { n: 目标 }))) runAction('switch_team', { teamName: 目标, confirm: true }, t('switchTeamBusy'))
            }
          }, t('switchTeamShort')) : null,
          h('button', {
            type: 'button', className: 'fp-iconBtn', key: 'rf', title: t('refresh') + ' · ' + t('refreshHint'), 'aria-label': t('refresh'), onClick: reload,
            style: { position: 'absolute', top: '100%', marginTop: '6px', left: '50%', transform: 'translateX(-50%)' }
          }, '⟳')
        ]),
        // 批22（16号·0.8.6 追加·主人12:21再纠）：删团按钮移回头部（不入创建团队框）·独立成行（头部最后·换行至第二行）·仅水平后移 13px＝左边缘与下方创建团队按钮左边缘同竖线（头padding14＋13＝框border3＋padding10＋体padding14）·fp-btn级同宽高（minWidth 96px居中）·danger色·二次确认零改。
        data && data.teams && data.teams.length > 1 ? h('div', { key: 'dltRow', style: { width: '100%', paddingLeft: '13px', display: 'flex', alignItems: 'center', gap: '8px' } }, [
          h('button', {
            type: 'button', className: 'fp-btn fp-btnDanger', style: { minWidth: '96px', justifyContent: 'center' }, title: t('deleteTeamHint'),
            disabled: busy || !(team || (data && data.activeTeam)) || (team || (data && data.activeTeam)) === (data && data.activeTeam),
            onClick: () => {
              const 目标 = team || (data && data.activeTeam) || ''
              if (!目标 || 目标 === (data && data.activeTeam)) return
              // 批23（22号·F2）：第一步 confirm 警示＋第二步自绘输入模态（去 window.prompt 依赖·DSH Web GUI 拦 prompt）
              if (window.confirm(fmt(t('deleteTeamWarn'), { n: 目标 }))) { setDltName(''); setDltTarget(目标); setDlt('input') }
            }
          }, t('deleteTeamShort'))
        ]) : null,
        // 批23（23号·F6）两态显式化：注入成功显「归档判定已就绪」·未注入/失败显回退话术（不静默·不误导）。
        data && data.archiveAware === true ? h('span', { key: 'aw', title: '归档判定已就绪（workspaceRegistry 注入成功·归档窗派单/开会/复审自动跳过）', style: { fontSize: '11px', flex: 'none', opacity: 0.75 } }, '✅ 归档判定已就绪') : data && data.archiveAware === false ? h('span', { key: 'aw', title: t('archiveAwareOffHint'), style: { fontSize: '11px', flex: 'none', opacity: 0.75 } }, '⚠️ ' + t('archiveAwareOff')) : null
      ])

      let body
      if (loading && !data) {
        body = h('div', { className: 'fp-notice' }, [h('span', { className: 'fp-spin', key: 's' }), t('loading')])
      } else if (error && !data) {
        body = h('div', { className: 'fp-error', role: 'alert' }, [
          h('span', { key: 'i' }, '⚠️'),
          h('span', { key: 'm' }, t('unavailable') + '\n' + error),
          h('button', { type: 'button', className: 'fp-btn', key: 'r', onClick: reload }, t('retry'))
        ])
      } else if (data && !data.ok) {
        body = h('div', { className: 'fp-error', role: 'alert' }, data.error || t('loadFail'))
      } else if (data) {
        const openOrders = orders.filter(o => !o.closed)
        body = h(React.Fragment, null, [
          // R1（P1-010 三值显式化）：配置写的是旧团、运行时已切走时给黄字提示（不静默）。
          data.staleConfig && data.team === data.activeTeam ? h('div', { className: 'fp-notice', key: 'stale' }, '⚠ 配置文件里的当前团是「' + (data.configActiveTeam || '未配置') + '」，运行时已是「' + (data.activeTeam || '未指定') + '」（切团后配置未同步·重启前以运行时为准）') : null,
          // P2-010（rc2）：工单解析失败黄字（身份上下文/团队配置仍可用·不整体报错）
          data.orderError ? h('div', { className: 'fp-notice', key: 'oerr' }, '⚠ ' + data.orderError) : null,
          h('div', { className: 'fp-createTeam', key: 'ct' }, [
            无团 ? h('div', { className: 'fp-guideText', key: 'cth' }, '🏗️ ' + t('createTeamHint')) : null,
            !showCt ? h('button', { type: 'button', className: 'fp-btn fp-btnPrimary', style: { minWidth: '96px', justifyContent: 'center' }, key: 'ctb', onClick: () => setShowCt(true) }, 无团 ? t('createTeam') : t('ctSubmit')) : null,
            showCt ? h(React.Fragment, { key: 'ctf' }, [
              h('div', { className: 'fp-ctRow', key: 'r1' }, [
                h('span', { className: 'fp-ctLabel', key: 'l1' }, t('ctName')),
                h('input', { className: 'fp-ctInput', key: 'i1', value: ctForm.name, placeholder: t('ctPlaceholderName'), onChange: e => setCtForm({ ...ctForm, name: e.target.value }) })
              ]),
              h('div', { className: 'fp-ctRow', key: 'r2' }, [
                h('span', { className: 'fp-ctLabel', key: 'l2' }, t('ctPath')),
                h('input', { className: 'fp-ctInput', key: 'i2', value: ctForm.path, placeholder: t('ctPlaceholderPath'), onChange: e => setCtForm({ ...ctForm, path: e.target.value }) })
              ]),
              h('div', { className: 'fp-ctRow', key: 'r3' }, [
                h('span', { className: 'fp-ctLabel', key: 'l3' }, t('ctMembers')),
                h('input', { className: ctForm.members.trim() ? 'fp-ctInput' : 'fp-ctInput fp-ctInputBad', key: 'i3', value: ctForm.members, placeholder: t('ctPlaceholderMembers'), onChange: e => setCtForm({ ...ctForm, members: e.target.value }) })
              ]),
              h('div', { className: 'fp-ctActions', key: 'cta' }, [
                h('button', { type: 'button', className: 'fp-btn fp-btnPrimary', disabled: busy || !ctForm.members.trim(), key: 'cts', onClick: () => {
                  const 成员表 = ctForm.members.split(/[,，、]/).map(s => s.trim()).filter(Boolean)
                  runAction('create_team', { teamName: ctForm.name, wallPath: ctForm.path, members: 成员表 }, t('ctSubmit') + ' ✅')
                } }, busy ? t('ctBusy') : t('ctSubmit')),
                h('button', { type: 'button', className: 'fp-btn', key: 'ctr', onClick: () => {
                  if (window.confirm(t('ctRecommendConfirm'))) setCtForm({ ...ctForm, path: '~/Documents/鱼塘/团队一' })
                } }, t('ctRecommend')),
                h('button', { type: 'button', className: 'fp-iconBtn', key: 'ctx', title: t('close'), 'aria-label': t('close'), onClick: () => setShowCt(false) }, '✕')
              ])
            ]) : null
          ]),
          showGuide ? h('div', { className: 'fp-guide', key: 'guide' }, [
            h('span', { className: 'fp-guideText', key: 'gt' }, '💡 ' + t('firstOpenGuide')),
            h('button', { type: 'button', className: 'fp-iconBtn', key: 'gc', title: t('close'), 'aria-label': t('close'), onClick: closeGuide }, '✕')
          ]) : null,
          !editable && data.team ? h('div', { className: 'fp-notice', key: 'ro' }, ['🔒 ', fmt(t('readonlyHint'), { team: data.team, active: data.activeTeam })]) : null,
          error ? h('div', { className: 'fp-error', key: 'err' }, error) : null,
          h(Overview, { data, t, key: 'ov' }),
          h('div', { className: 'fp-section', key: 'mm' }, [
            h('div', { className: 'fp-sectionTitle', key: 'st' }, [t('mindmap'), h('span', { className: 'fp-count', key: 'cnt' }, (Array.isArray(data && data.members) ? fmt(t('memberCount'), { n: members.length }) : t('countUnknown')))]),
            h('div', { className: 'fp-sectionHint', key: 'sh' }, t('mindmapHint')),
            h(MindMap, { data, editable, t, onEdit: openEdit, onPrompt: openPrompt, onTask: openTask, key: 'map' })
          ]),
          h('div', { className: 'fp-toolbar', key: 'tb' }, [
            h('button', { type: 'button', className: 'fp-btn fp-btnPrimary', disabled: !editable || busy, onClick: openAdd, key: 'add' }, t('addMember')),
            h('span', { className: 'fp-hint', key: 'ah' }, t('addMemberHint')),
            h('span', { className: 'fp-hint', key: 'hint' }, editable ? t('editableHint') : '')
          ]),
          h('div', { className: 'fp-section', key: 'board' }, [
            h('div', { className: 'fp-sectionTitle', key: 'st' }, [t('taskboard'), h('span', { className: 'fp-count', key: 'cnt' }, (Array.isArray(data && data.orders) ? fmt(t('orderCount'), { n: orders.length }) : t('countUnknown')))]),
            h('div', { className: 'fp-sectionHint', key: 'sh' }, t('taskboardHint')),
            !data.boardExists ? h('div', { className: 'fp-empty', key: 'ct' }, t('noBoard'))
              : orders.length === 0 ? h('div', { className: 'fp-empty', key: 'ct' }, t('noOrders'))
                : h('div', { className: 'fp-orderList', key: 'ct' }, orders.slice().reverse().map(o => h('button', {
                  type: 'button',
                  key: o.id,
                  className: 'fp-order ' + (o.closed ? 'fp-orderClosed' : 'fp-orderOpen'),
                  disabled: !editable,
                  title: o.id + (o.title ? ' · ' + o.title : '') + ' · ' + t('orderHint'),
                  onClick: () => openTask(o)
                }, [
                  h('span', { className: 'fp-orderId', key: 'id' }, o.id),
                  h('span', { className: 'fp-orderTitle', key: 'ti' }, o.title || o.content || ''),
                  h('span', { className: 'fp-orderMeta', key: 'me' }, [
                    o.assignee ? h('span', { key: 'a' }, '@' + o.assignee) : null,
                    h('span', { key: 's' }, o.status || '')
                  ])
                ])))
          ])
        ])
      } else {
        body = h('div', { className: 'fp-empty' }, t('loading'))
      }

      // 模态层
      let modalEl = null
      if (modal && modal.type === 'member') {
        modalEl = h(MemberEditor, {
          mode: modal.mode, member: modal.member, t, busy,
          onSave: (args) => runAction('edit_member', args),
          onRemove: () => openRemove(modal.member),
          onClose: () => !busy && setModal(null)
        })
      } else if (modal && modal.type === 'prompt') {
        modalEl = h(PromptViewer, { member: modal.member, t, onClose: () => setModal(null), onToast })
      } else if (modal && modal.type === 'task') {
        modalEl = h(TaskEditor, {
          order: modal.order, members, t, busy,
          onSave: (args) => runAction('edit_task', args),
          onDelete: () => openDeleteTask(modal.order),
          onClose: () => !busy && setModal(null)
        })
      } else if (modal && modal.type === 'remove') {
        const m = modal.member
        const warn = m.canAssign === true ? t('removeLeadWarn') : (members.length <= 1 ? t('removeLastWarn') : t('removeWarn'))
        const blocked = m.canAssign === true || members.length <= 1
        modalEl = h(ConfirmDialog, {
          title: fmt(t('removeTitle'), { name: m.name }), warn, t, busy, blocked,
          onConfirm: () => !blocked && runAction('edit_member', { member: m.memberId, delete: true }),
          onClose: () => !busy && setModal(null)
        })
      } else if (modal && modal.type === 'deleteTask') {
        modalEl = h(ConfirmDialog, {
          title: fmt(t('editTaskTitle'), { id: modal.order.id }), warn: t('taskDeleteWarn'), t, busy,
          onConfirm: () => runAction('edit_task', { workOrderId: modal.order.id, delete: true }),
          onClose: () => !busy && setModal(null)
        })
      }

      return h(React.Fragment, null, [
        header,
        h('div', { className: 'fp-body', key: 'bd' }, body),
        h('div', { className: 'fp-footer', key: 'ft' }, [h('img', { className: 'fp-logo', src: FP_LOGO_48, alt: '', key: 'lg' }), t('footerHint'), data ? (data.taskBoardPath || '') : '']),
        modalEl ? h(React.Fragment, { key: 'modal' }, modalEl) : null,
        // 批23（22号·F2）：删团两步自绘模态（去 window.prompt 依赖·第二步内嵌输入·confirmName 传服务端双校验）
        dlt === 'input' ? h('div', { key: 'dlt', className: 'fp-dltMsk', onPointerDown: (e) => { if (e.target === e.currentTarget && !busy) setDlt(null) } }, [
          h('div', { className: 'fp-dltBox' }, [
            h('h4', { key: 't' }, fmt(t('deleteTeamWarn'), { n: dltTarget })),
            h('div', { key: 's', style: { fontSize: '12px', opacity: 0.8, margin: '0 0 8px' } }, t('dltStep')),
            h('input', { key: 'i', className: 'fp-dltInp', autoFocus: true, value: dltName, placeholder: t('deleteTeamInput'), onChange: (e) => setDltName(e.target.value) }),
            // 批23（25号·F2-V）：禁用态显式说明（团名不一致时确认删除不可点·原因可见）
            dltName.trim() !== dltTarget ? h('div', { key: 'h', className: 'fp-dltHint' }, '🚫 团名不一致·按钮不可点') : null,
            h('div', { key: 'b', className: 'fp-dltBtns' }, [
              h('button', { type: 'button', className: 'fp-btn', key: 'c', disabled: busy, onClick: () => { if (!busy) setDlt(null) } }, t('dltCancel')),
              h('button', { type: 'button', className: 'fp-btn fp-btnDanger', key: 'o', title: dltName.trim() !== dltTarget ? '团名不一致·按钮不可点' : '', disabled: busy || dltName.trim() !== dltTarget, onClick: () => { if (busy || dltName.trim() !== dltTarget) return; setDlt(null); runAction('delete_team', { teamName: dltTarget, confirm: true, confirmName: dltName.trim() }, t('deleteTeamBusy')) } }, t('dltOk'))
            ])
          ])
        ]) : null
      ])
    }

    // ============ 触发按钮＋portal 面板（slot 组件） ============
    function FishPondAction({ t }) {
      const [open, setOpen] = useState(false)
      const [data, setData] = useState(null)
      const [loading, setLoading] = useState(false)
      const [error, setError] = useState(null)
      const [team, setTeamRaw] = useState('')
      const [toast, setToast] = useState(null)
      const rootRef = useRef(null)
      const triggerRef = useRef(null)
      const panelRef = useRef(null)
      const toastTimer = useRef(null)
      // N4（FP-14）：fetch 请求序号守卫——切团/刷新递增，过期响应（乱序返回的旧团数据）一律丢弃，防多团串台
      const reqSeq = useRef(0)
      const position = useAnchoredPosition({ open, anchorRef: triggerRef, panelRef, gap: 6, margin: 16 })
      const positioned = position !== null

      const showToast = useCallback((msg, ok) => {
        setToast({ msg, ok })
        if (toastTimer.current) clearTimeout(toastTimer.current)
        // N1 配套（FP-14）：失败消息含错误原文＋下一步，延长停留让用户读完；成功简短保持原时长
        toastTimer.current = setTimeout(() => setToast(null), ok ? 4200 : 8000)
      }, [])
      useEffect(() => () => { if (toastTimer.current) clearTimeout(toastTimer.current) }, [])

      const reload = useCallback(() => {
        const seq = ++reqSeq.current // 本次请求序号；响应回来时若已非最新则丢弃（乱序/切团过期）
        setLoading(true)
        fetchData(team).then(d => {
          if (seq !== reqSeq.current) return // 过期响应丢弃：不 setData，防旧团覆盖新团（看着 B 团显示 A 团数据）
          setData(d)
          setError(null)
          if (d && d.ok && !team) setTeamRaw(d.team) // 初始回填团名用裸 setter（不清 data，避免把刚取到的数据清掉）
        }).catch(e => {
          if (seq !== reqSeq.current) return // 过期错误同样丢弃
          setError(String(e && e.message || e))
        }).finally(() => {
          if (seq !== reqSeq.current) return // 过期请求不重置 loading（交给最新请求管理）
          setLoading(false)
        })
      }, [team])

      // N4：用户切团——立即清陈旧 data＋置 loading 使 editable 失效（data 为 null→editable=false），
      // 并作废在途请求；team 变化经 reload 依赖触发重拉。杜绝「看着 B 团却用 A 团 editable 编辑活跃团」窗口期。
      const switchTeam = useCallback((next) => {
        reqSeq.current++ // 立即作废所有在途请求（旧团响应回来会被序号守卫丢弃）
        setData(null)
        setError(null)
        setLoading(true)
        setTeamRaw(next)
      }, [])

      // 打开时拉数据；切团重拉
      useEffect(() => {
        if (open) reload()
      }, [open, reload])

      const close = useCallback(() => setOpen(false), [])
      useDismissOnOutsidePointer(rootRef, open, close, panelRef)
      useEffect(() => {
        if (!open) return
        const onKey = (e) => {
          if (e.key === 'Escape') {
            // 有模态时 Escape 先关模态（模态自身监听）；这里仅关面板（无模态时）
            if (!document.querySelector('.fp-overlay')) { e.preventDefault(); setOpen(false) }
          }
        }
        document.addEventListener('keydown', onKey)
        return () => document.removeEventListener('keydown', onKey)
      }, [open])

      const trigger = h('button', {
        type: 'button',
        ref: triggerRef,
        className: 'fp-trigger',
        key: 'tg',
        'aria-label': t('trigger'),
        'aria-haspopup': 'dialog',
        'aria-expanded': open,
        onClick: () => setOpen(o => !o)
      }, [
        h('img', { className: 'fp-logoSm', src: FP_LOGO_32, alt: '', key: 'i' }),
        h('span', { className: 'fp-triggerLabel', key: 'l' }, t('trigger'))
      ])

      const panel = open ? ReactDOM.createPortal(h('div', {
        ref: panelRef,
        className: 'fp-panel',
        style: position || { visibility: 'hidden', left: 0, top: 0 },
        role: 'dialog',
        tabIndex: -1,
        'aria-label': t('title')
      }, h(PanelBody, {
        data, loading, error, team, setTeam: switchTeam, reload, t, onToast: showToast
      })), document.body, 'pn') : null

      return h('div', { className: 'fp-root', ref: rootRef }, [
        trigger,
        panel,
        toast ? ReactDOM.createPortal(h(Toast, { toast, t }), document.body, 'ts') : null
      ])
    }

    // ============ 注册（locale＋slot；可选服务缺失由 Host 侧降级，客户端 fetch 失败显示不可用提示） ============
    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'fish-pond: 面板双语文案')
        ctx.slots.inject('conversation.session.header.actions', () => ctx.slots.register({
          name: 'conversation.session.header.actions',
          id: 'fish-pond-panel',
          order: -18,
          locale: NS,
          inject: () => ({})
        }, FishPondAction))
      }
    }
  }
})