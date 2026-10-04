"""Run one configured worker. Berry Services owns process launch and recovery."""
import os
import json
import uvicorn
from app import ModelServer

if __name__ == "__main__":
    uvicorn.run(ModelServer(json.loads(os.environ["INFERENCE_CONFIG"]), os.environ["INFERENCE_KEY"]), host=os.environ.get("INFERENCE_HOST", "127.0.0.1"), port=int(os.environ["INFERENCE_PORT"]),
                workers=1, access_log=False, limit_concurrency=1024, timeout_keep_alive=5)
