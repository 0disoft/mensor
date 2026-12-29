import { test, expect } from 'bun:test';
import { sourceIndex, indexControls, definitionPath } from '../../src/v2/editor-index.ts';
import { defineForm } from '../../src/v2/index.ts';
import { base } from './core.test.ts';
test('definition ranges count CR, LF and CRLF as one editor line each', async () => {
  const graph = await defineForm(base);
  const lines = JSON.stringify(graph.definition, null, 2).split('\n');
  const line = lines.findIndex((text) => text.includes('"qty"'));
  const character = lines[line]!.indexOf('"qty"');
  for (const separator of ['\r', '\n', '\r\n']) {
    const source = lines.join(separator);
    const path = definitionPath(source, graph.plans.save!, 'qty');
    expect(sourceIndex(source).get(path)).toEqual({
      start: { line, character },
      end: { line, character: character + 5 },
    });
  }
});

test('same spelling, distinct action field origins', async () => {
  const d = {
    ...base,
    actions: { ...base.actions, other: { ...base.actions.save, path: '/other', fields: base.fields } },
  };
  const g = await defineForm(d);
  const source = JSON.stringify(d);
  const [a, b] = indexControls(
    g,
    [g.plans.save!,g.plans.other!]
      .map((p) => '<form method="post" action="' + p.url + '"><input name="qty"></form>')
      .join(''),
  );
  const at = (c: NonNullable<typeof a>) =>
    sourceIndex(source).get(definitionPath(source, c.plans[0]!, c.key))?.start.character;
  expect(at(a!)).toBe(source.indexOf('"qty"'));
  expect(at(b!)).toBe(source.lastIndexOf('"qty"'));
});
