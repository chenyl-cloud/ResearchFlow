// Run from the repository root after installing the Python and browser test dependencies.
"use strict";
const { spawn, execFileSync } = require("node:child_process");
const { once } = require("node:events");
const { createInterface } = require("node:readline");
const { setTimeout: delay } = require("node:timers/promises");
const { resolve, join } = require("node:path");
const { existsSync, readFileSync, writeFileSync } = require("node:fs");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

const repo = process.cwd();
const python = process.env.RF_PYTHON || resolve(repo, ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
const executablePath = process.env.RF_BROWSER || undefined;
const screenshots = process.env.RF_SCREENSHOTS;
const events = [];
const errors = [];

async function waitUntil(test, message, limit = 7500) {
  const end = Date.now() + limit;
  while (Date.now() < end) {
    if (await test()) return;
    await delay(50);
  }
  throw new Error(message);
}

async function run() {
  assert(existsSync(python), "Set RF_PYTHON to the project's Python executable");
  const child = spawn(python, ["-B", "-X", "utf8", "tests/browser_server.py"], {
    windowsHide: true, stdio: ["pipe", "pipe", "inherit"]
  });
  const done = once(child, "exit");
  createInterface({ input: child.stdout }).on("line", line => events.push(line));
  let browser, page;
  try {
    await waitUntil(() => events.some(e => e.startsWith("PORT ")), "No test server port", 15000);
    const base = "http://127.0.0.1:" + events.find(e => e.startsWith("PORT ")).slice(5);
    await waitUntil(async () => {
      try { return (await fetch(base + "/api/health")).ok; } catch { return false; }
    }, "Local test server did not start");
    browser = await chromium.launch({ executablePath, headless: true, args: ["--disable-background-networking"] });
    const context = await browser.newContext({
      viewport: { width: 1360, height: 920 }, serviceWorkers: "block", acceptDownloads: true
    });
    const paths = [];
    let holdPreprocess;
    await context.route("**/*", async route => {
      const u = new URL(route.request().url());
      if (u.origin !== base) {
        errors.push("Unexpected network request " + u.origin);
        return route.abort();
      }
      paths.push(u.pathname);
      if (holdPreprocess && u.pathname === "/api/v12/preprocess") await holdPreprocess();
      return route.continue();
    });
    page = await context.newPage();
    page.setDefaultTimeout(5000);
    page.on("pageerror", e => errors.push(e.message));
    page.on("console", msg => { if (msg.type() === "error") errors.push(msg.text().slice(0, 180)); });
    const el = s => page.locator(s);
    const click = s => el(s).click();
    const step = async n => {
      await el("#step" + n).waitFor({state: "visible"});
      assert.equal(await el(".step-section:visible").count(), 1);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0, "overflow at step " + n);
    };
    const capture = async name => {
      if (!screenshots) return;
      await page.mouse.move(1,1);
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ path: join(screenshots, name + ".png"), fullPage: true, animations: "disabled" });
    };
    const countCalls = () => events.filter(e => e === "CALL").length;
    const download = async id => {
      const got = page.waitForEvent("download");
      await click(id);
      const file = await got;
      const text = readFileSync(await file.path(), "utf8");
      await file.delete();
      assert.doesNotMatch(text, /browser-test-only|raw_content|system_prompt|api_key/i);
      return text;
    };

    for (let i = 0; i < 6; i++) {
      if (!i) await page.goto(base + "/"); else await page.reload();
      await el("#serviceStatus.online").waitFor();
      await step(1);
      assert.equal(await el(".step-track").count(), 10);
      assert.equal(await el("#modelInput").inputValue(), "deepseek-v4-flash");
      assert.equal(await el("#toStep2Btn").isEnabled(), false);
    }
    assert.equal(paths.filter(p => p.endsWith("/status")).length, 6);
    await capture("home");
    for (const width of [320, 390, 768, 1024]) {
      await page.setViewportSize({width, height:844});
      await step(1);
      if (width === 390) await capture("mobile");
    }
    await page.setViewportSize({width:1360, height:920});
    await click("#sampleBtn");
    await step(9);
    assert.equal(await el(".result-tab").count(), 13);
    assert.equal(paths.filter(p => p.includes("analyze") || p.includes("providers/test")).length, 0);
    await capture("sample");
    for (const tab of await el(".result-tab").all()) {
      await tab.click();
      assert((await el("#resultContent").innerText()).trim().length > 3);
    }
    await click('[data-block="evidence_map"]');
    await capture("map");
    await click('[data-evidence-id="P4-S1"]');
    assert.match(await el(".evidence-popup-text").innerText(), /峰值为 8/);
    await capture("evidence");
    await page.keyboard.press("Escape");
    assert.equal(await el("#modalOverlay").isVisible(), false);
    await click("#toStep10Btn");
    await step(10);
    assert.equal(await el("#keyCleanup").isVisible(), false);
    await capture("export");
    const jsonText = await download("#exportJsonBtn");
    const json = JSON.parse(jsonText);
    assert.equal(json.metadata.sample, true);
    assert.equal(json._meta.total_requests, 0);
    assert.equal(json.full_text, undefined);
    assert.equal(json.export_version, await el("#appVersion").textContent());
    const sampleMd = await download("#exportMdBtn");
    assert.match(sampleMd, /合成信号与预设讲解/);
    assert(sampleMd.includes("`P4-S1`"), "Markdown evidence IDs must be copyable");
    assert.doesNotMatch(sampleMd, /- - |自动生成|服务商账单/);
    assert.equal((sampleMd.match(/^## [0-9]{2} /gm) || []).length, 13);
    await el("#includeFullText").check();
    const example = JSON.parse(await download("#exportJsonBtn")).full_text;
    assert.match(example, /合成信号按时间顺序/);
    if (screenshots) {
      writeFileSync(join(screenshots, "signal.txt"), example, "utf8");
      writeFileSync(join(screenshots, "signal.md"), sampleMd, "utf8");
      writeFileSync(join(screenshots, "signal.json"), jsonText, "utf8");
    }
    assert.match(await download("#exportMdBtn"), /合成信号按时间顺序/);
    await click("#backToResultsBtn");
    await step(9);
    await click("#toStep10Btn");
    assert.equal(await el("#includeFullText").isChecked(), false);
    await click("#clearDocBtn");
    await step(1);
    assert.equal(await page.evaluate(() => Boolean(App.preprocessResult || ExplanationRenderer.currentResult || DocumentImporter.getFullText())), false);
    assert.equal(await el("#resultContent").textContent(), "");
    assert.equal(await el("#modalContainer").textContent(), "");
    assert.equal(countCalls(), 0);
    console.log("PASS 6 starts, service and default model, 13 example sections, evidence, both exports, cleanup");

    await el("#apiKeyInput").fill("this-must-be-forgotten");
    await el('input[value="glm"]').check();
    assert.equal(await el("#apiKeyInput").inputValue(), "");
    assert.equal(await el("#modelInput").inputValue(), "glm-4.7-flash");
    await el('input[value="deepseek"]').check();
    await el("#apiKeyInput").fill("browser-test-only");
    await click("#setKeyBtn");
    await waitUntil(() => el("#toStep2Btn").isEnabled(), "Test key was not set");
    assert.equal(await el("#apiKeyInput").inputValue(), "");
    const shortText = "BROWSER_PARAGRAPH A short local paper. <b>Plain text</b>.\n\nAnother sentence.";
    const longText = Array.from({length:360}, (_,i) =>
      "BROWSER_PARAGRAPH " + i + " Data used only for the local browser regression suite.").join("\n\n");

    const inputs = JSON.parse(execFileSync(python, ["-X", "utf8", "-B", "-c", [
      "import json, base64",
      "from tests.test_document_parser import _make_pdf_via_pypdf_only, _make_docx",
      "text='BROWSER_PARAGRAPH Example text for the PDF and DOCX reading path. ' * 5",
      "files=[_make_pdf_via_pypdf_only([text]), _make_docx([text]), _make_pdf_via_pypdf_only([''])]",
      "files.append(_make_docx([text, 'z'*200001]))",
      "print(json.dumps([base64.b64encode(b).decode() for b in files]))"
    ].join("\n")], { encoding: "utf8", windowsHide: true }));
    await click("#toStep2Btn");
    await step(2);
    const upload = (name, buf) => el("#fileInput").setInputFiles({
      name, mimeType:"application/octet-stream", buffer:buf
    });
    await click('[data-import-tab="paste"]');
    await el("#pasteInput").fill(shortText);
    await click('[data-import-tab="file"]');
    assert.equal(await el("#toStep3Btn").isEnabled(), false);
    await upload("合成信号示例.txt", Buffer.from(example));
    await click("#toStep3Btn");
    await step(3);
    assert.match(await el("#extractionPreview").textContent(), /合成信号按时间顺序/);
    const numbering = await el("#extractionPreview .preview-block-meta").allTextContents();
    assert.deepEqual(numbering.map(t => t.split("（")[0]), [1,2,3,4,5,6].map(n => "段落 " + n));
    await capture("import");
    await click("#toStep4Btn");
    await el("#qualityConfirm").check();
    // Delayed callbacks must not navigate forward after the user has gone back.
    let release, intercepted = false;
    const gate = new Promise(ok => { release = ok; });
    holdPreprocess = () => {
      intercepted = true;
      holdPreprocess = undefined;
      return gate;
    };
    await click("#toStep5Btn");
    await waitUntil(() => intercepted, "Preprocess was not requested");
    await click("#backToStep3Btn");
    const donePreprocess = page.waitForResponse(r => r.url().endsWith("/api/v12/preprocess"));
    release();
    await (await donePreprocess).finished();
    await page.evaluate(() => new Promise(ok => requestAnimationFrame(() => requestAnimationFrame(ok))));
    await step(3);
    await click("#backToStep2Btn");
    await upload("unsupported.csv", Buffer.from("invalid"));
    assert.equal(await el("#toStep3Btn").isEnabled(), false);
    for (const [filename, buf] of [
      ["示例.txt",Buffer.from(shortText)], ["示例.md",Buffer.from(shortText)],
      ["示例.pdf",Buffer.from(inputs[0],"base64")], ["示例.docx",Buffer.from(inputs[1],"base64")]
    ]) {
      await upload(filename, buf);
      await click("#toStep3Btn");
      await step(3);
      assert.match(await el("#extractionPreview").textContent(), /BROWSER_PARAGRAPH/);
      if (filename.endsWith(".pdf")) {
        const title = el(".preview-page-header").first();
        await title.press("Enter");
        assert.equal(await title.getAttribute("aria-expanded"), "false");
        await title.press("Space");
        assert.equal(await title.getAttribute("aria-expanded"), "true");
      }
      await click("#toStep4Btn");
      await step(4);
      await el("#qualityConfirm").check();
      await click("#toStep5Btn");
      await step(5);
      assert(await page.evaluate(() => DocumentImporter.getParsedDocument().evidence.length > 0));
      await click("#backToStep4Btn");
      await click("#backToStep3Btn");
      await click("#backToStep2Btn");
    }
    await upload("空白页.pdf", Buffer.from(inputs[2],"base64"));
    await click("#toStep3Btn");
    await step(3);
    await click("#toStep4Btn");
    assert.equal(await el("#qualityConfirm").isEnabled(), false);
    assert.equal(await el("#toStep5Btn").isEnabled(), false);
    await click("#backToStep3Btn");
    await click("#backToStep2Btn");
    await click("#backToStep1Btn");
    await step(1);
    assert.equal(countCalls(), 0);
    console.log("PASS paste/file isolation, TXT, Markdown, PDF, DOCX, blank PDF blocked");

    async function prepare(model, paper) {
      await el("#modelInput").fill(model);
      await click("#toStep2Btn");
      await step(2);
      await click('[data-import-tab="paste"]');
      await el("#pasteInput").fill(paper);
      await click("#toStep3Btn");
      await step(3);
      assert.match(await el("#extractionPreview").textContent(), /BROWSER_PARAGRAPH/);
      assert.equal(await el("#extractionPreview b").count(), 0);
      await click("#toStep4Btn");
      await step(4);
      assert.equal(await el("#toStep5Btn").isEnabled(), false);
      await el("#qualityConfirm").check();
      await click("#toStep5Btn");
      await step(5);
      await click("#toStep6Btn");
      await step(6);
      assert.equal(await el("#configModel").textContent(), model);
      await click("#toStep7Btn");
      await step(7);
      assert.equal(await el("#startAnalyzeBtn").isEnabled(), false);
      assert((await el("#sendScope").textContent()).includes(model));
      const n = await page.evaluate(() => App.chunkPlan.total_requests);
      assert.equal(n, paper === shortText ? 1 : 3);
      if (paper === longText) {
        assert.deepEqual(await el(".chunk-item-num").allTextContents(), ["1","2","3"]);
        if (model === "local-only") await capture("confirm");
      }
      await el("#chunkConfirm").check();
      await click("#startAnalyzeBtn");
      return n;
    }
    for (const [paper, width] of [[shortText, 390], [longText, 1280]]) {
      await page.setViewportSize({ width, height: 920 });
      const before = countCalls();
      const n = await prepare("local-only", paper);
      await step(9);
      await waitUntil(() => countCalls() === before + n, "Wrong provider call count");
      assert.match(await el("#resultContent").innerText(), /浏览器回归测试合成讲解/);
      await click('[data-block="term_classroom"]');
      assert.match(await el("#resultContent").innerText(), /Example term/);
      await click('[data-block="reproduction"]');
      assert.match(await el("#resultContent").innerText(), /检查原文/);
      await click('[data-block="evidence_map"]');
      assert.match(await el("#resultContent").innerText(), /需核验原文/);
      assert.doesNotMatch(await el("#resultContent").innerText(), /987/);
      assert.equal(await el("#resultContent [data-evidence-id]").count(), 1);
      await click('[data-evidence-id="P1-S1"]');
      assert.match(await el(".evidence-popup-text").innerText(), /BROWSER_PARAGRAPH/);
      await click(".modal-close");
      await click("#toStep10Btn");
      await step(10);
      const result = JSON.parse(await download("#exportJsonBtn"));
      assert.equal(result._meta.total_requests, n);
      assert.equal(result._meta.usage.total_tokens, n * 8);
      assert.doesNotMatch(JSON.stringify(result), /BROWSER_PARAGRAPH/);
      assert.match(await download("#exportMdBtn"), /需核验原文/);
      await el("#includeFullText").check();
      assert.equal(JSON.parse(await download("#exportJsonBtn")).full_text, paper);
      if (paper === shortText) {
        await click("#clearKeyStep10Btn");
        await waitUntil(async () => (await el("#clearKeyFeedback").innerText()).includes("已清除"), "No key cleanup confirmation");
        assert.equal(await el("#toStep2Btn").isEnabled(), false);
      }
      await click("#restartBtn");
      await step(1);
      assert.equal(await el("#pasteInput").inputValue(), "");
      if (paper === shortText) {
        assert.equal(await el("#toStep2Btn").isEnabled(), false);
        await el("#apiKeyInput").fill("browser-test-only");
        await click("#setKeyBtn");
        await waitUntil(() => el("#toStep2Btn").isEnabled(), "Could not reset test credential");
      }
      assert.equal(await el("#toStep2Btn").isEnabled(), true);
    }
    console.log("PASS short + long paper, 10-step flow, references, consent, mobile and desktop");
    await el("#modelInput").fill("local-only");
    await click("#toStep2Btn");
    await click('[data-import-tab="file"]');
    await upload("截断样本.docx", Buffer.from(inputs[3],"base64"));
    await click("#toStep3Btn");
    await click("#toStep4Btn");
    await step(4);
    assert.match(await el("#qualityWarning").innerText(), /只提取了部分文档/);
    await el("#qualityConfirm").check();
    await click("#toStep5Btn");
    await click("#toStep6Btn");
    await click("#toStep7Btn");
    await step(7);
    assert.match(await el("#sendScope").innerText(), /仅提取了一部分/);
    await el("#chunkConfirm").check();
    await click("#startAnalyzeBtn");
    await step(9);
    await click("#resultInfo summary");
    assert.match(await el("#resultInfo").innerText(), /已提取的部分文档/);
    await click("#toStep10Btn");
    assert.equal(JSON.parse(await download("#exportJsonBtn"))._meta.partial, true);
    assert.match(await download("#exportMdBtn"), /已提取的部分文档/);
    await click("#restartBtn");
    console.log("PASS truncation notice through confirmation, results and downloads");
    await prepare("timeout", shortText);
    await el("#reviewAgainBtn").waitFor();
    await step(8);
    assert.match(await el("#progressLog").innerText(), /模拟超时/);
    assert.match(await el("#progressLog").innerText(), /实际尝试 1 次/);
    await page.reload();
    await waitUntil(() => el("#toStep2Btn").isEnabled(), "No session key after timeout");
    await prepare("partial", longText);
    await step(9);
    assert.match(await el("#resultInfo").innerText(), /预计 3 次 .*实际尝试 3 次/);
    await click("#resultInfo summary");
    assert.match(await el("#resultInfo").innerText(), /第 1 块请求失败/);
    await click("#toStep10Btn");
    const partial = JSON.parse(await download("#exportJsonBtn"));
    assert.equal(partial._meta.partial, true);
    assert.deepEqual(partial._meta.skipped_chunks, [1]);
    assert.doesNotMatch(JSON.stringify(partial), /BROWSER_PARAGRAPH/);
    assert.match(await download("#exportMdBtn"), /跳过的分块/);
    await click("#restartBtn");
    console.log("PASS late response, timeout, partial success, attempts and skipped chunks");
    await prepare("limited", longText);
    await step(8);
    await el("#reviewAgainBtn").waitFor();
    assert.match(await el("#progressLog").innerText(), /模拟限流/);
    assert.match(await el("#progressLog").innerText(), /实际尝试 1 次/);
    await click("#reviewAgainBtn");
    await step(7);
    assert.equal(await el("#chunkConfirm").isChecked(), false);
    await page.reload();
    await step(1);
    await waitUntil(() => el("#toStep2Btn").isEnabled(), "Process lost the test key");
    const before = countCalls();
    await prepare("wait-for-disconnect", longText);
    await step(8);
    await waitUntil(() => countCalls() > before, "First request never reached server");
    await click("#cancelAnalyzeBtn");
    await el("#reviewAgainBtn").waitFor();
    await waitUntil(() => events.includes("DISCONNECTED"), "Backend ignored cancellation");
    await click("#reviewAgainBtn");
    await step(7);
    assert.equal(await el("#chunkConfirm").isChecked(), false);
    assert.equal(countCalls(), before + 1);
    await page.reload();
    await waitUntil(() => el("#clearKeyBtn").isEnabled(), "No session key");
    await click("#clearKeyBtn");
    await waitUntil(async () => (await el("#keyStatus").innerText()).includes("已清除"), "Key clear action failed");
    await page.reload();
    await el("#serviceStatus.online").waitFor();
    await el("#keyStatus.status-info").waitFor();
    assert.equal(await el("#toStep2Btn").isEnabled(), false);
    console.log("PASS rate limit, explicit retry consent, real client abort, session cleanup");

    assert.deepEqual(errors, []);
    console.log("PASS no external network, no JavaScript errors");
  } catch (e) {
    if (screenshots && page) await page.screenshot({path:join(screenshots,"failure.png"),fullPage:true}).catch(()=>{});
    console.error("Browser errors", errors, "Events", events.slice(-10));
    throw e;
  } finally {
    if (browser) await browser.close();
    child.stdin.end();
    const [code] = await done;
    assert.equal(code, 0, "Test server failed");
  }
}

run().catch(err => { console.error(err); process.exitCode = 1; });
