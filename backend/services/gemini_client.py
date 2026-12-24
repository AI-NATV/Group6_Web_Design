"""The assistant's conversation loop for Google's Gemini API, which has a free tier.

Uses the plain generateContent endpoint: each request carries the whole conversation.
The tools are the same functions Claude gets.
"""

import logging
import time

import httpx
from anthropic.lib.tools import ToolError

logger = logging.getLogger("revenue_analytics")
URL = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
RETRY_PAUSE = 1.5  # seconds before the only retry when Google is overloaded


class GeminiError(Exception):
    """kind: limit, setup, declined or failed."""

    def __init__(self, kind: str) -> None:
        super().__init__(kind)
        self.kind = kind


def make_client() -> httpx.Client:
    return httpx.Client(timeout=60)


def _contents(messages: list[dict]) -> list[dict]:
    """Gemini calls the assistant "model" and expects the two sides to alternate."""

    contents: list[dict] = []
    for message in messages:
        role = "model" if message["role"] == "assistant" else "user"
        if not contents or contents[-1]["role"] != role:
            contents.append({"role": role, "parts": []})
        contents[-1]["parts"].append({"text": message["content"]})
    return contents


def _send(client: httpx.Client, key: str, model: str, body: dict) -> dict:
    try:
        response = client.post(URL.format(model=model), headers={"x-goog-api-key": key}, json=body)
        if response.status_code in (500, 503):
            time.sleep(RETRY_PAUSE)
            response = client.post(URL.format(model=model), headers={"x-goog-api-key": key}, json=body)
        data = response.json()
    except (httpx.HTTPError, ValueError) as error:
        logger.error("Gemini could not be reached: %s", type(error).__name__)
        raise GeminiError("failed") from error
    if response.status_code == 200:
        return data
    problem = data.get("error", {}) if isinstance(data, dict) else {}
    logger.error("Gemini request failed: status %s, %s", response.status_code, problem.get("status"))
    if response.status_code == 429:
        raise GeminiError("limit")
    # A wrong key is answered with 400 and the reason API_KEY_INVALID.
    wrong_key = any(detail.get("reason") == "API_KEY_INVALID" for detail in problem.get("details", []))
    raise GeminiError("setup" if wrong_key or response.status_code in (401, 403, 404) else "failed")


def _run(tools: dict, call: dict) -> dict:
    """Run one requested function; a mistake goes back to the model, which can correct it."""

    try:
        if call["name"] not in tools:
            raise ToolError(f"There is no function {call['name']!r}.")
        return {"output": tools[call["name"]].call(call.get("args") or {})}
    except (ToolError, ValueError, TypeError) as error:
        return {"error": str(error)}


def converse(key: str, model: str, instructions: str, messages: list[dict], tools: list, max_requests: int) -> str:
    """Let Gemini call the tools until it answers; returns the answer, or "" when it ran out of requests."""

    by_name = {tool.name: tool for tool in tools}
    body = {
        "systemInstruction": {"parts": [{"text": instructions}]},
        "contents": _contents(messages),
        "tools": [{"functionDeclarations": [
            {"name": tool.name, "description": tool.description, "parametersJsonSchema": tool.input_schema} for tool in tools]}],
        "generationConfig": {"maxOutputTokens": 8000},
    }
    with make_client() as client:
        for _ in range(max_requests):
            data = _send(client, key, model, body)
            candidate = (data.get("candidates") or [{}])[0]
            content = candidate.get("content") or {}
            parts = content.get("parts") or []
            calls = [part["functionCall"] for part in parts if "functionCall" in part]
            if not calls:
                text = "".join(part.get("text", "") for part in parts if not part.get("thought")).strip()
                if text:
                    return text
                reason = data.get("promptFeedback", {}).get("blockReason") or candidate.get("finishReason")
                logger.error("Gemini gave no answer: %s", reason)
                raise GeminiError("declined" if reason in ("SAFETY", "PROHIBITED_CONTENT", "BLOCKLIST", "SPII") else "failed")
            body["contents"].append({"role": "model", "parts": parts})  # unchanged: parts can carry a signature Google checks
            body["contents"].append({"role": "user", "parts": [
                {"functionResponse": {"name": call["name"], **({"id": call["id"]} if "id" in call else {}), "response": _run(by_name, call)}}
                for call in calls]})
    return ""
