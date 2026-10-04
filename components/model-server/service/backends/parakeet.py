"""A single-owner Parakeet TDT decoder. Artifacts are provisioned before boot."""
import hashlib
import json
from pathlib import Path

import numpy as np
from operations.transcription import MAX_SAMPLES

ENGINE = "nano-parakeet:26ee76064235b95b92782ddd4bbd05f6d99550ae"
_threads = None


def artifact(path, expected):
    digest = hashlib.sha256()
    with Path(path).open("rb") as source:
        while chunk := source.read(1024 * 1024):
            digest.update(chunk)
    if len(expected) != 64 or digest.hexdigest() != expected:
        raise ValueError("asr_artifact_mismatch")
    return str(path)


class Parakeet:
    def __init__(self, directory, weights_sha256, tokenizer_sha256, device, threads=2, quantize="none"):
        global _threads
        import torch
        import sentencepiece as spm
        from nano_parakeet import ParakeetTDT
        from nano_parakeet._loader import load_nemo_state_dict, remap_state_dict

        if device not in ("cpu", "cuda"):
            raise ValueError("invalid_asr_device")
        # CUDA absence is a startup failure, never a silent CPU fallback.
        if device == "cuda" and not torch.cuda.is_available():
            raise RuntimeError("asr_cuda_unavailable")
        if not 1 <= threads <= 64 or quantize not in ("none", "int8") or quantize == "int8" and device != "cpu":
            raise ValueError("invalid_asr_config")
        if _threads is not None and _threads != threads:
            raise ValueError("torch_thread_policy_is_process_wide")
        if _threads is None:
            torch.set_num_threads(threads)
            torch.set_num_interop_threads(1)
            _threads = threads
        weights = artifact(Path(directory) / "parakeet.nemo", weights_sha256)
        tokenizer = artifact(Path(directory) / "tokenizer.model", tokenizer_sha256)
        model = ParakeetTDT()
        state = remap_state_dict(load_nemo_state_dict(weights, map_location="cpu"))
        missing, unexpected = model.load_state_dict(state, strict=False)
        if missing or unexpected:
            raise ValueError("asr_checkpoint_contract_changed")
        del state
        model = model.to(device).eval()
        if quantize == "int8":
            # Quantization is part of the exact identity, never a hidden fallback.
            model.encoder = torch.ao.quantization.quantize_dynamic(model.encoder, {torch.nn.Linear}, dtype=torch.qint8)
        # Explicit FP32 weights use upstream FP16 CUDA autocast. No device-driven
        # dtype selection that changes recognition behind the same model identity.
        model.sp = spm.SentencePieceProcessor(model_file=tokenizer)
        model.warmup()
        self.model = model
        self.torch = torch
        self.device = torch.device(device)
        definition = {"pipeline": "berry-asr-v1", "weights": weights_sha256,
                      "tokenizer": tokenizer_sha256, "engine": ENGINE, "torch": torch.__version__,
                      "rate": 16000, "device": device, "dtype": "fp32-cuda-autocast-fp16" if device == "cuda" else "int8-dynamic-encoder-linear" if quantize == "int8" else "fp32",
                      "minimum_samples": 4800, "timestamps": False, "batch": "zeroed-padding-v1"}
        self.identity = "sha256:" + hashlib.sha256(json.dumps(definition, sort_keys=True).encode()).hexdigest()

    def transcribe(self, pcms):
        """A batch of utterances in one pass: the GPU's time goes to arithmetic, not to one host sync per token of
        one utterance (dev 2026-09-23: one utterance at a time held a laptop GPU near idle at 170x real time)."""
        torch = self.torch
        audios = []
        for pcm in pcms:
            if not pcm or len(pcm) % 2 or len(pcm) > MAX_SAMPLES * 2:
                raise ValueError("invalid_audio_pcm")
            audio = np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768
            audios.append((len(audio), np.pad(audio, (0, max(0, 4800 - len(audio))))))
        with torch.inference_mode():
            features = [self.model.preprocessor(torch.from_numpy(audio).to(self.device)) for _, audio in audios]
            lengths = torch.tensor([feature.shape[-1] for feature in features], device=self.device, dtype=torch.long)
            batch = torch.zeros(len(features), features[0].shape[1], int(lengths.max()), device=self.device)
            for row, feature in enumerate(features):
                batch[row, :, :feature.shape[-1]] = feature[0]
            with torch.amp.autocast(device_type=self.device.type, dtype=torch.float16, enabled=self.device.type == "cuda"):
                encoded, encoded_lengths = self.encode(batch, lengths)
            tokens = self.decode(encoded.float(), encoded_lengths.tolist())
        results = []
        for (samples, _), ids in zip(audios, tokens):
            text = self.model.sp.DecodeIds(ids).strip()
            if not isinstance(text, str) or len(text.encode("utf-8")) > 65536:
                raise ValueError("invalid_asr_result")
            results.append({"model": self.identity, "samples": samples, "text": text})
        return results

    def encode(self, features, lengths):
        """The upstream encoder over a padded batch, with padded frames zeroed after every layer: its convolutions
        then read beyond an utterance's end the zeros they read when that utterance runs alone."""
        torch, encoder = self.torch, self.model.encoder
        x, lengths = encoder.pre_encode(features.transpose(1, 2), lengths)
        x, position = encoder.pos_enc(x)
        count, frames, _ = x.shape
        pad = torch.arange(frames, device=x.device).unsqueeze(0) >= lengths.unsqueeze(1)
        mask = pad.unsqueeze(1).expand(count, frames, frames) if pad.any() else None
        keep = (~pad).unsqueeze(-1).to(x.dtype)
        x = x * keep
        for layer in encoder.layers:
            x = layer(x, position, mask) * keep
        return x, lengths

    def decode(self, encoded, lengths):
        """Greedy TDT decoding of a batch, step for step the upstream single-sequence loop: at most ten symbols per
        frame, a blank or a nonzero duration ends the frame, a frame never repeats. The state stays on the device and
        the host looks only every sixteen steps whether any utterance still decodes, so the GPU is never idle waiting
        for Python between two steps."""
        torch, model = self.torch, self.model
        device, count = encoded.device, len(lengths)
        blank, width = model.BLANK_ID, len(model.DURATIONS)
        durations = torch.tensor(model.DURATIONS, device=device)
        limit = torch.tensor(lengths, device=device)
        rows = torch.arange(count, device=device)
        layers, hidden = model.decoder.lstm.num_layers, model.decoder.lstm.hidden_size
        h = torch.zeros(layers, count, hidden, device=device)
        c = torch.zeros(layers, count, hidden, device=device)
        label = torch.full((count, 1), blank, dtype=torch.long, device=device)
        time = torch.zeros(count, dtype=torch.long, device=device)
        start = torch.zeros_like(time)
        added = torch.zeros_like(time)
        # Every step emits at most one symbol per utterance; a frame holds at most ten, so the steps are bounded.
        steps = 11 * max(lengths) + 1
        symbols = torch.full((steps, count), blank, dtype=torch.long, device=device)
        for step in range(steps):
            active = time < limit
            if step % 16 == 0 and not bool(active.any()):
                break
            frames = encoded[rows, torch.minimum(time, limit - 1)].unsqueeze(1)
            predicted, (h_next, c_next) = model.decoder.lstm(model.decoder.embed(label), (h, c))
            logits = model.joint(frames, predicted)[:, 0, 0, :]
            symbol = logits[:, :-width].argmax(-1)
            skip = durations[logits[:, -width:].argmax(-1)]
            emitted = (symbol != blank) & active
            keep = emitted.view(1, count, 1)
            h, c = torch.where(keep, h_next, h), torch.where(keep, c_next, c)
            label = torch.where(emitted.unsqueeze(1), symbol.unsqueeze(1), label)
            symbols[step] = torch.where(emitted, symbol, blank)
            added = added + active.long()
            time = time + skip * active.long()
            ended = active & (~emitted | (skip != 0) | (added >= 10))
            time = torch.where(ended & (time <= start), start + 1, time)
            start = torch.where(ended, time, start)
            added = torch.where(ended, 0, added)
        held = symbols.t().tolist()
        return [[k for k in row if k != blank] for row in held]
