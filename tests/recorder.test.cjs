const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { chromium } = require('playwright-core');

// 在两个本地端口运行模拟页面，使用原生扩展消息、存储和剪贴板。
const pages = new Map();
const servers = [];
let browser, worker, site, otherSite;

async function serve() {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html;charset=utf-8' });
    res.end('<!doctype html><body style="padding:30px">' + (pages.get(req.url) || ''));
  });
  servers.push(server);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return 'http://127.0.0.1:' + server.address().port;
}

before(async () => {
  site = await serve();
  otherSite = await serve();
  const extension = process.cwd();
  browser = await chromium.launchPersistentContext('', {
    channel: 'chromium', executablePath: process.env.JMS_CHROMIUM,
    args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension],
  });
  browser.setDefaultTimeout(3500);
  worker = browser.serviceWorkers()[0] || await browser.waitForEvent('serviceworker');
  for (const origin of [site, otherSite]) {
    await browser.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
  }
});

after(async () => {
  if (browser) await browser.close();
  for (const server of servers) server.close();
});

const action = (page, name) => page.locator(`[data-act="${name}"]`);
const rows = page => page.locator('li.row');
const status = (page, text) => action(page, 'stop').filter({ hasText: text }).waitFor();
const version = page => page.locator('[data-el=version]');

async function chooseVersion(page, value) {
  await version(page).selectOption(value);
  await page.locator(`.box[data-version="${value}"]`).waitFor();
}

async function expectBlocked(page, reason, button = 'copy') {
  await page.evaluate(() => navigator.clipboard.writeText('unchanged'));
  await action(page, button).click();
  await page.locator('[data-el=tip]').filter({ hasText: reason }).waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'unchanged');
}

async function open(t, html) {
  const page = await browser.newPage();
  t.after(() => page.close());
  pages.set('/form', html);
  await page.goto(site + '/form');
  await action(page, 'stop').click();
  await status(page, '停止录制');
  return page;
}

async function copy(page) {
  await page.evaluate(() => navigator.clipboard.writeText(''));
  await action(page, 'copy').click();
  await page.waitForFunction(async () => (await navigator.clipboard.readText()).startsWith('['));
  return page.evaluate(async () => JSON.parse(await navigator.clipboard.readText()));
}

test('电话键盘的短信验证码与 MFA 字段均不保存原值', async t => {
  const page = await open(t, `<label for=single>短信验证码</label><input type=tel id=single>
    <input name=mfa_code aria-label="MFA code"><button id=login>登录</button>`);
  await page.locator('#single').fill('marker');
  await page.locator('[name=mfa_code]').fill('marker');
  await page.click('#login');
  const steps = await copy(page);
  assert.deepEqual(steps.map(s => [s.command, s.value]), [['code', ''], ['code', ''], ['click', '']]);
  assert.equal(await worker.evaluate(async () => JSON.stringify(await chrome.storage.session.get(null)).includes('marker')), false);
});

test('同一输入框切换角色时新增步骤，修改同一角色时更新原步骤', async t => {
  const page = await open(t, `<input id=field name=username>
    <button id=next onclick="const f=document.getElementById('field'); f.name='password';f.type='password'">下一步</button>`);
  await page.click('#field');
  await page.click('#next');
  await page.click('#field');
  const expected = [['name=username', '{USERNAME}'], ['id=next', ''], ['name=password', '{SECRET}']];
  assert.deepEqual((await copy(page)).map(s => [s.target, s.value]), expected);
  await page.fill('#field', 'marker');
  assert.deepEqual((await copy(page)).map(s => [s.target, s.value]), expected);
});

test('A 标签页录制时，同站 B 标签页悬停、点击和刷新均不显示选中框或串录', async t => {
  const first = await open(t, '<input name=username><button id=login>登录</button>');
  await chooseVersion(first, 'v5');
  await first.hover('input');
  await first.locator('[data-jms=hl]').waitFor();
  await first.click('input');
  await rows(first).waitFor();

  const second = await browser.newPage();
  t.after(() => second.close());
  await second.goto(first.url());
  for (const refresh of [false, true]) {
    if (refresh) await second.reload();
    await status(second, '开始录制');
    await second.hover('#login');
    assert.equal(await second.locator('[data-jms=hl]').isVisible(), false);
    assert.equal(await second.locator('[data-jms=tip]').isVisible(), false);
    await second.click('#login');
    assert.equal(await rows(second).count(), 0);
    assert.equal(await version(second).inputValue(), 'common');
  }

  await first.bringToFront();
  await status(first, '停止录制');
  assert.equal(await version(first).inputValue(), 'v5');
  assert.deepEqual((await copy(first)).map(step => step.target), ['name=username']);
});

test('同源刷新保留录制，跨站暂停，确认后继续 SSO', async t => {
  const page = await open(t, '<input name=username>');
  await page.click('input');
  await rows(page).waitFor();
  await page.reload();
  await status(page, '停止录制');
  pages.set('/sso', '<input type=password name=password>');
  await page.goto(otherSite + '/sso');
  await page.hover('input');
  await action(page, 'resume').waitFor();
  assert.equal(await rows(page).count(), 0);
  assert.equal(await page.locator('[data-jms=hl]').isVisible(), false);
  await page.click('input');
  await action(page, 'resume').click();
  await status(page, '停止录制');
  await page.click('input');
  const common = await copy(page);
  assert.deepEqual(common.map(s => s.value), ['{USERNAME}', '{SECRET}']);
  assert.equal(common[1].origin, otherSite);
  await chooseVersion(page, 'v4');
  assert.ok((await copy(page)).every(s => !('origin' in s)));
  await chooseVersion(page, 'v5');
  assert.equal((await copy(page))[1].origin, otherSite);
  await expectBlocked(page, '跨站', 'copybasic');
  await action(page, 'hide').click();
  t.after(() => worker.evaluate(() => chrome.storage.local.set({ jms_auto_show: true })));
  await page.goto(site + '/form');
  await status(page, '继续录制');
  assert.equal(await version(page).inputValue(), 'v5');
  const restored = await copy(page);
  assert.deepEqual(restored.map(s => s.value), ['{USERNAME}', '{SECRET}']);
  assert.equal(restored[1].origin, otherSite);
  await action(page, 'check').click();
  assert.match(await rows(page).nth(1).innerText(), /其他站点/);
});

test('跨站选择独立录制，切回原站可恢复原草稿', async t => {
  const page = await open(t, '<input name=username>');
  await page.click('input');
  await rows(page).waitFor();
  pages.set('/local', '<input name=tenant value=office>');
  await page.goto(otherSite + '/local');
  await action(page, 'local').click();
  await status(page, '停止录制');
  await page.click('input');
  assert.deepEqual((await copy(page)).map(s => s.value), ['office']);
  await action(page, 'stop').click();
  await page.goto(site + '/form');
  await status(page, '继续录制');
  assert.deepEqual((await copy(page)).map(s => s.value), ['{USERNAME}']);
});

test('已停止的草稿按站点隔离，独立录制后返回仍能复制旧稿', async t => {
  const page = await open(t, '<input name=tenant value=office>');
  await page.click('input');
  await rows(page).waitFor();
  await action(page, 'stop').click();
  await page.goto(otherSite + '/form');
  await status(page, '开始录制');
  assert.equal(await rows(page).count(), 0);
  await action(page, 'stop').click();
  await status(page, '停止录制');
  await page.click('input');
  await rows(page).waitFor();
  await action(page, 'stop').click();
  await page.goto(site + '/form');
  await status(page, '继续录制');
  assert.equal((await copy(page))[0].value, 'office');
});

test('点击复选框 label 仅切换一次，按导出步骤回放仍为选中', async t => {
  const page = await open(t, '<input type=checkbox id=consent><label for=consent><span>同意协议</span></label>');
  await page.click('label span');
  const steps = await copy(page);
  assert.equal(steps.length, 1);
  assert.equal(steps[0].target, 'id=consent');
  await action(page, 'stop').click();
  await page.reload();
  await page.click('#consent');
  assert.equal(await page.isChecked('#consent'), true);
});

test('选择器命中原控件，保留有意义的属性空格', async t => {
  const page = await open(t, '<input placeholder="账号"><input placeholder="账号 ">');
  await page.locator('input').nth(1).click();
  const [step] = await copy(page);
  const match = await page.evaluate(target => document.querySelector(target.slice(4)) === document.querySelectorAll('input')[1], step.target);
  assert.equal(match, true);
});

test('basic 优先使用密码步骤之后的登录按钮', async t => {
  const page = await open(t, '<input name=username><button id=next>下一步</button><input type=password><button id=login>登录</button>');
  for (const sel of ['[name=username]', '#next', '[type=password]', '#login']) await page.click(sel);
  assert.equal((await copy(page)).length, 4);
  assert.equal(await page.locator('.basic .bv').last().innerText(), 'id=login');
});

test('回车换行和取消回车均不误录，真实回车提交只录一次', async t => {
  const page = await open(t, `<form onsubmit="return false"><input name=username onkeydown="event.preventDefault()">
    <textarea name=note></textarea><input name=password type=password><button id=login type=submit>登录</button></form>`);
  await page.press('[name=username]', 'Enter');
  await page.press('[name=note]', 'Enter');
  await page.fill('[name=password]', 'marker');
  await page.press('[name=password]', 'Enter');
  assert.deepEqual((await copy(page)).map(s => s.command), ['type', 'type', 'click']);
});

test('输入框失焦后选择器仍能找到原控件', async t => {
  const page = await open(t, `<input type=text><input type=text onfocus="this.classList.add('is-focused')"
    onblur="this.classList.remove('is-focused')" value=office>`);
  await page.locator('body input[type=text]').last().click();
  const [step] = await copy(page);
  assert.doesNotMatch(step.target, /is-focused/);
  await action(page, 'check').click();
  assert.match(await page.locator('[data-el=tip]').innerText(), /全部可定位/);
});

test('禁止移动步骤跨过 iframe 边界，允许同框排序', async t => {
  pages.set('/frame', '<input name=username><input type=password name=password>');
  const page = await open(t, '<input name=username><iframe id=inner src=/frame></iframe>');
  const frame = page.frameLocator('#inner');
  await frame.locator('[name=username]').click();
  await frame.locator('[name=password]').click();
  await rows(page).nth(2).waitFor();
  assert.equal(await rows(page).nth(1).locator('[data-op=up]').isDisabled(), true);
  assert.equal(await rows(page).nth(0).locator('[data-op=down]').isDisabled(), true);
  assert.equal(await rows(page).nth(0).locator('[data-op=del]').isDisabled(), true);
  await rows(page).nth(2).locator('[data-op=up]').click();
  assert.equal(await version(page).inputValue(), 'common');
  await expectBlocked(page, 'iframe');
  await chooseVersion(page, 'v5');
  await expectBlocked(page, 'iframe');
  await chooseVersion(page, 'v4');
  assert.deepEqual((await copy(page)).map(s => s.target), ['id=inner', 'name=password', 'name=username']);
});

test('跨域 iframe 沿用顶层录制状态，返回顶层后恢复正确的定位上下文', async t => {
  pages.set('/inner', '<input autocomplete=one-time-code name=code>');
  const page = await open(t, `<iframe src="/empty"></iframe><section><iframe src="${otherSite}/inner"></iframe></section><input name=username>`);
  await page.frameLocator('iframe').nth(1).locator('input').click();
  await rows(page).nth(1).waitFor();
  await page.click('input');
  await chooseVersion(page, 'v4');
  const steps = await copy(page);
  assert.deepEqual(steps.map(s => s.target), ['index=1', 'name=code', 'index=-1', 'name=username']);
  assert.ok(steps.every(s => Object.keys(s).sort().join(',') === 'command,step,target,value'));
});

test('通用、v4 和 v5 的等待边界与旧步骤切换', async t => {
  const page = await open(t, '<input name=username>');
  const enter = async (locator, value) => {
    page.once('dialog', dialog => dialog.accept(value));
    await locator.click();
  };
  await enter(action(page, 'addsleep'), '2.5');
  await enter(action(page, 'addsleep'), '31');
  await page.click('input');
  assert.equal((await copy(page)).length, 1);
  await chooseVersion(page, 'v4');
  await enter(action(page, 'addsleep'), '60');
  await rows(page).nth(1).waitFor();
  await chooseVersion(page, 'v5');
  await expectBlocked(page, '30');
  await chooseVersion(page, 'v4');
  for (const value of ['id=oops', '0', '61', '1']) {
    await enter(rows(page).nth(1).locator('.tgt'), value);
    assert.equal((await copy(page))[1].target, value === '1' ? '1' : '60');
  }
  await chooseVersion(page, 'v5');
  await enter(action(page, 'addsleep'), '0');
  await enter(action(page, 'addsleep'), '30');
  assert.deepEqual((await copy(page)).slice(2).map(s => s.target), ['0', '30']);
});

test('WebLite 拒绝不支持的控件，通用脚本保留四个字段', async t => {
  const page = await open(t, '<input name=username><input type=date id=day><input id=dayText>');
  await page.click('[name=username]');
  const [user] = await copy(page);
  assert.deepEqual(user, { step: 1, command: 'type', target: 'name=username', value: '{USERNAME}' });
  await page.fill('#day', '2026-01-01');
  await chooseVersion(page, 'v5');
  await expectBlocked(page, 'date');
  await rows(page).last().locator('.tgt').click();
  await page.locator('[data-el=editor] [name=target]').fill('id=dayText');
  await action(page, 'saveStep').click();
  assert.equal((await copy(page))[1].target, 'id=dayText');
  await rows(page).last().locator('.tgt').click();
  await page.locator('[data-el=editor] [name=target]').fill('id=day');
  await action(page, 'saveStep').click();
  await expectBlocked(page, 'date');
  await rows(page).last().locator('[data-op=del]').click();
  assert.equal((await copy(page)).length, 1);
});

test('v5 生成 type=，切换版本后提示为通用选择器', async t => {
  const page = await open(t, '<input type=password>');
  await chooseVersion(page, 'v5');
  await page.click('input[type=password]');
  assert.equal((await copy(page))[0].target, 'type=password');
  await chooseVersion(page, 'common');
  await expectBlocked(page, 'type=');
  await chooseVersion(page, 'v5');
  assert.equal((await copy(page))[0].value, '{SECRET}');
});

test('basic 限制 128 字符，脚本校验目标前缀与长度', async t => {
  const page = await open(t, '<input name=username><button id=login>登录</button>');
  await page.click('input');
  await page.click('#login');
  const edit = async target => {
    page.once('dialog', dialog => dialog.accept(target));
    await rows(page).first().locator('.tgt').click();
  };
  await edit('id=' + 'a'.repeat(126));
  await expectBlocked(page, '128', 'copybasic');
  assert.equal((await copy(page))[0].target.length, 129);
  await edit('id=' + 'a'.repeat(1022));
  await expectBlocked(page, '1024');
  await edit('invalid=login');
  await expectBlocked(page, '前缀');
});

test('WebLite 可配置检查、人工交互、成功条件及步骤超时', async t => {
  const page = await open(t, '<input type=text name=username><input id=otp><button id=done onclick="this.remove()">完成</button>');
  await chooseVersion(page, 'v5');
  await page.click('[name=username]');
  await rows(page).first().locator('.tgt').click();
  const editor = page.locator('[data-el=editor]');
  await editor.locator('[name=timeout]').fill('181');
  await action(page, 'saveStep').click();
  assert.ok(await editor.isVisible());
  await editor.locator('[name=timeout]').fill('15');
  await action(page, 'saveStep').click();
  for (const [command, target] of [['check', 'type=text'], ['interactive', 'id=otp'], ['success', 'id=done']]) {
    await action(page, 'advanced').click();
    await editor.locator('[name=command]').selectOption(command);
    if (command === 'interactive') await editor.locator('[name=optional]').uncheck();
    if (command === 'success') {
      await action(page, 'pick').click();
      await page.click('#done');
      assert.equal(await page.locator('#done').count(), 1);
      assert.equal(await editor.locator('[name=target]').inputValue(), target);
    } else {
      await editor.locator('[name=target]').fill(target);
    }
    await action(page, 'saveStep').click();
    await editor.waitFor({state: 'hidden'});
  }
  const steps = await copy(page);
  assert.deepEqual(steps.map(s => s.command), ['type', 'check', 'interactive', 'success']);
  assert.equal(steps[0].timeout, 15);
  assert.equal(steps[2].optional, false);
  assert.ok(steps.every(s => s.command === 'interactive' || !('optional' in s)));
  await action(page, 'check').click();
  assert.match(await page.locator('[data-el=tip]').innerText(), /4 个唯一命中/);
  await rows(page).last().locator('[data-op=up]').click();
  await expectBlocked(page, '最后一步');
  await rows(page).last().locator('[data-op=up]').click();
  await action(page, 'copybasic').click();
  await page.waitForFunction(async () => (await navigator.clipboard.readText()).includes('success_selector: id=done'));
  assert.match(await page.evaluate(() => navigator.clipboard.readText()), /interactive_selector: id=otp/);
  await chooseVersion(page, 'common');
  await expectBlocked(page, 'v5');
});

test('WebLite 步数、选择器、原值和超时上下限', () => {
  require('../steps.js');
  require('../compatibility.js');
  const { scriptErrors, stepError, basicFields } = globalThis.JmsCompatibility;
  const input = { command: 'type', target: 'id=' + 'a'.repeat(1021), value: 'a'.repeat(4096), timeout: 180 };
  const steps = Array.from({length: 128}, (_, i) => ({...input, step: i + 1}));
  assert.ok(scriptErrors({steps, version: 'v5'}).every(error => !error));
  steps.push({...input, step: 129});
  assert.match(scriptErrors({steps, version: 'v5'}).at(-1), /128/);
  assert.match(stepError({...input, value: input.value + 'a'}, 'v5'), /4096/);
  assert.match(stepError({...input, timeout: 0}, 'v5'), /180/);
  assert.match(stepError({...input, timeout: 1.5}, 'v5'), /180/);
  const user = {...input, value: '{USERNAME}', target: 'id=' + 'a'.repeat(125)};
  assert.equal(basicFields({steps: [user], version: 'v5'})[0].error, '');
});

test('悬停按钮内部文字和关联标签时预览与导出相同', async t => {
  const page = await open(t, '<label for=user>账号</label><input id=user><button id=login><span>登录</span></button>');
  for (const selector of ['label', '#login span']) {
    await page.hover(selector);
    const preview = await page.locator('[data-jms=tip]').innerText();
    await page.click(selector);
    const step = (await copy(page)).at(-1);
    assert.ok(preview.endsWith(step.target));
  }
});

test('录制中隐藏面板，后台停录后重新开始恢复面板', async t => {
  const page = await open(t, '<input name=username>');
  await action(page, 'hide').click();
  await worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({active: true, lastFocusedWindow: true});
    for (const recording of [false, true]) {
      await chrome.tabs.sendMessage(tab.id, {type: 'JMS_STATE', state: {steps: [], recording}}).catch(() => {});
    }
  });
  await status(page, '停止录制');
});
