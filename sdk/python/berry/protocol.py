"""Encode commands and decode responses at the runtime's HTTP boundary."""

import json
import re
from importlib.resources import files
from urllib.parse import urlsplit

routes = json.loads(files(__package__).joinpath("routes.json").read_text(encoding="utf-8"))
layout = json.loads(files(__package__).joinpath("observations.json").read_text(encoding="utf-8"))


def fields(value, required):
    """Only required fields and known discriminators constrain a response reader."""
    return isinstance(value, dict) and all(key in value for key in required)


def safe_integer(value, minimum):
    # JSON numbers with an integral value include 1.0 and 1e0.
    return (type(value) is int or type(value) is float and value.is_integer()) and minimum <= value <= layout["session"]["maxInteger"]


def utf16_length(value):
    return len(value.encode("utf-16-le", errors="surrogatepass")) // 2


def read_problem(body):
    error = body.get("error") if isinstance(body, dict) else None
    keys = ("code", "domain", "reason", "message")
    shape = layout["problem"]
    if (not fields(error, keys) or not all(isinstance(error[key], str) for key in keys)
            or error["code"] not in shape["codes"] or not re.fullmatch(shape["reason"], error["reason"])
            or not re.fullmatch(shape["domain"], error["domain"]) or re.search(shape["control"], error["message"])
            or not 0 < utf16_length(error["message"]) <= shape["messageLength"]):
        return None
    return {key: error[key] for key in keys}


def local_host(host):
    return host in ("localhost", "127.0.0.1") or host.endswith(".localhost")


def reachable(url):
    return (url.hostname and url.username is None and url.password is None
            and (url.scheme == "https" or url.scheme == "http" and local_host(url.hostname)))


def view_address(value, runtime_host):
    if not fields(value, {"url"}) or not isinstance(value["url"], str):
        raise ValueError("Invalid browser view address")
    view = urlsplit(value["url"])
    if not reachable(view) or local_host(view.hostname) and not local_host(runtime_host):
        raise ValueError("Runtime has no browser-reachable view address")
    return value["url"]


def session_summary(item):
    summary = layout["session"]
    if (not fields(item, summary["fields"])
            or not isinstance(item["id"], str) or not item["id"] or item["status"] not in summary["statuses"]
            or type(item["persist"]) is not bool or ("title" in item and (not isinstance(item["title"], str) or not item["title"]))):
        raise ValueError("Invalid session summary")
    for field, minimum in (("revision", summary["minRevision"]), ("generation", summary["minGeneration"]), ("createdAt", summary["minTimestamp"])):
        if not safe_integer(item[field], minimum):
            raise ValueError("Invalid session summary")
    updated = item["updatedAt"]
    if updated is not None and not safe_integer(updated, item["createdAt"]):
        raise ValueError("Invalid session activity time")


def history_entry(entry):
    history = layout["history"]
    if not isinstance(entry, dict) or not isinstance(entry.get("type"), str):
        raise ValueError("Invalid history entry")
    record = history["records"].get(entry["type"])
    if (record is None or not fields(entry, record)
            or any(not isinstance(entry[key], str) or not entry[key] for key in ("position", "call", "thread"))
            or entry.get("parent") is not None and not isinstance(entry["parent"], str)):
        raise ValueError("Invalid history entry")


def search_result(result, sources, limit):
    shape = layout["search"]
    if (not fields(result, shape["fields"])
            or not isinstance(result["coverage"], list) or len(result["coverage"]) != len(sources)
            or not isinstance(result["matches"], list) or len(result["matches"]) > (limit if limit is not None else shape["defaultLimit"])):
        raise ValueError("Invalid history search result")
    remaining = set(sources)
    for item in result["coverage"]:
        if (not fields(item, shape["coverage"])
                or not isinstance(item["session"], str) or item["session"] not in remaining
                or not safe_integer(item["revision"], layout["history"]["minRevision"])
                or item["indexedThrough"] is not None and (not safe_integer(item["indexedThrough"], layout["history"]["minRevision"])
                or item["indexedThrough"] > item["revision"])):
            raise ValueError("Invalid history search coverage")
        remaining.remove(item["session"])
    for hit in result["matches"]:
        if (not fields(hit, shape["match"]) or hit["session"] not in sources
                or not isinstance(hit["position"], str) or not 1 <= utf16_length(hit["position"]) <= layout["history"]["cursorLength"]
                or not isinstance(hit["excerpt"], str) or not 1 <= len(hit["excerpt"]) <= shape["excerptLength"]):
            raise ValueError("Invalid history search match")
    return result


def read_json(chunks, maximum):
    body = bytearray()
    for chunk in chunks:
        if len(body) + len(chunk) > maximum:
            raise ValueError("Runtime response exceeds client capacity")
        body.extend(chunk)
    return json.loads(body.decode("utf-8"))


def receipt(value):
    keys = layout["receipt"]["fields"]
    if (not fields(value, keys)
            or not isinstance(value["request"], str) or not safe_integer(value["revision"], layout["receipt"]["minRevision"])
            or value["input"] is not None and not isinstance(value["input"], str)):
        raise ValueError("Invalid runtime receipt")
    return {key: value[key] for key in keys}


def admission(value):
    if not fields(value, layout["admission"]) or not isinstance(value["sessionId"], str) or not value["sessionId"]:
        raise ValueError("Invalid session admission")
    return {"sessionId": value["sessionId"], "receipt": receipt(value["receipt"])}


def known_outcome(value):
    shape = layout["outcome"]
    return fields(value, shape["fields"]) and value["status"] in shape["statuses"]


def session_event(event):
    if not fields(event, {"type", "value"}):
        raise ValueError("Invalid session event")
    kind, value = event["type"], event["value"]
    if kind == "admitted":
        return {"type": kind, "value": admission(value)}
    elif kind == "outcome":
        if not known_outcome(value):
            raise ValueError("Invalid session outcome")
    elif kind == "retry":
        shape = layout["retry"]
        if (not fields(value, {"attempt", "at", "reason"}) or not safe_integer(value["attempt"], shape["minAttempt"])
                or not safe_integer(value["at"], shape["minTimestamp"]) or not isinstance(value["reason"], str)
                or not 0 < utf16_length(value["reason"]) <= shape["reasonLength"]
                or re.search(shape["control"], value["reason"])):
            raise ValueError("Invalid retry notice")
    elif kind == "progress":
        shape = layout["progress"]
        if (not fields(value, {"call", "phase"}) or not isinstance(value["call"], str) or not 0 < len(value["call"]) <= 256
                or re.search(shape["control"], value["call"]) or value["phase"] not in shape["phases"]
                or ("bytes" in value and not safe_integer(value["bytes"], 0))
                or ("detail" in value and (not isinstance(value["detail"], str) or utf16_length(value["detail"]) > shape["detailLength"] or re.search(shape["control"], value["detail"])))):
            raise ValueError("Invalid progress notice")
    elif kind == "telemetry":
        if (not fields(value, {"status", "budget"}) or value["status"] not in layout["session"]["statuses"]
                or not fields(value["budget"], {"limit", "used", "remaining"})
                or not all(safe_integer(value["budget"][k], 0) for k in ("limit", "used", "remaining"))):
            raise ValueError("Invalid telemetry notice")
        if "usage" in value and (not fields(value["usage"], {"inputTokens", "outputTokens", "cachedTokens", "lastInputTokens"})
                or not all(safe_integer(value["usage"][k], 0) for k in ("inputTokens", "outputTokens", "cachedTokens", "lastInputTokens"))):
            raise ValueError("Invalid telemetry usage")
        if "model" in value and (not fields(value["model"], {"provider", "model"})
                or not isinstance(value["model"]["provider"], str) or not value["model"]["provider"]
                or not isinstance(value["model"]["model"], str) or not value["model"]["model"]):
            raise ValueError("Invalid telemetry model")
        if "config" in value and not isinstance(value["config"], dict):
            raise ValueError("Invalid telemetry config")
    elif kind == "activity":
        shape = layout["activity"]
        if (not fields(value, {"call", "parent", "binding", "phase"}) or not isinstance(value["call"], str) or not value["call"]
                or (value["parent"] is not None and (not isinstance(value["parent"], str) or not value["parent"]))
                or not isinstance(value["binding"], str) or not value["binding"] or value["phase"] not in shape["phases"]
                or ("tool" in value and value["tool"] is not True)
                or ("startedAt" in value and not safe_integer(value["startedAt"], 0))
                or ("durationMs" in value and not safe_integer(value["durationMs"], 0))
                or ("outcome" in value and not known_outcome(value["outcome"]))):
            raise ValueError("Invalid activity notice")
    elif kind not in ("input", "output") and (kind != "detached" or value is not None):
        raise ValueError("Invalid session event")
    if kind in ("input", "output", "activity"):
        if ("position" in event and (not isinstance(event["position"], str) or not event["position"])
                or "more" in event and not isinstance(event["more"], bool)):
            raise ValueError("Invalid session event position")
        return {k: event[k] for k in ("type", "value", "position", "more") if k in event}
    return {"type": kind, "value": value}


def history_page(page, session):
    if (not fields(page, layout["history"]["fields"])
            or page["session"] != session or not safe_integer(page["revision"], layout["history"]["minRevision"])
            or not isinstance(page["entries"], list) or len(page["entries"]) > layout["history"]["limit"]
            or page["next"] is not None and (not isinstance(page["next"], str) or not 1 <= utf16_length(page["next"]) <= layout["history"]["cursorLength"])):
        raise ValueError("Invalid history page")
    for entry in page["entries"]:
        history_entry(entry)
    return page


def session_page(page):
    if (not fields(page, layout["session"]["pageFields"]) or not isinstance(page["items"], list)
            or len(page["items"]) > layout["session"]["limit"] or page["next"] is not None and (not isinstance(page["next"], str)
            or not page["items"] or not 1 <= utf16_length(page["next"]) <= layout["session"]["cursorLength"])):
        raise ValueError("Invalid session page")
    for item in page["items"]:
        session_summary(item)
    return page


def observation(state, session):
    session_summary(state)
    if (state["id"] != session or not fields(state.get("call"), layout["call"]["fields"])
            or not isinstance(state["call"]["id"], str) or not state["call"]["id"]
            or type(state["call"]["createdAt"]) not in (int, float) or state["call"]["createdAt"] != state["createdAt"]
            or state["call"].get("outcome") is not None and not known_outcome(state["call"]["outcome"])):
        raise ValueError("Invalid session observation")
    return state


def frames(chunks, maximum):
    # Parse complete SSE data records. A lost response cannot finish a partial
    # frame, and an idle heartbeat does not accumulate output or extend a deadline.
    pending = bytearray()
    data = bytearray()
    name = ""
    for chunk in chunks:
        pending.extend(chunk)
        offset = 0
        while (end := pending.find(b"\n", offset)) >= 0:
            line = pending[offset:end].removesuffix(b"\r")
            offset = end + 1
            if len(line) > maximum + 6:
                raise ValueError("Runtime stream line exceeds client capacity")
            if not line:
                if data:
                    yield name, json.loads(data[:-1].decode("utf-8"))
                    data.clear()
                name = ""
            elif line == b"event" or line.startswith(b"event:"):
                name = line[6:].removeprefix(b" ").decode("utf-8")
            elif line.startswith(b"data:"):
                part = line[5:].removeprefix(b" ")
                if len(data) + len(part) > maximum:
                    raise ValueError("Runtime event exceeds client capacity")
                data.extend(part)
                data.append(10)
        del pending[:offset]
        if len(pending) > maximum + 7:
            raise ValueError("Runtime stream line exceeds client capacity")
