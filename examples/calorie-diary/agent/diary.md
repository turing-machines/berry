---
name: diary
description: Read, add, edit or delete food diary records. Photo addition uses one vision call; other actions are deterministic. Edits require the current version.
language: javascript
input:
  type: object
  properties:
    action:
      type: string
      enum:
        - read
        - add_photo
        - save
        - remove
        - goal
    space:
      type: string
      enum:
        - personal
        - test
    id:
      type: string
    date:
      type: string
    description:
      type: string
    parts:
      type: array
      items:
        type: object
    record:
      type: object
    version:
      type: integer
      minimum: 0
    goal:
      type: number
      minimum: 0
      maximum: 20000
  required:
    - action
  additionalProperties: false
output:
  type: object
tools:
  - machine.state.read
  - machine.state.write
  - estimate_food
---
const keyFor = space => 'plate.diary.v1.' + (space || 'personal');
function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  return year >= 1 && month >= 1 && month <= 12 && day >= 1 && day <= [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
}
function clean(record) {
  if (!record || typeof record.title !== 'string' || !record.title.trim() || record.title.length > 160) throw Error('Enter a meal name (up to 160 characters).');
  const result = {title: record.title.trim(), note: typeof record.note === 'string' ? record.note.slice(0, 800) : ''};
  for (const field of ['calories', 'protein', 'fat', 'carbs']) {
    const value = record[field];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > (field === 'calories' ? 20000 : 2000)) throw Error('Invalid value: ' + field);
    result[field] = Math.round(value * 10) / 10;
  }
  return result;
}
export default async function(input, tools) {
  const key = keyFor(input.space);
  const read = async () => {
    const stored = await tools["machine.state.read"]({key});
    return {version: stored.version, value: stored.value || {entries: [], goal: 0}};
  };
  const present = saved => ({version: saved.version, ...saved.value});
  let stored = await read();
  if (input.action === 'read') return present(stored);
  if (input.action !== 'goal' && (typeof input.id !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(input.id))) throw Error('A stable entry ID is required.');
  if (input.action === 'add_photo' || input.action === 'save') {
    if (!validDate(input.date)) throw Error('Enter a valid date in YYYY-MM-DD format.');
  }
  let record;
  if (input.action === 'add_photo') {
    if (stored.value.entries.some(entry => entry.id === input.id)) return present(stored);
    if (!Array.isArray(input.parts) || input.parts.length !== 1 || !['image/jpeg', 'image/png', 'image/webp'].includes(input.parts[0].mediaType) || typeof input.parts[0].raw !== 'string' || input.parts[0].raw.length > 56000 || !input.parts[0].raw.length) throw Error('Provide one JPEG, PNG or WebP photo, up to 40 KB after resizing.');
    const estimate = await tools.estimate_food({parts: [{text: 'Portion details: ' + String(input.description || '').slice(0, 500)}, ...input.parts]});
    if (!estimate.is_food) throw Error(estimate.note || 'Could not identify food in the photograph.');
    record = {...clean(estimate), source: 'photo'};
  } else if (input.action === 'save') record = {...clean(input.record), source: 'manual'};
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt || input.action === 'add_photo') stored = await read();
    const entries = stored.value.entries;
    const found = entries.find(entry => entry.id === input.id);
    if (input.action === 'add_photo' && found) return present(stored);
    if (input.action !== 'add_photo' && input.version !== stored.version) throw Error('The diary changed in another window. Refresh it before saving.');
    let value = stored.value;
    if (record) {
      if (!found && entries.length >= 800) throw Error('The diary is full. Export your records before removing older entries.');
      const entry = {...record, source: found?.source || record.source, id: input.id, date: input.date};
      value = {...value, entries: found ? entries.map(item => item.id === input.id ? entry : item) : [...entries, entry]};
    } else if (input.action === 'remove') {
      if (!found) return present(stored);
      value = {...value, entries: entries.filter(item => item.id !== input.id)};
    } else if (input.action === 'goal') {
      if (typeof input.goal !== 'number' || !Number.isFinite(input.goal) || input.goal < 0 || input.goal > 20000) throw Error('Invalid daily target.');
      value = {...value, goal: input.goal};
    }
    try {
      const saved = await tools["machine.state.write"]({key, version: stored.version, value});
      return {version: saved.version, ...saved.value};
    } catch (error) {
      if (input.action !== 'add_photo' || typeof error.outcome?.content !== 'string' || !error.outcome.content.startsWith('State version conflict:')) throw error;
    }
  }
  throw Error('The diary is being updated. Retry with the same entry ID.');
}
