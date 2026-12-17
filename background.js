/**
 * 录制状态只在当前标签页内共享。session 能跨页面刷新、后台休眠保留步骤，
 * 也避免把登录页输入写进磁盘或通过 storage 事件推送给其他页面。
 */
importScripts('steps.js', 'compatibility.js');
const { canMove, canDelete, validSeconds } = globalThis.JmsSteps;
const { versions, advancedCommands, stepError } = globalThis.JmsCompatibility;
const KEY = 'jms_recorder_state';
const KEY_SHOW = 'jms_auto_show';
const CONTENT_FILES = chrome.runtime.getManifest().content_scripts[0].js;
const pending = new Map();

function tabKey(tabId) {
  return KEY + ':' + tabId;
}

// 同一标签页的各个 frame 可能紧接着上报操作，按接收顺序完成读写。
function inTab(tabId, operation) {
  const previous = pending.get(tabId) || Promise.resolve();
  const task = previous.then(operation);
  const done = () => {
    if (pending.get(tabId) === settled) pending.delete(tabId);
  };
  const settled = task.then(done, done);
  pending.set(tabId, settled);
  return task;
}

function currentDraft(session) {
  const state = session.drafts[session.owner] ??= { recording: false, steps: [], seq: 0 };
  state.version ??= 'common';
  return state;
}

// site 是当前顶层页面，owner 是这段录制所属站点。跨站续录时两者可以不同。
async function load(tabId, site) {
  const key = tabKey(tabId);
  const stored = await chrome.storage.session.get(key);
  const session = stored[key] || { site, owner: site, drafts: {} };
  if (session.site !== site) {
    const previous = session.drafts[session.owner];
    if (previous?.recording) {
      previous.recording = false;
      session.pending = session.owner;
    }
    // 跨站流程返回原站后，显示暂停的草稿，方便用户复制或继续录制。
    session.showOnReturn = session.pending === site;
    if (session.showOnReturn) session.pending = null;
    session.site = site;
    session.owner = site;
    await chrome.storage.session.set({ [key]: session });
  }
  return session;
}

function visibleState(session) {
  const { site } = session;
  if (session.pending) {
    return { site, recording: false, steps: [], paused: true, hasDraft: !!session.drafts[site]?.steps.length };
  }
  return { site, assetOrigin: session.owner, ...currentDraft(session) };
}

async function save(tabId, session) {
  const state = visibleState(session);
  await chrome.storage.session.set({ [tabKey(tabId)]: session });
  await chrome.tabs.sendMessage(tabId, { type: 'JMS_STATE', state }).catch(() => {});
  return state;
}

chrome.tabs.onRemoved.addListener((tabId) => {
  inTab(tabId, () => chrome.storage.session.remove(tabKey(tabId)));
});

// 旧版只存了一份全局草稿。只恢复到原标签页，无法判断用途的旧明文需重新录制。
async function migrateDraft() {
  const old = (await chrome.storage.local.get(KEY))[KEY];
  if (!old) return;
  const tab = old.tabId != null && await chrome.tabs.get(old.tabId).catch(() => null);
  if (tab?.url && old.steps.length) {
    for (const step of old.steps) {
      if (step.command !== 'type' || !step.value) continue;
      if (step.value === '{USERNAME}' || step.value === '{SECRET}') continue;
      step.value = '';
      step.warn = '旧版记录的原值已隐藏，请删除本步后重新录制';
    }
    const site = new URL(tab.url).origin;
    const draft = { recording: false, steps: old.steps, seq: old.seq };
    const session = { site, owner: site, drafts: { [site]: draft } };
    await chrome.storage.session.set({ [tabKey(tab.id)]: session });
  }
  await chrome.storage.local.remove(KEY);
}

function pushStep(state, step) {
  state.seq += 1;
  state.steps.push({ _id: 's' + state.seq, value: '', ...step, step: state.steps.length + 1 });
}

// 从现有步骤恢复当前路径，兼容删除、移动、暂停后续录及嵌套 iframe。
function switchFrame(state, path, origin) {
  const current = [];
  for (const step of state.steps) {
    if (step.command !== 'select_frame') continue;
    if (step.target === 'index=-1') current.length = 0;
    else current.push(step.target);
  }
  if (current.some((target, i) => target !== path[i]?.target)) {
    pushStep(state, { target: 'index=-1', command: 'select_frame', origin, note: '切回顶层文档' });
    current.length = 0;
  }
  for (const frame of path.slice(current.length)) {
    pushStep(state, { ...frame, command: 'select_frame', origin, note: '进入 iframe' });
  }
}

function record(state, message, origin) {
  const step = message.step;
  const existing = step._id && state.steps.find((s) => s._id === step._id);
  if (existing) {
    // 更新同一控件的最终值，保留用户调整过的顺序和选择器。
    existing.command = step.command;
    existing.value = step.value;
    existing.note = step.note;
    existing.webError = step.webError;
    existing.basicError = step.basicError;
    return;
  }
  switchFrame(state, message.frames, origin);
  pushStep(state, { ...step, origin, inFrame: message.frames.length > 0 });
}

function renumber(steps) {
  steps.forEach((s, i) => { s.step = i + 1; });
}

async function handleMessage(tabId, site, msg) {
  const session = await load(tabId, site);
  if (msg.type === 'JMS_HIDE') {
    if (session.showOnReturn) {
      session.showOnReturn = false;
      await chrome.storage.session.set({ [tabKey(tabId)]: session });
    }
    await chrome.storage.local.set({ [KEY_SHOW]: false });
    return;
  }
  if (msg.type === 'JMS_HELLO') {
    const settings = await chrome.storage.local.get(KEY_SHOW);
    return { ...visibleState(session), autoShow: !!session.showOnReturn || settings[KEY_SHOW] !== false };
  }
  if (session.pending) {
    if (msg.type !== 'JMS_RESUME' && msg.type !== 'JMS_START') return visibleState(session);
    if (msg.type === 'JMS_RESUME') session.owner = session.pending;
    session.pending = null;
  } else if (msg.type === 'JMS_RESUME') {
    return visibleState(session);
  }
  const state = currentDraft(session);
  switch (msg.type) {
    case 'JMS_EVT':
      if (!state.recording) return visibleState(session);
      record(state, msg, site);
      break;
    case 'JMS_VERSION':
      if (!versions.includes(msg.version)) return visibleState(session);
      state.version = msg.version;
      break;
    case 'JMS_ADVANCED': {
      if (state.version !== 'v5') return visibleState(session);
      const { command, target, timeout, optional } = msg.step;
      const step = { command, target, timeout, optional, origin: site };
      if (!advancedCommands.includes(command) || stepError(step, state.version)) return visibleState(session);
      switchFrame(state, [], site);
      pushStep(state, step);
      break;
    }
    case 'JMS_START':
    case 'JMS_RESUME':
    case 'JMS_STOP':
      state.recording = msg.type !== 'JMS_STOP';
      break;
    case 'JMS_CLEAR':
      state.steps = [];
      state.seq = 0;
      break;
    case 'JMS_ADD_SLEEP': {
      if (!validSeconds(msg.sec, state.version)) return visibleState(session);
      const sec = String(msg.sec);
      pushStep(state, { target: sec, command: 'sleep', origin: site, note: '等待 ' + sec + ' 秒' });
      break;
    }
    case 'JMS_DELETE': {
      const index = state.steps.findIndex(s => s._id === msg.id);
      if (!canDelete(state.steps, index)) return visibleState(session);
      state.steps.splice(index, 1);
      renumber(state.steps);
      break;
    }
    case 'JMS_MOVE': {
      const i = state.steps.findIndex((s) => s._id === msg.id);
      const j = msg.dir === 'up' ? i - 1 : i + 1;
      if (!canMove(state.steps, i, msg.dir)) return visibleState(session);
      [state.steps[i], state.steps[j]] = [state.steps[j], state.steps[i]];
      renumber(state.steps);
      break;
    }
    case 'JMS_UPDATE': {
      const step = state.steps.find((s) => s._id === msg.id);
      if (step && typeof msg.target === 'string') {
        if (step.command === 'sleep') {
          if (!validSeconds(msg.target, state.version)) return visibleState(session);
          step.note = '等待 ' + msg.target + ' 秒';
        }
        if (state.version === 'v5' && msg.options) {
          const { timeout, optional } = msg.options;
          if (timeout != null && (!Number.isInteger(timeout) || timeout < 1 || timeout > 180)) return visibleState(session);
          if (timeout == null) delete step.timeout;
          else step.timeout = timeout;
          if (step.command === 'interactive') step.optional = optional !== false;
        }
        if (msg.constraints) {
          step.webError = msg.constraints.webError;
          step.basicError = msg.constraints.basicError;
        }
        step.target = msg.target;
        step.warn = '';
      }
      break;
    }
    default: return;
  }
  return save(tabId, session);
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const tabId = sender.tab?.id;
  if (tabId == null || !sender.tab.url) return;
  // iframe 即使跨域，也只使用浏览器提供的顶层站点归属。
  const site = new URL(sender.tab.url).origin;
  if (sender.frameId !== 0 && msg.type !== 'JMS_EVT' && msg.type !== 'JMS_HELLO') return;
  inTab(tabId, () => handleMessage(tabId, site, msg)).then(
    (state) => sendResponse({ ok: true, state }),
    () => sendResponse({ ok: false }),
  );
  return true;
});

async function inject(tabId) {
  await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    files: CONTENT_FILES,
  });
}

chrome.runtime.onInstalled.addListener(async (detail) => {
  if (detail.reason === 'install') {
    await chrome.storage.local.set({ [KEY_SHOW]: true });
    await chrome.tabs.create({ url: chrome.runtime.getURL('guide.html') });
    return;
  }
  await migrateDraft();
  const tabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*', 'file://*/*'] });
  await Promise.all(tabs.map((tab) => inject(tab.id).catch(() => {})));
});

chrome.action.onClicked.addListener(async (tab) => {
  // 扩展安装前已打开的页面需要补注入，顶层未就绪时不能只依赖 iframe 的应答。
  const pong = await chrome.tabs.sendMessage(tab.id, { type: 'JMS_PING' }, { frameId: 0 }).catch(() => null);
  if (!pong?.ok) {
    try { await inject(tab.id); } catch (e) { return; }
  }
  await inTab(tab.id, async () => {
    const session = await load(tab.id, new URL(tab.url).origin);
    if (session.pending) {
      await chrome.tabs.sendMessage(tab.id, { type: 'JMS_STATE', state: visibleState(session), show: true });
      return;
    }
    const state = currentDraft(session);
    if (state.recording) {
      // 快捷键停录不会触发输入框失焦，先收取当前 frame 尚未提交的值。
      const draft = await chrome.tabs.sendMessage(tab.id, { type: 'JMS_TAKE_DRAFT' }).catch(() => null);
      if (draft) record(state, draft, session.site);
    }
    state.recording = !state.recording;
    await save(tab.id, session);
  });
});
