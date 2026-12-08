// The Add part dialog's "Select all" and "Deselect all" supplier buttons.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { bulkSupplierChoice, bulkSupplierButtons } from '../../public/js/item-modal.js';

const searchable = [{ key: 'wcp' }, { key: 'rev' }, { key: 'andymark' }];

describe('bulkSupplierChoice', () => {
  it('Select all picks every supplier', () => {
    assert.deepEqual([...bulkSupplierChoice(searchable, true)], ['wcp', 'rev', 'andymark']);
  });

  it('Deselect all picks no suppliers', () => {
    assert.deepEqual([...bulkSupplierChoice(searchable, false)], []);
  });
});

describe('bulkSupplierButtons', () => {
  it('enables only Deselect all when every supplier is picked', () => {
    assert.deepEqual(bulkSupplierButtons(new Set(['wcp', 'rev', 'andymark']), searchable), { selectAll: false, deselectAll: true });
  });

  it('enables only Select all when no supplier is picked', () => {
    assert.deepEqual(bulkSupplierButtons(new Set(), searchable), { selectAll: true, deselectAll: false });
  });

  it('enables both when some suppliers are picked', () => {
    assert.deepEqual(bulkSupplierButtons(new Set(['rev']), searchable), { selectAll: true, deselectAll: true });
  });
});
