"""Bounded local inference. A disconnected caller never releases running capacity."""
import asyncio
from concurrent.futures import ThreadPoolExecutor


class Capacity(Exception):
    pass


class Pool:
    def __init__(self, infer, slots, batch, queue, gather, size=lambda value: 1):
        if not 1 <= slots <= 64 or not 1 <= batch <= 64 or not 0 <= queue <= 4096 or not 0 <= gather <= 1:
            raise ValueError("invalid_inference_capacity")
        self.infer, self.slots, self.batch, self.queue, self.gather = infer, slots, batch, queue, gather
        self.size = size
        self.waiting = []
        self.running = self.active = self.served = self.batches = 0
        self.closed = False
        self.timer = None
        self.executor = ThreadPoolExecutor(max_workers=slots, thread_name_prefix="inference")

    def submit(self, value):
        self.prune()
        if self.closed or self.active + len(self.waiting) >= self.slots * self.batch + self.queue:
            raise Capacity()
        future = asyncio.get_running_loop().create_future()
        self.waiting.append((value, future))
        self.dispatch()
        return future

    def prune(self):
        self.waiting = [entry for entry in self.waiting if not entry[1].done()]

    def dispatch(self):
        self.prune()
        if self.closed or self.running >= self.slots or not self.waiting:
            return
        if self.gather and len(self.waiting) < self.batch:
            if self.timer is None:
                self.timer = asyncio.get_running_loop().call_later(self.gather, self.launch)
            return
        self.launch()

    def launch(self):
        if self.timer is not None:
            self.timer.cancel()
            self.timer = None
        self.prune()
        while self.waiting and self.running < self.slots and not self.closed:
            first = self.waiting[0]
            # Keep the oldest item, then minimize padding without starving it.
            chosen = [first] + sorted(self.waiting[1:], key=lambda entry: abs(self.size(entry[0]) - self.size(first[0])))[:self.batch - 1]
            taken = {id(entry) for entry in chosen}
            self.waiting = [entry for entry in self.waiting if id(entry) not in taken]
            self.running += 1
            self.active += len(chosen)
            self.served += len(chosen)
            self.batches += 1
            work = asyncio.get_running_loop().run_in_executor(self.executor, self.infer, [pcm for pcm, _ in chosen])

            def settled(done, chosen=chosen):
                self.running -= 1
                self.active -= len(chosen)
                failure = RuntimeError("inference_interrupted") if done.cancelled() else done.exception()
                results = None if failure is not None else done.result()
                if failure is None and (not isinstance(results, list) or len(results) != len(chosen)):
                    failure = RuntimeError("invalid_inference_batch_result")
                for index, (_, future) in enumerate(chosen):
                    if not future.done():
                        if failure is not None:
                            future.set_exception(failure)
                        else:
                            future.set_result(results[index])
                self.dispatch()
            work.add_done_callback(settled)

    async def close(self):
        self.closed = True
        if self.timer is not None:
            self.timer.cancel()
        for _, future in self.waiting:
            future.cancel()
        self.waiting = []
        await asyncio.to_thread(self.executor.shutdown, wait=True)
