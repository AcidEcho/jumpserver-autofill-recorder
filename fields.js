// 悬停预览与实际录制共用控件定位及角色识别。
globalThis.JmsFields = (() => {
  'use strict';

  function norm(s) {
    return String(s || '').toLowerCase().replace(/[\s_\-[\]()]/g, '');
  }

  const RE_CODE = /(captcha|verifycode|verificationcode|smscode|vcode|authcode|checkcode|securitycode|dynamiccode|devicecode|onetimecode|otp|mfacode|2facode|twofactorcode|验证码|校验码|短信码|动态码|图形码|口令)/;
  const RE_SECRET = /(password|passwd|pwd|passphrase|密码|密碼)/;
  const RE_USER = /(username|userid|useraccount|uname|usrname|account|acct|loginname|email|mail|mobile|phone|tel|账号|帐号|用户名|手机号|邮箱|工号)/;
  const RE_SUBMIT = /(login|signin|submit|continue|next|confirm|登录|登陆|提交|确定|确认|下一步|完成)/;

  function isField(el) {
    const tag = el.tagName.toLowerCase();
    if (tag === 'textarea' || tag === 'select') return true;
    if (tag !== 'input') return false;
    const t = (el.getAttribute('type') || 'text').toLowerCase();
    return ['text', 'password', 'email', 'tel', 'number', 'search', 'url', 'date', 'hidden'].indexOf(t) >= 0;
  }

  // 切换“显示密码”会改变 type，已识别的密码控件仍按占位符处理。
  const passwordFields = new WeakMap();

  function fieldRole(el, type, attributes) {
    const autocomplete = (el.getAttribute('autocomplete') || '').toLowerCase().split(/\s+/);
    const label = norm(Array.from(el.labels || [], l => l.textContent).join(' '));
    const names = [el.name, el.id];
    // 短信验证码也常用 tel 唤起数字键盘，显式标签优先于输入类型推断。
    if (autocomplete.includes('one-time-code')) return 'code';
    if (type === 'password' || autocomplete.includes('current-password')
      || autocomplete.includes('new-password')) return 'secret';
    if (autocomplete.includes('username')) return 'user';
    if (RE_CODE.test(attributes) || RE_CODE.test(label) || names.some(name => /^(mfa|2fa)$/i.test(name))) return 'code';

    // 相邻容器可能属于上一行，只有控件本身缺少线索时才参考它。
    if (names.some((name) => /^(pass|psw|pswd|secret)$/i.test(name))) return 'secret';
    if (RE_SECRET.test(attributes) || RE_SECRET.test(label) || passwordFields.get(el) === (el.name || el.id)) return 'secret';
    if (RE_USER.test(attributes) || RE_USER.test(label) || names.some((name) => /^(user|login)$/i.test(name))) return 'user';
    const prev = el.previousElementSibling;
    const hint = prev && /^(LABEL|SPAN|DIV|P|TD|TH)$/.test(prev.tagName) ? norm(prev.textContent.slice(0, 80)) : '';
    if (RE_CODE.test(hint)) return 'code';
    if (RE_SECRET.test(hint)) return 'secret';
    if (RE_USER.test(hint) || type === 'email' || type === 'tel') return 'user';
    return 'text';
  }

  function classify(el) {
    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute('type') || '').toLowerCase();
    const blob = norm([
      el.getAttribute('name'), el.getAttribute('id'), el.getAttribute('placeholder'),
      el.getAttribute('aria-label'), el.getAttribute('autocomplete'),
      el.getAttribute('title'), el.getAttribute('class'),
    ].filter(Boolean).join(' '));

    if (tag === 'button' || (tag === 'input' && ['submit', 'button', 'image', 'reset'].indexOf(type) >= 0)
      || el.getAttribute('role') === 'button' || tag === 'a') {
      const txt = norm((el.value || '') + ' ' + (el.textContent || ''));
      return {
        role: 'click', command: 'click',
        submit: type === 'submit' || (el.form && el.type === 'submit') || RE_SUBMIT.test(txt) || RE_SUBMIT.test(blob),
      };
    }
    if (isField(el) || el.isContentEditable) {
      const role = fieldRole(el, type, blob);
      if (role === 'secret') {
        passwordFields.set(el, el.name || el.id);
        return { role, command: 'type', value: '{SECRET}' };
      }
      if (role === 'code') return { role, command: 'code' };
      if (role === 'user') return { role, command: 'type', value: '{USERNAME}' };
      return { role, command: 'type' };
    }
    return { role: 'click', command: 'click', submit: false };
  }

  /**
   * 点到 label 时，找它关联的输入控件。
   * 有的登录页 label 盖在输入框上，有的用 for 关联，有的只是同容器里的兄弟节点，
   * 这里从最有把握的开始依次猜，猜不出来就按原元素处理。
   */
  function eventTarget(raw) {
    if (raw.matches('input, select, textarea')) return raw;
    const el = raw.closest('button, a, [role="button"], label') || raw;
    if (el.tagName !== 'LABEL') return el;
    if (el.control) return el.control;
    const inner = el.querySelector('input,select,textarea');
    if (inner && isField(inner)) return inner;
    const next = el.nextElementSibling;
    if (next && isField(next)) return next;
    const p = el.parentElement;
    if (p) {
      const fields = Array.prototype.filter.call(p.querySelectorAll('input,select,textarea'), isField);
      if (fields.length === 1) return fields[0];
    }
    return el;
  }

  // 只记录控件能力，供切换目标版本后重新校验。表单原值不进入这些元数据。
  function fieldConstraints(el, role) {
    const type = el.tagName === 'INPUT' ? el.type : el.tagName.toLowerCase();
    let webError = '';
    let basicError = '';
    if (role === 'click') {
      if (!(el instanceof HTMLElement)) webError = 'WebLite 仅可点击 HTML 元素';
      if (!el.matches('button, a, input[type=submit], input[type=button]')) basicError = 'basic 需要标准提交按钮';
    } else if (role !== 'code') {
      if (!['text', 'email', 'tel', 'password', 'search', 'url', 'number', 'textarea'].includes(type)) {
        webError = 'WebLite 无法向 ' + type + ' 控件输入';
      } else if (el.readOnly || el.disabled) webError = 'WebLite 需要可编辑的输入框';
      if (role === 'user' && !['text', 'email', 'tel'].includes(type)) basicError = 'basic 账号框需为 text、email 或 tel';
      if (role === 'secret' && type !== 'password') basicError = 'basic 密码框需为 password 类型';
    }
    return { webError, basicError: basicError || webError };
  }

  return { classify, isField, eventTarget, fieldConstraints };
})();
