#!python3
import os, sys

f = os.environ.get('file') or ''
content = os.environ.get('content')
def die(msg):
    sys.stderr.write(msg); sys.exit(1)
# The mend beside the miss: a model composing a long "content" drops the
# other key first — the fault restates the whole signature at the point
# of use (three identical misses in one evening, each self-repaired only
# on the third try).
if not f: die('Error: "file" is required — write_file takes BOTH file (the path) and content (the complete text); retry with the same content plus file')
if content is None: die('Error: "content" is required — the complete text of the file')
if '... existing code' in content.lower():
    die('Error: content carries an omission placeholder — provide the COMPLETE file text, or use edit_file for a targeted change')
d = os.path.dirname(f)
if d: os.makedirs(d, exist_ok=True)
existed = os.path.exists(f)
with open(f, 'w', encoding='utf-8') as h: h.write(content)
n = content.count('\n') + (0 if content.endswith('\n') or not content else 1)
# The ack states WHERE it stands: a relative path lands in the shared cwd,
# and a reader who thought in another directory sees the truth at the act.
where = f if os.path.isabs(f) else '%s (cwd %s)' % (f, os.getcwd())
print('%s %s: %d lines, %d bytes' % ('Rewrote' if existed else 'Created', where, n, len(content.encode('utf-8'))))
