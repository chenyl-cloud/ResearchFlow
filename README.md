# ResearchFlow 研流

**读一篇论文，随时回到原句。** 研流把研究问题、方法、实验、局限和复现思路整理成 13 个模块。点击带编号的结论，可以核对它引用的句子和可用的 PDF 页码。

[五分钟试用](docs/quickstart.md) · [合成原文](examples/signal.txt) · [Markdown 讲解](examples/signal.md) · [JSON 数据](examples/signal.json) · [下载 v1.2.1 源码](https://github.com/chenyl-cloud/ResearchFlow/releases/tag/v1.2.1) · [版本记录](CHANGELOG.md)

| 1　导入并检查提取结果 | 2　阅读分层讲解 |
| --- | --- |
| [![本机提取六段合成文本](docs/images/import.png)](docs/images/import.png) | [![一句话、简要和详细总结](docs/images/sample.png)](docs/images/sample.png) |
| **3　从结论定位原句** | **4　导出研读笔记** |
| [![在证据地图中选择编号](docs/images/map.png)](docs/images/map.png) | [![选择 Markdown 或 JSON，默认不附原文](docs/images/export.png)](docs/images/export.png) |

图中用的是同一组合成读数。第一张展示文本导入，其余展示预设讲解。在首页点 **查看示例讲解** 即可试读，无需密钥，模型调用为零。

## 在 Windows 启动

已安装项目依赖时，双击 [start_researchflow.bat](start_researchflow.bat)。脚本会等本机服务就绪，再打开 [研流首页](http://127.0.0.1:8000/)。使用结束后在启动窗口按 `Ctrl+C`。

**首次安装**可在仓库根目录打开 PowerShell。以下命令使用 Python 3.12 和 uv，依赖安装需要联网。

```powershell
uv venv --python 3.12 .venv
uv pip install --python .\.venv\Scripts\python.exe -r requirements.txt
.\start_researchflow.bat --check
.\start_researchflow.bat
```

<details>
<summary>使用已有的 Python 3.12 和 pip</summary>

在尚未创建虚拟环境的仓库里执行以下命令。两种安装方式任选一种即可。

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\start_researchflow.bat
```

</details>

- `--check` 用临时本机端口自检，随后退出。`--no-browser` 仅启动服务并打印地址。
- 8000 端口被占用时，先确认是否已有研流窗口。可检查 [健康接口](http://127.0.0.1:8000/api/health) 中的应用名和版本。不要关闭用途不明的进程。
- 让后端提供网页。直接双击 `frontend/index.html` 无法调用文档解析接口。

## 使用自己的文档

在首页选择 DeepSeek 或实验性的 GLM，填写该账户可用的模型名和 API Key。设置密钥后导入文档，检查提取结果，再选择讲解深度。**第 7 步会列出发送范围和预计模型调用次数**。核对无误后勾选确认，再点“开始 AI 讲解”。

| 输入 | 限制与核对重点 |
| --- | --- |
| 文本型 PDF | 最多 15 MiB，读取前 200 页，提取上限 20 万字符。请核对分栏、公式和表格顺序。扫描件需要先自行识别文字。 |
| DOCX | 最多 10 MiB，按顺序提取段落、标题和表格文字，最多 20 万字符。图片、批注和脚注等可能缺失。 |
| TXT、Markdown、粘贴文本 | 文件最多 2 MiB，文本最多 20 万字符。纯文本文件建议使用 UTF-8。 |

文档被截断时，后续步骤只能使用已提取部分。请按章节分开导入，或确认当前范围足够。模型可能误读原句或遗漏条件，证据编号只能帮助定位，结论仍需人工判断。

## 哪些内容会发送给模型

| 操作 | 数据去向与调用次数 |
| --- | --- |
| 试读示例、设置密钥、解析文档、建立证据索引、生成分块计划 | 由浏览器和本机服务处理，不调用模型。 |
| 主动点“测试连接” | 向当前服务商发出 1 次简短测试请求，不附论文。这一步可跳过，服务商可能计费。 |
| 确认讲解，正文不超过 20,000 个字符 | 发送 1 次，包含提取的正文、带编号的证据句子和可用的候选信息。 |
| 确认讲解，正文超过 20,000 个字符 | 分成 N 块，依次发送各块正文、章节信息和对应证据句子。最后用成功分块的结构化摘要及引用编号汇总，最多 N + 1 次。摘要中仍可能含有原文片段。 |
| 导出 Markdown 或 JSON | 浏览器创建下载文件，默认不附提取的全文。报告可能含文件名、引用和论文细节，请在分享前检查。 |

服务商会收到调用所需的认证信息、模型参数和提示词。原始 PDF 或 DOCX 文件只发送至本机服务。正文字符数和服务商计费的 token 数不同。研流不自动重试失败的模型请求。点击“停止分析”后，后端检测到断开会中止后续处理，已发出的请求仍可能完成并计费。

**请在可信的个人电脑上运行。** 服务仅监听 `127.0.0.1`，没有独立的多用户登录。密钥按服务商存放在当前后端进程的内存中。同一进程的其他标签页及能访问它的本机程序也可能发起调用。关掉网页、重新开始或清除文档都不会清除密钥。可单独清除当前服务的密钥，或停止后端以清除全部会话密钥。请只发送有权交给服务商处理的材料。

## 开发和验证

[前端与测试指南](frontend/README.md) 收录了 Python、Node.js 和真实浏览器的验证命令。v1.2.1 用模拟服务验证了两家接口的请求行为，未调用真实模型。实际模型权限、输出质量、延迟和费用取决于所用账户与服务。

- [启动入口](backend/launch.py) 与 [本机接口](backend/main.py)
- [文档解析](backend/services/document_parser.py)、[预处理](backend/services/preprocess_service.py)、[证据索引](backend/services/evidence_service.py)
- [分块策略](backend/services/chunk_service.py)、[模型请求内容](backend/services/prompt_service.py)、[分析流程](backend/services/analysis_service.py)
- [13 个模块的数据结构](backend/schemas_v12.py) 与 [浏览器入口](frontend/index.html)
