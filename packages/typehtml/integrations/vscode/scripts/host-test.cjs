// Run as --extensionTestsPath with a disposable workspace and liveHtml enabled.
const vscode = require('vscode');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

exports.run = async function () {
  const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
  try {
    const doc = await vscode.workspace.openTextDocument(path.join(root, 'index.html'));
    await vscode.window.showTextDocument(doc);
    await vscode.extensions.getExtension('0disoft.typehtml-doctor').activate();
    const pos = doc.positionAt(doc.getText().indexOf('qty') + 1);
    for (let i = 0; i < 60; i++) {
      const hits = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', doc.uri, pos);
      const fields = hits.filter((hit) => (hit.uri ?? hit.targetUri).fsPath.endsWith('form.v2.json'));
      if (fields.length) {
        assert.equal(fields.length, 1);
        const range = fields[0].range ?? fields[0].targetRange;
        const source = await vscode.workspace.openTextDocument(path.join(root, 'form.v2.json'));
        assert.equal(source.getText(range), '"qty"');
        assert.equal(source.offsetAt(range.start), source.getText().lastIndexOf('"qty"'));
        fs.writeFileSync(path.join(root, 'outcome.txt'), 'PASS ' + vscode.version);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    throw new Error('No scoped field definition');
  } catch (error) {
    fs.writeFileSync(path.join(root, 'outcome.txt'), String(error.stack));
    throw error;
  }
};
