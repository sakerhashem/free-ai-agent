
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createTask, executeTask, getTask, planTask, updateTask, uploadTaskAttachment } from '../src/services/taskService.js';

test('createTask sends automatic execution as an explicit opt-in flag', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    assert.match(url, /\\/tasks$/);
    assert.equal(options.method, 'POST');
    assert.equal(JSON.parse(options.body).autoRun, true);
    return { ok: true, async json() { return { success: true, task: { id: 'auto-task', autoRun: true } }; } };
  };
  try {
    const task = await createTask({ description: 'Research this topic', priority: 0, autoRun: true });
    assert.equal(task.autoRun, true);
  } finally { globalThis.fetch = originalFetch; }
});

test('updateTask sends automatic execution changes without dropping project selection', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    assert.match(url, /\\/tasks\\/task-789$/);
    assert.equal(options.method, 'PATCH');
    assert.deepEqual(JSON.parse(options.body), { title: 'Updated', description: 'Details', priority: 2, projectId: 'project-1', autoRun: false });
    return { ok: true, async json() { return { success: true, task: { id: 'task-789', autoRun: false } }; } };
  };
  try {
    const task = await updateTask('task-789', { title: 'Updated', description: 'Details', priority: 2, projectId: 'project-1', autoRun: false });
    assert.equal(task.autoRun, false);
  } finally { globalThis.fetch = originalFetch; }
});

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

test('planTask posts to the plan endpoint and returns the planned task', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    assert.match(url, /\/tasks\/task-123\/plan$/);
    assert.equal(options.method, 'POST');
    return { ok: true, async json() { return { success: true, message: 'Task plan created successfully.', task: { id: 'task-123', status: 'planned' } }; } };
  };
  try {
    const result = await planTask('task-123');
    assert.equal(result.success, true);
    assert.equal(result.task.status, 'planned');
  } finally { globalThis.fetch = originalFetch; }
});

test('executeTask preserves task data from a non-success response', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    assert.match(url, /\/tasks\/task-456\/execute$/);
    assert.equal(options.method, 'POST');
    return { ok: false, status: 409, async json() { return { success: false, message: 'Task is already being executed.', task: { id: 'task-456', status: 'running' } }; } };
  };
  try {
    const result = await executeTask('task-456');
    assert.equal(result.success, false);
    assert.equal(result.message, 'Task is already being executed.');
    assert.equal(result.task.status, 'running');
  } finally { globalThis.fetch = originalFetch; }
});

test('uploadTaskAttachment sends binary file content as base64 to the task attachment endpoint', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    assert.match(url, /\/tasks\/task-123\/attachments$/);
    assert.equal(options.method, 'POST');
    const body = JSON.parse(options.body);
    assert.equal(body.name, 'notes.txt');
    assert.equal(body.contentBase64, 'RG9jdW1lbnQgdGV4dA==');
    assert.equal(body.contentType, 'text/plain');
    return { ok: true, async json() { return { success: true, task: { id: 'task-123', attachments: [{ name: 'notes.txt' }] } }; } };
  };
  try {
    const fileBytes = new TextEncoder().encode('Document text');
    const task = await uploadTaskAttachment('task-123', {
      name: 'notes.txt',
      type: 'text/plain',
      async arrayBuffer() { return fileBytes.buffer; }
    });
    assert.equal(task.attachments[0].name, 'notes.txt');
  } finally { globalThis.fetch = originalFetch; }
});
