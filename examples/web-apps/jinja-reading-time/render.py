from pathlib import Path
import sys
from jinja2 import Environment, FileSystemLoader, select_autoescape

pages = Environment(loader=FileSystemLoader(Path(__file__).parent), autoescape=select_autoescape(default=True))
page = pages.get_template("page.jinja").render(title="Reading time", action="Estimate time")
Path(sys.argv[1]).write_text(page, encoding="utf-8")
