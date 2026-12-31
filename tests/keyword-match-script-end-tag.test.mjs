// htmlToText() must drop a script or style block whose end tag carries
// whitespace or attributes (`</script\t\n bar>`). Browsers end the element
// there, so the block's text is never shown and must not reach the keyword scan.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { htmlToText } from '../keyword-match.mjs';

test('a script end tag with whitespace and attributes still ends the block', () => {
  const html = '<p>Go</p><script>var leaked = "Kubernetes";</script\t\n bar><p>Rust</p>';
  assert.equal(htmlToText(html), 'Go Rust');
});

test('a style end tag with an attribute still ends the block', () => {
  const html = '<p>Go</p><style>.Kubernetes{}</style foo="1"><p>Rust</p>';
  assert.equal(htmlToText(html), 'Go Rust');
});

test('plain script and style blocks still strip as before', () => {
  assert.equal(htmlToText('<p>Go</p><script>x</script><style>y</style><p>Rust</p>'), 'Go Rust');
});
