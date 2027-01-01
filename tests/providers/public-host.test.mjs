import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isPublicNamedHost } from '../../providers/_public-host.mjs';

describe('isPublicNamedHost', () => {
  for (const host of ['jobs.example.com', 'example.com', 'local.example.com', '1.example.com']) {
    it(`accepts ${host}`, () => {
      assert.equal(isPublicNamedHost(host), true);
    });
  }

  for (const host of [
    'localhost', 'intranet', 'printer.lan', 'app.localhost', 'db.internal', 'nas.local',
    'host.localdomain', 'router.home.arpa',
    '10.0.0.1', '127.1', '2130706433', '[::1]', '0x7f000001',
  ]) {
    it(`rejects ${host}`, () => {
      assert.equal(isPublicNamedHost(host), false);
    });
  }
});
