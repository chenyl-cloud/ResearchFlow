/**
 * ResearchFlow AI 面板交互逻辑（v1.2 简化版）
 *
 * 管理 Provider 选择、API Key 管理、模型配置。
 * 所有动态文本均使用 textContent / createElement，绝不使用 innerHTML 拼接用户内容。
 * API Key 仅通过 fetch 发送至本地后端内存，不使用 localStorage/sessionStorage/IndexedDB/Cookie。
 * 发送至后端后立即清空输入框，不在前端持久化任何敏感信息。
 * 所有 AI 操作均由用户主动点击按钮触发，不自动发送任何请求。
 *
 * 全局对象：AIPanel
 * 编码：UTF-8
 */

var AIPanel = AIPanel || {};

// =========================================================================
// AIPanel 状态
// =========================================================================

/** @type {string} 当前 Provider：deepseek | glm */
AIPanel.currentProvider = "deepseek";

/** @type {string} 当前模型名称 */
AIPanel.currentModel = "";

/** @type {boolean} Key 是否已设置 */
AIPanel.hasKey = false;

/** @type {object} DOM 元素引用 */
AIPanel._els = {};

// =========================================================================
// 1. AIPanel.init — 初始化：获取 DOM 元素、绑定事件
// =========================================================================

AIPanel.init = function () {
  AIPanel._els.providerRadios = document.querySelectorAll('input[name="provider"]');
  AIPanel._els.modelInput = document.getElementById("modelInput");
  AIPanel._els.apiKeyInput = document.getElementById("apiKeyInput");
  AIPanel._els.setKeyBtn = document.getElementById("setKeyBtn");
  AIPanel._els.clearKeyBtn = document.getElementById("clearKeyBtn");
  AIPanel._els.testConnBtn = document.getElementById("testConnBtn");
  AIPanel._els.keyStatus = document.getElementById("keyStatus");
  AIPanel._els.toStep2Btn = document.getElementById("toStep2Btn");
  AIPanel._els.glmKeyHint = document.getElementById("glmKeyHint");

  var selected = document.querySelector('input[name="provider"]:checked');
  if (selected && selected.value) AIPanel.currentProvider = selected.value;
  AIPanel._bindEvents();
  AIPanel._setDefaultModel();
  AIPanel._refreshKeyStatus();
  AIPanel._updateProviderHint();
};

// =========================================================================
// 2. 事件绑定
// =========================================================================

AIPanel._bindEvents = function () {
  for (var i = 0; i < AIPanel._els.providerRadios.length; i++) {
    AIPanel._els.providerRadios[i].addEventListener("change", function (evt) {
      AIPanel.currentProvider = evt.target.value;
      AIPanel._els.apiKeyInput.value = "";
      AIPanel.hasKey = false;
      AIPanel._updateNextButton();
      AIPanel._setDefaultModel();
      AIPanel._refreshKeyStatus();
      AIPanel._updateProviderHint();
    });
  }

  if (AIPanel._els.modelInput) {
    AIPanel._els.modelInput.addEventListener("input", function () {
      AIPanel.currentModel = AIPanel._els.modelInput.value.trim();
      AIPanel._updateNextButton();
    });
  }

  if (AIPanel._els.setKeyBtn) {
    AIPanel._els.setKeyBtn.addEventListener("click", AIPanel._setKey);
  }

  if (AIPanel._els.clearKeyBtn) {
    AIPanel._els.clearKeyBtn.addEventListener("click", AIPanel._clearKey);
  }

  if (AIPanel._els.testConnBtn) {
    AIPanel._els.testConnBtn.addEventListener("click", AIPanel._testConnection);
  }
};

// =========================================================================
// 3. 默认模型设置
// =========================================================================

AIPanel._setDefaultModel = function () {
  if (AIPanel.currentProvider === "deepseek") {
    AIPanel.currentModel = "deepseek-v4-flash";
  } else if (AIPanel.currentProvider === "glm") {
    AIPanel.currentModel = "glm-4.7-flash";
  }

  if (AIPanel._els.modelInput) {
    AIPanel._els.modelInput.value = AIPanel.currentModel;
  }
};

/**
 * 根据当前 Provider 显示/隐藏对应提示。
 */
AIPanel._updateProviderHint = function () {
  if (AIPanel._els.glmKeyHint) {
    AIPanel._els.glmKeyHint.style.display =
      AIPanel.currentProvider === "glm" ? "" : "none";
  }
};

// =========================================================================
// 4. 状态显示辅助函数
// =========================================================================

/**
 * 设置 Key 状态显示。
 * @param {string} message
 * @param {string} cssClass - status-success | status-error | status-warning | status-info
 */
AIPanel._setStatus = function (message, cssClass) {
  if (!AIPanel._els.keyStatus) return;
  AIPanel._els.keyStatus.style.display = "";
  AIPanel._els.keyStatus.className = "key-status " + (cssClass || "");
  AIPanel._els.keyStatus.textContent = (message != null) ? message : "";
  var feedback = document.getElementById("clearKeyFeedback");
  if (feedback && typeof App !== "undefined" && App.currentStep === 10) {
    feedback.textContent = message;
  }
};

/**
 * 更新下一步按钮状态。
 */
AIPanel._updateNextButton = function () {
  if (!AIPanel._els.toStep2Btn) return;
  var ready = AIPanel.hasKey && !!AIPanel.currentModel;
  AIPanel._els.toStep2Btn.disabled = !ready || !!AIPanel.busy;
  AIPanel._els.testConnBtn.disabled = !ready || !!AIPanel.busy;
  AIPanel._els.clearKeyBtn.disabled = !AIPanel.hasKey || !!AIPanel.busy;
};

// =========================================================================
// 5. API Key 管理（设置 / 清除 / 测试连接 / 查询状态）
// =========================================================================

/**
 * 设置 API Key：将 Key 发送至后端内存，立即清空输入框。
 */
AIPanel._setKey = function () {
  var value = AIPanel._els.apiKeyInput.value.trim();
  if (!value) {
    AIPanel._setStatus("请先输入密钥。", "status-warning");
    return;
  }
  AIPanel._els.apiKeyInput.value = "";
  return AIPanel._updateKey("POST", value);
};

AIPanel._clearKey = function () {
  return AIPanel._updateKey("DELETE");
};

AIPanel.clearKey = AIPanel._clearKey;

AIPanel._setBusy = function (value) {
  AIPanel.busy = value;
  var els = AIPanel._els;
  [els.setKeyBtn, els.modelInput, els.apiKeyInput, document.getElementById("clearKeyStep10Btn")]
    .forEach(function (el) { if (el) el.disabled = value; });
  Array.from(els.providerRadios || []).forEach(function (el) { el.disabled = value; });
  AIPanel._updateNextButton();
};

AIPanel._updateKey = async function (method, key) {
  if (AIPanel.busy) return;
  AIPanel._setBusy(true);
  var set = method === "POST";
  var options = { method: method };
  if (set) {
    options.headers = { "Content-Type": "application/json" };
    options.body = JSON.stringify({ apiKey: key });
  }
  AIPanel._setStatus(set ? "正在设置…" : "正在清除…", "status-info");
  try {
    var res = await fetch("/api/keys/" + encodeURIComponent(AIPanel.currentProvider), options);
    var data = await res.json();
    if (!res.ok || data.status !== "ok") throw new Error("key");
    AIPanel.hasKey = set;
    AIPanel._setStatus(set ? "已设置密钥，仅在当前服务进程中有效。" : "已清除当前服务的密钥。", "status-success");
  } catch (err) {
    AIPanel._setStatus(set ? "密钥未能设置，请检查本机服务和密钥。" : "未能确认清除，请检查本机服务。", "status-error");
  } finally {
    AIPanel._setBusy(false);
  }
};

AIPanel._formatErrorType = function (errorType) {
  var typeMap = {
    rate_limited: "请求频率受限",
    rate_limit: "请求频率受限",
    timeout: "请求超时",
    auth_failed: "Key 无效",
    insufficient_balance: "余额不足",
    permission_denied: "无模型权限"
  };
  return typeMap[errorType] || "";
};

/**
 * 从响应数据中提取最合适的错误消息。
 * 优先级：data.message > data.detail.message > data.error.message > fallback
 * @param {object} data
 * @param {string} fallback
 * @returns {string}
 */
AIPanel._extractErrorMessage = function (data, fallback) {
  if (!data) return fallback;
  if (typeof data.message === "string" && data.message) return data.message;
  if (data.detail && typeof data.detail.message === "string" && data.detail.message) {
    return data.detail.message;
  }
  if (data.error && typeof data.error.message === "string" && data.error.message) {
    return data.error.message;
  }
  return fallback;
};

/**
 * 测试连接：向后端发送测试请求，验证 Key 和模型可用性。
 * - 点击后立即禁用按钮，防止连续点击触发限流
 * - HTTP 非 2xx 时也读取 JSON 响应
 * - 显示后端返回的真实错误信息
 * - 不自动重试、不自动切换 Provider、不清除 Key
 */
AIPanel._testConnection = async function () {
  if (AIPanel.busy || !AIPanel.hasKey || !AIPanel.currentModel) return;
  AIPanel._setBusy(true);
  AIPanel._setStatus("正在测试连接…", "status-info");
  try {
    var res = await fetch("/api/providers/test", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ provider: AIPanel.currentProvider, model: AIPanel.currentModel })
    });
    var data = await res.json();
    if (res.ok && data.status === "ok") {
      AIPanel._setStatus("已连接 " + (data.model || AIPanel.currentModel), "status-success");
    } else {
      AIPanel._setStatus(AIPanel._extractErrorMessage(data, "连接测试失败"), "status-error");
    }
  } catch (err) {
    AIPanel._setStatus("连接测试失败，请检查本机服务。", "status-error");
  } finally {
    AIPanel._setBusy(false);
  }
};

AIPanel._refreshKeyStatus = async function () {
  AIPanel._setBusy(true);
  try {
    var res = await fetch("/api/keys/" + encodeURIComponent(AIPanel.currentProvider) + "/status");
    if (!res.ok) throw new Error("status");
    AIPanel.hasKey = !!(await res.json()).hasKey;
    AIPanel._setStatus(AIPanel.hasKey ? "本机服务中已有当前模型服务的密钥。" : "尚未设置密钥",
      AIPanel.hasKey ? "status-success" : "status-info");
  } catch (err) {
    AIPanel.hasKey = false;
    AIPanel._setStatus("无法查询密钥状态，请确认本机服务已启动。", "status-error");
  } finally {
    AIPanel._setBusy(false);
  }
};

AIPanel.getProvider = function () {
  return AIPanel.currentProvider;
};

/**
 * 获取当前模型名称。
 * @returns {string}
 */
AIPanel.getModel = function () {
  return AIPanel.currentModel || "";
};

// =========================================================================
// v1.1 兼容存根（保持向后兼容性，v1.2 功能移至 document_importer.js / exporter.js）
// =========================================================================

/** @type {number} v1.1 兼容：最大文件大小（2 MB）*/
AIPanel._MAX_FILE_SIZE = 2 * 1024 * 1024;

/**
 * v1.1 兼容：文件选择触发（v1.2 请使用 DocumentImporter）。
 */
AIPanel._triggerFileInput = function () {
  var input = document.getElementById("fileInput");
  if (input) input.click();
};

/**
 * v1.1 兼容：文件选中处理（v1.2 请使用 DocumentImporter）。
 * 支持 .txt 和 .md 格式，使用 FileReader 读取。
 */
AIPanel._onFileSelected = function (evt) {
  var files = evt.target && evt.target.files;
  if (!files || files.length === 0) return;
  var file = files[0];
  var name = file.name.toLowerCase();
  if (name.indexOf(".txt") < 0 && name.indexOf(".md") < 0) {
    return;
  }
  if (file.size > AIPanel._MAX_FILE_SIZE) {
    return;
  }
  var reader = new FileReader();
  reader.onload = function (e) {
    var text = e.target && e.target.result;
    if (text && typeof App !== "undefined" && App.importText) {
      App.importText(text, file.name);
    }
  };
  reader.readAsText(file, "UTF-8");
};

/**
 * v1.1 兼容：JSON 导出下载（v1.2 请使用 Exporter.downloadV12Json）。
 */
AIPanel._downloadJson = function (data, filename) {
  var jsonStr = JSON.stringify(data, null, 2);
  var blob = new Blob([jsonStr], { type: "application/json" });
  var url = URL.createObjectURL(blob);
  var a = document.createElement("a");
  a.href = url;
  a.download = filename || "researchflow_result.json";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
};
