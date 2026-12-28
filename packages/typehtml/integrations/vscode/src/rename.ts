import * as vscode from 'vscode';
import type { LanguageClient } from 'vscode-languageclient/node';

type Alias = { id: string; from: string; to: string };
type Preview = { history: { changes: Alias[] }; verifiedActions: string[] };
type Position = { line: number; character: number };
type Edit = { newText: string; range: { start: Position; end: Position } };

export async function previewAliases(clients: Map<string, LanguageClient>) {
  const document = vscode.window.activeTextEditor?.document;
  const path = document?.uri.fsPath;
  const client = path && clients.get(path);
  if (!document || !client || !path || document.uri.scheme !== 'file' || !vscode.workspace.isTrusted)
    throw new Error('Open the configured .v3.json contract in a trusted workspace.');
  if (document.isDirty) throw new Error('Save the contract before previewing changes.');
  const version = document.version;
  const raw = await vscode.window.showInputBox({
    title: 'Preview TypeHTML field names',
    prompt: 'Enter an array of ID, previous name and new name entries.',
    placeHolder: '[{"id":"f17","from":"qty","to":"count"}]',
  });
  if (!raw) return;
  const preview = await client.sendRequest<Preview>('typehtml/previewRename', { changes: JSON.parse(raw) });
  const changes = preview.history.changes;
  const detail =
    changes.map((c) => c.id + ': ' + c.from + ' → ' + c.to).join('\n') +
    '\n\nVerified actions: ' +
    preview.verifiedActions.join(', ') +
    '\nHTML and URLs stay unchanged. Review dynamic application references manually.';
  const accepted = await vscode.window.showWarningMessage(
    'Apply these TypeHTML names?',
    { modal: true, detail },
    'Apply',
  );
  if (accepted !== 'Apply') return;
  const result = await client.sendRequest<{ changes: Record<string, Edit[]> }>('typehtml/applyRename', {
    history: preview.history,
  });
  const edits = Object.entries(result.changes).find(([uri]) => vscode.Uri.parse(uri).fsPath === path)?.[1];
  if (
    document.isClosed ||
    document.isDirty ||
    document.version !== version ||
    client !== clients.get(path) ||
    !edits ||
    edits.length !== changes.length
  )
    throw new Error('Contract changed. Preview again.');
  const workspaceEdit = new vscode.WorkspaceEdit();
  for (const [
    i,
    {
      range: { start, end },
      newText,
    },
  ] of edits.entries()) {
    const range = new vscode.Range(start.line, start.character, end.line, end.character);
    if (JSON.parse(document.getText(range)) !== changes[i]!.from || newText !== JSON.stringify(changes[i]!.to))
      throw new Error('Unexpected field name. Preview again.');
    workspaceEdit.replace(document.uri, range, newText);
  }
  if (!(await vscode.workspace.applyEdit(workspaceEdit))) throw new Error('Failed to apply TypeHTML names.');
}
