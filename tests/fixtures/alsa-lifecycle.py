"""Controlled native replies exercise the real helper algorithm, without devices."""
import base64
import importlib.util
from pathlib import Path
import sys
import unittest
import threading
from unittest.mock import patch

source = Path(sys.argv.pop(1)) if len(sys.argv) > 1 else Path(__file__).parents[2] / "components/audio/alsa.py"
spec = importlib.util.spec_from_file_location("berry_alsa", source)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class Pcm:
    def __init__(self, state=3, drain=-11, drop=0, oversized=False, failure=None):
        self.state, self.drain_result, self.drop_result = state, drain, drop
        self.oversized = oversized
        self.failure = failure
        self.reads = self.starts = self.drops = self.closes = 0

    def snd_pcm_open(self, pcm, *_):
        pcm._obj.value = 1
        return 0

    def snd_pcm_set_params(self, *_):
        return 0

    def snd_pcm_hw_params_malloc(self, parameters):
        parameters._obj.value = 2
        return 0

    def snd_pcm_hw_params_current(self, *_):
        return 0

    def snd_pcm_hw_params_get_rate(self, _, rate, direction):
        rate._obj.value = 16000
        return 0

    def snd_pcm_hw_params_get_channels(self, _, channels):
        channels._obj.value = 1
        return 0

    def snd_pcm_hw_params_get_format(self, _, fmt):
        fmt._obj.value = 2
        return 0

    def snd_pcm_get_params(self, _, buffer, period):
        buffer._obj.value = 320
        period._obj.value = 160
        return 0

    def snd_pcm_start(self, _):
        self.starts += 1
        return 0

    def snd_pcm_readi(self, _, buffer, requested):
        self.reads += 1
        if self.failure is not None:
            return self.failure
        if self.reads == 1:
            for index in range(requested * 2):
                buffer[index] = 7
            return requested + 1 if self.oversized else requested
        if self.state == 5:
            self.state = 1
            return 3
        return -11

    def snd_pcm_drain(self, _):
        return self.drain_result

    def snd_pcm_state(self, _):
        return self.state

    def snd_pcm_drop(self, _):
        self.drops += 1
        return self.drop_result

    def snd_pcm_close(self, _):
        self.closes += 1
        return 0

    def snd_pcm_hw_params_free(self, _):
        pass


class Capture(module.Alsa):
    def __init__(self, pcm):
        self.lib = pcm

    def sources(self):
        return [{"endpoint": "controlled", "name": "Controlled native boundary"}]


class Lifecycle(unittest.TestCase):
    def test_native_output_is_bounded_when_stdout_blocks(self):
        entered, released = threading.Event(), threading.Event()
        values = []

        def blocked(value, **_):
            entered.set()
            if not released.wait(5):
                raise RuntimeError("Controlled writer timed out")
            values.append(value)

        with patch.object(module, "print", blocked, create=True):
            output = module.RecordingOutput()
            try:
                output.publish("in-flight")
                self.assertTrue(entered.wait(1))
                output.publish("queued-one")
                output.publish("queued-two")
                with self.assertRaisesRegex(RuntimeError, "queue is full"):
                    output.publish("overflow")
            finally:
                released.set()
                output.finish("terminal")
        self.assertEqual(len(values), 4)

    def test_continuous_segments_share_one_pcm_and_preserve_original_packets(self):
        class ContinuousPcm(Pcm):
            def snd_pcm_readi(self, _, buffer, requested):
                self.reads += 1
                for index in range(requested * 2):
                    buffer[index] = 7
                return requested

            def snd_pcm_drain(self, _):
                self.state = 1
                return 0

        for overflow in (False, True):
            pcm, chunks = ContinuousPcm(), []

            def publish(value):
                if overflow and len(chunks) == 1:
                    raise RuntimeError("Controlled recording queue full")
                chunks.append(value)

            with patch.object(module.select, "select", return_value=([], [], [])):
                end = Capture(pcm).capture("scope", "controlled", 50000, 16000, publish)
            self.assertEqual((pcm.starts, pcm.drops, pcm.closes), (1, 1, 1))
            self.assertEqual(end["value"]["status"], "partial" if overflow else "complete")
            offset = 0
            for sequence, frame in enumerate(chunks):
                value = frame["value"]
                self.assertEqual((frame["sequence"], frame["offset"]), (sequence, offset))
                self.assertEqual(len(value["packets"]), 50)
                self.assertEqual(value["packets"][0]["position"], str(offset))
                self.assertEqual(base64.b64decode(value["pcm16"]), bytes([7] * value["samples"] * 2))
                offset += value["samples"]
            self.assertEqual(end["offset"], offset)
            self.assertEqual(offset + end["value"]["samples"], 32000 if overflow else 50000)
            self.assertEqual(end["value"]["stop"], "confirmed")

    def run_capture(self, pcm):
        with patch.object(module.select, "select", return_value=([], [], [])):
            result = Capture(pcm).capture("scope", "controlled", 17)
        self.assertEqual(pcm.starts, 1)
        self.assertEqual(pcm.drops, 1)
        self.assertEqual(pcm.closes, 1)
        return result

    def test_incomplete_drain_and_failed_drop_do_not_confirm_stop(self):
        pcm = Pcm(drop=-5)
        result = self.run_capture(pcm)
        self.assertEqual((result["status"], result["stop"], result["drain"]), ("partial", "unknown", "unknown"))
        self.assertEqual(pcm.reads, 1, "Do not consume a tail from an unconfirmed running producer")
        self.assertEqual(base64.b64decode(result["pcm16"]), bytes([7] * 34))

    def test_cleanup_drop_proves_stop_but_not_drain(self):
        result = self.run_capture(Pcm())
        self.assertEqual((result["status"], result["stop"], result["drain"]), ("partial", "confirmed", "unknown"))
        self.assertEqual(result["samples"], 17)

    def test_draining_state_allows_bounded_tail_read(self):
        result = self.run_capture(Pcm(state=5))
        self.assertEqual((result["status"], result["stop"], result["drain"]), ("complete", "confirmed", "confirmed"))
        self.assertEqual(result["discardedTailSamples"], 3)

    def test_success_code_cannot_override_contradictory_running_state(self):
        result = self.run_capture(Pcm(state=3, drain=0, drop=-5))
        self.assertEqual(result["stop"], "unknown")
        self.assertEqual(result["drain"], "unknown")

    def test_already_empty_stopped_client_has_no_invented_tail(self):
        pcm = Pcm(state=1, drain=0)
        result = self.run_capture(pcm)
        self.assertEqual(result["status"], "complete")
        self.assertEqual(pcm.reads, 1)
        self.assertEqual(result["discardedTailSamples"], 0)

    def test_native_overread_is_not_retained_as_admitted_samples(self):
        result = self.run_capture(Pcm(oversized=True))
        self.assertEqual(result["status"], "partial")
        self.assertEqual(result["samples"], 0)
        self.assertEqual(result["packets"], [])
        self.assertEqual(result["drain"], "unknown")

    def test_native_device_loss_invalidates_but_xrun_does_not_claim_removal(self):
        for code, state, invalidated in [(-19, 3, True), (-5, 8, True), (-32, 4, False), (-86, 7, False)]:
            with self.subTest(code=code, state=state):
                result = self.run_capture(Pcm(state=state, failure=code))
                self.assertEqual(result["status"], "partial")
                self.assertEqual(result["invalidated"], invalidated)
                self.assertEqual(result["samples"], 0)
                self.assertIn(str(code), result["reason"])

    def test_loss_during_cleanup_does_not_erase_an_already_completed_capture(self):
        result = self.run_capture(Pcm(state=1, drain=0, drop=-19))
        self.assertEqual(result["status"], "complete")
        self.assertEqual(result["samples"], 17)
        self.assertEqual(result["invalidated"], True)


if __name__ == "__main__":
    unittest.main()
