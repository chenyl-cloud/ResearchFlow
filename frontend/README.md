# 研流前端与回归测试

日常使用从[项目首页](../README.md)和[五分钟试读](../docs/quickstart.md)开始。前端使用原生 HTML、CSS 和 JavaScript，由同一台电脑上的 FastAPI 提供，运行应用无需 Node.js 或构建步骤。

## 从入口找到实现

| 要改的行为 | 入口 | 需要保留的约束 |
| --- | --- | --- |
| 首页和步骤导航 | [index.html](index.html)、[styles.css](styles.css)、[app.js](js/app.js) | 脚本使用 `defer`，由最后载入的 `app.js` 初始化一次。回到上一步后，旧请求不能把页面带到下一步。 |
| 版本与模型配置 | [version.js](js/version.js)、[ai_panel.js](js/ai_panel.js) | 应用版本与 [后端配置](../backend/config.py) 一致。切换服务时清空未提交的密钥，单独查询新服务状态。 |
| 文档解析与证据 | [document_importer.js](js/document_importer.js) | PDF 和 DOCX 以原始二进制提交到本机。预览与预处理是两个阶段，证据索引使用预处理生成的编号。 |
| 发送与停止 | [chunk_confirm_dialog.js](js/chunk_confirm_dialog.js)、[app.js](js/app.js) | 第 4 步确认提取质量，第 7 步确认外发。短文一次，长文以服务端计划为准。重试前要重新确认。 |
| 示例和讲解页 | [sample.js](js/sample.js)、[explanation_renderer.js](js/explanation_renderer.js) | 预设内容只调用本机预处理。真实结果对照 [13 个模块](../backend/schemas_v12.py)。用文本节点展示论文和模型返回内容。 |
| 导出 | [exporter.js](js/exporter.js) | 默认去掉完整原文。回到导出页需再次选择是否附原文。示例数据须保留示例标记。 |

## 在仓库根目录验证

以下命令均在项目根目录运行。Python 环境按主 README 安装。Node.js 测试与浏览器测试使用合成输入，运行时无需模型密钥。

```powershell
.\start_researchflow.bat --check
.\.venv\Scripts\python.exe -B -X utf8 tests/run_tests.py
node frontend/tests/run_node_tests.js
node frontend/tests/run_v12_integration_tests.js
```

前两组前端测试在 Node.js 中运行，覆盖本地规则和模拟页面。集成测试包含故意移除一个模块的反例，检查最终汇总中的 `Fail` 数和进程退出码。

### 在真实浏览器中复测

测试需要 Node.js、Playwright 和 Chromium 系浏览器。本次本地验证使用 Node.js 24、Playwright 1.62.1 和 Chrome。仅在搭建测试环境时安装依赖。

```powershell
npm install --no-save --package-lock=false playwright@1.62.1
npx playwright install chromium
node tests/run_browser_tests.cjs
```

若已有 Chrome，可跳过 Chromium 下载，用当前 PowerShell 会话中的路径运行测试。

```powershell
$env:RF_BROWSER = "C:\Program Files\Google\Chrome\Application\chrome.exe"
node tests/run_browser_tests.cjs
```

[测试入口](../tests/run_browser_tests.cjs) 启动[临时本机服务](../tests/browser_server.py)，选择空闲端口并替换模型服务。测试阻止页面访问其他来源。结束时关闭浏览器和临时服务，无需先启动日常使用的研流。

- `RF_PYTHON` 可指定测试用 Python。默认读取根目录的 `.venv`。
- 设置 `RF_SCREENSHOTS` 为专用的现有输出目录时，测试会写入截图、合成原文和两份下载样例。再运行会覆盖同名文件，建议选择空目录。
- 核心场景包括连续刷新、窄屏布局、示例 13 个模块、文件切换、截断与空白输入、单次及分块调用、超时、限流、部分失败、浏览器断开、证据弹窗、下载内容和密钥清除。

### 验证边界

自动检查使用模拟服务验证请求形状、调用次数和页面行为。它们无法判断实际账户是否有模型权限，也不能评价生成内容的准确性或实际账单。修改提示词后，请检查发送范围及证据编号对应关系。
