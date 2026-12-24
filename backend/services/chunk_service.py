# -*- coding: utf-8 -*-
"""
ResearchFlow v1.2 长论文分块服务。

职责：
1. 将 ParsedDocument 按章节优先策略切分为多个 Chunk
2. 每块最大 20,000 字符
3. 每块保留 section_id、章节标题、paragraph_ids、evidence_ids
4. 不拆坏证据编号映射
5. 生成结构化摘要，用于综合调用

分块策略（优先级从高到低）：
1. 优先按章节边界分块（保留章节完整性）
2. 单个章节超长时，按段落再分
3. 单个段落超长时，按证据句子再分（极端情况）
4. 章节标题在 chunk_info 中提供。单句超长时按字符切分并保留原编号。

安全约束：
- 纯内存操作，不写入磁盘
- 不记录日志正文
- 不调用外部 API
"""

from __future__ import annotations

from bisect import bisect_right
from collections import defaultdict
from itertools import groupby
from typing import Any, Dict, List


DEFAULT_MAX_CHARS = 20000


def _paragraph_parts(para, evidence, limit):
    """Split without dropping punctuation, even for one oversized sentence."""
    text = para["text"]
    if len(text) <= limit:
        yield text, evidence
        return

    # Sentence ranges exclude trailing punctuation. Slicing at the next
    # sentence start preserves both punctuation and whitespace.
    spans = []
    for item in evidence:
        bounds = item.get("char_range")
        if bounds and len(bounds) == 2:
            left, right = bounds
        else:
            # Older clients may provide only the sentence and its ID.
            left = text.find(item.get("text", ""), spans[-1][1] if spans else 0)
            if left < 0:
                continue
            right = left + len(item["text"])
        spans.append((left, right, item))
    starts = [left for left, _, _ in spans]
    start = cursor = 0
    while start < len(text):
        end = min(start + limit, len(text))
        if end < len(text):
            pos = bisect_right(starts, end) - 1
            if pos >= 0 and starts[pos] > start:
                end = starts[pos]
        refs = []
        while cursor < len(spans) and spans[cursor][0] < end:
            left, right, item = spans[cursor]
            lo, hi = max(start, left), min(end, right)
            if lo < hi:
                refs.append({**item, "text": text[lo:hi], "char_range": [lo, hi]})
            if right > end:
                break
            cursor += 1
        yield text[start:end], refs
        start = end


def split_into_chunks(
    parsed_document: Dict[str, Any],
    max_chars: int = DEFAULT_MAX_CHARS,
) -> List[Dict[str, Any]]:
    """Pack whole sections, then paragraphs. Count the actual separators."""
    if not isinstance(parsed_document, dict):
        return []
    if max_chars < 1:
        raise ValueError("max_chars must be positive")
    paragraphs = parsed_document.get("paragraphs") or []
    titles = {s["section_id"]: s.get("title", "") for s in parsed_document.get("sections") or []}
    refs = defaultdict(list)
    for ev in parsed_document.get("evidence") or []:
        refs[ev.get("paragraph_id")].append(ev)

    chunks = []
    texts, ids, sections, evidence = [], [], {}, []
    size = 0

    def flush(split=False):
        nonlocal size
        if not texts:
            return
        chunks.append({
            "chunk_index": len(chunks) + 1,
            "char_count": size,
            "section_ids": list(sections),
            "section_titles": list(sections.values()),
            "paragraph_ids": ids.copy(),
            "evidence_ids": [ev["evidence_id"] for ev in evidence],
            "text": "\n\n".join(texts),
            "evidence_list": evidence.copy(),
            "is_paragraph_split": split,
            "parent_section": next(iter(sections.values())) if split else "",
        })
        texts.clear()
        ids.clear()
        sections.clear()
        evidence.clear()
        size = 0

    for section_id, group in groupby(paragraphs, key=lambda p: p.get("section_id", "S1")):
        section = list(group)
        length = sum(len(p["text"]) for p in section) + 2 * (len(section) - 1)
        if texts and size + 2 + length > max_chars:
            flush()
        for para in section:
            pid = para["paragraph_id"]
            for text, local_refs in _paragraph_parts(para, refs[pid], max_chars):
                if not text:
                    continue
                if texts and size + 2 + len(text) > max_chars:
                    flush(split=True)
                sections[section_id] = titles.get(section_id, "")
                ids.append(pid)
                evidence.extend(local_refs)
                size += len(text) + (2 if texts else 0)
                texts.append(text)
        if length > max_chars:
            flush(split=True)
    flush()
    for chunk in chunks:
        chunk["total_chunks"] = len(chunks)
    return chunks


def extract_chunk_summary(chunk_result: Dict[str, Any]) -> Dict[str, Any]:
    """从单块 AI 结果中提取结构化摘要（用于综合调用）。

    只提取 summaries、核心结论、关键术语，不发送全文。
    """
    if not isinstance(chunk_result, dict):
        return {}

    summaries = chunk_result.get("summaries") or {}
    contributions = chunk_result.get("contributions") or {}
    term_classroom = chunk_result.get("term_classroom") or {}
    experiments = chunk_result.get("experiments") or {}
    method = chunk_result.get("method_explanation") or {}
    evidence_map = chunk_result.get("evidence_map") or {}

    # 提取术语（最多 5 个）
    terms = term_classroom.get("terms") or []
    terms_summary = []
    for t in terms[:5]:
        if isinstance(t, dict):
            terms_summary.append({
                "english_term": t.get("english_term", ""),
                "chinese_name": t.get("chinese_name", ""),
                "plain_explanation": t.get("plain_explanation", ""),
            })

    # 提取贡献
    contrib_declared = contributions.get("author_declared") or []
    contrib_inferred = contributions.get("model_inferred") or []

    return {
        "chunk_index": chunk_result.get("metadata", {}).get("chunk_index", 0) if isinstance(chunk_result.get("metadata"), dict) else 0,
        "section_titles": chunk_result.get("metadata", {}).get("section_titles", []) if isinstance(chunk_result.get("metadata"), dict) else [],
        "one_sentence": summaries.get("one_sentence", ""),
        "brief": summaries.get("brief", ""),
        # Keep the model's claim/ID pairings without forwarding local excerpts.
        "key_conclusions": [
            {"conclusion": entry["conclusion"], "evidence_ids": entry["evidence_ids"]}
            for entry in (evidence_map.get("key_conclusions") or [])[:5]
            if isinstance(entry, dict) and entry.get("conclusion")
            and entry.get("evidence_ids") and not entry.get("requires_review")
        ],
        "key_findings": [
            c.get("claim", "") for c in contrib_declared[:3] if isinstance(c, dict)
        ],
        "inferred_findings": [
            c.get("claim", "") for c in contrib_inferred[:3] if isinstance(c, dict)
        ],
        "core_methods": [
            m.get("name", "") for m in (method.get("modules") or [])[:3] if isinstance(m, dict)
        ],
        "main_results": [
            f"{r.get('metric', '')}: {r.get('value', '')}"
            for r in (experiments.get("main_results") or [])[:3] if isinstance(r, dict)
        ],
        "terms": terms_summary,
    }


# ============================================================
# 计算总请求数
# ============================================================
def calculate_total_requests(chunk_count: int) -> int:
    """计算总请求数 = 分块分析次数 + 1 次最终综合。"""
    if chunk_count <= 0:
        return 0
    return chunk_count + 1
