import test from 'node:test';
import assert from 'node:assert/strict';
import { claudeLink } from './mcpLink.js';

test('builds the link with the token in the path', () => {
  assert.equal(claudeLink('https://mcp-x.run.app', 'tok'), 'https://mcp-x.run.app/t/tok/mcp');
});
test('handles trailing slashes on the server address', () => {
  assert.equal(claudeLink('https://mcp-x.run.app/', 'tok'), 'https://mcp-x.run.app/t/tok/mcp');
  assert.equal(claudeLink('https://mcp-x.run.app//', 'tok'), 'https://mcp-x.run.app/t/tok/mcp');
});
test('is empty without an address or token', () => {
  assert.equal(claudeLink('', 'tok'), '');
  assert.equal(claudeLink('https://mcp-x.run.app', ''), '');
});
