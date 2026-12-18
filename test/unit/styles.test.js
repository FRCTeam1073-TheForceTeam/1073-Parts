import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../../public/styles.css', import.meta.url), 'utf8');
// The declarations of every rule whose selector list is exactly `selector`.
const rulesFor = (selector) => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .filter(([, sel]) => sel.replace(/\/\*[\s\S]*?\*\//g, '').trim() === selector)
  .map(([, , body]) => body);

describe('popup window backdrop', () => {
  it('does not blur the page behind popups, which kept the GPU busy while a window was open', () => {
    const rules = rulesFor('.backdrop');
    assert.ok(rules.length > 0, 'expected a .backdrop rule');
    for (const body of rules) assert.doesNotMatch(body, /backdrop-filter/);
  });
});

describe('pills in table cells', () => {
  it('shrink to the column and end the name in an ellipsis instead of being cut off', () => {
    assert.ok(rulesFor('td .pill').some((b) => /max-width:\s*100%/.test(b)));
    assert.ok(rulesFor('.pill-text').some((b) => /text-overflow:\s*ellipsis/.test(b) && /overflow:\s*hidden/.test(b)));
  });
});
