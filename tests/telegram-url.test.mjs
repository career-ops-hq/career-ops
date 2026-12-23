// tests/telegram-url.test.mjs — unit checks for lib/telegram-url.mjs.
//
// Shared predicates: a t.me post permalink is a channel message, not an
// employer posting; and a post's own-channel links are the only non-vacancy
// links that still allow the opt-in post_link_fallback.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  telegramPostTarget,
  isTelegramPostPermalink,
  isOwnTelegramChannelLink,
} from '../lib/telegram-url.mjs';

test('telegramPostTarget parses public post permalinks across hosts, www and trailing slash', () => {
  assert.deepEqual(telegramPostTarget('https://t.me/devjobs/123'), { channel: 'devjobs', id: 123 });
  assert.deepEqual(telegramPostTarget('https://telegram.me/DotNetRuJobsFeed/5972'), { channel: 'dotnetrujobsfeed', id: 5972 });
  assert.deepEqual(telegramPostTarget('https://www.t.me/devjobs/123/?embed=1'), { channel: 'devjobs', id: 123 });
  assert.deepEqual(telegramPostTarget('http://t.me/devjobs/123'), { channel: 'devjobs', id: 123 });
  assert.deepEqual(telegramPostTarget('  https://t.me/devjobs/123  '), { channel: 'devjobs', id: 123 });
});

test('telegramPostTarget rejects non-post Telegram URLs and invalid input', () => {
  for (const raw of [
    '',
    null,
    undefined,
    'not a url',
    'javascript:alert(1)',
    'https://example.com/devjobs/123',
    'https://t.me/devjobs',
    'https://t.me/s/devjobs',
    'https://t.me/s/devjobs/123',
    'https://t.me/devjobs/abc',
    'https://t.me/devjobs/0',
    'https://t.me/joinchat/abc',
    'https://t.me/joinchat/12345',
    'https://t.me/share/12345',
    'https://t.me/proxy/12345',
    'https://t.me/contact/12345',
    'https://t.me/invoice/12345',
    'https://t.me/+abcdef',
    'https://t.me/c/123/456',
    'https://t.me/devjobs/123/extra',
  ]) {
    assert.equal(telegramPostTarget(raw), null, String(raw));
  }
});

test('isTelegramPostPermalink is true only for post permalinks', () => {
  assert.equal(isTelegramPostPermalink('https://t.me/devjobs/123'), true);
  assert.equal(isTelegramPostPermalink('https://telegram.me/devjobs/123'), true);
  assert.equal(isTelegramPostPermalink('https://t.me/s/devjobs'), false);
  assert.equal(isTelegramPostPermalink('https://t.me/devjobs'), false);
  assert.equal(isTelegramPostPermalink('https://example.com/devjobs/123'), false);
});

test('isOwnTelegramChannelLink accepts the channel page, preview, hashtags and its own posts', () => {
  for (const href of [
    'https://t.me/devjobs',
    'https://t.me/devjobs/',
    'https://t.me/s/devjobs',
    'https://t.me/s/devjobs?q=%23senior',
    '?q=%23dotnet',
    '/s/devjobs?before=123',
    'https://t.me/devjobs/123',
    '/devjobs/123',
    'https://telegram.me/devjobs',
    'https://www.t.me/DEVJOBS/123',
  ]) {
    assert.equal(isOwnTelegramChannelLink(href, 'devjobs'), true, href);
  }
  assert.equal(isOwnTelegramChannelLink('https://t.me/devjobs', '@devjobs'), true);
  assert.equal(isOwnTelegramChannelLink('https://t.me/devjobs', 'DEVJOBS'), true);
});

test('isOwnTelegramChannelLink rejects other channels, invites, non-Telegram hosts and other paths', () => {
  for (const [href, channel] of [
    ['https://t.me/otherjobs/123', 'devjobs'],
    ['https://t.me/s/otherjobs?q=%23senior', 'devjobs'],
    ['https://t.me/+abcdef', 'devjobs'],
    ['https://t.me/joinchat/abcdef', 'devjobs'],
    ['https://t.me/c/123/456', 'devjobs'],
    ['https://t.me/devjobs/abc', 'devjobs'],
    ['https://t.me/devjobs/123/extra', 'devjobs'],
    ['https://t.me/s/devjobs/123', 'devjobs'],
    ['https://t.me/', 'devjobs'],
    ['https://t.me/devjobs', 'otherjobs'],
    ['?q=%23dotnet', ''],
    ['https://vk.com/devjobs', 'devjobs'],
    ['https://not-t.me/devjobs', 'devjobs'],
    ['http://t.me/devjobs', 'devjobs'],
    ['', 'devjobs'],
    ['   ', 'devjobs'],
    ['#fragment', 'devjobs'],
    [null, 'devjobs'],
    ['https://t.me/devjobs', 'ab'],
    ['https://t.me/devjobs', 'bad-handle'],
  ]) {
    assert.equal(isOwnTelegramChannelLink(href, channel), false, `${String(href)} @ ${channel}`);
  }
});
