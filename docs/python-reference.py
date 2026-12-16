"""Describe the client that users can import from the built wheel."""
import inspect
import sys
from importlib.metadata import distribution

sys.path.insert(0, sys.argv[1])
from berry import Berry, History

package = distribution("berry-sdk")
print(f"Requires Python `{package.metadata['Requires-Python']}`.\n")
print("```python")
print(f"Berry{inspect.signature(Berry)}")
for prefix, api in [("", Berry), ("history.", History)]:
    for name, method in inspect.getmembers(api, inspect.isfunction):
        if not name.startswith("_"):
            signature = inspect.signature(method)
            print(f"{prefix}{name}{signature.replace(parameters=list(signature.parameters.values())[1:])}")
print("```")
