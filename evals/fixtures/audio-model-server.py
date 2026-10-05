"""Start the existing model server inside one isolated evaluation trial."""
import importlib.metadata
import json
import os
from pathlib import Path
import runpy
import sys

sys.dont_write_bytecode = True
configuration, service = Path(sys.argv[1]), Path(sys.argv[2])
value = json.loads(configuration.read_text())
os.environ.update(INFERENCE_CONFIG=json.dumps(value["models"]),
                  INFERENCE_KEY="berry-isolated-audio-evaluation", INFERENCE_HOST="127.0.0.1",
                  INFERENCE_PORT=str(value["port"]), HF_HUB_OFFLINE="1")
configuration.with_name("runtime.json").write_text(json.dumps({
    "python": sys.version,
    "packages": sorted((item.metadata["Name"], item.version) for item in importlib.metadata.distributions()),
}, indent=2) + "\n")
sys.path.insert(0, str(service))
runpy.run_path(str(service / "server.py"), run_name="__main__")
