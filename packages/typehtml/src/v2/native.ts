import type { Collection, Definition, Fields, Graph, Project, Plan } from './graph.ts';
function inputProps(name: string, node: Exclude<Fields[string], Collection>) {
  const required = !!node.required;
  if (node.type === 'file') return { name, type: 'file', multiple: !!node.multiple, required } as const;
  const scalar = node.type === 'array' ? node.items : node;
  if (scalar.type === 'boolean') return { name, type: 'checkbox', value: scalar.trueValue ?? 'on', required } as const;
  if (node.control === 'radio' || node.control === 'checkbox') return { name, type: node.control, required } as const;
  if (node.control === 'select' || node.control === 'textarea') return { name, required } as const;
  if (scalar.type === 'integer')
    return { name, type: 'number', step: 1, min: scalar.minimum, max: scalar.maximum, required } as const;
  return { name, type: 'text', required } as const;
}
export type FieldBindings<F extends Fields> = {
  readonly [K in keyof F]: F[K] extends Collection
    ? { row(id: string): FieldBindings<F[K]['fields']>; identity(id: string): ReturnType<typeof rowProps>['identity'] }
    : { props(): ReturnType<typeof inputProps> };
};
function bind<F extends Fields>(fields: F, parent: Address): FieldBindings<F> {
  const result: Record<string, unknown> = Object.create(null);
  for (const [field, node] of Object.entries(fields)) {
    const address = [...parent, { field }];
    result[field] =
      node.type === 'collection'
        ? {
            row: (id: string) => bind(node.fields, rowProps(fields, parent, field, id).address),
            identity: (id: string) => rowProps(fields, parent, field, id).identity,
          }
        : { props: () => inputProps(fieldName(address), node) };
  }
  return result as FieldBindings<F>;
}
export function bindFields<D extends Definition, K extends keyof D['actions'] & string>(graph: Graph<D>, action: K) {
  const plan = graph.plans[action];
  if (!plan) throw new TypeError('unknown action');
  return bind(plan.fields as Project<D['fields'], D['actions'][K]>, []);
}
export function formProps(plan: Plan) {
  return {
    method: 'post',
    action: plan.url,
    enctype: plan.multipart ? 'multipart/form-data' : 'application/x-www-form-urlencoded',
  } as const;
}
export function submitterProps(plan: Plan) {
  const props = formProps(plan);
  return {
    type: 'submit',
    formaction: props.action,
    formmethod: props.method,
    formenctype: props.enctype,
    ...(plan.action.formNoValidate && { formnovalidate: true }),
  } as const;
}
export function allowsStep(plan: Plan, previous: string | null) {
  return !plan.action.from || plan.action.from.includes(previous);
}
import { controlName as fieldName, type Address } from './address.ts';
export function rowProps(fields: import('./graph.ts').Fields, parent: Address, field: string, row: string) {
  const node = fields[field];
  if (!node || node.type !== 'collection') throw new TypeError('expected collection');
  const address = [...parent, { field }, { row }];
  const name = (member: string) => {
    if (!Object.hasOwn(node.fields, member)) throw new TypeError('unknown row member');
    return fieldName([...address, { field: member }]);
  };
  return {
    address,
    fields: node.fields,
    name,
    identity: { type: 'hidden', name: name(node.key), value: row },
  } as const;
}
