import type { McpApprovalScope } from './models.js';

export function mcpApprovalScopes(meta: unknown): McpApprovalScope[] | undefined {
  if (!meta || typeof meta !== 'object' || !('codex_approval_kind' in meta) ||
    meta.codex_approval_kind !== 'mcp_tool_call' || !('persist' in meta) || !Array.isArray(meta.persist)) return;
  const choices = meta.persist;
  const scopes = (['session', 'always'] as const).filter(scope => choices.includes(scope));
  return scopes.length ? scopes : undefined;
}

export function isEmptyMcpForm(schema: unknown): boolean {
  if (!schema || typeof schema !== 'object' || !('type' in schema) || schema.type !== 'object' ||
    !('properties' in schema) || !schema.properties || typeof schema.properties !== 'object' ||
    Array.isArray(schema.properties) || Object.keys(schema.properties).length) return false;
  return !('required' in schema) || (Array.isArray(schema.required) && schema.required.length === 0);
}
