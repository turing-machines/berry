"""Use the public package, including its packaged route mapping, against the listening host."""
import json
import sys
from contextlib import closing
from berry import APIError, Berry

owner = Berry(url=sys.argv[1], token="owner")
peer = Berry(url=sys.argv[1], token="peer")
request = {"binding": "echo", "input": "Python", "requestId": "python/one"}
for stream in (False, True):
    try:
        reply = owner.start_session({**request, "extra": True}, stream=stream, timeout=5)
        if stream:
            next(reply)
    except APIError as error:
        assert error.status == 400 and error.problem["reason"] == "INVALID"
    else:
        raise AssertionError("The runtime accepted an unknown command field")
def next_port(stream):
    for ev in stream:
        if ev["type"] not in ("activity", "progress", "telemetry"):
            return ev
    raise StopIteration


with closing(owner.start_session(request, stream=True, timeout=5)) as stream:
    first = next_port(stream)
    assert first["type"] == "admitted"
    accepted = first["value"]
    session = accepted["sessionId"]
    initial = next_port(stream)
    assert initial["type"] == "output" and initial["value"] == "Python" and initial["position"]

# A fresh connection can act on the same live session after its first reader left.
assert [item["id"] for item in owner.list_sessions(persist=False)["items"]] == [session]
assert session not in [item["id"] for item in peer.list_sessions()["items"]]
assert owner.read_session(session)["call"]["outcome"] is None
try:
    peer.stop_session(session)
except APIError as error:
    assert error.status == 403
else:
    raise AssertionError("Another scope cancelled the session")

receipt = owner.write_session_input(session, {"value": "héllo", "requestId": "one"})
assert owner.write_session_input(session, {"value": "héllo", "requestId": "one"}) == receipt
with closing(owner.stream_session_events(session, after=initial["position"], timeout=5)) as stream:
    reply = next_port(stream)
    assert reply["type"] == "output" and reply["value"] == "héllo" and reply["position"] != initial["position"]
    owner.close_session_input(session)
    events = [ev for ev in stream if ev["type"] not in ("activity", "progress", "telemetry")]
assert len(events) == 1 and events[0]["type"] == "outcome"
assert owner.start_session(request) == accepted
print(json.dumps(events[0]["value"]))
