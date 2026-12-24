"""End-to-end contracts with local examples only. No provider credentials required."""

import asyncio
import json
import re
import unittest
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient

from backend import session_keys
from backend.main import app, _while_connected
from backend.providers import get_provider
from backend.providers.base import ProviderError
from backend.schemas_v12 import create_empty_v12_analysis, normalize_v12_result
from backend.services.evidence_service import downgrade_invalid_evidence, validate_v12_evidence_ids
from backend.services.analysis_service import analyze_chunked_with_provider
from backend.services.chunk_service import split_into_chunks
from backend.services.preprocess_service import preprocess_document
from backend.services.prompt_service import (
    build_system_prompt,
    build_v12_chunk_system_prompt,
    build_v12_synthesis_system_prompt,
    build_v12_synthesis_user_prompt,
    build_v12_system_prompt,
)


def document(text):
    return preprocess_document({"source_type": "paste", "text": text})


def many_paragraphs():
    return document("\n\n".join(
        f"TAG{i:04d} A completely synthetic passage tests whether this line "
        "reaches the final model request." for i in range(360)
    ))


class PackingTests(unittest.TestCase):
    def test_without_heading(self):
        for payload in [
            {"source_type": "paste", "text": "A simple test sentence."},
            {"source_type": "pdf", "pages": [{"page_num": 1, "text": "A simple test sentence."}]},
            {"source_type": "docx", "blocks": [{"type": "paragraph", "text": "A simple test sentence."}]},
        ]:
            with self.subTest(source=payload["source_type"]):
                doc = preprocess_document(payload)
                self.assertTrue(doc["evidence"])
                self.assertEqual(doc["sections"][0]["section_id"], doc["paragraphs"][0]["section_id"])
                self.assertEqual(doc["evidence"][0]["section_id"], doc["sections"][0]["section_id"])

    def test_real_character_count_and_reference_coverage(self):
        doc = many_paragraphs()
        chunks = split_into_chunks(doc)
        self.assertEqual(len(chunks), 2)
        self.assertEqual([eid for c in chunks for eid in c["evidence_ids"]],
                         [e["evidence_id"] for e in doc["evidence"]])
        for c in chunks:
            self.assertEqual(c["char_count"], len(c["text"]))
            self.assertLessEqual(c["char_count"], 20000)
            self.assertTrue(c["evidence_ids"])

    def test_one_sentence_and_paragraph_without_evidence(self):
        doc = document("x" * 41000)
        for have_evidence in (True, False):
            if not have_evidence:
                doc["evidence"] = []
            chunks = split_into_chunks(doc)
            self.assertEqual([c["char_count"] for c in chunks], [20000, 20000, 1000])
            self.assertEqual("".join(c["text"] for c in chunks), "x" * 41000)
            for c in chunks:
                if have_evidence:
                    self.assertEqual(c["evidence_ids"], ["P1-S1"])
                    self.assertEqual(c["evidence_list"][0]["text"], c["text"])
                else:
                    self.assertFalse(c["evidence_ids"])

    def test_punctuation_is_not_lost_across_boundaries(self):
        text = "先测量。 后分析！保留 3.14 这个数值。" * 500
        doc = document(text)
        chunks = split_into_chunks(doc, max_chars=1024)
        self.assertEqual("".join(c["text"] for c in chunks), doc["paragraphs"][0]["text"])
        self.assertTrue(all(len(c["text"]) <= 1024 for c in chunks))

    def test_each_v12_request_defines_the_same_nested_fields(self):
        for prompt in (build_v12_system_prompt(), build_v12_chunk_system_prompt(),
                       build_v12_synthesis_system_prompt()):
            self.assertEqual(prompt.count("- summaries:"), 1)
            self.assertIn("one_sentence", prompt)
            self.assertIn("key_conclusions[{conclusion,evidence_ids[]", prompt)
            self.assertNotIn("- method_chain:", prompt)
        self.assertIn("- method_chain:", build_system_prompt())
        self.assertNotIn("- summaries:", build_system_prompt())

    def test_synthesis_cannot_include_source_sentences(self):
        refs = [{"evidence_id": "P1-S1", "text": "NEVER_FORWARD", "page_num": 42}]
        _, prompt = build_v12_synthesis_user_prompt([{"one_sentence": "A finding"}], refs)
        self.assertIn("P1-S1", prompt)
        self.assertNotIn("NEVER_FORWARD", prompt)


class FakeModel:
    def __init__(self, fail=None):
        self.prompts = []
        self.cleared = False
        self.fail = fail

    async def analyze(self, system_prompt, user_prompt):
        self.prompts.append(user_prompt)
        if self.fail == "rate":
            raise ProviderError("rate_limited", "限流", True, 429)
        if self.fail == "invalid" or (self.fail == "first" and len(self.prompts) == 1):
            return {"content": "unparseable PRIVATE_RESPONSE"}
        result = create_empty_v12_analysis()
        if self.fail == "empty":
            return {"content": json.dumps(result)}
        result["summaries"]["one_sentence"] = "Synthetic summary."
        ids = re.findall(r'"id":\s*"(P\d+-S\d+)"', user_prompt)
        result["research_context"]["supporting_evidence_ids"] = ids[:1] + ["P999999-S2"]
        result["experiments"]["main_results"] = [{"metric": "n", "value": 8}]
        result["evidence_map"]["key_conclusions"] = [
            {"conclusion": "Local finding", "evidence_ids": ids[:1], "page_nums": [987]},
        ]
        return {"content": json.dumps(result), "usage": {"total_tokens": 5}}

    def clear_key(self):
        self.cleared = True


class ApiTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)
        session_keys.set_key("deepseek", "local-test-only")
        self.addCleanup(session_keys.clear_all)
        self.addCleanup(self.client.close)

    def run_paper(self, fail=None):
        model = FakeModel(fail)
        with patch("backend.services.analysis_service.get_provider", return_value=model):
            response = self.client.post("/api/v12/analyze-chunked", json={
                "provider": "deepseek", "model": "offline", "parsed_document": many_paragraphs(),
            })
        self.assertEqual(response.status_code, 200)
        self.assertTrue(model.cleared)
        self.assertNotIn("PRIVATE_RESPONSE", response.text)
        self.assertNotIn("raw_content", response.text)
        self.assertNotIn("TAG000", response.text)
        data = response.json()
        for item in data["chunk_results"]:
            self.assertLessEqual(set(item), {"chunk_index", "success", "char_count", "error_type"})
        self.assertEqual(len(model.prompts), data["total_requests"])
        return data, model.prompts

    def test_complete_round_trip(self):
        data, prompts = self.run_paper()
        self.assertEqual(data["status"], "ok")
        self.assertEqual(data["total_requests"], 3)
        self.assertEqual(data["usage"]["total_tokens"], 15)
        self.assertNotRegex(prompts[-1], r"TAG\d{4}")
        self.assertNotIn("P999999-S2", prompts[-1])
        self.assertIn("P1-S1", prompts[-1])
        payload = json.loads(prompts[-1].split("<chunk_summaries>\n", 1)[1].split("</chunk_summaries>")[0])
        self.assertEqual(payload[0]["key_conclusions"], [
            {"conclusion": "Local finding", "evidence_ids": ["P1-S1"]},
        ])
        self.assertEqual(data["ai_analysis"]["evidence_map"]["key_conclusions"][0]["page_nums"], [])
        result = data["ai_analysis"]
        self.assertEqual(len(result), 13)
        self.assertEqual(result["research_context"]["supporting_evidence_ids"], ["P1-S1"])
        self.assertGreater(data["invalid_evidence_count"], 0)

    def test_bad_chunk_has_no_source_or_reference_in_synthesis(self):
        data, prompts = self.run_paper("first")
        self.assertEqual(data["status"], "ok")
        self.assertTrue(data["partial"])
        self.assertEqual(data["skipped_chunks"], [1])
        self.assertNotIn("P1-S1", prompts[-1])
        self.assertNotRegex(prompts[-1], r"TAG\d{4}")

    def test_invalid_chunks_never_trigger_synthesis(self):
        data, prompts = self.run_paper("invalid")
        self.assertEqual(data["error_type"], "all_chunks_failed")
        self.assertEqual(len(prompts), 2)
        self.assertTrue(all("<chunk_summaries>" not in p for p in prompts))

    def test_placeholder_summaries_do_not_trigger_paid_synthesis(self):
        data, prompts = self.run_paper("empty")
        self.assertEqual(data["error_type"], "all_chunks_failed")
        self.assertEqual(len(prompts), 2)
        self.assertEqual(data["skipped_chunks"], [1, 2])

    def test_quota_error_stops_all_further_requests(self):
        data, prompts = self.run_paper("rate")
        self.assertEqual(data["error_type"], "rate_limited")
        self.assertEqual(len(prompts), 1)

    def test_cap_is_server_enforced(self):
        data = self.client.post("/api/v12/chunk-plan", json={
            "parsed_document": many_paragraphs(), "max_chars": 999999,
        }).json()
        self.assertEqual(data["max_chars_per_chunk"], 20000)
        self.assertEqual(data["total_requests"], 3)

    def test_legacy_endpoint_cannot_return_raw_text(self):
        with patch("backend.main.analyze_with_provider", return_value={
            "success": True, "ai_analysis": {}, "raw_content": "PRIVATE_MODEL_OUTPUT",
        }):
            response = self.client.post("/api/ai/analyze", json={
                "provider": "deepseek", "model": "offline",
                "scope": "all", "result": {"meta": {"title": "synthetic"}},
            })
        self.assertEqual(response.json()["status"], "ok")
        self.assertNotIn("raw_content", response.text)
        self.assertNotIn("PRIVATE_MODEL_OUTPUT", response.text)

    def test_glm_errors_never_quote_paper_text_or_a_nonstandard_key(self):
        provider = get_provider("glm", "example-only-key")
        exc = Exception("Error code: 400 - {'error': {'message': "
                        "'invalid parameter: example-only-key PRIVATE_SENTENCE'}}")
        message = provider.normalize_error(exc).message
        self.assertIn("invalid parameter", message)
        self.assertNotIn("example-only-key", message)
        self.assertNotIn("PRIVATE_SENTENCE", message)
        provider.clear_key()

    def test_no_echo_of_invalid_inputs(self):
        response = self.client.post("/api/keys/deepseek", json={"api_key": {"PRIVATE_INPUT": 1}})
        self.assertEqual(response.status_code, 422)
        self.assertNotIn("PRIVATE_INPUT", response.text)
        self.assertIn("no-store", response.headers["cache-control"])


class TransportTests(unittest.IsolatedAsyncioTestCase):
    async def test_no_automatic_sdk_retries_or_glm_fallback(self):
        for name in ("deepseek", "glm"):
            for code in (400, 429, 500):
                with self.subTest(name=name, http=code):
                    provider = get_provider(name, "dummy-local-only")
                    sdk = provider._build_async_client()
                    requests = []

                    def reject(request):
                        requests.append(request)
                        return httpx.Response(code, headers={"retry-after": "0.01"},
                                              json={"error": {"message": "local rejection"}})

                    http = httpx.AsyncClient(transport=httpx.MockTransport(reject))
                    try:
                        client = sdk.with_options(http_client=http)
                        self.assertEqual(client.max_retries, 0)
                        with patch.object(provider, "_build_async_client", return_value=client):
                            with self.assertRaises(ProviderError):
                                await provider.analyze("local", "synthetic sample")
                        self.assertEqual(len(requests), 1)
                        self.assertTrue(http.is_closed)
                    finally:
                        await http.aclose()
                        await sdk.close()
                        provider.clear_key()

    async def test_disconnect_stops_queued_chunks_and_clears_provider(self):
        sent = asyncio.Event()
        model = FakeModel()

        async def stalled(system, prompt):
            model.prompts.append(prompt)
            sent.set()
            await asyncio.Event().wait()

        model.analyze = stalled

        class Browser:
            async def receive(self):
                await sent.wait()
                return {"type": "http.disconnect"}

        session_keys.set_key("deepseek", "local-test-only")
        self.addCleanup(session_keys.clear_all)
        with patch("backend.services.analysis_service.get_provider", return_value=model):
            job = analyze_chunked_with_provider("deepseek", "offline", many_paragraphs())
            result = await asyncio.wait_for(_while_connected(Browser(), job), timeout=5)
        self.assertIsNone(result)
        self.assertTrue(model.cleared)
        self.assertEqual(len(model.prompts), 1)


class ExtractionLimitTests(unittest.TestCase):
    def test_pdf_never_returns_more_text_than_the_displayed_limit(self):
        from tests.test_document_parser import _make_pdf_via_pypdf_only
        from backend.services import document_parser

        pdf = _make_pdf_via_pypdf_only(["a" * 340, "b" * 340])
        with patch.object(document_parser, "MAX_TOTAL_CHARS", 500):
            result = document_parser.parse_pdf_bytes(pdf, "example.pdf")
        self.assertTrue(result["truncated"])
        self.assertEqual(result["total_chars"], 500)
        self.assertEqual(sum(len(p["text"]) for p in result["pages"]), 500)
        self.assertIn("500", result["warning"])

    def test_docx_truncation_warning_survives_general_format_notice(self):
        from tests.test_document_parser import _make_docx
        from backend.services import document_parser

        docx = _make_docx(["first", "too long to fit"])
        with patch.object(document_parser, "MAX_TOTAL_CHARS", 7):
            result = document_parser.parse_docx_bytes(docx, "example.docx")
        self.assertTrue(result["truncated"])
        self.assertEqual(result["total_chars"], 5)
        self.assertIn("后续内容未提取", result["warning"])


class DisplayContractTests(unittest.TestCase):
    def test_missing_judgment_is_not_negative_evidence(self):
        result, _ = normalize_v12_result({"experiments": {}})
        self.assertIsNone(result["experiments"]["supports_conclusion"])
        result, _ = normalize_v12_result({"experiments": {"supports_conclusion": False}})
        self.assertIs(result["experiments"]["supports_conclusion"], False)

    def test_optional_lists_are_iterable_and_missing_ids_are_not_links(self):
        result, _ = normalize_v12_result({
            "term_classroom": {"terms": [{"english_term": "signal", "prerequisites": "algebra"}]},
            "reproduction": {"minimal_roadmap": [{"phase": "step", "tasks": "read the example"}]},
            "evidence_map": {"key_conclusions": ["a conclusion without evidence"]},
            "experiments": {"main_results": [{"metric": "m", "evidence_type": "direct_extract"}]},
        })
        term = result["term_classroom"]["terms"][0]
        self.assertEqual(term["prerequisites"], ["algebra"])
        self.assertEqual(term["similar_concepts"], [])
        self.assertEqual(term["evidence_id"], "")
        self.assertEqual(result["reproduction"]["minimal_roadmap"][0]["tasks"], ["read the example"])
        conclusion = result["evidence_map"]["key_conclusions"][0]
        self.assertTrue(conclusion["requires_review"])
        self.assertEqual(conclusion["evidence_ids"], [])
        self.assertEqual(conclusion["page_nums"], [])
        self.assertTrue(result["experiments"]["main_results"][0]["requires_review"])

    def test_map_uses_pdf_positions_instead_of_generated_page_numbers(self):
        evidence = [{"evidence_id": "P1-S1", "page_num": 3}, {"evidence_id": "P2-S1", "page_num": 3}]
        result, _ = normalize_v12_result({"evidence_map": {"key_conclusions": [
            {"conclusion": "a", "evidence_ids": ["P1-S1", "P2-S1"], "page_nums": [987]},
            {"conclusion": "b", "evidence_ids": " P7-S2 ", "page_nums": [4]},
        ]}}, evidence=evidence)
        a, b = result["evidence_map"]["key_conclusions"]
        self.assertEqual(a["page_nums"], [3])
        self.assertEqual(b["page_nums"], [])
        self.assertEqual(b["evidence_ids"], [])
        self.assertTrue(b["requires_review"])

    def test_trim_scalar_and_missing_references_before_display(self):
        value = {"evidence_map": {"key_conclusions": [
            {"conclusion": "a", "evidence_ids": [" P9-S9 ", " P1-S1 "]},
            {"conclusion": "b", "evidence_ids": " P9-S9 "},
        ]}, "research_context": {"supporting_evidence_ids": " P9-S9 "}}
        bad, used = validate_v12_evidence_ids(value, [{"evidence_id": "P1-S1"}])
        self.assertEqual(used, ["P1-S1"])
        self.assertEqual(bad, ["P9-S9"])
        downgrade_invalid_evidence(value, bad)
        result, _ = normalize_v12_result(value)
        a, b = result["evidence_map"]["key_conclusions"]
        self.assertEqual(a["evidence_ids"], ["P1-S1"])
        self.assertTrue(a["requires_review"])
        self.assertEqual(b["evidence_ids"], [])
        self.assertEqual(result["research_context"]["supporting_evidence_ids"], [])


class LauncherTests(unittest.IsolatedAsyncioTestCase):
    async def test_browser_handoff_only_after_live_local_health_check(self):
        import socket
        import uvicorn
        from backend import launch

        server = uvicorn.Server(uvicorn.Config(app, access_log=False, log_level="error"))
        observed = []

        def record_open(url):
            observed.append((url, launch._healthy(url)))
            server.should_exit = True
            return True

        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            expected_url = f"http://127.0.0.1:{sock.getsockname()[1]}/"
            with patch("uvicorn.Server", return_value=server), patch.object(
                launch.webbrowser, "open", side_effect=record_open,
            ):
                code = await asyncio.wait_for(launch.serve(sock, check=False, open_browser=True), 8)
        self.assertEqual(code, 0)
        self.assertEqual(observed, [(expected_url, True)])

    async def test_failed_readiness_exits_without_opening_browser(self):
        import socket
        from backend import launch

        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            with patch.object(launch, "_healthy", return_value=False), patch.object(
                launch.webbrowser, "open",
            ) as open_browser:
                code = await asyncio.wait_for(launch.serve(sock, check=False, open_browser=True), 8)
        self.assertEqual(code, 1)
        open_browser.assert_not_called()


if __name__ == "__main__":
    unittest.main()
