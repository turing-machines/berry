import os
from flask import Flask, redirect, send_from_directory
from werkzeug.serving import make_server

app = Flask(__name__, static_folder=None)

@app.get("/")
def index():
    return redirect("/api/acronyms")

@app.get("/api/acronyms")
def form():
    return send_from_directory(app.root_path, "index.html")

@app.get("/action.js")
def script():
    return send_from_directory(app.root_path, "action.js", mimetype="text/javascript")

if __name__ == "__main__":
    server = make_server("127.0.0.1", int(os.environ.get("PORT", 0)), app)

    server.serve_forever()
