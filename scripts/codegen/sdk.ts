import {
  camelCase,
  isPrelude,
  pascalCase,
  Prelude,
  shapeName,
  Trait,
  type ErrorMatcher,
  type HttpTrait,
  type Member,
  type Model,
  type OperationShape,
  type PaginatedTrait,
  type ServiceShape,
  type Shape,
  type StructureShape,
} from "./model.ts";

export interface QueryBinding {
  name: string;
  style: "form" | "deepObject";
}

export interface OperationView {
  /** `ThreadsList` */
  name: string;
  /** `threadsList` */
  key: string;
  /** `list` */
  method: string;
  /** `threads.list` */
  operationId: string;
  http: HttpTrait;
  documentation?: string;
  input: string;
  inputShape: StructureShape;
  /** Undefined when the operation answers without a body. */
  output?: string;
  errors: string[];
  paginated?: PaginatedTrait;
  labels: string[];
  query: Record<string, QueryBinding>;
  headers: Record<string, string>;
  hasBody: boolean;
  responseCode?: string;
}

export interface ServiceView {
  /** `Threads` */
  className: string;
  /** `threads` */
  namespace: string;
  documentation?: string;
  operations: OperationView[];
}

export interface ErrorView {
  name: string;
  code: string;
  statuses: number[];
  retryable?: "transient" | "throttling";
  details: Member[];
}

export interface Sdk {
  model: Model;
  services: ServiceView[];
  operations: OperationView[];
  errors: ErrorView[];
  commonErrors: string[];
  events: Array<{ type: string; id: string }>;
}

export function analyze(model: Model): Sdk {
  const services: ServiceView[] = [];
  const errors = new Map<string, ErrorView>();
  const namesById = new Map<string, string>();

  // Each Smithy error shape has one status, but the clients dispatch by code.
  function errorNames(refs: Member[] = []) {
    const names = refs.map(({ target }) => {
      const known = namesById.get(target);
      if (known) return known;
      const error = errorView(model, target);
      namesById.set(target, error.name);
      const existing = errors.get(error.name);
      if (existing) {
        if (existing.code !== error.code || existing.retryable !== error.retryable) {
          throw new Error(`Incompatible error definitions for ${error.name}`);
        }
        existing.statuses = [...new Set([...existing.statuses, ...error.statuses])];
        existing.details.push(...error.details);
      } else {
        errors.set(error.name, error);
      }
      return error.name;
    });
    return [...new Set(names)];
  }

  let commonErrors: string[] | undefined;

  for (const shape of Object.values(model.shapes)) {
    if (shape.type !== "service") continue;
    const service = shape as ServiceShape;
    const namespace = service.traits[Trait.namespace] as string;
    const common = errorNames(service.errors);
    if (commonErrors && commonErrors.join() !== common.join()) {
      throw new Error("Every service must declare the same common errors");
    }
    commonErrors = common;

    const operations = service.operations.map((reference) =>
      operationView(model, reference.target, errorNames),
    );
    services.push({
      className: pascalCase(namespace),
      namespace,
      documentation: service.traits[Trait.documentation] as string | undefined,
      operations,
    });
  }

  const events = Object.entries(model.shapes)
    .filter(([, shape]) => shape.traits?.[Trait.webhookEvent] !== undefined)
    .map(([id, shape]) => ({ type: shape.traits![Trait.webhookEvent] as string, id }));

  return {
    model,
    services,
    operations: services.flatMap((service) => service.operations),
    errors: [...errors.values()],
    commonErrors: commonErrors ?? [],
    events,
  };
}

function operationView(
  model: Model,
  id: string,
  errorNames: (refs?: Member[]) => string[],
): OperationView {
  const shape = model.shapes[id] as OperationShape;
  const inputShape = model.shapes[shape.input.target];
  if (inputShape?.type !== "structure") throw new Error(`${id}: the input must be a structure`);

  const labels: string[] = [];
  const query: Record<string, QueryBinding> = {};
  const headers: Record<string, string> = {};
  let hasBody = false;
  for (const [name, member] of Object.entries(inputShape.members)) {
    const traits = member.traits ?? {};
    if (Trait.httpLabel in traits) labels.push(name);
    else if (Trait.httpQuery in traits) {
      query[name] = {
        name: traits[Trait.httpQuery] as string,
        style: traits[Trait.queryStyle] === "deepObject" ? "deepObject" : "form",
      };
    } else if (Trait.httpHeader in traits) headers[name] = traits[Trait.httpHeader] as string;
    else hasBody = true;
  }

  const output = isPrelude(shape.output.target) ? undefined : shape.output.target;
  const outputShape = output ? model.shapes[output] : undefined;
  const responseCode =
    outputShape?.type === "structure"
      ? Object.entries(outputShape.members).find(
          ([, member]) => member.traits && Trait.httpResponseCode in member.traits,
        )?.[0]
      : undefined;

  const name = shapeName(id);
  return {
    name,
    key: camelCase(name),
    method: shape.traits[Trait.operationName] as string,
    operationId: shape.traits[Trait.operationId] as string,
    http: shape.traits[Trait.http] as HttpTrait,
    documentation: shape.traits[Trait.documentation] as string | undefined,
    input: shape.input.target,
    inputShape,
    output,
    errors: errorNames(shape.errors),
    paginated: shape.traits[Trait.paginated] as PaginatedTrait | undefined,
    labels,
    query,
    headers,
    hasBody,
    responseCode,
  };
}

function errorView(model: Model, id: string): ErrorView {
  const shape = model.shapes[id];
  const traits = shape?.traits ?? {};
  const matchers = traits[Trait.errorMatchers] as ErrorMatcher[] | undefined;
  if (shape?.type !== "structure" || !matchers?.[0]) {
    throw new Error(`${id} is not an error shape`);
  }
  const retryable = traits[Trait.retryable] as { throttling?: boolean } | undefined;
  return {
    name: pascalCase(matchers[0].code),
    code: matchers[0].code,
    statuses: [traits[Trait.httpError] as number],
    retryable: retryable ? (retryable.throttling ? "throttling" : "transient") : undefined,
    // errorEnvelope normalizes an absent details field to null.
    details: [shape.members.details ?? { target: Prelude.Unit }],
  };
}

/** Lists, maps, literals and constants are written inline where they are used; the rest get a name. */
export function isNamed(shape: Shape): boolean {
  switch (shape.type) {
    case "structure":
      return !isError(shape);
    case "union":
      return true;
    case "enum":
      return Object.keys(shape.members).length > 1;
    case "list":
    case "map":
    case "operation":
    case "service":
      return false;
    default:
      return shape.traits?.[Trait.constant] === undefined;
  }
}

/** An error body is not a type of its own: each client has a class for it. */
export const isError = (shape: Shape) => Trait.error in (shape.traits ?? {});

export const enumValues = (shape: Extract<Shape, { type: "enum" }>): string[] =>
  Object.values(shape.members).map((member) => member.traits![Trait.enumValue] as string);

export const isRequired = (member: Member) => Trait.required in (member.traits ?? {});

export const isNullable = (member: Member) => Trait.nullable in (member.traits ?? {});

export const documentationOf = (holder: { traits?: Record<string, unknown> }) =>
  holder.traits?.[Trait.documentation] as string | undefined;
