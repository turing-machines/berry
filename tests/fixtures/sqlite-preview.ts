import {DatabaseSync} from 'node:sqlite'
import {mkdtemp, readFile, rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'

// An independent native SQLite writer supplies the retained format fixture.
// The product must reopen its schema, trigger and exact values through WASM.
export async function sqlitePreview(): Promise<Buffer> {
  const root = await mkdtemp(join(tmpdir(), 'berry-sqlite-fixture-')), path = join(root, 'inventory.sqlite')
  const db = new DatabaseSync(path)
  try {
    db.exec(`
      CREATE TABLE inventory(id INTEGER PRIMARY KEY, label TEXT NOT NULL, quantity INTEGER NOT NULL, payload BLOB, optional TEXT);
      CREATE TABLE notes(id INTEGER PRIMARY KEY, note TEXT NOT NULL);
      CREATE TABLE audit(id INTEGER PRIMARY KEY, item INTEGER REFERENCES inventory(id), label TEXT);
      CREATE INDEX inventory_label ON inventory(label);
      CREATE VIEW inventory_summary AS SELECT id,label,quantity FROM inventory;
      CREATE TRIGGER inventory_changed AFTER UPDATE OF label ON inventory BEGIN INSERT INTO audit(item,label) VALUES(new.id,new.label); END;
      INSERT INTO notes VALUES(1,'Keep this note');
      PRAGMA application_id=1111839314;
      PRAGMA user_version=7;
    `)
    const insert = db.prepare('INSERT INTO inventory VALUES(?,?,?,?,?)')
    for (let index = 1; index <= 120; index++) insert.run(index, 'Item ' + index, index === 101 ? 9223372036854775807n : BigInt(index), new Uint8Array([0, 255, index]), null)
    db.close()
    return await readFile(path)
  } finally {if (db.isOpen) db.close(); await rm(root, {recursive: true, force: true})}
}
