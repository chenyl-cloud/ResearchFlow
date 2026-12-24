"""Start the local app and wait for its own health response before opening a tab."""

from __future__ import annotations

import argparse
import asyncio
import json
import socket
import sys
import webbrowser
from contextlib import suppress
from urllib.request import ProxyHandler, build_opener

from backend.config import APP_NAME, APP_VERSION, HOST, PORT


def _healthy(url: str) -> bool:
    # Never route the local readiness request through a configured HTTP proxy.
    try:
        with build_opener(ProxyHandler({})).open(url + "api/health", timeout=1) as response:
            status = json.load(response)
        return (
            status.get("status") == "ok"
            and status.get("app") == APP_NAME
            and status.get("version") == APP_VERSION
        )
    except (OSError, ValueError):
        return False


async def serve(sock, *, check: bool, open_browser: bool) -> int:
    import uvicorn
    from backend.main import app

    url = f"http://{HOST}:{sock.getsockname()[1]}/"
    server = uvicorn.Server(uvicorn.Config(
        app, host=HOST, access_log=False, log_level="warning", timeout_graceful_shutdown=5,
    ))
    worker = asyncio.create_task(server.serve(sockets=[sock]))
    try:
        for _ in range(100):
            if worker.done():
                await worker
                return 1
            if server.started:
                break
            await asyncio.sleep(0.1)
        if not server.started or not await asyncio.to_thread(_healthy, url):
            print("本机服务未通过就绪检查，请查看上方的启动信息。", file=sys.stderr)
            return 1
        if check:
            print(f"ResearchFlow v{APP_VERSION} · 本机就绪检查通过。")
            return 0
        print(f"ResearchFlow v{APP_VERSION}  {url}", flush=True)
        print("按 Ctrl+C 停止服务并清除本次会话的密钥。", flush=True)
        if open_browser:
            try:
                opened = await asyncio.to_thread(webbrowser.open, url)
            except (OSError, webbrowser.Error):
                opened = False
            if not opened:
                print("请在浏览器中打开上方地址。")
        await worker
        return 0
    finally:
        server.should_exit = True
        with suppress(asyncio.CancelledError):
            await worker


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--no-browser", action="store_true", help="print the URL without opening it")
    parser.add_argument("--check", action="store_true", help="test startup on a free local port and exit")
    args = parser.parse_args()
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        try:
            sock.bind((HOST, 0 if args.check else PORT))
        except OSError:
            print(f"本机端口 {PORT} 不可用，请检查是否已启动研流或有其他服务占用。", file=sys.stderr)
            return 1
        try:
            return asyncio.run(serve(sock, check=args.check, open_browser=not args.no_browser))
        except ModuleNotFoundError as exc:
            print(f"缺少依赖 {exc.name}，请按 README 安装 requirements.txt。", file=sys.stderr)
            return 1
        except KeyboardInterrupt:
            return 0


if __name__ == "__main__":
    raise SystemExit(main())
