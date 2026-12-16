"""Track the host resources acquired by the selected revision's environment."""
import json
import os
from pathlib import Path
from uuid import uuid4

from berry_terminal_bench.environment import PrebuiltEnvironment


class ManagedEnvironment(PrebuiltEnvironment):
    async def _docker(self, operation, *args, **options):
        work = Path(os.environ["BERRY_BENCH_RUN"])
        if operation == "create":
            args = ("--label", f"io.berry.bench.run={work.name}", *args)
        elif operation == "rm":
            args = ("--volumes", *args)
        result = await super()._docker(operation, *args, **options)
        if operation == "pull" and not result.return_code:
            reference = args[-1]
            identity = await super()._docker("image", "inspect", "--format", "{{.Id}}", "--", reference)
            receipt = work / f"image-{uuid4()}.json"
            temporary = receipt.with_suffix(".tmp")
            temporary.write_text(json.dumps([reference, identity.stdout.strip()]))
            temporary.replace(receipt)
        return result

    async def stop(self, delete):
        if self.container and not delete:
            (Path(os.environ["BERRY_BENCH_RUN"]) / f"keep-{self.container}").touch()
        await super().stop(delete)
