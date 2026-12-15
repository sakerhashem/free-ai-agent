
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const tasksSource = readFileSync(
  new URL('../src/pages/Tasks.jsx', import.meta.url),
  'utf8',
);

test('ACTIVE_STATUSES uses Set.has instead of Array.includes', () => {
  assert.match(
    tasksSource,
    /ACTIVE_STATUSES\.has\(displayedTask\.status\)/,
  );

  assert.doesNotMatch(
    tasksSource,
    /ACTIVE_STATUSES\.includes\(displayedTask\.status\)/,
  );
});
