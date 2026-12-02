import {test} from 'vitest';
import assert from 'node:assert/strict';
import {DEFERRED_TOKEN_REVOKE_PATH, writeFreezeActive, writeFreezeResponse, WRITE_FREEZE_KEY} from './write-freeze';

test('write freeze blocks writes, preserves reads and exposes the bilingual message', async () => {
  const active = {get: async (key: string) => {
    assert.equal(key, WRITE_FREEZE_KEY);
    return 'on';
  }};
  const url = 'https://example.test';
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    const response = await writeFreezeResponse(new Request(url + '/api/save', {method}), active);
    assert.equal(response?.status, 503);
    assert.equal(response?.headers.get('Retry-After'), '120');
    assert.equal(response?.headers.get('X-Error-Expected'), 'maintenance');
    const {message, messages} = await response!.json() as {message: string; messages: {en: string; ar: string}};
    assert.equal(message, messages.en);
    assert.match(messages.en, /maintenance/);
    assert.match(messages.ar, /صيانة/);
  }
  assert.equal(await writeFreezeResponse(new Request(url + '/api/read'), active), undefined);
  assert.equal((await writeFreezeResponse(new Request(url + '/test/email/a@b.test?consume=1'), active))?.status, 503);
  assert.equal(await writeFreezeResponse(new Request(url + '/test/email/a@b.test'), active), undefined);
  assert.equal(await writeFreezeResponse(new Request(url + DEFERRED_TOKEN_REVOKE_PATH, {method: 'POST'}), active), undefined);
  const probe = await writeFreezeResponse(new Request(url + '/public/maintenance'), active);
  assert.equal((await probe!.json() as {active: boolean}).active, true);
  assert.equal(await writeFreezeActive(active), true);
  assert.equal(await writeFreezeActive({get: async () => 'sealed'}), true);
  assert.equal(await writeFreezeActive({get: async () => 'off'}), false);
  const broken = {get: async () => { throw new Error('kv timeout'); }};
  assert.equal(await writeFreezeActive(broken), true);
  assert.equal(await writeFreezeActive(broken, {failClosed: false}), false);
  assert.equal(await writeFreezeResponse(new Request(url + '/api/save', {method: 'POST'}), {get: async () => 'off'}), undefined);
});
