/* A deterministic teaching example. No paper upload, API key or model call. */
var ResearchFlowSample = (function () {
  "use strict";
  var lines = [
    "问题是每隔一个读数采样一次，能否保留完整序列的最大值。",
    "合成信号按时间顺序有六个读数，依次是 1、4、2、8、3、6。",
    "从第一个读数起每隔一个点取样，留下第 1、3、5 个读数，得到 1、2、3。",
    "完整序列的峰值为 8，降采样后的峰值为 3，差值为 5。",
    "将起点移到第二个读数，保留第 2、4、6 个读数，峰值仍为 8。",
    "以上结论只描述这组合成信号，不能估计真实信号的平均误差。"
  ];
  var title = "减少采样，能否保留信号峰值？";
  function response() {
    return {
      status: "ok", total_requests: 0, provider: "本地示例", model: "预设讲解",
      analysis_depth: "detailed",
      ai_analysis: {
        summaries: {
          one_sentence: "样本数同样减半，从第一个点开始会漏掉峰值 8，从第二个点开始则能保留它。",
          brief: "原序列为 1、4、2、8、3、6。从第一个点开始，保留的三个值是 1、2、3，最大值下降了 5。改从第二个点开始，保留 4、8、6，最大值仍为 8。",
          detailed: "决定这次结果的是采样起点。最高点恰好落在第四个位置，第一种方案跳过了它，第二种方案保留了它。这是一个反例，说明固定间隔采样未必保留最大值。仅凭这一组数据无法判断哪种起点在其他信号上更好。"
        },
        research_context: {
          background: "降低采样频率可以减少数据量，但可能遗漏短时变化。",
          problem: title, objective: "在相同采样数量下，检查起点对峰值的影响。",
          supporting_evidence_ids: ["P1-S1", "P2-S1"]
        },
        input_output: {
          inputs: [{name: "合成读数", type: "一维序列", description: "1、4、2、8、3、6"}],
          outputs: [{name: "最大值", type: "数值", description: "原始值和两种采样结果分别为 8、3 和 8。"}],
          training_phase: "无需训练。", inference_phase: "选取读数并计算各自的最大值。"
        },
        method_explanation: {
          modules: [{name: "固定间隔采样", purpose: "用三个值表示六个读数", input: "六个读数与起点",
            output: "三个读数", detail: "按原顺序每两个位置取一次，分别测试两种起点。"}],
          causal_chain: ["采样起点改变", "第 4 个点被跳过或保留", "记录的最大值随之改变"],
          flow_steps: [{step_id: "1", name: "选取奇数位置", detail: "保留 1、2、3。", evidence_id: "P3-S1", evidence_type: "direct_extract"}]
        },
        term_classroom: {terms: [{english_term: "Downsampling", chinese_name: "降采样",
          plain_explanation: "在这里指按固定间隔减少记录点数。",
          formal_definition: "把原序列中间隔相同的一组点按顺序取出，组成采样频率更低的序列。",
          role_in_paper: "让两种起点在样本数相同的条件下比较各自保留的峰值。", evidence_id: "P3-S1", evidence_type: "direct_extract"}]},
        experimental_setup: {
          parameters: [{name: "步长", value: "2", note: "每两个位置取一次", evidence_id: "P3-S1", evidence_type: "direct_extract"}],
          datasets: [{name: "合成序列", description: "仅用于教学", scale: "6 个点", evidence_id: "P2-S1", evidence_type: "direct_extract"}],
          metrics: [{name: "峰值差", description: "原峰值减去采样后的峰值", evidence_id: "P4-S1", evidence_type: "direct_extract"}]
        },
        experiments: {
          baselines: [{name: "完整序列", description: "保留所有点，峰值 8", evidence_id: "P4-S1", evidence_type: "direct_extract"}],
          ablation_studies: [{name: "改变起点", finding: "从第二点起能保留最高读数。", evidence_id: "P5-S1", evidence_type: "direct_extract"}],
          main_results: [{metric: "从第一点开始的峰值差", value: "5", comparison: "8 − 3", evidence_id: "P4-S1", evidence_type: "direct_extract"}],
          supports_conclusion: true, support_reasoning: "两种方案对同一序列、同一采样数量给出不同的最大值。"
        },
        contributions: {author_declared: [{claim: "用六个点构造一个可能漏峰的反例。", evidence_id: "P4-S1", evidence_type: "direct_extract"}],
          model_inferred: []},
        limitations: {author_acknowledged: [{claim: "单组样本无法估计平均误差。", evidence_id: "P6-S1", evidence_type: "direct_extract"}], model_inferred: []},
        reproduction: {conditions: ["使用文中的六个整数即可。"], difficulties: ["注意下标从 1 开始。"],
          minimal_roadmap: [{phase: "手算", duration: "约 1 分钟", tasks: ["分别取奇数、偶数位置。", "比较最大值与原始峰值。"]}]},
        learning_guide: {prerequisites: ["最大值、间隔采样"], next_steps: ["交换第三和第四个读数，重新计算两种结果。"]},
        evidence_map: {key_conclusions: [
          {conclusion: "从第一点开始，峰值由 8 降到 3。", evidence_ids: ["P3-S1", "P4-S1"]},
          {conclusion: "从第二点开始可以保留峰值 8。", evidence_ids: ["P5-S1"]},
          {conclusion: "不能从一个反例推断平均误差。", evidence_ids: ["P6-S1"]}
        ]},
        metadata: {title: title, provider: "本地示例", model: "预设讲解", chunked: false, sample: true}
      }
    };
  }

  async function open() {
    var button = document.getElementById("sampleBtn");
    var status = document.getElementById("sampleStatus");
    if (button.disabled) return;
    button.disabled = true;
    status.textContent = "正在本机建立证据索引…";
    var input = {source_type: "paste", filename: "合成信号示例.txt", text: lines.join("\n\n")};
    try {
      var res = await fetch("/api/v12/preprocess", {
        method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(input)
      });
      var data = await res.json();
      if (!res.ok || !data.parsed_document || data.parsed_document.evidence.length !== lines.length) {
        throw new Error("sample");
      }
      if (App.currentStep !== 1) return;
      App._clearDocument();
      App.isSample = true;
      DocumentImporter.preprocessInput = input;
      App.preprocessResult = data.parsed_document;
      DocumentImporter.setParsedDocument(data.parsed_document);
      App._showExplanationResult(response());
      status.textContent = "";
    } catch (err) {
      status.textContent = "示例暂时无法打开。请确认本机服务仍在运行，再试一次。";
    } finally {
      button.disabled = false;
    }
  }
  return { open: open };
})();
