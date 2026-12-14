// The claude.ai connector can't send a header, so the token goes in the link.
export function claudeLink(mcpUrl, token) {
  if (!mcpUrl || !token) return '';
  return `${mcpUrl.replace(/\/+$/, '')}/t/${token}/mcp`;
}
