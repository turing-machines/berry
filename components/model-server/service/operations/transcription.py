"""The finite transcription operation; neither registry nor queue knows PCM."""
import base64
import binascii

MAX_SAMPLES = 16000 * 15
SCHEMA = {"type": "object", "properties": {"pcm16": {"type": "string",
    "description": "Canonical base64 of 1..240000 mono signed little-endian PCM16 samples at 16000 Hz."}},
    "required": ["pcm16"], "additionalProperties": False}


def decode(value):
    try:
        if not isinstance(value, dict) or set(value) != {"pcm16"} or not isinstance(value["pcm16"], str) or len(value["pcm16"]) > 640000:
            raise ValueError()
        pcm = base64.b64decode(value["pcm16"], validate=True)
        if not pcm or len(pcm) % 2 or len(pcm) > MAX_SAMPLES * 2 or base64.b64encode(pcm).decode() != value["pcm16"]:
            raise ValueError()
        return pcm
    except (ValueError, TypeError, binascii.Error):
        raise ValueError("invalid_transcription_input") from None


def result(value, pcm, revision):
    if not isinstance(value, dict) or value.get("model") != revision or value.get("samples") != len(pcm) // 2 or not isinstance(value.get("text"), str) or len(value["text"].encode()) > 65536:
        raise ValueError("invalid_transcription_result")
    return {"output": {"samples": value["samples"], "text": value["text"]}, "usage": {"audioSeconds": value["samples"] / 16000}}
