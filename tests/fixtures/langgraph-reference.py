"""Run unchanged upstream graphs with controlled model and display boundaries."""
import contextlib
import io
import json
import os
import runpy
import sys
from importlib.metadata import version
from pathlib import Path
from unittest.mock import patch

from langchain_core.messages import AIMessage
from langchain_core.runnables.graph import Graph
from pydantic import BaseModel

calls = []


class Model:
    def __init__(self, *args, schema=None, **kwargs):
        self.schema = schema

    def with_structured_output(self, schema):
        return Model(schema=schema)

    def invoke(self, value):
        messages = ([{"role": "user", "content": value}] if isinstance(value, str)
                    else [{"role": "user" if m.type == "human" else m.type,
                           "content": m.content} for m in value])
        text = messages[-1]["content"]
        if self.schema:
            count = 0 if text.endswith("empty") else 1 if text.endswith("one") else 3
            result = {"sections": [{"name": "Repeated" if i != 1 else "Middle",
                                    "description": "Evidence " + str(i)} for i in range(count)]}
        else:
            result = "[" + text + ("!" if text.endswith("punctuation") else "") + "]"
        calls.append({"messages": messages, "output": result, "structured": self.schema is not None})
        return self.schema.model_validate(result) if self.schema else AIMessage(content=result)


def encode(value):
    if isinstance(value, BaseModel):
        return value.model_dump()
    raise TypeError(type(value).__name__)


source, entry, inputs = sys.argv[1:]
for requirement in (Path(source).parent / "requirements.txt").read_text().splitlines():
    package, expected = requirement.split("==")
    if version(package) != expected:
        raise ValueError(f"Reference requires {package}=={expected}, found {version(package)}")
os.environ["ANTHROPIC_API_KEY"] = "controlled-reference"
with patch("langchain_anthropic.ChatAnthropic", Model), \
     patch.object(Graph, "draw_mermaid_png", return_value=b""), \
     contextlib.redirect_stdout(io.StringIO()):
    namespace = runpy.run_path(source)
    cases = []
    for value in json.loads(inputs):
        calls.clear()
        result = namespace[entry].invoke(value)
        cases.append({"input": value, "output": result, "calls": list(calls)})
print(json.dumps(cases, default=encode))
