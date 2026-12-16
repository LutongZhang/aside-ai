export type AccessMode = 'ask' | 'auto' | 'full';
export type AccessEffective = {
  approvalPolicy: string;
  reviewer: string;
  sandbox: string;
};

export const accessOptions: { mode: AccessMode; title: string; description: string }[] = [
  { mode: 'ask', title: '请求批准', description: '在工作目录内操作；访问外部文件或网络时由你批准。' },
  { mode: 'auto', title: '帮我批准', description: '由 Codex 自动审核风险，决定是否批准操作。' },
  { mode: 'full', title: '完全访问权限', description: '允许访问网络和电脑上的文件，不再请求操作审批。' }
];

export function accessSettings(mode?: AccessMode) {
  if (!mode) return {};
  return {
    approvalPolicy: mode === 'full' ? 'never' : 'on-request',
    approvalsReviewer: mode === 'auto' ? 'auto_review' : 'user',
    sandbox: mode === 'full' ? 'danger-full-access' : 'workspace-write'
  };
}

export function accessTurnSettings(mode?: AccessMode) {
  const { sandbox, ...settings } = accessSettings(mode);
  return {
    ...settings,
    ...(sandbox ? { sandboxPolicy: sandbox === 'danger-full-access' ? { type: 'dangerFullAccess' } : {
      type: 'workspaceWrite', writableRoots: [], networkAccess: false,
      excludeTmpdirEnvVar: false, excludeSlashTmp: false
    } } : {})
  };
}

export function effectiveAccess(result: any): AccessEffective | undefined {
  if (typeof result.approvalPolicy !== 'string' || typeof result.approvalsReviewer !== 'string' || typeof result.sandbox?.type !== 'string') return;
  return { approvalPolicy: result.approvalPolicy, reviewer: result.approvalsReviewer, sandbox: result.sandbox.type };
}
