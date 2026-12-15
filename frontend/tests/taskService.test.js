
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { getTask } from '../src/services/taskService.js';

test('getTask returns task object on HTTP 409', async () => {
  const originalFetch = globalThis.fetch;

  globalThis.fetch = async () => ({
    ok: false,
    status: 409,
    async json() {
      return {
        task: {
          id: 'dummy-id',
          title: 'Dummy',
          status: 'completed',
          integrity: { valid: false },
        },
      };
    },
  });

  try {
    const task = await getTask('dummy-id');

    assert.equal(task.id, 'dummy-id');
    assert.equal(task.title, 'Dummy');
    assert.equal(task.integrity.valid, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
