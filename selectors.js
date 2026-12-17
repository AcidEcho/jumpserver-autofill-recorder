// 同一套定位规则用于页面录制、iframe 切换和面板校验。
globalThis.JmsSelectors = (() => {
  'use strict';

  const SAFE_ID_RE = /^[A-Za-z][\w-]*$/;
  const SAFE_CLASS_RE = /^[A-Za-z_-][\w-]*$/;

  function escAttr(v) {
    return String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  }

  // 仅仅命中一个元素还不够，必须是用户操作的那个元素。
  function targetsElement(el, selector) {
    try {
      const matches = el.ownerDocument.querySelectorAll(selector);
      return matches.length === 1 && matches[0] === el;
    } catch (e) { return false; }
  }

  function stableClasses(el) {
    const transient = /(^|[-_])(focus(ed|ing)?|active|hover(ed)?|selected|dirty|touched|valid|invalid|error|disabled|checked)([-_]|$)/i;
    return Array.from(el.classList).filter(c => SAFE_CLASS_RE.test(c) && !looksGenerated(c)
      && !transient.test(c) && !/^(ng|v|css|jsx)-/.test(c));
  }

  /** 由近及远拼 CSS 路径，遇到稳定 id 就截断 */
  function cssPath(el) {
    const parts = [];
    let node = el;
    let guard = 0;
    while (node && node.nodeType === 1 && guard++ < 12) {
      if (node === document.documentElement) { parts.unshift('html'); break; }
      const id = node.getAttribute('id');
      if (id && SAFE_ID_RE.test(id) && !looksGenerated(id) && targetsElement(node, '#' + id)) {
        parts.unshift('#' + id);
        break;
      }
      let part = node.nodeName.toLowerCase();
      const cls = stableClasses(node);
      if (cls.length) part += '.' + cls.slice(0, 2).join('.');
      const parent = node.parentElement;
      if (parent) {
        const sibs = Array.prototype.filter.call(parent.children, (c) => c.nodeName === node.nodeName);
        if (sibs.length > 1) part += ':nth-of-type(' + (sibs.indexOf(node) + 1) + ')';
      }
      parts.unshift(part);
      node = node.parentElement;
    }
    const sel = parts.join(' > ');
    return targetsElement(el, sel) ? sel : null;
  }

  function xpathOf(el) {
    const parts = [];
    let node = el;
    while (node && node.nodeType === 1) {
      let i = 1;
      let sib = node.previousElementSibling;
      while (sib) {
        if (sib.nodeName === node.nodeName) i += 1;
        sib = sib.previousElementSibling;
      }
      parts.unshift(node.nodeName.toLowerCase() + '[' + i + ']');
      node = node.parentElement;
    }
    return '/' + parts.join('/');
  }

  /** 判断属性值是否像框架自动生成的（这类值重启/刷新后会变，不能用于代填） */
  function looksGenerated(v) {
    if (/\d{4,}/.test(v)) return true;                 // el-input-1234 / ember1234 / field_0001
    if (/[0-9a-f]{8,}/i.test(v)) return true;          // 8 位以上连续 hex，疑似 hash
    if (/(^|[-_])[0-9a-f]{6,}([-_]|$)/i.test(v)) return true; // -3f2a1b- 这类随机串
    if (/(^|[-_])r[0-9]+([-_]|$)/i.test(v)) return true;      // react/scss-module 的 :r1: 变体
    // 框架 useId 模式：el-id-821-4 / ed-id-8212-4 / ant-id-3-1（不限制位数，821 和 8212 都算）
    if (/^[A-Za-z][\w]*?[-_]id[-_]\d/i.test(v)) return true;
    // 后缀是 -数字 / _数字：input-3、field_2（序号随 DOM 结构变化）
    if (/(^|[-_])\d+$/.test(v)) return true;
    return false;
  }

  /** 按可见文本生成相对 XPath（按钮/链接用它，比长 css 路径稳） */
  function xpathByText(el) {
    const tag = el.tagName.toLowerCase();
    const text = (el.textContent || '').trim().replace(/\s+/g, ' ');
    if (!text || text.length > 40) return null;
    const quote = text.includes('"') ? "'" : '"';
    if (text.includes(quote)) return null;
    const xp = '//' + tag + '[normalize-space(.)=' + quote + text + quote + ']';
    if (resolveTarget('xpath=' + xp).element === el) return xp;
    return null;
  }

  // 同名隐藏控件也会被 Selenium 命中，只有唯一的 name 才能优先于 id。
  function stableAttribute(el, key) {
    const value = el.getAttribute(key);
    if (!value || value !== value.trim() || looksGenerated(value)) return '';
    if (key === 'id' && !SAFE_ID_RE.test(value)) return '';
    const selector = '[' + key + '="' + escAttr(value) + '"]';
    return targetsElement(el, selector) ? value : '';
  }

  function buildTarget(el, version = 'common') {
    const tag = (el.tagName || '').toUpperCase();
    const isForm = tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA';

    const id = (el.getAttribute('id') || '').trim();
    for (const key of isForm ? ['name', 'id'] : ['id', 'name']) {
      const value = stableAttribute(el, key);
      if (value) return { target: key + '=' + value, by: key, warn: '' };
    }

    // id/name 都不可用（含随机生成的 id）—— 按稳定性逐级退化。
    // 随机生成的 id 一律不输出（刷新后会变，Selenium 必找不到元素）。
    // 把「为什么没用 id=」写进 warn，面板上能看到，方便人工复核。
    const idWarn = (id && looksGenerated(id)) ? ('id=' + id + ' 疑似框架生成，已跳过') : '';

    // 1) data-* 测试属性
    const dataAttrs = ['data-testid', 'data-test', 'data-id', 'data-name', 'data-role'];
    for (let i = 0; i < dataAttrs.length; i += 1) {
      const v = el.getAttribute(dataAttrs[i]);
      if (v) {
        const sel = '[' + dataAttrs[i] + '="' + escAttr(v) + '"]';
        if (targetsElement(el, sel)) return { target: 'css=' + sel, by: 'css', warn: idWarn };
      }
    }

    // 2) 语义属性 placeholder / aria-label（登录页输入框大多有）
    const semAttrs = ['placeholder', 'aria-label'];
    for (let i = 0; i < semAttrs.length; i += 1) {
      const v = el.getAttribute(semAttrs[i]) || '';
      if (v.trim() && !looksGenerated(v)) {
        const sel = tag.toLowerCase() + '[' + semAttrs[i] + '="' + escAttr(v) + '"]';
        if (targetsElement(el, sel)) return { target: 'css=' + sel, by: 'css', warn: idWarn };
      }
    }

    // 3) 稳定的 class（框架样式名如 ed-button--primary 通常不随机）
    const classes = stableClasses(el);
    for (let i = 0; i < classes.length; i += 1) {
      const sel = tag.toLowerCase() + '.' + classes[i];
      if (targetsElement(el, sel)) return { target: 'css=' + sel, by: 'css', warn: idWarn };
    }

    // 4) 表单控件：tag[type=...] 全页唯一即可
    if (isForm) {
      const t = (el.getAttribute('type') || '').toLowerCase();
      if (t) {
        if (version === 'v5' && targetsElement(el, '[type="' + escAttr(t) + '"]')) {
          return { target: 'type=' + t, by: 'type', warn: idWarn };
        }
        const sel = tag.toLowerCase() + '[type="' + t + '"]';
        if (targetsElement(el, sel)) return { target: 'css=' + sel, by: 'css', warn: idWarn };
      }
    }

    // 5) 非表单元素（按钮/链接）：按可见文本走相对 XPath，比长 css 路径稳
    if (!isForm) {
      const xp = xpathByText(el);
      if (xp) return { target: 'xpath=' + xp, by: 'xpath', warn: idWarn };
    }

    // 6) CSS 路径
    const cp = cssPath(el);
    if (cp) return { target: 'css=' + cp, by: 'css', warn: idWarn };

    // 7) XPath 绝对路径（最后手段）
    return {
      target: 'xpath=' + xpathOf(el), by: 'xpath',
      warn: (idWarn ? idWarn + '；' : '') + '已退化为 XPath 绝对路径，页面改版后容易失效',
    };
  }

  function framePath() {
    const path = [];
    for (let win = window; win !== win.top; win = win.parent) {
      // 跨域时 frameElement 为空，仍能用父窗口的 frames 顺序确定索引。
      const frame = win.frameElement;
      const id = frame && stableAttribute(frame, 'id');
      const name = frame && stableAttribute(frame, 'name');
      if (id || name) {
        path.unshift({ target: id ? 'id=' + id : 'name=' + name });
        continue;
      }
      const parent = win.parent;
      let index = 0;
      while (index < parent.length && parent.frames[index] !== win) index += 1;
      path.unshift(index < parent.length
        ? { target: 'index=' + index }
        : { target: 'index=0', warn: '无法识别 iframe 序号，请手动确认' });
    }
    return path;
  }

  function resolveTarget(target, doc = document) {
    const split = target.indexOf('=');
    const by = target.slice(0, split).trim().toLowerCase();
    const value = target.slice(split + 1);
    if (split <= 0 || !value.trim()) return { error: '选择器需包含前缀和目标' };
    let matches;
    try {
      switch (by) {
        case 'id': matches = doc.querySelectorAll('#' + CSS.escape(value)); break;
        case 'name':
        case 'type': matches = doc.querySelectorAll('[' + by + '="' + escAttr(value) + '"]'); break;
        case 'css':
        case 'css_selector': matches = doc.querySelectorAll(value); break;
        case 'class_name': matches = doc.getElementsByClassName(value); break;
        case 'xpath': {
          const result = doc.evaluate(value, doc, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
          matches = { length: result.snapshotLength, 0: result.snapshotItem(0) };
          break;
        }
        default: return { error: '选择器前缀无效' };
      }
    } catch { return { error: '选择器语法错误' }; }
    if (matches.length > 1) return { error: '命中 ' + matches.length + ' 个元素，请使用唯一选择器' };
    if (matches[0]?.nodeType !== 1) return { error: '未找到元素' };
    return { element: matches[0], error: '' };
  }

  // 按脚本顺序切换校验文档，避免把顶层同名元素当成 iframe 内的命中。
  function checkSteps(steps) {
    let doc = document;
    return steps.map(({ command, target, origin }) => {
      if (command === 'sleep') return null;
      if (origin && origin !== new URL(location.href).origin) return '此步属于其他站点，请前往对应页面校验';
      const split = target.indexOf('=');
      if (split <= 0 || !target.slice(split + 1).trim()) return '选择器需包含前缀和目标';
      const by = target.slice(0, split).trim().toLowerCase();
      const value = target.slice(split + 1);
      if (command === 'select_frame' && target === 'index=-1') {
        doc = document;
        return '';
      }
      if (!doc) return '无法访问当前 iframe，请手动确认';
      if (command !== 'select_frame') return resolveTarget(target, doc).error;

      let frame;
      if (by === 'index' && /^\d+$/.test(value)) {
        frame = doc.defaultView.frames[Number(value)];
      } else if (by === 'id' || by === 'name') {
        const matches = doc.querySelectorAll('[' + by + '="' + escAttr(value) + '"]');
        if (matches.length === 1) frame = matches[0].contentWindow;
      }
      doc = null;
      if (!frame) return '无法唯一定位 iframe';
      try {
        doc = frame.document;
        return '';
      } catch (e) {
        return '跨域 iframe，请手动确认内部选择器';
      }
    });
  }

  return { buildTarget, framePath, checkSteps, resolveTarget };
})();
