// Core 保存脚本和 WebLite 执行脚本的约束不同，复制时取目标版本可执行的范围。
globalThis.JmsCompatibility = (() => {
  'use strict';

  const versions = ['common', 'v4', 'v5'];
  const advancedCommands = ['check', 'interactive', 'success'];
  const selectorKinds = ['name', 'id', 'class_name', 'css', 'css_selector', 'xpath'];

  function selectorError(target, version) {
    const i = target.indexOf('=');
    if (i < 1 || !target.slice(i + 1).trim()) return '请填写完整的选择器，例如 id=login';
    const kind = target.slice(0, i).toLowerCase();
    if (kind === 'type') return version === 'v5' ? '' : 'type= 选择器仅适用于 v5，可改用 css=';
    if (!selectorKinds.includes(kind)) return '选择器前缀无效';
    if (version !== 'v5' && kind === 'class_name' && /\s/.test(target.slice(i + 1))) return 'v4 的 class_name 只能填写一个类名';
    return '';
  }

  function validOrigin(origin) {
    if (typeof origin !== 'string' || origin.length > 512 || !/^https?:\/\//.test(origin)) return false;
    try {
      const url = new URL(origin);
      return url.origin === origin && url.port !== '0' && !url.hostname.endsWith('.')
        && (/^[a-z0-9-]+(?:\.[a-z0-9-]+)*$/.test(url.hostname) || url.hostname.startsWith('['));
    } catch { return false; }
  }

  function stepError(step, version) {
    const { command, target, value, timeout, optional } = step;
    if (command === 'select_frame') {
      if (version !== 'v4') return 'WebLite 不支持 iframe，请切换到 v4 Chrome';
      return /^(?:index=(?:-1|\d+)|(?:id|name)=.+)$/.test(target) ? '' : 'iframe 需使用 index=、id= 或 name=';
    }
    if (command === 'sleep') {
      return JmsSteps.validSeconds(target, version) ? '' : '等待时间需为 ' + JmsSteps.secondsRange(version) + ' 秒的整数';
    }
    if (advancedCommands.includes(command)) {
      if (version !== 'v5') return command + ' 仅适用于 v5 WebLite';
    } else if (!['type', 'click', 'code'].includes(command)) return '不支持的命令';
    if (timeout != null) {
      if (version !== 'v5') return '步骤超时仅适用于 v5，请切换版本或清除超时';
      if (!Number.isInteger(timeout) || timeout < 1 || timeout > 180) return '超时需为 1–180 秒的整数';
    }
    if (optional != null && (command !== 'interactive' || typeof optional !== 'boolean')) return '仅人工交互可设置是否可选';
    if (version !== 'v4') {
      if (target.length > 1024) return '选择器超过 1024 字符';
      if (value?.length > 4096) return '输入值超过 4096 字符';
      if (step.webError) return step.webError;
    }
    return selectorError(target, version);
  }

  function scriptErrors({ steps, version, assetOrigin }) {
    return steps.map((step, index) => {
      if (version !== 'v4' && index >= 128) return 'WebLite 脚本最多 128 步';
      if (step.step !== index + 1) return '请检查步骤编号';
      if (step.command === 'success' && index !== steps.length - 1) return '成功检测必须放在最后一步';
      if (version !== 'v4' && step.origin && step.origin !== assetOrigin && !validOrigin(step.origin)) {
        return '跨站步骤需使用有效的 HTTP 或 HTTPS 来源';
      }
      return stepError(step, version);
    });
  }

  function exportScript({ steps, version, assetOrigin }) {
    return steps.map(s => {
      const item = { step: s.step, target: s.target, command: s.command, value: s.value ?? '' };
      if (version !== 'v4' && s.origin && s.origin !== assetOrigin) item.origin = s.origin;
      if (version === 'v5' && s.timeout != null) item.timeout = s.timeout;
      if (version === 'v5' && s.command === 'interactive') item.optional = s.optional !== false;
      return item;
    });
  }

  function basicFields({ steps, version, assetOrigin }) {
    const user = steps.find(s => s.command === 'type' && s.value === '{USERNAME}');
    const passwordIndex = steps.findIndex(s => s.command === 'type' && s.value === '{SECRET}');
    const submit = steps.find((s, i) => i > passwordIndex && s.command === 'click'
      && (s.note === '提交按钮' || s.note === '回车提交'));
    const fields = [
      ['username_selector', user],
      ['password_selector', steps[passwordIndex]],
      ['submit_selector', submit],
    ];
    if (version === 'v5') {
      const success = steps.find(s => s.command === 'success');
      const interactive = steps.find(s => s.command === 'interactive');
      if (success) fields.push(['success_selector', success]);
      if (interactive) fields.push(['interactive_selector', interactive]);
    }
    return fields.map(([key, step]) => {
      if (!step) return { key, value: '' };
      const value = step.target;
      let error = selectorError(value, version);
      if (Array.from(value).length > 128) error = 'basic 选择器超过 128 字符';
      else if (step.origin && step.origin !== assetOrigin) error = 'basic 无法跨站代填，请使用脚本';
      else if (step.inFrame) error = 'basic 无法切换 iframe，请使用 v4 脚本';
      else if (version !== 'v4' && step.basicError) error = step.basicError;
      return { key, value, error, step: step.step };
    });
  }

  return { versions, advancedCommands, stepError, scriptErrors, exportScript, basicFields };
})();
