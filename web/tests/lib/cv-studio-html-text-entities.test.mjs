import { test } from "node:test";
import assert from "node:assert/strict";
import { htmlText } from "../../src/lib/cv-studio/html-blocks.mjs";

test("htmlText does not throw on out-of-range, surrogate or upper-X numeric entities", () => {
  assert.doesNotThrow(() => htmlText("&#1114112;"));
  assert.equal(htmlText("&#1114112;"), "&#1114112;");
  assert.equal(htmlText("&#x110000;"), "&#x110000;");
  assert.equal(htmlText("&#55296;"), "&#55296;");
  assert.equal(htmlText("&#X41;"), "A");
  assert.equal(htmlText("&#65;"), "A");
  assert.equal(htmlText("&amp;"), "&");
});

test("htmlText keeps entity names that collide with Object.prototype as literal text", () => {
  assert.equal(htmlText("&constructor;"), "&constructor;");
  assert.equal(htmlText("&toString;"), "&toString;");
  assert.equal(htmlText("&valueOf;"), "&valueOf;");
  assert.equal(htmlText("&a &constructor; b"), "&a &constructor; b");
});
