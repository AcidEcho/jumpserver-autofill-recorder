/**
 * JumpServer 代填脚本录制器 —— 页面侧
 *
 * 要做的事只有三件：
 *   1. 把用户的操作翻译成 JumpServer 认的 target（前缀白名单 + 唯一性校验）
 *   2. 认出用户名 / 密码 / 验证码 / 提交按钮，自动填 {USERNAME} / {SECRET} / code
 *   3. 在顶层页面画一个面板，能改、能排序、能一键复制 JSON
 *
 * v4 Chrome 与 v5 WebLite 的导出规则集中在 compatibility.js。
 */

(function () {
  'use strict';

  if (window.__JMS_RECORDER__) return;
  window.__JMS_RECORDER__ = true;
  if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.id) return;

  const IS_TOP = (() => { try { return window.top === window; } catch (e) { return false; } })();
  const ancestors = location.ancestorOrigins;
  const topSite = IS_TOP ? new URL(location.href).origin : ancestors[ancestors.length - 1];

  const { buildTarget, framePath, checkSteps, resolveTarget } = globalThis.JmsSelectors;
  const { classify, isField, eventTarget, fieldConstraints } = globalThis.JmsFields;
  const { canMove, canDelete, validSeconds, secondsRange } = globalThis.JmsSteps;
  const { basicFields, scriptErrors, exportScript, stepError } = globalThis.JmsCompatibility;

  /* ================= 三、录制 ================= */

  let recording = false;
  let picking = false;
  let draft = null;
  let clickTimer = null;
  // 同一轮录制中，控件身份独立于选择器，允许修改选择器后继续更新原步骤。
  let fieldIds = new WeakMap();

  function resetRecorded() {
    fieldIds = new WeakMap();
    draft = null;
    cancelClickFlush();
  }

  /* ---- 与后台通信 ----
   * 两种通道：
   *  send() —— 尽力而为，用于高频的事件上报（JMS_EVT），失败就丢，不能重试
   *            （重试会造成同一步骤重复入库）。
   *  post() —— 可靠发送，用于面板按钮。带 lastError 捕获、自动重试，
   *            并识别「扩展被重载/更新但页面没刷新」这种必死情况。
   */
  function isDeadError(t) {
    return /invalidated|does not exist|receiving end does not exist|Extension context/i.test(t);
  }

  function send(payload) {
    try {
      chrome.runtime.sendMessage(payload, (resp) => {
        const err = chrome.runtime.lastError;
        if (err && isDeadError(String(err.message || ''))) { markDead(); return; }
        if (!resp?.ok) { showAlert('录制状态同步失败，请重试'); return; }
        if (resp.state) applyState(resp.state);
      });
    } catch (e) {
      if (isDeadError(String((e && e.message) || ''))) markDead();
    }
  }

  function post(msg, retryLeft) {
    const left = retryLeft == null ? 2 : retryLeft;
    return new Promise((resolve) => {
      const finish = (ok) => resolve(ok);
      try {
        chrome.runtime.sendMessage(msg, (resp) => {
          const err = chrome.runtime.lastError;
          if (!err && resp?.ok) {
            if (resp.state) applyState(resp.state);
            clearAlert();
            finish(true);
            return;
          }
          if (!err) {
            showAlert('保存失败，请重试');
            send({ type: 'JMS_HELLO' });
            finish(false);
            return;
          }
          const t = String(err.message || '');
          if (isDeadError(t)) { markDead(); finish(false); return; }
          // 后台多半是被休眠后正在重启，等一下再试一次
          if (left > 0) { setTimeout(() => { post(msg, left - 1).then(finish); }, 250); return; }
          showAlert('操作未送达后台，请再点一次');
          finish(false);
        });
      } catch (e) {
        const t = String((e && e.message) || '');
        if (isDeadError(t)) { markDead(); finish(false); return; }
        if (left > 0) { setTimeout(() => { post(msg, left - 1).then(finish); }, 250); return; }
        finish(false);
      }
    });
  }

  function emit(step) {
    if (!recording) return;
    send({ type: 'JMS_EVT', frames: framePath(), step });
    pulse();
  }

  /**
   * 「点一下输入框就算一步」的落地定时器。
   * 点了输入框之后如果 1 秒内开始输入，走正常的输入流程（value 用输入的内容）；
   * 如果只是点了没输入（浏览器记住了账号密码的场景），1 秒后照样把定位记下来。
   */
  function armClickFlush() {
    cancelClickFlush();
    clickTimer = setTimeout(() => { clickTimer = null; flushDraft(); }, 1000);
  }

  function cancelClickFlush() {
    if (clickTimer) { clearTimeout(clickTimer); clickTimer = null; }
  }

  function takeDraft() {
    cancelClickFlush();
    if (!draft) return;
    const d = draft;
    draft = null;
    const el = d.el;
    if (!el || !el.isConnected) return;

    const info = d.info.role === 'text' ? classify(el) : d.info;
    const value = info.role === 'text' ? el.value || '' : info.value || '';
    let note = '';
    if (info.role === 'text') {
      note = value ? '普通文本将按原值导出，请确认内容' : '输入框为空，请确认是否需要填值';
    }
    // 分步登录常复用同一个 DOM 节点。角色变化时必须保留上一步的选择器和值。
    if (fieldIds.get(el)?.role !== info.role) {
      fieldIds.set(el, { role: info.role, id: 'f' + crypto.getRandomValues(new Uint32Array(3)).join('-') });
    }
    const { id } = fieldIds.get(el);
    const saved = state.steps.find((s) => s._id === id);
    if (saved && saved.value === value && saved.command === info.command) return;
    if (d.prefilled && info.command === 'type') note += (note ? '。' : '') + '原框已有值，脚本会追加输入';
    return {
      _id: id, target: d.target, command: info.command, value, warn: d.warn, note,
      ...fieldConstraints(el, info.role),
    };
  }

  function flushDraft() {
    const step = takeDraft();
    if (step) emit(step);
  }

  function onInput(e) {
    if (!recording) return;
    const el = e.target;
    if (!el || !el.tagName) return;
    if (isOwnUI(el)) return;
    if (!isField(el) || el.type === 'hidden') return;
    const info = classify(el);
    if (info.role === 'click') return;
    if (draft && draft.el !== el) flushDraft();
    cancelClickFlush();
    if (!draft) draft = { el, info, ...buildTarget(el, state.version) };
    if (e.type === 'change') flushDraft();
  }

  /**
   * 是不是录制器自己的界面元素？
   * 面板挂在 shadow DOM 里，事件冒泡到 document 时会被重定向（retarget）成宿主元素，
   * 不拦住的话点「复制 JSON」「＋等待」这类按钮会被当成页面点击录进脚本里。
   */
  function isOwnUI(el) {
    if (!el || !el.tagName) return false;
    if (el.id === '__jms_recorder_host__') return true;
    if (el.getAttribute && el.getAttribute('data-jms')) return true;
    const hostEl = document.getElementById('__jms_recorder_host__');
    return !!(hostEl && hostEl.contains(el));
  }

  function onClick(e) {
    if (!recording && !picking) return;
    const raw = e.target;
    if (!raw || !raw.tagName) return;
    if (isOwnUI(raw)) return;

    if (picking) {
      e.preventDefault();
      e.stopImmediatePropagation();
      const target = buildTarget(raw, state.version).target;
      stopPicking();
      $('editor').querySelector('[name=target]').value = target;
      return;
    }
    const el = eventTarget(raw);
    if (!el || !el.tagName) return;
    // 点击关联标签后，浏览器会向复选框或单选框再派发一次真实点击。
    if (raw !== el && el.matches('input[type=checkbox], input[type=radio]')) return;
    const info = classify(el);

    // 输入框：点一下就把定位记下来，不需要真的输入内容。
    // 场景：浏览器/网站记住了账号密码，用户只是点进去确认一下，
    // 这时页面上根本没有 input 事件，老逻辑会漏掉这一步。
    if (info.command === 'type' || info.command === 'code') {
      if (draft && draft.el !== el) flushDraft();
      const previous = fieldIds.get(el);
      if (previous?.role === info.role && state.steps.some((s) => s._id === previous.id)) return;
      // 又点了一下同一个框 = 用户就是在等这一步，立刻落地。
      // （早先这里是重新计时，结果连点几下就把落地时间一路往后推，永远出不来。）
      if (draft && draft.el === el) { flushDraft(); return; }

      if (el.type === 'hidden') return;
      draft = { el, info, prefilled: !!el.value, ...buildTarget(el, state.version) };

      // value 已经确定的（{USERNAME} / {SECRET} / code 命令 / 框里本来就有值），
      // 不用等输入，点了就出；只有「认不出角色、且框是空的」才等 1 秒看会不会输入。
      // code 命令后端直接忽略 value，所以它也算「值已定」。
      const settled = info.value !== undefined || info.command === 'code'
        || !!((el.value || '').length);
      if (settled) flushDraft();
      else armClickFlush();
      return;
    }

    flushDraft();
    const t = buildTarget(el, state.version);
    emit({
      target: t.target, command: 'click', value: '',
      warn: t.warn, note: info.submit ? '提交按钮' : '',
      ...fieldConstraints(el, info.role),
    });
  }

  document.addEventListener('input', onInput, true);
  document.addEventListener('change', onInput, true);
  document.addEventListener('blur', flushDraft, true);
  document.addEventListener('click', onClick, true);
  // 隐式回车提交由浏览器触发默认按钮的 click，按键本身不能证明提交发生。
  document.addEventListener('submit', flushDraft, true);

  /* ================= 四、录制中的高亮提示 ================= */

  let hlBox = null;
  let hlTip = null;

  function ensureHighlight() {
    if (hlBox) return;
    hlBox = document.createElement('div');
    hlBox.setAttribute('data-jms', 'hl');
    hlBox.style.cssText = 'position:fixed;z-index:2147483646;pointer-events:none;'
      + 'border:2px solid #1e6fd9;background:rgba(30,111,217,.10);border-radius:3px;display:none;';
    hlTip = document.createElement('div');
    hlTip.setAttribute('data-jms', 'tip');
    hlTip.style.cssText = 'position:fixed;z-index:2147483646;pointer-events:none;display:none;'
      + 'background:#1e293b;color:#fff;font:11px/1.5 ui-monospace,Menlo,Consolas,monospace;'
      + 'padding:3px 7px;border-radius:4px;white-space:nowrap;max-width:520px;overflow:hidden;text-overflow:ellipsis;';
    document.documentElement.appendChild(hlBox);
    document.documentElement.appendChild(hlTip);
  }

  function hideHighlight() {
    if (hlBox) hlBox.style.display = 'none';
    if (hlTip) hlTip.style.display = 'none';
  }

  document.addEventListener('mouseover', (e) => {
    if (!recording && !picking) { hideHighlight(); return; }
    if (!e.target?.tagName || isOwnUI(e.target)) { hideHighlight(); return; }
    const el = picking ? e.target : eventTarget(e.target);
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return;
    ensureHighlight();
    hlBox.style.display = 'block';
    hlBox.style.left = r.left + 'px';
    hlBox.style.top = r.top + 'px';
    hlBox.style.width = r.width + 'px';
    hlBox.style.height = r.height + 'px';

    const t = buildTarget(el, state.version);
    const info = classify(el);
    const label = info.role === 'secret' ? 'type  {SECRET}'
      : info.role === 'user' ? 'type  {USERNAME}'
        : info.role === 'code' ? 'code  （弹窗手输）'
          : info.command + (info.value ? '  ' + info.value : '');
    hlTip.textContent = '[' + (picking ? '选取' : label) + ']  ' + t.target;
    hlTip.style.display = 'block';
    hvTipPos(r);
  }, true);

  function hvTipPos(r) {
    const top = r.top > 28 ? r.top - 24 : r.bottom + 4;
    hlTip.style.left = Math.max(4, r.left) + 'px';
    hlTip.style.top = top + 'px';
  }

  document.addEventListener('mouseleave', hideHighlight, true);
  window.addEventListener('scroll', hideHighlight, true);

  /* ================= 五、面板（仅顶层） ================= */

  let host = null;
  let root = null;
  let state = { recording: false, steps: [], version: 'common' };
  let dead = false;      // 扩展被重载/禁用，但本页没刷新 —— 消息发不出去，面板已失效
  let hidden = false;    // 用户主动点 ✕ 收起
  let wasRecording = false;

  /** 扩展上下文失效：面板还在但按钮全部失灵，必须明确告诉用户刷新页面 */
  function markDead() {
    if (dead) return;
    dead = true;
    if (!IS_TOP) return;
    mountPanel();
    const box = root.querySelector('.box');
    if (box) box.classList.add('dead');
    showAlert('扩展已重新加载或更新，本页的录制面板已失效。刷新本页面（F5 / ⌘R）后即可继续使用。', true);
  }

  function showAlert(msg, sticky) {
    if (!root) return;
    const el = $('alert');
    if (!el) return;
    el.textContent = msg;
    el.style.display = '';
    el.classList.toggle('bad', !!sticky);
  }

  function clearAlert() {
    if (!root) return;
    const el = $('alert');
    if (el && !el.classList.contains('bad')) el.style.display = 'none';
  }

  function mountPanel() {
    // 判 root 而不是 host：早先判 host 时，一旦首次 appendChild 失败
    // （文档还没就绪 / 页面正被替换），host 已被赋值，之后就再也不会重试了——
    // 表现正是「面板莫名其妙不出来、按钮点了没反应」。
    if (!IS_TOP || root) return;
    const docEl = document.documentElement;
    if (!docEl) return;   // 文档还没就绪，等下一次状态推送再挂
    if (!host) {
      host = document.createElement('div');
      host.id = '__jms_recorder_host__';
      host.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;z-index:2147483647;';
    }
    if (!host.parentNode) docEl.appendChild(host);
    root = host.attachShadow({ mode: 'open' });
    root.innerHTML = globalThis.JmsPanel.html;
    root.addEventListener('click', onPanelClick, true);
    $('version').addEventListener('change', async e => {
      const version = e.target.value;
      if (!await post({ type: 'JMS_VERSION', version })) $('version').value = state.version;
    });
    $('editor').querySelector('[name=command]').addEventListener('change', updateOptions);
  }

  // root 在 iframe 里永远是 null（只有顶层画面板），所以这里必须判空
  function $(sel) { return root ? root.querySelector('[data-el="' + sel + '"]') : null; }

  function pulse() {
    const c = $('cnt');
    if (!c) return;
    c.style.color = '#1e6fd9';
    setTimeout(() => { c.style.color = ''; }, 220);
  }

  function render() {
    if (!root) return;
    const box = root.querySelector('.box');
    const bd = $('bd');
    const cnt = $('cnt');
    const out = $('out');
    if (out) out.style.display = 'none';
    box.classList.toggle('paused', !!state.paused);
    box.dataset.version = state.version;
    $('version').value = state.version;
    $('tip').textContent = '';

    if (state.recording) box.classList.add('rec'); else box.classList.remove('rec');

    // 开始录制时把之前收起的面板放出来，否则用户看不见自己在录、也停不下来；
    // 反过来，用户收起后不该被后续广播反复弹回来。
    if (recording && !wasRecording) hidden = false;
    wasRecording = recording;
    if (hidden) { host.style.display = 'none'; return; }
    box.style.display = '';
    host.style.display = '';

    if (state.paused) {
      cnt.textContent = '已暂停';
      bd.textContent = '';
      out.value = '';
      $('basic').replaceChildren();
      root.querySelector('[data-act=local]').textContent = state.hasDraft ? '继续本站草稿' : '在本站独立录制';
      return;
    }

    const list = state.steps || [];
    const frameCount = list.filter((s) => s.command === 'select_frame').length;
    cnt.textContent = list.length + ' 步' + (frameCount ? '（含 ' + frameCount + ' 条 iframe 切换）' : '');

    const stopBtn = root.querySelector('[data-act="stop"]');
    if (stopBtn) {
      stopBtn.textContent = state.recording ? '停止录制' : (list.length ? '继续录制' : '开始录制');
    }

    if (!list.length) {
      bd.innerHTML = '<div class="empty">'
        + (state.recording
          ? '录制中…… 在页面上点输入框、点按钮，这里会实时出现步骤。'
          : '点下面的「开始录制」（或浏览器工具栏的扩展图标），<br>然后在页面上正常走一遍登录流程。')
        + '</div>';
      renderBasic();
      return;
    }

    const errors = scriptErrors(state);
    let html = '<ol class="list">';
    for (let i = 0; i < list.length; i += 1) {
      const s = list[i];
      const cls = 'cmd ' + s.command;
      const valCls = s.command === 'type' && /\{SECRET\}/.test(s.value) ? 'val secret' : 'val';
      html += '<li class="row" data-id="' + s._id + '">'
        + '<span class="n">' + s.step + '</span>'
        + '<span class="' + cls + '">' + s.command + '</span>'
        + '<span class="mid">'
        + '<span class="tgt" data-op="edit" title="点击编辑步骤">' + esc(s.target) + '</span>'
        + (s.origin && s.origin !== state.assetOrigin ? '<span class="origin">' + esc(s.origin) + '</span>' : '')
        + (s.timeout ? '<span class="origin">超时 ' + s.timeout + ' 秒</span>' : '')
        + (s.command === 'interactive' ? '<span class="origin">' + (s.optional === false ? '必须验证' : '可选验证') + '</span>' : '')
        + (s.value ? '<span class="' + valCls + '">= ' + esc(s.value) + '</span>' : '')
        + (s.note ? '<span class="warn">' + esc(s.note) + '</span>' : '')
        + (s.warn ? '<span class="warn bad">⚠ ' + esc(s.warn) + '</span>' : '')
        + (errors[i] ? '<span class="warn bad">' + esc(errors[i]) + '</span>' : '')
        + '</span>'
        + '<span class="ops">'
        + '<button data-op="up" ' + (canMove(list, i, 'up') ? 'title="上移"' : 'disabled title="已到当前文档顶部"') + '>↑</button>'
        + '<button data-op="down" ' + (canMove(list, i, 'down') ? 'title="下移"' : 'disabled title="已到当前文档底部"') + '>↓</button>'
        + '<button data-op="del" ' + (canDelete(list, i) ? 'title="删除"' : 'disabled title="请先删除依赖此框架的步骤"') + '>✕</button>'
        + '</span></li>';
    }
    html += '</ol>';
    bd.innerHTML = html;
    renderBasic();
  }

  /** 本地乐观调整顺序后重新编号（后台广播回来会用同一套编号覆盖） */
  function renumberLocal() {
    (state.steps || []).forEach((s, i) => { s.step = i + 1; });
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
  }

  function renderBasic() {
    const box = $('basic');
    const fields = basicFields(state);
    const visible = fields.some(field => field.value);
    box.classList.toggle('show', visible);
    if (!visible) { box.replaceChildren(); return; }
    const rows = fields.map(field => {
      const invalid = !field.value || field.error;
      return '<div class="brow"><span class="bl">' + field.key + '</span>'
        + '<button class="bv' + (invalid ? ' miss' : '') + '" '
        + (invalid ? 'disabled' : 'data-copy="' + esc(field.value) + '" title="复制选择器"') + '>'
        + esc(field.error || field.value || '未录制到') + '</button></div>';
    });
    box.innerHTML = '<h4>basic 模式</h4>' + rows.join('')
      + '<button class="bcopy" data-act="copybasic">复制 basic 配置</button>';
  }

  function copyText(text, tipEl, label) {
    const done = (ok) => {
      if (tipEl) tipEl.textContent = ok ? '已复制' + label
        : '复制失败，已展开文本框，请手动全选复制';
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => done(true), () => fallback(text, tipEl, done));
    } else {
      fallback(text, tipEl, done);
    }
  }

  function fallback(text, tipEl, done) {
    const out = $('out');
    if (out) {
      out.value = text;
      out.style.display = 'block';
      out.focus();
      out.select();
      try {
        if (document.execCommand('copy')) { out.style.display = 'none'; done(true); return; }
      } catch (e) { /* 显示手动复制框 */ }
    }
    done(false);
  }

  function askSeconds(initial) {
    const range = secondsRange(state.version);
    const value = window.prompt('等待秒数（' + range + ' 的整数）', initial)?.trim();
    if (value == null) return;
    if (validSeconds(value, state.version)) {
      $('tip').textContent = '等待 ' + value + ' 秒';
      return value;
    }
    $('tip').textContent = '等待时间需为 ' + range + ' 的整数';
  }

  function updateOptions() {
    const editor = $('editor');
    const command = editor.querySelector('[name=command]');
    editor.querySelector('[name=optional]').parentElement.hidden = command.value !== 'interactive';
  }

  function openEditor(step) {
    const editor = $('editor');
    editor.dataset.id = step?._id || '';
    const command = editor.querySelector('[name=command]');
    command.parentElement.hidden = !!step;
    command.value = step?.command || 'check';
    editor.querySelector('[name=target]').value = step?.target || '';
    editor.querySelector('[name=timeout]').value = step?.timeout ?? '';
    editor.querySelector('[name=optional]').checked = step?.optional !== false;
    root.querySelector('[data-act=pick]').disabled = !!step?.origin && step.origin !== state.site;
    $('editorError').textContent = '';
    updateOptions();
    editor.hidden = false;
    root.querySelector('.box').classList.add('editing');
    editor.querySelector('[name=target]').focus();
  }

  function stopPicking() {
    picking = false;
    hideHighlight();
    $('editorError').textContent = '';
    root.querySelector('[data-act=pick]').textContent = '页面选取';
  }

  function closeEditor() {
    stopPicking();
    $('editor').hidden = true;
    root.querySelector('.box').classList.remove('editing');
  }

  function updateMessage(step, target, options) {
    const message = { type: 'JMS_UPDATE', id: step._id, target, options };
    if (target === step.target || step.inFrame || (step.origin && step.origin !== state.site)) return message;
    if (step.command !== 'type' && step.command !== 'click') return message;
    const { element } = resolveTarget(target);
    let role = step.command;
    if (step.value === '{USERNAME}') role = 'user';
    if (step.value === '{SECRET}') role = 'secret';
    // 目标可能位于尚未加载的下一页，旧控件的属性不能用于新目标。
    message.constraints = element ? fieldConstraints(element, role) : { webError: '', basicError: '' };
    return message;
  }

  async function saveEditor() {
    const editor = $('editor');
    const id = editor.dataset.id;
    const previous = state.steps.find(s => s._id === id);
    const command = previous?.command || editor.querySelector('[name=command]').value;
    const target = editor.querySelector('[name=target]').value.trim();
    const timeout = editor.querySelector('[name=timeout]');
    const options = {};
    if (timeout.value || timeout.validity.badInput) options.timeout = timeout.valueAsNumber;
    if (command === 'interactive') options.optional = editor.querySelector('[name=optional]').checked;
    const step = { command, target, ...options };
    const error = stepError(step, 'v5');
    if (error) { $('editorError').textContent = error; return; }
    const message = previous ? updateMessage(previous, target, options) : { type: 'JMS_ADVANCED', step };
    const save = root.querySelector('[data-act=saveStep]');
    save.disabled = true;
    if (await post(message, id ? 2 : 0)) closeEditor();
    save.disabled = false;
  }

  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || !root || $('editor').hidden) return;
    if (picking) stopPicking();
    else closeEditor();
  }, true);

  async function onPanelClick(e) {
    const path = e.composedPath ? e.composedPath() : [];
    const btn = path.find((n) => n.getAttribute
      && (n.getAttribute('data-act') || n.getAttribute('data-op') || n.getAttribute('data-copy')));
    if (!btn || btn.disabled) return;

    // 点「basic 三件套」里的值：单独复制这一个选择器
    const copyOne = btn.getAttribute('data-copy');
    if (copyOne) {
      const v = copyOne.trim();
      if (v) copyText(v, $('tip'), '选择器');
      return;
    }

    const act = btn.getAttribute('data-act');
    if (act === 'resume' || act === 'local') {
      if (state.paused && e.isTrusted) await post({ type: act === 'resume' ? 'JMS_RESUME' : 'JMS_START' });
      return;
    }
    const op = btn.getAttribute('data-op');
    const row = path.find((n) => n.classList && n.classList.contains('row'));
    const id = row ? row.getAttribute('data-id') : null;
    const tipEl = $('tip');
    const out = $('out');

    if (act === 'advanced') { openEditor(); return; }
    if (act === 'cancelStep') { closeEditor(); return; }
    if (act === 'saveStep') { await saveEditor(); return; }
    if (act === 'pick') {
      if (picking) { stopPicking(); return; }
      picking = true;
      btn.textContent = '取消选取';
      $('editorError').textContent = '点击主页面中的目标元素，按 Esc 取消选取';
      return;
    }
    if (act === 'fold') {
      const folded = root.querySelector('.box').classList.toggle('folded');
      btn.textContent = folded ? '▸' : '▾';
      return;
    }
    if (act === 'hide') {
      closeEditor();
      hidden = true;
      host.style.display = 'none';
      send({ type: 'JMS_HIDE' });   // 记下来：以后别再自动弹面板
      return;
    }
    if (act === 'copy' || act === 'copybasic') {
      // 点击复制时，输入框失焦发出的最后一次更新可能还在后台队列里。
      flushDraft();
      if (!await post({ type: 'JMS_HELLO' })) return;
    }
    if (act === 'copybasic') {
      const fields = basicFields(state).filter(field => field.value);
      const invalid = fields.find(field => field.error);
      if (invalid) { tipEl.textContent = '第 ' + invalid.step + ' 步，' + invalid.error; return; }
      copyText(fields.map(field => field.key + ': ' + field.value).join('\n'), tipEl, ' basic 配置');
      return;
    }
    if (act === 'copy') {
      if (!state.steps.length) { tipEl.textContent = '还没有录到步骤'; return; }
      const errors = scriptErrors(state);
      const index = errors.findIndex(Boolean);
      if (index >= 0) {
        tipEl.textContent = '第 ' + (index + 1) + ' 步，' + errors[index];
        root.querySelectorAll('li.row')[index]?.scrollIntoView({ block: 'nearest' });
        return;
      }
      copyText(JSON.stringify(exportScript(state), null, 2), tipEl, ' ' + state.steps.length + ' 步 JSON');
      return;
    }
    if (act === 'check') {
      const rows = root.querySelectorAll('li.row');
      const results = checkSteps(state.steps);
      const errors = scriptErrors(state);
      let pass = 0;
      let fail = 0;
      for (let i = 0; i < rows.length; i += 1) {
        const error = errors[i] || results[i];
        if (error === null) continue;
        const target = rows[i].querySelector('.tgt');
        target.style.color = error ? '#dc2626' : '#0f7b52';
        rows[i].querySelector('.check-error')?.remove();
        if (!error) { pass += 1; continue; }
        fail += 1;
        const warning = document.createElement('span');
        warning.className = 'warn bad check-error';
        warning.textContent = error;
        target.after(warning);
      }
      tipEl.textContent = !pass && !fail ? '没有可校验的选择器'
        : pass + ' 个唯一命中，' + (fail ? fail + ' 个需手动确认' : '全部可定位 ✔');
      return;
    }
    if (act === 'clear') {
      if (!state.steps.length) { tipEl.textContent = '当前没有步骤'; return; }
      if (out) out.style.display = 'none';
      // 先本地立即生效，再通知后台。这样即使后台被休眠唤醒慢了，
      // 界面也不会像「点了没反应」。
      resetRecorded();
      state.steps = [];
      render();
      tipEl.textContent = '已清空';
      post({ type: 'JMS_CLEAR' });
      return;
    }
    if (act === 'stop') {
      if (recording) flushDraft();
      state.recording = !state.recording;
      recording = state.recording;
      if (recording) resetRecorded();
      else hideHighlight();
      render();
      tipEl.textContent = state.recording ? '已开始录制' : '已停止录制';
      post({ type: state.recording ? 'JMS_START' : 'JMS_STOP' });
      return;
    }
    if (act === 'addsleep') {
      // sleep 在 JumpServer 里是先于「找元素」处理的（app.py:63），target 直接是秒数，
      // 不受前缀白名单约束，也不会因为元素找不到而失败 —— 所以可以安全插入。
      const sec = askSeconds('2');
      if (sec) send({ type: 'JMS_ADD_SLEEP', sec });
      return;
    }

    if (!id) return;
    if (op === 'del') {
      state.steps = state.steps.filter((s) => s._id !== id);
      renumberLocal();
      render();
      post({ type: 'JMS_DELETE', id });
      return;
    }
    if (op === 'up' || op === 'down') {
      const i = state.steps.findIndex((s) => s._id === id);
      const j = op === 'up' ? i - 1 : i + 1;
      if (i >= 0 && j >= 0 && j < state.steps.length) {
        const tmp = state.steps[i];
        state.steps[i] = state.steps[j];
        state.steps[j] = tmp;
        renumberLocal();
        render();
        post({ type: 'JMS_MOVE', id, dir: op });
      }
      return;
    }
    if (op === 'edit') {
      const st = state.steps.find((s) => s._id === id);
      if (!st) return;
      if (state.version === 'v5' && st.command !== 'sleep' && st.command !== 'select_frame') {
        openEditor(st);
        return;
      }
      const next = st.command === 'sleep' ? askSeconds(st.target) : window.prompt(
        '修改选择器（target）\n可用前缀：id=  name=  css=  xpath=\n'
        + '按第一个 = 拆分，值里再出现 = 也没问题',
        st.target
      );
      if (next != null && next.trim() && next !== st.target) {
        const message = updateMessage(st, next.trim());
        st.target = next.trim();
        Object.assign(st, message.constraints);
        if (st.command === 'sleep') st.note = '等待 ' + st.target + ' 秒';
        st.warn = '';
        render();
        post(message);
      }
    }
  }

  /* ================= 六、与后台同步 ================= */

  /** 只接收当前标签页的操作回执和后台广播。 */
  function applyState(next, show = false) {
    // 页面跳转时，上一文档发起的广播可能晚于新页面注入。
    if (next.site && topSite && next.site !== topSite) return;
    next.version ??= 'common';
    if (show) hidden = false;
    // 内容没变就不重绘，免得高频事件把面板刷得来回抖。
    // 首次挂载（root 还没建）时不跳过，否则面板永远出不来。
    if (root && !show && next.paused === state.paused && next.version === state.version
      && next.recording === state.recording
      && JSON.stringify(next.steps) === JSON.stringify(state.steps || [])) return;

    // 新开一轮录制、或步骤被清空 → 之前「已记录过」的输入框要放开，
    // 否则重新录的时候点了输入框什么都不会发生。
    if (next.recording && (!recording || (state.steps.length && !next.steps.length))) {
      resetRecorded();
    }

    state = next;
    recording = next.recording;
    if (!recording) {
      draft = null;
      cancelClickFlush();
      hideHighlight();
    }

    if (!IS_TOP) return;
    if (!root) {
      // 首次：用户没主动关过面板才自动挂（装完插件得让人找得到入口）
      if (recording || next.paused || next.autoShow !== false) { mountPanel(); render(); }
      return;
    }
    render();
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg) return;
    // 后台点图标时用它探测本页有没有注入过：页面比插件先打开的情况下，
    // MV3 不会自动补注入 content script，探测失败后台会主动补一次。
    if (msg.type === 'JMS_PING') { sendResponse({ ok: true, top: IS_TOP }); return; }
    if (msg.type === 'JMS_TAKE_DRAFT') {
      const step = takeDraft();
      if (step) sendResponse({ frames: framePath(), step });
      return;
    }
    if (msg.type !== 'JMS_STATE') return;
    applyState(msg.state, msg.show);
  });

  // 标签页切回来时重新拉一次：MV3 后台可能被休眠过，期间的状态变化要补上
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) send({ type: 'JMS_HELLO' });
  });

  send({ type: 'JMS_HELLO' });

  // 注入时文档可能还没就绪（此时 mountPanel 会跳过），
  // 等 DOM 就绪后再问一次后台，把面板补挂上。
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => send({ type: 'JMS_HELLO' }), { once: true });
  }
})();
