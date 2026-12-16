"""Synchronous, scoped access to a Berry runtime. Closing an output iterator detaches its reader."""

import http.client
import json
import math
import re
import secrets
import time
import uuid
from contextlib import contextmanager
from urllib.parse import quote, urlencode, urlsplit

from .protocol import admission, frames, history_page, layout, observation, reachable, read_json, read_problem, receipt, routes, safe_integer, search_result, session_event, session_page, view_address


def _submission(command):
    body = dict(command)
    if "requestId" not in body:
        body["requestId"] = str(uuid.uuid4())
    files = body.pop("files", ())
    return body, files


class APIError(Exception):
    def __init__(self, status, problem, reference=None):
        message = problem.get("message") or f"Berry returned HTTP {status} without a public diagnostic. Check the runtime logs before resubmitting."
        self.request_id = reference if reference and re.fullmatch(r"[a-f0-9-]{36}", reference) else None
        super().__init__(message + (f" Reference: {self.request_id}" if self.request_id else ""))
        self.status = status
        self.problem = problem


class Berry:
    def __init__(self, *, url, token, response_bytes=layout["transport"]["defaultResponseBytes"]):
        address = urlsplit(url)
        if not reachable(address) or address.query or address.fragment:
            raise ValueError("Use an HTTPS runtime address or local HTTP address")
        if not isinstance(token, str) or not token or any(ord(c) < 33 or ord(c) > 126 for c in token):
            raise ValueError("Runtime bearer token required")
        if type(response_bytes) is not int or response_bytes < 1:
            raise ValueError("Invalid response capacity")
        self._address = address
        self._token = token
        self._bytes = response_bytes
        self.history = History(self)

    def _request(self, route, session, body, timeout, accept="application/json", files=(), query=None, byte_range=None, response_headers=None):
        if type(timeout) not in (int, float) or not math.isfinite(timeout) or timeout <= 0:
            raise ValueError("Expected a finite positive timeout in seconds")
        mapping = routes[route]
        path = mapping["path"]
        if ":session" in path:
            if not isinstance(session, str) or not session:
                raise ValueError("Session identity is required")
            path = path.replace(":session", quote(session, safe=""))
        if query:
            path += "?" + urlencode(query)
        headers = {"Authorization": "Bearer " + self._token, "Accept": accept}
        if byte_range is not None:
            headers["Range"] = byte_range
        payload = None
        if files:
            boundary = "berry-" + secrets.token_hex(24)
            headers["Content-Type"] = "multipart/form-data; boundary=" + boundary
            uploads = tuple(files)
            metadata = [{key: file[key] for key in ("at", "filename", "mediaType", "bytes", "sha256") if key in file} for file in uploads]
            command = json.dumps({"command": body, "files": metadata}, allow_nan=False, separators=(",", ":")).encode()
            sources = tuple(file["body"] for file in uploads)
            separator = ("--" + boundary).encode()

            def multipart(sock, remaining):
                yield separator + b'\r\nContent-Disposition: form-data; name="command"\r\n\r\n' + command + b"\r\n"
                for index, source in enumerate(sources):
                    yield separator + (f'\r\nContent-Disposition: form-data; name="{index}"; filename="file"\r\n'
                                       'Content-Type: application/octet-stream\r\n\r\n').encode()
                    for part in iter(lambda: source.read(65536), b""):
                        if not isinstance(part, bytes):
                            raise ValueError("Attachment body must supply binary data")
                        sock.settimeout(remaining())
                        yield part
                    yield b"\r\n"
                yield separator + b"--\r\n"

            payload = multipart
        elif body is not None:
            headers["Content-Type"] = "application/json"
            payload = json.dumps(body, allow_nan=False, separators=(",", ":")).encode()
        return self._exchange(mapping["method"], path, headers, payload, timeout, response_headers)

    @contextmanager
    def _exchange(self, method, path, headers, payload, timeout, response_headers):
        # Encoding fixes the command at the call site. The deadline and byte
        # streams belong to the exchange, which begins when the reader opens it.
        deadline = time.monotonic() + timeout

        def remaining():
            seconds = deadline - time.monotonic()
            if seconds <= 0:
                raise TimeoutError("Runtime request timed out")
            return seconds

        transport = http.client.HTTPSConnection if self._address.scheme == "https" else http.client.HTTPConnection
        connection = transport(self._address.hostname, self._address.port, timeout=remaining())
        try:
            connection.connect()
            sock = connection.sock
            sock.settimeout(remaining())
            chunked = callable(payload)
            connection.request(method, self._address.path.rstrip("/") + path, body=payload(sock, remaining) if chunked else payload,
                               headers=headers, encode_chunked=chunked)
            sock.settimeout(remaining())
            with connection.getresponse() as response:
                def chunks():
                    while True:
                        sock.settimeout(remaining())
                        chunk = response.read1(65536)
                        if not chunk:
                            return
                        yield chunk

                if not 200 <= response.status < 300:
                    try:
                        problem = read_json(chunks(), layout["problem"]["responseBytes"]) if response.headers.get_content_type() == "application/json" else None
                    except (ValueError, UnicodeError):
                        problem = None
                    raise APIError(response.status, read_problem(problem) or {}, response.getheader("x-berry-request-id"))
                if headers["Accept"] != "*/*" and response.headers.get_content_type() != headers["Accept"]:
                    raise ValueError("Unexpected runtime response")
                if response_headers is not None:
                    response_headers.update((key.lower(), value) for key, value in response.headers.items())
                yield chunks()
        finally:
            connection.close()

    def start_session(self, command, *, timeout=30, stream=False, ports=None):
        command, files = _submission(command)
        if ports is not None:
            command["ports"] = ports
        if stream:
            return self._stream("startSession", None, command, timeout, needs_receipt=True, files=files)
        headers = {} if ports is not None else None
        with self._request("startSession", None, command, timeout, files=files, response_headers=headers) as chunks:
            accepted = admission(read_json(chunks, self._bytes))
            if headers is not None:
                token = headers.get(layout["transport"]["sessionPortHeader"])
                if not token:
                    raise ValueError("Missing port attachment for admitted session " + accepted["sessionId"])
                accepted["connection"] = {"url": self._address.geturl(), "token": token}
            return accepted

    def fork_session(self, session, command, *, timeout=30):
        command, files = _submission(command)
        if files:
            raise ValueError("A fork uses the files retained at its history position")
        with self._request("forkSession", session, command, timeout) as chunks:
            return admission(read_json(chunks, self._bytes))

    def rename_session(self, session, title, *, timeout=30):
        with self._request("renameSession", session, {"title": title}, timeout) as chunks:
            read_json(chunks, self._bytes)

    def delete_session(self, session, *, timeout=30):
        with self._request("deleteSession", session, None, timeout) as chunks:
            return read_json(chunks, self._bytes)

    def open_session_view(self, session, surface=None, *, timeout=30):
        with self._request("openSessionView", session, {} if surface is None else {"surface": surface}, timeout) as chunks:
            return view_address(read_json(chunks, self._bytes), self._address.hostname)

    def stream_session_events(self, session, *, after=None, tail=None, include_input=False, timeout=30):
        query = {k: v for k, v in (("after", after), ("tail", tail), ("includeInput", "true" if include_input else None)) if v is not None}
        return self._stream("streamSessionEvents", session, None, timeout, needs_receipt=False, query=query)

    def _stream(self, route, session, body, timeout, *, needs_receipt, **options):
        # Capture the command and upload metadata now. The iterator opens the connection on first read.
        headers = {}
        response = self._request(route, session, body, timeout, "text/event-stream", response_headers=headers, **options)
        return self._events(response, headers, needs_receipt)

    def _events(self, response, headers, needs_receipt):
        ended = False
        with response as chunks:
            for name, event in frames(chunks, self._bytes):
                if name == "problem":
                    error = read_problem(event.get("body")) if isinstance(event, dict) else None
                    if error is None or not safe_integer(event.get("status"), 400) or event["status"] > 599:
                        raise ValueError("Invalid runtime stream refusal")
                    raise APIError(event["status"], error, headers.get("x-berry-request-id"))
                if name not in ("", "message"):
                    raise ValueError("Invalid session event")
                event = session_event(event)
                kind = event["type"]
                if ended or (kind == "admitted") != needs_receipt:
                    raise ValueError("Unexpected session event order")
                ended = kind in ("outcome", "detached")
                needs_receipt = False
                yield event
        if not ended:
            raise ConnectionError("Session stream ended without a terminal event")

    def read_runtime(self, *, timeout=30):
        with self._request("readRuntime", None, None, timeout) as chunks:
            value = read_json(chunks, self._bytes)
            if not isinstance(value, dict) or not isinstance(value.get("id"), str) or not value["id"]:
                raise ValueError("Invalid runtime identity")
            return value

    def list_sessions(self, *, after=None, limit=None, persist=None, status=None, since=None, sort=None, id_prefix=None, bindings=None, timeout=30):
        query = {key: value for key, value in (("after", after), ("limit", limit), ("persist", persist), ("status", status), ("since", since), ("sort", sort), ("idPrefix", id_prefix), ("bindings", bindings)) if value is not None}
        with self._request("listSessions", None, query, timeout) as chunks:
            return session_page(read_json(chunks, self._bytes))

    def read_session(self, session, *, timeout=30):
        with self._request("readSession", session, None, timeout) as chunks:
            return observation(read_json(chunks, self._bytes), session)

    def write_session_input(self, session, command, *, timeout=30):
        command, files = _submission(command)
        with self._request("writeSessionInput", session, command, timeout, files=files) as chunks:
            return receipt(read_json(chunks, self._bytes))

    def close_session_input(self, session, *, timeout=30):
        with self._request("closeSessionInput", session, None, timeout) as chunks:
            read_json(chunks, self._bytes)

    def stop_current_child_call(self, session, call=None, *, timeout=30):
        with self._request("stopCurrentChildCall", session, None, timeout, query={"callId": call} if call is not None else None) as chunks:
            read_json(chunks, self._bytes)

    def list_session_models(self, session, *, timeout=30):
        with self._request("listSessionModels", session, None, timeout) as chunks:
            return read_json(chunks, self._bytes)

    def configure_session(self, session, update, *, timeout=30):
        with self._request("configureSession", session, update, timeout) as chunks:
            return read_json(chunks, self._bytes)

    def stop_session(self, session, *, timeout=30):
        with self._request("stopSession", session, None, timeout) as chunks:
            read_json(chunks, self._bytes)


class History:
    def __init__(self, client):
        self._client = client

    def read_entries(self, session, *, from_position=None, cursor=None, limit=None, order=None, published=False, ancestors=False, after_revision=None, timeout=30):
        query = {key: value for key, value in (("from", from_position), ("cursor", cursor), ("limit", limit), ("order", order)) if value is not None}
        if after_revision is not None:
            query["afterRevision"] = after_revision
        if ancestors:
            query["ancestors"] = True
        if published:
            query["published"] = True
        with self._client._request("history.readEntries", session, query, timeout) as chunks:
            return history_page(read_json(chunks, self._client._bytes), session)

    def search_entries(self, session_ids, query, *, limit=None, timeout=30):
        sources = list(session_ids)
        request = {"sessionIds": sources, "query": query}
        if limit is not None:
            request["limit"] = limit
        with self._client._request("history.searchEntries", None, request, timeout) as chunks:
            return search_result(read_json(chunks, self._client._bytes), sources, limit)

    def read_value(self, session, *, position, ref, timeout=30):
        with self._client._request("history.readValue", session, {"position": position, "ref": ref}, timeout) as chunks:
            return read_json(chunks, self._client._bytes)

    def read_file(self, session, *, position, ref, byte_range=None, timeout=30):
        """Stream only the original bytes published at the selected position."""
        with self._client._request("history.readFile", session, None, timeout, "*/*", query={"position": position, "ref": ref}, byte_range=byte_range) as chunks:
            yield from chunks
