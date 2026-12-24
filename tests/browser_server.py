"""Loopback only. Child process for the real-browser suite, never a user launcher."""

if __name__ == "__main__":
    import asyncio
    import json
    import re
    import socket
    import sys
    import threading
    from pathlib import Path
    from unittest.mock import patch

    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

    def offline(event, args):
        if event == "socket.connect" and args[1][0] not in ("127.0.0.1", "::1"):
            raise RuntimeError("External connections are disabled during browser tests")
        if event == "socket.getaddrinfo" and args[0] not in ("127.0.0.1", "::1", "localhost", None):
            raise RuntimeError("External DNS is disabled during browser tests")

    sys.addaudithook(offline)

    import uvicorn
    from backend.main import app
    from backend.providers.base import ProviderError
    from backend.schemas_v12 import create_empty_v12_analysis

    class LocalProvider:
        def __init__(self, provider, api_key, model):
            assert api_key == "browser-test-only"
            self.model = model
            self.calls = 0

        def clear_key(self):
            pass

        def set_max_output_tokens(self, value):
            pass

        async def analyze(self, system_prompt, user_prompt):
            print("CALL", flush=True)
            self.calls += 1
            if self.model == "timeout" or (self.model == "partial" and self.calls == 1):
                raise ProviderError("timeout", "模拟超时", True, 408)
            if self.model == "wait-for-disconnect":
                try:
                    await asyncio.sleep(12)
                except asyncio.CancelledError:
                    print("DISCONNECTED", flush=True)
                    raise
            if self.model == "limited":
                raise ProviderError("rate_limited", "模拟限流", True, 429)
            tag = "global_evidence_list" if "<chunk_summaries>" in user_prompt else "evidence_list"
            refs = json.loads(user_prompt.rsplit(f"<{tag}>", 1)[1].split(f"</{tag}>", 1)[0])
            assert refs and re.fullmatch(r"P\d+-S\d+", refs[0]["id"])
            if tag == "global_evidence_list":
                assert "BROWSER_PARAGRAPH" not in user_prompt
            output = create_empty_v12_analysis()
            output["summaries"]["one_sentence"] = "浏览器回归测试合成讲解"
            output["research_context"]["supporting_evidence_ids"] = [refs[0]["id"]]
            output["evidence_map"]["key_conclusions"] = [
                {"conclusion": "教学示例", "evidence_ids": [refs[0]["id"]]},
                {"conclusion": "只有结论", "page_nums": [987]},
            ]
            output["term_classroom"]["terms"] = [{"english_term": "Example term"}]
            output["reproduction"]["minimal_roadmap"] = [{"phase": "学习", "tasks": "检查原文"}]
            return {"content": json.dumps(output), "usage": {"total_tokens": 8}}

    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        srv = uvicorn.Server(uvicorn.Config(
            app, host="127.0.0.1", access_log=False, log_level="error", timeout_graceful_shutdown=2,
        ))

        def stop_on_eof():
            sys.stdin.buffer.read()
            srv.should_exit = True

        threading.Thread(target=stop_on_eof, daemon=True).start()
        with patch("backend.services.analysis_service.get_provider", LocalProvider):
            print(f"PORT {sock.getsockname()[1]}", flush=True)
            srv.run(sockets=[sock])
