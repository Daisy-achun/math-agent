"""python -m app [--port 8000] [--host 127.0.0.1]"""
import argparse
import os
import sys

import uvicorn


def main() -> None:
    parser = argparse.ArgumentParser(description="数学系学习助手")
    parser.add_argument("--host", default=os.environ.get("MATH_AGENT_HOST", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=int(os.environ.get("MATH_AGENT_PORT", "8000")))
    parser.add_argument("--reload", action="store_true", help="改代码后自动重启（开发用）")
    args = parser.parse_args()
    from .config import product_config_error

    msg = product_config_error()
    if msg:  # 正式产品模式：模型没配好就不启动（直接用 uvicorn 启动时由 app.main 的启动事件挡住）
        print("\n" + msg + "\n", file=sys.stderr)
        sys.exit(1)
    print(f"\n  数学系学习助手已启动： http://{args.host}:{args.port}\n")
    uvicorn.run("app.main:app", host=args.host, port=args.port, reload=args.reload, log_level="warning")


if __name__ == "__main__":
    main()
