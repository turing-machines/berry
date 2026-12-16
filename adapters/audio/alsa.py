"""Bounded Linux ALSA helper. Standard library only; never opens the default PCM."""
import base64
import ctypes as C
import hashlib
import json
import os
import select
import sys
import time
import queue
import threading


class RecordingOutput:
    """Bounded native delivery; stdout never blocks the acquisition thread."""
    def __init__(self):
        self.queue = queue.Queue(maxsize=2)
        self.finished = threading.Event()
        self.failed = False
        self.terminal = None
        self.worker = threading.Thread(target=self.write, daemon=True)
        self.worker.start()

    def publish(self, value):
        if self.failed:
            raise RuntimeError("Recording output is unavailable")
        try:
            self.queue.put_nowait(value)
        except queue.Full:
            raise RuntimeError("Native recording output queue is full") from None

    def write(self):
        try:
            while True:
                try:
                    value = self.queue.get(timeout=0.02)
                except queue.Empty:
                    if self.finished.is_set():
                        break
                    continue
                print(json.dumps(value, separators=(",", ":")), flush=True)
            print(json.dumps(self.terminal, separators=(",", ":")), flush=True)
        except Exception:
            self.failed = True

    def finish(self, value):
        self.terminal = value
        self.finished.set()
        self.worker.join(3)
        if self.worker.is_alive() or self.failed:
            # A blocked stdout cannot hold a stopped native owner indefinitely.
            os._exit(1)


class AlsaError(RuntimeError):
    def __init__(self, code):
        super().__init__("ALSA operation failed with code " + str(code))
        self.code = code


class Alsa:
    def __init__(self):
        self.lib = C.CDLL("libasound.so.2")
        self.c = C.CDLL(None)
        self.c.free.argtypes = [C.c_void_p]
        self.c.free.restype = None
        signatures = {
            "snd_device_name_hint": ([C.c_int, C.c_char_p, C.POINTER(C.c_void_p)], C.c_int),
            "snd_device_name_get_hint": ([C.c_void_p, C.c_char_p], C.c_void_p),
            "snd_device_name_free_hint": ([C.c_void_p], C.c_int),
            "snd_pcm_open": ([C.POINTER(C.c_void_p), C.c_char_p, C.c_int, C.c_int], C.c_int),
            "snd_pcm_close": ([C.c_void_p], C.c_int),
            "snd_pcm_set_params": ([C.c_void_p, C.c_int, C.c_int, C.c_uint, C.c_uint, C.c_int, C.c_uint], C.c_int),
            "snd_pcm_get_params": ([C.c_void_p, C.POINTER(C.c_ulong), C.POINTER(C.c_ulong)], C.c_int),
            "snd_pcm_hw_params_malloc": ([C.POINTER(C.c_void_p)], C.c_int),
            "snd_pcm_hw_params_free": ([C.c_void_p], None),
            "snd_pcm_hw_params_current": ([C.c_void_p, C.c_void_p], C.c_int),
            "snd_pcm_hw_params_get_rate": ([C.c_void_p, C.POINTER(C.c_uint), C.POINTER(C.c_int)], C.c_int),
            "snd_pcm_hw_params_get_channels": ([C.c_void_p, C.POINTER(C.c_uint)], C.c_int),
            "snd_pcm_hw_params_get_format": ([C.c_void_p, C.POINTER(C.c_int)], C.c_int),
            "snd_pcm_readi": ([C.c_void_p, C.c_void_p, C.c_ulong], C.c_long),
            "snd_pcm_start": ([C.c_void_p], C.c_int),
            "snd_pcm_drain": ([C.c_void_p], C.c_int),
            "snd_pcm_drop": ([C.c_void_p], C.c_int),
            "snd_pcm_state": ([C.c_void_p], C.c_int),
        }
        for name, (args, result) in signatures.items():
            method = getattr(self.lib, name)
            method.argtypes, method.restype = args, result

    @staticmethod
    def check(code):
        if code < 0:
            raise AlsaError(code)
        return code

    def scope(self):
        digest = hashlib.sha256()
        paths = ["/etc/machine-id", os.environ.get("ALSA_CONFIG_PATH", "/usr/share/alsa/alsa.conf"),
                 "/etc/asound.conf", os.path.expanduser("~/.asoundrc")]
        # Pin the loaded library, not whichever SONAME would resolve next time.
        with open("/proc/self/maps", encoding="utf8") as source:
            paths += sorted(set(line.split()[-1] for line in source if "/libasound.so." in line))
        for path in paths:
            digest.update(path.encode("utf8"))
            if os.path.isfile(path):
                with open(path, "rb") as source:
                    for chunk in iter(lambda: source.read(65536), b""):
                        digest.update(chunk)
            else:
                digest.update(b"absent")
        return digest.hexdigest()

    def sources(self):
        hints = C.c_void_p()
        self.check(self.lib.snd_device_name_hint(-1, b"pcm", C.byref(hints)))
        found = []
        try:
            entries = C.cast(hints, C.POINTER(C.c_void_p))
            index = 0
            while entries[index]:
                if index >= 4096:
                    raise RuntimeError("ALSA discovery exceeds its native hint bound")
                entry = entries[index]
                index += 1
                values = {}
                for field in ("NAME", "DESC", "IOID"):
                    pointer = self.lib.snd_device_name_get_hint(entry, field.encode("ascii"))
                    if pointer:
                        try:
                            values[field] = C.string_at(pointer).decode("utf8", errors="replace")
                        finally:
                            self.c.free(pointer)
                endpoint = values.get("NAME", "")
                if not endpoint or endpoint in ("default", "sysdefault") or values.get("IOID") == "Output":
                    continue
                name = " ".join(values.get("DESC", endpoint).split())
                if len(endpoint) > 2048 or len(name) > 512:
                    raise RuntimeError("ALSA device description exceeds its bound")
                if not any(value["endpoint"] == endpoint for value in found):
                    found.append({"endpoint": endpoint, "name": name or endpoint})
                if len(found) > 128:
                    raise RuntimeError("ALSA discovery exceeds its device bound")
            return found
        finally:
            self.lib.snd_device_name_free_hint(hints)

    def capture(self, scope, endpoint, maximum, segment_samples=0, publish=None):
        result = {"scope": scope, "endpoint": endpoint, "name": endpoint, "status": "refused",
                  "reason": "Capture was not started", "stop": "not-started", "drain": "not-started", "invalidated": False,
                  "discardedTailSamples": 0, "samples": 0, "pcm16": "", "packets": [], "bufferSamples": 0,
                  "conversion": "ALSA PCM package chain: verified PCM16 mono 16000 Hz; underlying source format is not attested",
                  "clocks": {"offset": "Retained PCM sample offset at 16000 Hz",
                             "position": "Delivered client sample count; no hardware frame-position observation",
                             "timestamp": "Client monotonic nanoseconds at read completion; timestampValid is false, not a sample clock"}}
        pcm, parameters = C.c_void_p(), C.c_void_p()
        data = bytearray()
        emitted, sequence = 0, 0
        attempted = False
        try:
            selected = next((value for value in self.sources() if value["endpoint"] == endpoint), None)
            if selected is None:
                result["invalidated"] = True
                raise RuntimeError("Selected logical endpoint is absent; no default or replacement was opened")
            result["name"] = selected["name"]
            self.check(self.lib.snd_pcm_open(C.byref(pcm), endpoint.encode("utf8"), 1, 1))
            self.check(self.lib.snd_pcm_set_params(pcm, 2, 3, 1, 16000, 1, 100000))
            self.check(self.lib.snd_pcm_hw_params_malloc(C.byref(parameters)))
            self.check(self.lib.snd_pcm_hw_params_current(pcm, parameters))
            rate, channels, fmt, direction = C.c_uint(), C.c_uint(), C.c_int(), C.c_int()
            self.check(self.lib.snd_pcm_hw_params_get_rate(parameters, C.byref(rate), C.byref(direction)))
            self.check(self.lib.snd_pcm_hw_params_get_channels(parameters, C.byref(channels)))
            self.check(self.lib.snd_pcm_hw_params_get_format(parameters, C.byref(fmt)))
            if (rate.value, channels.value, fmt.value) != (16000, 1, 2):
                raise RuntimeError("Negotiated ALSA format differs from the admitted PCM profile")
            buffer, period = C.c_ulong(), C.c_ulong()
            self.check(self.lib.snd_pcm_get_params(pcm, C.byref(buffer), C.byref(period)))
            if not 1 <= buffer.value <= 16000:
                raise RuntimeError("ALSA client buffer exceeds one second")
            result["bufferSamples"] = buffer.value
            if select.select([sys.stdin], [], [], 0)[0]:
                result["reason"] = "Capture cancelled before start"
                return {"kind": "end", "offset": 0, "sequence": 0, "value": result} if publish else result
            attempted = True
            result.update(status="partial", stop="unknown", drain="unknown")
            self.check(self.lib.snd_pcm_start(pcm))
            end = time.monotonic() + maximum / 16000 + 3
            block = (C.c_ubyte * 640)()
            while emitted + len(data) // 2 < maximum:
                if select.select([sys.stdin], [], [], 0)[0] or time.monotonic() > end:
                    break
                if len(result["packets"]) >= 4096:
                    raise RuntimeError("ALSA packet observation bound reached")
                requested = min(320, maximum - emitted - len(data) // 2)
                count = self.lib.snd_pcm_readi(pcm, block, requested)
                if count in (-11, 0):
                    time.sleep(0.005)
                    continue
                self.check(count)  # No XRUN recovery or implicit reopening of a lost interval.
                if count > requested:
                    raise RuntimeError("ALSA returned more frames than requested")
                offset = len(data) // 2
                data.extend(bytes(block[:count * 2]))
                result["packets"].append({"offset": offset, "samples": count, "position": str(emitted + offset),
                                          "timestamp": str(time.monotonic_ns()), "timestampValid": False,
                                          "discontinuity": False, "silent": False})
                if publish and len(data) // 2 >= segment_samples:
                    # Each queued message owns its bytes and packet array.
                    value = dict(result, samples=len(data) // 2, pcm16=base64.b64encode(data).decode("ascii"))
                    publish({"kind": "segment", "offset": emitted, "sequence": sequence, "value": value})
                    emitted += len(data) // 2
                    sequence += 1
                    data.clear()
                    result["packets"] = []
            # For capture ALSA drain stops production and leaves queued samples
            # available to read. Discard only this client's bounded remaining tail.
            drained = self.lib.snd_pcm_drain(pcm)
            if drained < 0 and drained != -11:
                self.check(drained)
            # EAGAIN is an incomplete request, not proof of producer stop.
            # SETUP and DRAINING establish that production has ended; remaining
            # client frames still need their own bounded drain observation.
            if self.lib.snd_pcm_state(pcm) not in (1, 5):
                raise RuntimeError("ALSA stop was not observed after the drain request")
            result["stop"] = "confirmed"
            for _ in range(4096):
                if self.lib.snd_pcm_state(pcm) == 1:
                    result["drain"] = "confirmed"
                    break
                count = self.lib.snd_pcm_readi(pcm, block, 320)
                if count > 320:
                    raise RuntimeError("ALSA tail read exceeded the requested frame bound")
                if count <= 0:
                    if self.lib.snd_pcm_state(pcm) == 1:
                        result["drain"] = "confirmed"
                    break
                result["discardedTailSamples"] += count
                if result["discardedTailSamples"] > 16000:
                    break
            result["reason"] = "Requested sample bound reached" if emitted + len(data) // 2 == maximum else "Capture ended; retained prefix only"
            if emitted + len(data) // 2 == maximum and result["drain"] == "confirmed":
                result["status"] = "complete"
        except Exception as error:
            result["invalidated"] |= (isinstance(error, AlsaError) and error.code == -19) or bool(pcm and self.lib.snd_pcm_state(pcm) == 8)
            result["reason"] = str(error)[:1024] + "; original use was not reopened"
        finally:
            if parameters:
                self.lib.snd_pcm_hw_params_free(parameters)
            if pcm:
                if attempted:
                    dropped = self.lib.snd_pcm_drop(pcm)
                    result["invalidated"] |= dropped == -19 or self.lib.snd_pcm_state(pcm) == 8
                    if dropped >= 0:
                        result["stop"] = "confirmed"
                self.lib.snd_pcm_close(pcm)
            result["samples"] = len(data) // 2
            result["pcm16"] = base64.b64encode(data).decode("ascii")
        return {"kind": "end", "offset": emitted, "sequence": sequence, "value": result} if publish else result


def main():
    alsa = Alsa()
    scope = alsa.scope()
    if sys.argv[1:] == ["scope"]:
        print(scope)
        return
    # Unbuffered read keeps a later stop line visible to select().
    line = bytearray()
    while len(line) <= 16384:
        byte = os.read(0, 1)
        if not byte or byte == b"\n":
            break
        line.extend(byte)
    if len(line) > 16384:
        raise RuntimeError("Native request bound exceeded")
    request = json.loads(line)
    if request["scope"] != scope:
        raise RuntimeError("Audio environment configuration changed")
    if request["operation"] == "sources":
        result = {"scope": scope, "sources": alsa.sources(), "complete": True}
    elif request["operation"] in ("capture", "record"):
        endpoint, count = request["endpoint"], request["samples"]
        recording = request["operation"] == "record"
        segment = request.get("segmentSamples", 0)
        if (not isinstance(endpoint, str) or not endpoint or len(endpoint) > 2048 or type(count) is not int
                or not 1 <= count <= (57600000 if recording else 240000)
                or recording and (type(segment) is not int or not 16000 <= segment <= 224000)):
            raise RuntimeError("Invalid capture request")
        if recording:
            output = RecordingOutput()
            output.finish(alsa.capture(scope, endpoint, count, segment, output.publish))
            return
        result = alsa.capture(scope, endpoint, count)
    else:
        raise RuntimeError("Unknown native operation")
    print(json.dumps(result, separators=(",", ":")), flush=True)


if __name__ == "__main__":
    try:
        main()
    except Exception:
        print("ALSA helper failed before a confirmed result", file=sys.stderr)
        sys.exit(1)
