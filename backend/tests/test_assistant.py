"""The assistant with a fake network: no request leaves the machine."""

import json

import anthropic
import httpx
import httpx2
import pytest

from backend import config, rate_limit
from backend.db_models import Role
from backend.services import assistant_service, gemini_client

DATASETS = "/api/v1/datasets"


@pytest.fixture
def dataset_id(alice):
    return alice.post(f"{DATASETS}/sample").json()["id"]


@pytest.fixture
def claude(monkeypatch):
    """claude(turn, turn, ...) scripts the model's replies and returns the list of requests it received."""

    def script(*turns, status=200):
        requests, replies = [], iter(turns)

        def handler(request):
            requests.append(json.loads(request.content))
            if status != 200:
                return httpx2.Response(status, json={"type": "error", "error": {"type": "api_error", "message": "secret detail"}})
            content = next(replies)
            calls = any(block["type"] == "tool_use" for block in content)
            return httpx2.Response(200, json={
                "id": "msg_1", "type": "message", "role": "assistant", "model": config.ASSISTANT_MODEL, "content": content,
                "stop_reason": "tool_use" if calls else "end_turn", "stop_sequence": None,
                "usage": {"input_tokens": 1, "output_tokens": 1}})

        monkeypatch.setattr(config, "ASSISTANT_PROVIDER", "claude")
        monkeypatch.setattr(assistant_service, "make_client", lambda: anthropic.Anthropic(
            api_key="test", max_retries=0, http_client=anthropic.DefaultHttpxClient(transport=httpx2.MockTransport(handler))))
        return requests
    return script


def text(value):
    return {"type": "text", "text": value}


def call(name, **arguments):
    return {"type": "tool_use", "id": f"toolu_{name}", "name": name, "input": arguments}


def tool_result(request):
    return request["messages"][-1]["content"][0]


def test_suggestions_work_without_a_key_and_can_be_run(alice, dataset_id):
    body = alice.get(f"{DATASETS}/{dataset_id}/assistant").json()
    assert body["enabled"] is False
    assert {"trend", "forecast", "compare", "forecastGroup"} <= {item["code"] for item in body["suggestions"]}
    for item in body["suggestions"]:
        path, payload = ("visuals", item["visual"]) if "visual" in item else ("forecast", item["forecast"])
        response = alice.post(f"{DATASETS}/{dataset_id}/{path}", json=payload)
        assert response.status_code in (200, 201), response.text
    assert alice.post(f"{DATASETS}/{dataset_id}/assistant", json={"message": "Hi"}).status_code == 503


def test_no_impossible_suggestions(alice):
    upload = lambda csv: alice.post(DATASETS, files={"file": ("a.csv", csv, "text/csv")}).json()["id"]
    short = upload("date,revenue\n2026-01-01,5\n2026-01-02,7\n")
    codes = [item["code"] for item in alice.get(f"{DATASETS}/{short}/assistant").json()["suggestions"]]
    assert codes == ["trend"]
    words = upload("name,city\nAn,Hue\nBinh,Hanoi\n")
    assert alice.get(f"{DATASETS}/{words}/assistant").json()["suggestions"] == []


def test_chat_runs_a_chart_and_a_forecast(alice, dataset_id, claude):
    requests = claude(
        [call("show_chart", chart_type="hbar", measure="revenue", group_by="region", aggregation="sum")],
        [call("run_forecast", measure="revenue", periods=7)],
        [text("Miền Nam bán nhiều nhất.")])
    response = alice.post(f"{DATASETS}/{dataset_id}/assistant", json={
        "message": "Vùng nào bán tốt nhất?", "history": [{"role": "user", "content": "Chào"}, {"role": "assistant", "content": "Chào bạn"}]})
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["reply"] == "Miền Nam bán nhiều nhất."
    assert [item["type"] for item in body["results"]] == ["chart", "forecast"]
    assert body["results"][0]["visual"]["fields"] == {"dimension": "region", "measure": "revenue"}
    runs = alice.get(f"{DATASETS}/{dataset_id}/forecast-runs").json()
    assert [run["id"] for run in runs] == [body["results"][1]["result"]["run_id"]]
    points = json.loads(tool_result(requests[1])["content"])["points"]
    assert len(points) == 3 and points[0]["value"] > points[1]["value"]
    assert json.loads(tool_result(requests[2])["content"])["reliability"]["level"] in ("high", "medium", "low")


def test_rows_are_not_sent_to_the_model(alice, claude):
    csv = "date,revenue,customer_email\n" + "".join(f"2026-01-{day:02d},{day}.37,buyer{day}@example.com\n" for day in range(1, 29))
    dataset_id = alice.post(DATASETS, files={"file": ("private-name.csv", csv, "text/csv")}).json()["id"]
    requests = claude([text("ok")])
    assert alice.post(f"{DATASETS}/{dataset_id}/assistant", json={"message": "Hi"}).status_code == 200
    sent = json.dumps(requests)
    assert "revenue" in sent
    assert "@example.com" not in sent and "private-name" not in sent and "13.37" not in sent


@pytest.mark.parametrize("name, arguments, hint", [
    ("show_chart", {"chart_type": "bar", "measure": "profit", "group_by": "region", "aggregation": "sum"}, "revenue"),
    ("show_chart", {"chart_type": "donut", "measure": "revenue", "group_by": "region", "aggregation": "sum", "split_by": "channel"}, "donut"),
    ("run_forecast", {"measure": "revenue", "periods": 90, "category": "region", "category_value": "Mars"}, "Mars"),
    ("run_forecast", {"measure": "region"}, "revenue"),
    ("summarize", {"start": "yesterday"}, "YYYY-MM-DD"),
])
def test_wrong_tool_arguments_go_back_to_the_model(alice, dataset_id, claude, name, arguments, hint):
    requests = claude([call(name, **arguments)], [text("Which column do you mean?")])
    body = alice.post(f"{DATASETS}/{dataset_id}/assistant", json={"message": "Go"}).json()
    assert body == {"reply": "Which column do you mean?", "results": []}
    assert tool_result(requests[1])["is_error"] is True
    assert hint in json.dumps(tool_result(requests[1])["content"])


def test_model_is_called_a_limited_number_of_times(alice, dataset_id, claude):
    requests = claude(*[[call("summarize")]] * 20)
    response = alice.post(f"{DATASETS}/{dataset_id}/assistant", json={"message": "Loop"})
    assert response.status_code == 503
    assert len(requests) == assistant_service.MAX_REQUESTS


@pytest.mark.parametrize("upstream, status", [(401, 503), (429, 429), (500, 503), (400, 503)])
def test_provider_errors_are_readable_and_reveal_nothing(alice, dataset_id, claude, upstream, status):
    claude(status=upstream)
    response = alice.post(f"{DATASETS}/{dataset_id}/assistant", json={"message": "Hi"})
    assert response.status_code == status
    assert "secret" not in response.text


def test_assistant_needs_the_owner(alice, client, login, dataset_id, claude):
    requests = claude([text("no")])
    bob = login("bob", role=Role.user)
    for method, kwargs in (("get", {}), ("post", {"json": {"message": "Hi"}})):
        assert getattr(client, method)(f"{DATASETS}/{dataset_id}/assistant", **kwargs).status_code == 401
        assert getattr(client, method)(f"{DATASETS}/{dataset_id}/assistant", headers=bob, **kwargs).status_code == 403
    assert requests == []


def test_daily_limit_covers_the_whole_site(alice, dataset_id, claude, monkeypatch):
    claude([text("1")], [text("2")])
    monkeypatch.setattr(rate_limit.assistant_daily_limit, "limit", 1)
    ask = lambda: alice.post(f"{DATASETS}/{dataset_id}/assistant", json={"message": "Hi"}).status_code
    assert [ask(), ask()] == [200, 429]


# ---------- Gemini ----------

@pytest.fixture
def gemini(monkeypatch):
    """gemini(reply, ...) scripts the answers: a list of parts, or (status, body). Returns the requests received."""

    def script(*replies):
        requests, queue = [], iter(replies)

        def handler(request):
            assert request.headers["x-goog-api-key"] == "secret-key" and "secret-key" not in str(request.url)
            requests.append(json.loads(request.content))
            reply = next(queue)
            if isinstance(reply, tuple):
                return httpx.Response(reply[0], json=reply[1])
            return httpx.Response(200, json={"candidates": [{"content": {"role": "model", "parts": reply}, "finishReason": "STOP"}]})

        monkeypatch.setattr(config, "ASSISTANT_PROVIDER", "gemini")
        monkeypatch.setattr(config, "ASSISTANT_MODEL", "gemini-3.5-flash-lite")
        monkeypatch.setattr(config, "GEMINI_API_KEY", "secret-key")
        monkeypatch.setattr(gemini_client, "RETRY_PAUSE", 0)
        monkeypatch.setattr(gemini_client, "make_client", lambda: httpx.Client(transport=httpx.MockTransport(handler)))
        return requests
    return script


def gemini_call(name, **arguments):
    return {"functionCall": {"id": f"id-{name}", "name": name, "args": arguments}, "thoughtSignature": "c2lnbmF0dXJl"}


def test_gemini_runs_the_same_tools(alice, dataset_id, gemini):
    turn = [gemini_call("show_chart", chart_type="hbar", measure="revenue", group_by="region", aggregation="sum"),
            gemini_call("run_forecast", measure="revenue", periods=7)]
    requests = gemini(turn, [{"text": "thinking", "thought": True}, {"text": "South leads."}])
    assert alice.get(f"{DATASETS}/{dataset_id}/assistant").json()["provider"] == "gemini"
    body = alice.post(f"{DATASETS}/{dataset_id}/assistant", json={
        "message": "Best region?", "history": [{"role": "user", "content": "Hi"}, {"role": "assistant", "content": "Hello"}]}).json()
    assert body["reply"] == "South leads."
    assert [item["type"] for item in body["results"]] == ["chart", "forecast"]
    first, second = requests
    assert [content["role"] for content in first["contents"]] == ["user", "model", "user"]
    assert [tool["name"] for tool in first["tools"][0]["functionDeclarations"]] == ["summarize", "show_chart", "run_forecast"]
    assert second["contents"][3] == {"role": "model", "parts": turn}  # sent back unchanged, signatures included
    responses = [part["functionResponse"] for part in second["contents"][4]["parts"]]
    assert [item["id"] for item in responses] == ["id-show_chart", "id-run_forecast"]
    assert len(json.loads(responses[0]["response"]["output"])["points"]) == 3


def test_gemini_gets_mistakes_back_and_stops_in_time(alice, dataset_id, gemini):
    wrong = [gemini_call("show_chart", chart_type="pie3d", measure="revenue", group_by="region", aggregation="sum"),
             gemini_call("delete_everything"), gemini_call("run_forecast", measure="region")]
    requests = gemini(wrong, *[[gemini_call("summarize")]] * 20)
    assert alice.post(f"{DATASETS}/{dataset_id}/assistant", json={"message": "Go"}).status_code == 503
    assert all("error" in part["functionResponse"]["response"] for part in requests[1]["contents"][-1]["parts"])
    assert len(requests) == assistant_service.MAX_REQUESTS


@pytest.mark.parametrize("reply, status, calls", [
    ((429, {"error": {"status": "RESOURCE_EXHAUSTED", "message": "private"}}), 429, 1),
    ((400, {"error": {"status": "INVALID_ARGUMENT", "message": "private", "details": [{"reason": "API_KEY_INVALID"}]}}), 503, 1),
    ((503, {"error": {"status": "UNAVAILABLE", "message": "private"}}), 503, 2),
    ((200, {"promptFeedback": {"blockReason": "SAFETY"}}), 422, 1),
    ((200, {"candidates": [{"finishReason": "MAX_TOKENS"}]}), 503, 1),
])
def test_gemini_errors_are_readable_and_reveal_nothing(alice, dataset_id, gemini, reply, status, calls):
    requests = gemini(reply, reply)
    response = alice.post(f"{DATASETS}/{dataset_id}/assistant", json={"message": "Hi"})
    assert response.status_code == status and len(requests) == calls
    assert "private" not in response.text and "secret-key" not in response.text


@pytest.mark.parametrize("environment, provider", [
    ({}, ""),
    ({"GEMINI_API_KEY": "g"}, "gemini"),
    ({"GEMINI_API_KEY": "g", "ANTHROPIC_API_KEY": "a"}, "claude"),
    ({"GEMINI_API_KEY": "g", "ANTHROPIC_API_KEY": "a", "ASSISTANT_PROVIDER": "Gemini"}, "gemini"),
    ({"ANTHROPIC_API_KEY": "a", "ASSISTANT_PROVIDER": "gemini"}, ""),
])
def test_provider_follows_the_keys(monkeypatch, environment, provider):
    for name, value in environment.items():
        monkeypatch.setenv(name, value)
    monkeypatch.setattr(config, "GEMINI_API_KEY", environment.get("GEMINI_API_KEY", ""))
    assert config._assistant_provider() == provider
