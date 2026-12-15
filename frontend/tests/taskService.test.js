/* eslint-disable */
import assert from 'node:assert';
import { test } from 'node:test';

// Simple mock for fetch that returns a 409 with a task payload.
// eslint-disable-next-line no-unused-vars
global.fetch = async (url, options) => {
  const dummyTask = {
    task: {
      id: 'dummy-id',
      title: 'Dummy',
      status: 'completed',
      integrity: { valid: false },
    },
  };
  return {
    ok: false,
    status: 409,
    async json() { return dummyTask; },
  };
};

import { getTask } from '../src/services/taskService.js';

// eslint-disable-next-line no-unused-vars
test('getTask returns task object on HTTP 409', async t => {
  const task = await getTask('dummy-id');
  assert.strictEqual(task.id, 'dummy-id');
  assert.strictEqual(task.title, 'Dummy');
  assert.strictEqual(task.integrity.valid, false);
});
