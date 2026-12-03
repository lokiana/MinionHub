// Changes are expressed against a window's own last submitted state.
const refdiSync = (() => {
  const collections = new Set(['projects', 'folders', 'items', 'paletteFolders', 'strokes']);
  const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const has = (value, key) => Object.prototype.hasOwnProperty.call(value, key);

  function copy(value) {
    if (Array.isArray(value)) return value.map(copy);
    if (plain(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, copy(item)]));
    return value;
  }

  function equal(a, b) {
    if (a === b) return true;
    if (Array.isArray(a) && Array.isArray(b))
      return a.length === b.length && a.every((item, index) => equal(item, b[index]));
    return plain(a) && plain(b) && Object.keys(a).length === Object.keys(b).length &&
      Object.keys(a).every(key => has(b, key) && equal(a[key], b[key]));
  }

  function diff(before, after, name) {
    if (before === after) return null;
    if (after === undefined) return { type: 'delete' };
    if (Array.isArray(after)) {
      if (Array.isArray(before) && collections.has(name) &&
          before.every(item => typeof item?.id === 'string') && after.every(item => typeof item?.id === 'string')) {
        const older = new Map(before.map(item => [item.id, item]));
        const newer = new Map(after.map(item => [item.id, item]));
        const edits = [];
        const ids = [...newer.keys()];
        for (const [index, id] of ids.entries()) {
          const item = newer.get(id);
          const edit = diff(older.get(id), item);
          if (edit) edits.push([id, older.has(id) ? edit : {
            type: 'insert', value: item, before: ids.slice(index + 1).find(next => older.has(next))
          }]);
        }
        for (const id of older.keys()) if (!newer.has(id)) edits.push([id, { type: 'delete' }]);
        const common = ids.filter(id => older.has(id));
        const reordered = !equal(common, [...older.keys()].filter(id => newer.has(id)));
        return edits.length || reordered ? { type: 'collection', edits, order: reordered ? ids : null } : null;
      }
      return equal(before, after) ? null : { type: 'replace', value: after };
    }
    if (plain(before) && plain(after)) {
      const fields = [];
      for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
        const edit = diff(before[key], after[key], key);
        if (edit) fields.push([key, edit]);
      }
      return fields.length ? { type: 'fields', fields } : null;
    }
    return { type: 'replace', value: after };
  }

  function apply(base, edit) {
    if (!edit) return base;
    switch (edit.type) {
      case 'delete':
        return undefined;
      case 'insert':
      case 'replace':
        return copy(edit.value);
      case 'fields':
        if (!plain(base)) return base;
        for (const [key, change] of edit.fields) {
          if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
          if (change.type === 'delete') delete base[key];
          else {
            const next = apply(base[key], change);
            if (next !== undefined) base[key] = next;
          }
        }
        return base;
      case 'collection': {
        if (!Array.isArray(base)) return base;
        const entries = new Map(base.map(item => [item.id, item]));
        let ids = [...entries.keys()];
        for (const [id, change] of edit.edits) {
          if (change.type === 'delete') entries.delete(id);
          else if (change.type === 'insert') {
            if (!entries.has(id)) {
              const at = ids.indexOf(change.before);
              ids.splice(at < 0 ? ids.length : at, 0, id);
            }
            entries.set(id, apply(entries.get(id), change));
          } else if (entries.has(id)) entries.set(id, apply(entries.get(id), change));
        }
        ids = ids.filter(id => entries.has(id));
        // A reorder applies to the rows seen by the editing window.
        if (!edit.order) return ids.map(id => entries.get(id));
        const ordered = edit.order.filter(id => entries.has(id));
        const known = new Set(ordered);
        let index = 0;
        return ids.map(id => entries.get(known.has(id) ? ordered[index++] : id));
      }
      default:
        throw Error('Неизвестное изменение библиотеки RefDi');
    }
  }

  function normalize(data) {
    data.folders ||= [];
    for (const project of data.projects) {
      const layers = new Map(project.items.map(item => [item.id, item]));
      for (const layer of project.items) {
        const seen = new Set([layer.id]);
        let parent = layer.parent;
        while (parent && layers.get(parent)?.type === 'group' && !seen.has(parent)) {
          seen.add(parent);
          parent = layers.get(parent).parent;
        }
        if (parent) delete layer.parent;
        layer.strokes?.forEach((stroke, index) => { stroke.id ||= layer.id + ':stroke:' + index; });
      }
    }
    return data;
  }

  // The active document is local view state even when its ID is stored as a startup preference.
  function snapshot(data) {
    const snapshot = normalize(copy(data));
    delete snapshot.active;
    return snapshot;
  }

  return { copy, diff, apply, normalize, snapshot };
})();
if (typeof module === 'object' && module.exports) module.exports = refdiSync;