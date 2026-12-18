"""给非 Claude 模型用的联网搜索（可选）。Claude 走 Anthropic 的服务端搜索工具，不经过这里。

支持 Tavily 与博查（Bocha）。两者都需要在设置里填 search_api_key。
注意：这两个接口没有在开发环境里实测过（开发环境不能访问外网），接口字段以各家官方文档为准。
"""
from __future__ import annotations

from typing import Any

import httpx

ENDPOINTS = {
    "tavily": "https://api.tavily.com/search",
    "bocha": "https://api.bochaai.com/v1/web-search",
}


def available(settings: dict[str, Any]) -> bool:
    return settings.get("search_provider") in ENDPOINTS and bool(settings.get("search_api_key"))


async def run(settings: dict[str, Any], query: str) -> dict[str, Any]:
    provider = settings.get("search_provider")
    key = settings.get("search_api_key")
    if provider not in ENDPOINTS or not key:
        return {"error": "没有配置联网搜索。请如实告诉用户你无法联网核实，并建议以官网为准。"}
    query = query.strip()[:300]
    if not query:
        return {"error": "query 不能为空。"}
    headers = {"Authorization": f"Bearer {key}", "Content-Type": "application/json"}
    body: dict[str, Any]
    if provider == "tavily":
        body = {"query": query, "max_results": 6, "search_depth": "basic"}
    else:
        body = {"query": query, "count": 6, "summary": True}
    try:
        async with httpx.AsyncClient(timeout=20) as client:
            resp = await client.post(ENDPOINTS[provider], json=body, headers=headers)
        if resp.status_code >= 400:
            return {"error": f"搜索服务返回 {resp.status_code}：{resp.text[:200]}"}
        data = resp.json()
    except (httpx.HTTPError, ValueError) as e:
        return {"error": f"搜索请求失败：{type(e).__name__}: {str(e)[:200]}"}
    results: list[dict[str, Any]] = []
    if provider == "tavily":
        items = data.get("results") or []
        for r in items[:6]:
            results.append({"title": r.get("title"), "url": r.get("url"), "snippet": str(r.get("content") or "")[:500]})
    else:
        pages = (((data.get("data") or data).get("webPages") or {}).get("value")) or []
        for r in pages[:6]:
            results.append({"title": r.get("name"), "url": r.get("url"), "snippet": str(r.get("summary") or r.get("snippet") or "")[:500],
                            "date": r.get("datePublished") or r.get("dateLastCrawled")})
    return {"query": query, "results": results, "note": "引用时给出网址；涉及日期、政策的内容以官网原文为准。"}
