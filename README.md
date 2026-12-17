# JumpServer 代填脚本录制器

在 Chrome 中走一遍登录流程，生成 JumpServer Web 资产自动代填所需的 **脚本 JSON** 或 **basic 选择器**。录制时可以预览每次点击对应的元素，导出前可以修改步骤、校验选择器并检查版本兼容性。

[下载 ZIP](https://github.com/AcidEcho/jumpserver-autofill-recorder/archive/refs/heads/main.zip) · [查看导出示例](sample-output.json) · [反馈问题](https://github.com/AcidEcho/jumpserver-autofill-recorder/issues)

![在本地示例登录页录制用户名、密码、动态验证码和登录按钮，面板显示四步均可唯一定位](recorder-preview.png)

## 安装

1. 下载并解压 ZIP，将扩展目录保存在固定位置。扩展可直接加载，免构建。
2. 在 Chrome 地址栏打开 `chrome://extensions/`，启用右上角的「开发者模式」。
3. 点击「加载已解压的扩展程序」，选择直接包含 `manifest.json` 的目录。首次安装会自动打开使用指引。

## 录制并导出

1. 在浏览器中打开目标 Web 资产的登录页。在右下角面板选择「目标版本」，不确定时用默认的「通用兼容」。
2. 点击「开始录制」，按登录顺序点击输入框和按钮。浏览器已记住账号或密码时，点一下对应输入框即可记录。
3. 点击「停止录制」。在表单所在页面点击「校验选择器」，确认目标元素唯一命中。点击选择器可以修改定位方式，用 ↑ ↓ 调整步骤顺序。
4. 检查普通文本的原值提示，处理标红的兼容性问题。打开 JumpServer 对应 Web 资产的「Web 设置」，按下表填写「自动代填」。

| 自动代填模式 | 适用场景 | 填写方式 |
|---|---|---|
| `basic` | 同一页面上的账号、密码和登录按钮 | 点击面板底部的选择器，逐项粘贴到同名字段。也可用「复制 basic 配置」一次复制所有已识别的字段 |
| `script` | 分步登录、验证码、等待、跨站 SSO 或 iframe | 点击「复制 JSON」，把整个数组粘贴到脚本字段 |

点击浏览器工具栏的扩展图标或按 `Alt + Shift + R` 也能开始或停止录制。**面板右上角的 × 只隐藏面板**，结束录制请用「停止录制」、扩展图标或快捷键。

### 导出示例

上图中的四步操作会生成下面的 JSON。JumpServer 在执行时替换 `{USERNAME}` 和 `{SECRET}`，执行 `code` 时由用户输入当次验证码。

```json
[
  { "step": 1, "target": "name=username", "command": "type", "value": "{USERNAME}" },
  { "step": 2, "target": "name=password", "command": "type", "value": "{SECRET}" },
  { "step": 3, "target": "name=sms_code", "command": "code", "value": "" },
  { "step": 4, "target": "id=login_button", "command": "click", "value": "" }
]
```

`target` 取决于实际页面。仓库还提供了分两次提交、最后等待 2 秒的示例。使用该文件时只复制 `script` 字段里的数组。[查看完整示例](sample-output.json)

## 选择目标版本

| 目标版本 | 等待秒数 | 导出行为 |
|---|---|---|
| 通用兼容（默认） | 1–30 | 使用共同支持的命令，跨站步骤附带 `origin` |
| v4 Chrome | 1–60 | 保留 `select_frame`，只导出 `step`、`target`、`command` 和 `value` |
| v5 WebLite | 0–30 | 支持 `type=`、`check`、`interactive` 和 `success`，跨站步骤附带 `origin` |

目标版本随草稿保存。切换版本时，面板会重新检查已有步骤。通用及 v5 脚本最多 128 步，每步 `target` 最多 1024 字符，`value` 最多 4096 字符。

### 跨站登录和 iframe

- **单点登录（SSO）** 请从资产原站开始，在同一标签页完成跳转。协议、主机或端口变化时录制会暂停。确认目标站点后点「继续跨站登录」，把新步骤追加到原脚本。若两个站点需要独立的脚本，选「在本站独立录制」。
- **iframe** 内的表单需使用 v4 Chrome 的 `script` 模式。扩展自动添加 `select_frame` 步骤。同源 iframe 可以直接校验，跨域 iframe 内的选择器需要手动确认。WebLite 仅支持主页面。

### v5 条件与验证

点击「＋ 条件与验证」，输入选择器或用「页面选取」指定元素。按 `Esc` 可取消选取。点击已录制的选择器可以设置 1–180 秒超时。

| 步骤 | 使用时机 |
|---|---|
| `check` | 等待目标元素可见，例如点击「下一步」后等待密码框出现 |
| `interactive` | 需要人工完成验证时使用。偶尔才出现的验证可以设为可选 |
| `success` | 选择登录后才出现的元素，例如用户菜单，放在最后一步 |

`basic` 模式提取 `username_selector`、`password_selector` 和 `submit_selector`，每个选择器最多 128 字符。v5 还可从成功检测和人工交互步骤提取 `success_selector`、`interactive_selector`。脚本和高级字段的可用性取决于 JumpServer 版本及授权。

兼容性规则参考 [Chrome v4.10.22](https://github.com/jumpserver/jumpserver/blob/v4.10.22/apps/terminal/applets/chrome/app.py)、[Core v5.2.1](https://github.com/jumpserver/jumpserver/blob/v5.2.1/apps/assets/validators.py#L86) 和 [WebLite v5.2.1](https://github.com/jumpserver/luna/blob/v5.2.1/packages/web-proxy/src/credentials.ts#L50)。

## 录制数据与权限

- **普通文本会按原值保存和导出。** 录制时先查看悬停提示，确认账号、密码和验证码分别识别为 `{USERNAME}`、`{SECRET}` 和 `code`。如果敏感字段被识别为普通文本，请删除该步骤。
- 每个标签页独立录制，草稿保存在 `chrome.storage.session` 中，刷新页面可以恢复。关闭标签页、重载扩展或重启浏览器前请先复制脚本。面板的自动显示偏好保存在 `chrome.storage.local` 中。
- 扩展在浏览器本地生成配置。`<all_urls>` 用于在不同站点及其 iframe 中加载录制脚本，`activeTab` 和 `scripting` 用于点击图标时向已打开的页面补充注入。`storage` 保存草稿和偏好，`clipboardWrite` 用于复制配置。

## 常见问题

| 现象 | 处理方法 |
|---|---|
| 面板被隐藏 | 点击扩展图标切换录制状态。重载扩展后若页面提示失效，刷新目标页面 |
| 再次点击输入框没有新增步骤 | 同一轮录制会更新同一字段的值。删除该步骤后可重新录制。分步登录复用同一个输入框时，账号、密码和验证码会各记一步 |
| 选择器提示「未找到元素」或「其他站点」 | 回到对应站点和表单所在的步骤，等待页面加载后再校验。校验只查询当前页面能访问的元素 |
| 回放时输入内容重复 | `type` 会追加输入。检查页面默认值和浏览器预填内容 |
| 复制失败 | 在面板展开的文本框中全选并手动复制 |

## 开发与测试

<details>
<summary>文件结构与选择器规则</summary>

| 文件 | 作用 |
|---|---|
| `manifest.json` | Chrome Manifest V3 清单、权限、内容脚本及快捷键 |
| `selectors.js` | 生成唯一选择器、获取 iframe 路径、按脚本顺序校验定位结果 |
| `fields.js` | 解析关联控件，识别账号、密码、验证码和提交按钮 |
| `steps.js` | 面板和后台共用的 iframe 排序、删除及等待时间校验 |
| `compatibility.js` | 目标版本校验、脚本导出和 basic 字段提取 |
| `panel.js` | 悬浮面板和步骤编辑器的界面模板及样式 |
| `content.js` | 记录操作、预览选择器、渲染 Shadow DOM 悬浮面板和导出脚本 |
| `background.js` | 按标签页汇总步骤、补充 `select_frame`，用 `chrome.storage.session` 保存当前会话 |
| `guide.html` | 使用指引（安装后自动打开） |
| `sample-output.json` | 录制导出样例（含 `sleep`） |
| `make_icons.py` | 使用 Python 标准库生成 PNG 图标 |
| `tests/recorder.test.cjs` | 使用 Chromium 和 Playwright 对实际扩展进行回归测试 |

- `target` 按第一个 `=` 拆分，通用前缀包括 `name`、`id`、`class_name`、`css_selector`、`css` 和 `xpath`。`select_frame` 支持 `index=`、`id=` 和 `name=`。
- 点击标签时，录制器会查找 `for` 指向的控件、内嵌控件或同一容器中的唯一输入框。
- `looksGenerated` 会跳过疑似动态生成的 `id` 和 `name`，例如 `ed-id-821-4`、`input-3` 和 `field_2`。录制器依次尝试 `data-*`、语义属性、稳定类名、控件类型、文本 XPath 和 CSS 路径，最后使用绝对 XPath。

</details>

<details>
<summary>历史验证记录与面板响应机制（2026-09-23）</summary>

| 测试 | 方式 | 结果 |
|---|---|---|
| Test A：录制逻辑 | 真实 Chrome + CDP 注入 content.js（mock background），真实鼠标/键盘走登录流程 | 13/13 |
| Test C：集成 | 真实 background.js 跑在 Node vm（仅 mock chrome.*）+ 真实 content.js 跑在页面，桥接打通全链路 | 17/17 |
| Test D：随机 id | 模拟 `ed-id-821-*` 框架生成 id 的页面，验证不输出 `id=` | 8/8 |
| Test E：面板可靠性 | 注入后台失联 / 扩展失效 / 广播丢包三种故障，验证按钮仍有反馈 | 12/12 |
| Test F：点输入框即记录 | 真实 Chrome + CDP，只点不输（模拟浏览器记住账号密码）也应出步骤，连点不推后、不重复、不含明文 | 20/20 |
| Test G：图标补注入 | 真实 background.js 跑 Node vm，验证未注入时点图标会 `executeScript` 补注入再广播 | 12/12 |

历史集成测试覆盖面板挂载、五步登录、剪贴板 JSON、插入等待、刷新和停止录制。[查看当时的面板截图](panel-screenshot.png)

此前修复过面板操作误录、文档未就绪导致挂载失败、跨标签页广播和旧页面缺少内容脚本等问题。对普通空白输入框，单击后会等 1 秒收集输入，再次点击会立即记录。已识别的账号、密码、验证码和已有值的输入框在点击时记录。

面板先在本地显示清空、停止、删除、排序等操作结果。后台按标签页顺序处理操作，通过消息回执和标签页内广播同步状态。复制前再次读取最新步骤，包含输入框失焦时提交的修改。部分面板操作遇到临时通信故障时会重试最多两次，扩展上下文失效时会显示刷新提示。

</details>

### 运行回归测试

在项目根目录使用 Node.js 18 或更高版本运行。扩展本身直接加载即可，浏览器回归测试使用 `playwright-core` 和 Chromium。

```bash
npm install --prefix tests --no-save --no-package-lock playwright-core@1.56.1
node tests/node_modules/playwright-core/cli.js install chromium
node --test tests/recorder.test.cjs
```

已有 Chromium 时可跳过浏览器安装，设置 `JMS_CHROMIUM` 指向其可执行文件。测试会启动两个本地 HTTP 服务，使用临时浏览器配置加载扩展，覆盖双标签页隔离、跨站续录、iframe、字段识别、版本校验及剪贴板导出。

自动化测试使用 Chromium。Google Chrome 稳定版安装请使用上面的「加载已解压的扩展程序」。Edge 及其他 Chromium 内核浏览器尚未单独验证。

## 许可证

本项目采用 [MIT License](https://github.com/AcidEcho/jumpserver-autofill-recorder/blob/main/LICENSE)。
