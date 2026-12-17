// 面板使用独立的 Shadow DOM，避免网页样式影响录制操作。
globalThis.JmsPanel = (() => {
  'use strict';

  const PANEL_CSS = `
  :host { all: initial; }
  * { box-sizing: border-box; font-family: system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif; }
  .box {
    position: fixed; right: 18px; bottom: 18px; width: min(480px, 100vw - 36px); max-height: 85vh;
    background: #fff; color: #1f2937; border: 1px solid #d8dee8; border-radius: 12px;
    box-shadow: 0 12px 40px rgba(15,23,42,.22); display: flex; flex-direction: column;
    font-size: 13px; line-height: 1.5; overflow: auto;
  }
  .alert {
    padding:8px 12px; font-size:12px; line-height:1.5; color:#92400e;
    background:#fffbeb; border-bottom:1px solid #fde68a;
  }
  .alert.bad { color:#b91c1c; background:#fef2f2; border-bottom-color:#fecaca; }
  .box.dead .ft button, .box.dead .ops button { opacity:.45; pointer-events:none; }
  .hd { display:flex; align-items:center; gap:8px; padding:10px 12px; border-bottom:1px solid #eef1f6; }
  .dot { width:9px; height:9px; border-radius:50%; background:#cbd5e1; flex:none; }
  .box.rec .dot { background:#e11d48; animation: p 1.1s infinite; }
  @keyframes p { 0%,100%{opacity:1} 50%{opacity:.25} }
  .hd b { font-size:13px; font-weight:650; }
  .cnt { color:#64748b; font-size:12px; margin-left:auto; font-variant-numeric: tabular-nums; }
  .hd button { border:none; background:transparent; color:#64748b; cursor:pointer; font-size:15px; padding:0 4px; }
  .hd button:hover { color:#1f2937; }
  .toolbar { display:flex; align-items:center; gap:8px; padding:8px 12px; background:#f7f9fc; font-size:12px; }
  .toolbar label { display:flex; gap:8px; align-items:center; }
  select, input, .tools { font-size:12px; border-radius:6px; padding:6px 8px; background:white; border:1px solid #cbd5e1; color:#1e293b; }
  .tools { cursor:pointer; color:#1d4ed8; margin-left:auto; }
  .editor { padding:12px; display:grid; gap:10px; font-size:12px; }
  .editor label { display:flex; align-items:center; gap:8px; }
  .editor input:not([type=checkbox]), .editor select { flex:1; min-width:0; }
  .editor .ft { padding:8px 0 0; background:white; }
  [hidden], .box:not([data-version=v5]) [data-act=advanced], .box.paused .toolbar,
  .box.folded > :not(.hd), .box.editing > :not(.hd,.editor,.alert), .box.editing [data-act=fold] { display:none !important; }
  .cmd.success, .cmd.check, .cmd.interactive { background:#e0f2fe; color:#075985; }
  .origin { display:block; overflow-wrap:anywhere; font-size:11px; color:#475569; }
  .box .tip:empty { display:none; }
  .bd { overflow-y:auto; padding:8px 10px; flex:1; min-height:64px; }
  .empty { color:#94a3b8; font-size:12px; padding:14px 6px; text-align:center; }
  ol.list { list-style:none; margin:0; padding:0; }
  li.row {
    display:grid; grid-template-columns: 22px 80px minmax(0, 1fr) auto; gap:6px; align-items:center;
    padding:5px 4px; border-bottom:1px dashed #eef1f6;
  }
  li.row:last-child { border-bottom:none; }
  .n { color:#94a3b8; font-size:11px; text-align:right; font-variant-numeric: tabular-nums; }
  .cmd { font-size:10px; padding:1px 5px; border-radius:4px; text-align:center; font-weight:600; }
  .cmd.type { background:#e8f1fd; color:#1e6fd9; }
  .cmd.click { background:#e6f5ee; color:#0f7b52; }
  .cmd.code { background:#fdf1de; color:#a35b0a; }
  .cmd.select_frame { background:#f3e8ff; color:#7c3aed; }
  .cmd.sleep { background:#f1f5f9; color:#64748b; }
  .mid { min-width:0; }
  .tgt { display:block; font:11px/1.5 ui-monospace,Menlo,Consolas,monospace; word-break:break-all; cursor:text; }
  .tgt:hover { background:#f8fafc; }
  .val { display:block; color:#0f7b52; font:11px/1.5 ui-monospace,Menlo,Consolas,monospace; word-break:break-all; }
  .val.secret { color:#a35b0a; }
  .warn { display:block; color:#a35b0a; font-size:10px; }
  .bad { color:#dc2626; }
  .ops { display:flex; gap:2px; }
  .ops button { border:1px solid #e2e8f0; background:#fff; border-radius:5px; cursor:pointer;
    color:#64748b; font-size:11px; padding:1px 5px; line-height:1.5; }
  .ops button:hover { border-color:#1e6fd9; color:#1e6fd9; }
  .ops button:disabled { opacity:.35; cursor:not-allowed; background:#fff; }
  .ft { display:flex; gap:6px; padding:10px 12px; border-top:1px solid #eef1f6; background:#fafbfd; flex-wrap:wrap; }
  .ft button { flex:1; padding:7px 10px; border-radius:7px; border:1px solid #d8dee8; background:#fff;
    color:#334155; cursor:pointer; font-size:12px; white-space:nowrap; }
  .ft button:hover { border-color:#1e6fd9; color:#1e6fd9; }
  .ft button.primary { background:#1e6fd9; border-color:#1e6fd9; color:#fff; }
  .box.paused .bd, .box.paused .basic, .box.paused .tip, .box.paused [data-el=ft],
  .box.paused [data-act=fold], .box:not(.paused) .site-change { display:none; }
  .site-change p { margin:0; padding:12px; }
  .ft button.primary:hover { background:#1a60bd; }
  .ft button.ok { border-color:#0f7b52; color:#0f7b52; }
  .tip { padding:0 12px 10px; color:#64748b; font-size:11px; background:#fafbfd; }
  .tip b { color:#0f7b52; }
  .basic { padding:8px 12px 10px; border-top:1px solid #eef1f6; background:#fbfdff; display:none; }
  .basic.show { display:block; }
  .basic h4 { margin:0 0 6px; font-size:11px; color:#64748b; font-weight:600; }
  .basic .brow { display:flex; gap:6px; align-items:center; margin-bottom:4px; }
  .basic .bl { width:126px; flex:none; color:#64748b; font-size:11px; }
  .basic .bv { flex:1; min-width:0; font:11px/1.5 ui-monospace,Menlo,Consolas,monospace;
    word-break:break-all; cursor:copy; border-bottom:1px dotted #cbd5e1; }
  .basic .bv { text-align:left; padding:0; background:none; border:0; }
  .basic .bv.miss { color:#b91c1c; cursor:default; }
  .basic .bcopy { margin-top:4px; border:1px solid #d8dee8; background:#fff; border-radius:6px;
    padding:3px 9px; font-size:11px; cursor:pointer; color:#334155; }
  .basic .bcopy:hover { border-color:#1e6fd9; color:#1e6fd9; }
  textarea.out {
    position:fixed; right:18px; bottom:18px; width:460px; height:260px; z-index:99;
    font:11px/1.5 ui-monospace,Menlo,Consolas,monospace; border:1px solid #d8dee8;
    border-radius:8px; padding:8px; display:none;
  }`;

  const PANEL_HTML = `
  <div class="box">
    <div class="alert" data-el="alert" style="display:none"></div>
    <div class="hd">
      <span class="dot"></span>
      <b>JumpServer 代填脚本录制</b>
      <span class="cnt" data-el="cnt">0 步</span>
      <button data-act="fold" title="折叠/展开">▾</button>
      <button data-act="hide" title="隐藏面板">✕</button>
    </div>
    <div class="site-change">
      <p>页面已切换站点，录制已暂停。继续跨站登录会将上一段步骤带到本站。</p>
      <div class="ft">
        <button data-act="resume">继续跨站登录</button>
        <button class="primary" data-act="local">在本站独立录制</button>
      </div>
    </div>
    <div class="toolbar">
      <label>目标版本<select data-el="version">
        <option value="common">通用兼容</option>
        <option value="v4">v4 Chrome</option>
        <option value="v5">v5 WebLite</option>
      </select></label>
      <button class="tools" data-act="advanced">＋ 条件与验证</button>
    </div>
    <div class="editor" data-el="editor" hidden>
      <label>步骤类型<select name="command">
        <option value="check">等待元素出现 · check</option>
        <option value="interactive">人工交互 · interactive</option>
        <option value="success">登录成功检测 · success</option>
      </select></label>
      <label>选择器<input name="target" placeholder="例如 id=dashboard" autocomplete="off"><button class="tools" data-act="pick">页面选取</button></label>
      <label>超时秒数<input name="timeout" type="number" min="1" max="180" placeholder="1–180，留空使用默认值"></label>
      <label hidden><input name="optional" type="checkbox">可选，页面就绪后未出现则跳过</label>
      <div class="bad" data-el="editorError" role="status"></div>
      <div class="ft">
        <button data-act="cancelStep">取消</button>
        <button class="primary" data-act="saveStep">保存步骤</button>
      </div>
    </div>
    <div class="bd" data-el="bd">
      <div class="empty">点下方的「开始录制」（或浏览器工具栏的扩展图标），<br>然后在页面上正常走一遍登录流程。</div>
    </div>
    <div class="ft" data-el="ft">
      <button class="primary" data-act="copy">复制 JSON</button>
      <button data-act="addsleep" title="插一步等待，target 是秒数">＋等待</button>
      <button data-act="check">校验选择器</button>
      <button data-act="clear">清空</button>
      <button data-act="stop">停止录制</button>
    </div>
    <div class="tip" data-el="tip" role="status"></div>
    <div class="basic" data-el="basic"></div>
  </div>
  <textarea class="out" data-el="out" readonly></textarea>`;

  return { html: '<style>' + PANEL_CSS + '</style>' + PANEL_HTML };
})();
