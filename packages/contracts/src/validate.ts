export interface IssuePathItem {
  key: string | number;
}

export interface ValidationIssue {
  path?: IssuePathItem[];
  message: string;
  expected?: string;
  received?: string;
}

export type SafeParseResult<T> =
  | { success: true; output: T; issues?: undefined }
  | { success: false; output?: undefined; issues: ValidationIssue[] };

export interface Schema<TIn = unknown, TOut = TIn> {
  readonly _in?: TIn;
  readonly _out?: TOut;
  _parse(input: unknown, path: IssuePathItem[]): SafeParseResult<TOut>;
}

export interface OptionalSchema<TIn = unknown, TOut = TIn, THasDefault extends boolean = boolean>
  extends Schema<TIn | undefined, THasDefault extends true ? TOut : TOut | undefined> {
  readonly _optional: true;
  readonly _hasDefault: THasDefault;
  readonly _default?: unknown;
}

export type InferInput<S extends Schema<any, any>> = S extends Schema<infer I, any> ? I : never;
export type InferOutput<S extends Schema<any, any>> = S extends Schema<any, infer O> ? O : never;

type OptionalInputKeys<S extends Record<string, Schema<any, any>>> = {
  [K in keyof S]: S[K] extends OptionalSchema<any, any, any> ? K : never;
}[keyof S];

type OptionalOutputKeys<S extends Record<string, Schema<any, any>>> = {
  [K in keyof S]: S[K] extends OptionalSchema<any, any, false> ? K : never;
}[keyof S];

type Prettify<T> = { [K in keyof T]: T[K] } & {};

type ObjectInput<S extends Record<string, Schema<any, any>>> = Prettify<
  { [K in Exclude<keyof S, OptionalInputKeys<S>>]: InferInput<S[K]> } & {
    [K in OptionalInputKeys<S>]?: InferInput<S[K]>;
  }
>;

type ObjectOutput<S extends Record<string, Schema<any, any>>> = Prettify<
  { [K in Exclude<keyof S, OptionalOutputKeys<S>>]: InferOutput<S[K]> } & {
    [K in OptionalOutputKeys<S>]?: InferOutput<S[K]>;
  }
>;

export type Action<TIn, TOut = TIn> = (
  value: TIn,
  path: IssuePathItem[],
) => { ok: true; value: TOut } | { ok: false; issue: ValidationIssue };

function cloneDefault(val: unknown): unknown {
  if (typeof val === "function") return (val as () => unknown)();
  if (Array.isArray(val)) return [...val];
  if (val && typeof val === "object") return { ...val };
  return val;
}

function fail(
  message: string,
  path: IssuePathItem[],
  expected?: string,
  received?: string,
): { success: false; issues: ValidationIssue[] } {
  return {
    success: false,
    issues: [{ path: path.length > 0 ? path.slice() : undefined, message, expected, received }],
  };
}

function make<TIn, TOut>(
  _parse: (input: unknown, path: IssuePathItem[]) => SafeParseResult<TOut>,
): Schema<TIn, TOut> {
  return { _parse };
}

export function string(message = "Expected string"): Schema<string> {
  return make((input, path) =>
    typeof input === "string"
      ? { success: true, output: input }
      : fail(message, path, "string", typeof input),
  );
}

export function number(message = "Expected number"): Schema<number> {
  return make((input, path) =>
    typeof input === "number" && Number.isFinite(input)
      ? { success: true, output: input }
      : fail(message, path, "number", typeof input),
  );
}

export function boolean(message = "Expected boolean"): Schema<boolean> {
  return make((input, path) =>
    typeof input === "boolean"
      ? { success: true, output: input }
      : fail(message, path, "boolean", typeof input),
  );
}

export function unknown(): Schema<unknown> {
  return make((input) => ({ success: true, output: input }));
}

export function literal<const T extends string | number | boolean>(
  value: T,
  message = `Expected ${JSON.stringify(value)}`,
): Schema<T> {
  return make((input, path) =>
    input === value ? { success: true, output: value } : fail(message, path, String(value)),
  );
}

export function picklist<const T extends readonly string[]>(
  options: T,
  message = `Expected one of: ${options.join(", ")}`,
): Schema<T[number]> {
  const set = new Set<string>(options);
  return make((input, path) =>
    typeof input === "string" && set.has(input)
      ? { success: true, output: input as T[number] }
      : fail(message, path, options.join(" | "), String(input)),
  );
}

export function union<const T extends readonly Schema<any, any>[]>(
  options: T,
  message = "Invalid union value",
): Schema<InferInput<T[number]>, InferOutput<T[number]>> {
  return make((input, path) => {
    for (const schema of options) {
      const res = schema._parse(input, path);
      if (res.success) return res;
    }
    return fail(message, path);
  });
}

export function array<S extends Schema<any, any>>(
  item: S,
  message = "Expected array",
): Schema<InferInput<S>[], InferOutput<S>[]> {
  return make((input, path) => {
    if (!Array.isArray(input)) return fail(message, path, "array", typeof input);
    const out: InferOutput<S>[] = [];
    for (let i = 0; i < input.length; i++) {
      path.push({ key: i });
      const res = item._parse(input[i], path);
      path.pop();
      if (!res.success) return res;
      out.push(res.output);
    }
    return { success: true, output: out };
  });
}

export function record<K extends Schema<string, string>, V extends Schema<any, any>>(
  keySchema: K,
  valueSchema: V,
  message = "Expected object",
): Schema<Record<InferInput<K>, InferInput<V>>, Record<InferOutput<K>, InferOutput<V>>> {
  return make((input, path) => {
    if (typeof input !== "object" || input === null || Array.isArray(input)) {
      return fail(message, path, "object", typeof input);
    }
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(input)) {
      path.push({ key: k });
      const kr = keySchema._parse(k, path);
      if (!kr.success) {
        path.pop();
        return kr;
      }
      const vr = valueSchema._parse(val, path);
      path.pop();
      if (!vr.success) return vr;
      if (kr.output === "__proto__") {
        Object.defineProperty(out, kr.output, {
          value: vr.output,
          enumerable: true,
          writable: true,
          configurable: true,
        });
      } else {
        out[kr.output] = vr.output;
      }
    }
    return { success: true, output: out as Record<InferOutput<K>, InferOutput<V>> };
  });
}

export function object<S extends Record<string, Schema<any, any>>>(
  shape: S,
  message = "Expected object",
): Schema<ObjectInput<S>, ObjectOutput<S>> {
  return make((input, path) => {
    if (typeof input !== "object" || input === null || Array.isArray(input)) {
      return fail(message, path, "object", typeof input);
    }
    const src = input as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [k, schema] of Object.entries(shape)) {
      const hasOwn = Object.hasOwn(src, k);
      const rawVal = hasOwn ? src[k] : undefined;
      const opt = schema as OptionalSchema<any, any, boolean>;
      if (rawVal === undefined && opt._optional) {
        if (opt._hasDefault) {
          out[k] = cloneDefault(opt._default);
        }
        continue;
      }
      path.push({ key: k });
      const res = schema._parse(rawVal, path);
      path.pop();
      if (!res.success) return res;
      if (res.output !== undefined || hasOwn) {
        out[k] = res.output;
      }
    }
    return { success: true, output: out as ObjectOutput<S> };
  });
}

export function optional<S extends Schema<any, any>>(
  schema: S,
): OptionalSchema<InferInput<S>, InferOutput<S>, false>;
export function optional<S extends Schema<any, any>>(
  schema: S,
  defaultValue: InferOutput<S> | (() => InferOutput<S>),
): OptionalSchema<InferInput<S>, InferOutput<S>, true>;
export function optional<S extends Schema<any, any>>(
  schema: S,
  ...rest: unknown[]
): OptionalSchema<InferInput<S>, InferOutput<S>, boolean> {
  const hasDefault = rest.length > 0;
  const defaultValue = rest[0];
  return {
    _optional: true,
    _hasDefault: hasDefault,
    _default: defaultValue,
    _parse(input, path) {
      if (input === undefined) {
        if (hasDefault) {
          return { success: true, output: cloneDefault(defaultValue) as InferOutput<S> };
        }
        return { success: true, output: undefined as InferOutput<S> };
      }
      return schema._parse(input, path);
    },
  };
}

export function nullable<S extends Schema<any, any>>(
  schema: S,
): Schema<InferInput<S> | null, InferOutput<S> | null> {
  return make((input, path) =>
    input === null ? { success: true, output: null } : schema._parse(input, path),
  );
}

type PipeStep<TIn, TOut> = Action<TIn, TOut> | Schema<TIn, TOut>;

export function pipe<A, B>(s: Schema<A, B>): Schema<A, B>;
export function pipe<A, B, C>(s: Schema<A, B>, a1: PipeStep<B, C>): Schema<A, C>;
export function pipe<A, B, C, D>(
  s: Schema<A, B>,
  a1: PipeStep<B, C>,
  a2: PipeStep<C, D>,
): Schema<A, D>;
export function pipe<A, B, C, D, E>(
  s: Schema<A, B>,
  a1: PipeStep<B, C>,
  a2: PipeStep<C, D>,
  a3: PipeStep<D, E>,
): Schema<A, E>;
export function pipe<A, B, C, D, E, F>(
  s: Schema<A, B>,
  a1: PipeStep<B, C>,
  a2: PipeStep<C, D>,
  a3: PipeStep<D, E>,
  a4: PipeStep<E, F>,
): Schema<A, F>;
export function pipe<A, B, C, D, E, F, G>(
  s: Schema<A, B>,
  a1: PipeStep<B, C>,
  a2: PipeStep<C, D>,
  a3: PipeStep<D, E>,
  a4: PipeStep<E, F>,
  a5: PipeStep<F, G>,
): Schema<A, G>;
export function pipe(s: Schema<any, any>, ...actions: PipeStep<any, any>[]): Schema<any, any> {
  return make((input, path) => {
    const base = s._parse(input, path);
    if (!base.success) return base;
    let current = base.output;
    for (const act of actions) {
      if (typeof act === "function") {
        const next = act(current, path);
        if (!next.ok) return { success: false, issues: [next.issue] };
        current = next.value;
      } else {
        const next = act._parse(current, path);
        if (!next.success) return next;
        current = next.output;
      }
    }
    return { success: true, output: current };
  });
}

function actionFail(message: string, path: IssuePathItem[]): { ok: false; issue: ValidationIssue } {
  return { ok: false, issue: { path: path.length > 0 ? path.slice() : undefined, message } };
}

export const trim = (): Action<string> => (val) => ({ ok: true, value: val.trim() });

export const minLength =
  <T extends string | readonly unknown[]>(
    n: number,
    message = `Minimum length is ${n}`,
  ): Action<T> =>
  (val, path) =>
    val.length >= n ? { ok: true, value: val } : actionFail(message, path);

export const maxLength =
  <T extends string | readonly unknown[]>(
    n: number,
    message = `Maximum length is ${n}`,
  ): Action<T> =>
  (val, path) =>
    val.length <= n ? { ok: true, value: val } : actionFail(message, path);

export const regex =
  (pattern: RegExp, message = "Invalid format"): Action<string> =>
  (val, path) =>
    pattern.test(val) ? { ok: true, value: val } : actionFail(message, path);

const EMAIL_RE = /^[\w+-]+(?:\.[\w+-]+)*@[\da-zA-Z]+(?:[.-][\da-zA-Z]+)*\.[a-zA-Z]{2,}$/;
export const email = (message = "Invalid email"): Action<string> => regex(EMAIL_RE, message);

export const url =
  (message = "Invalid URL"): Action<string> =>
  (val, path) => {
    try {
      const parsed = new URL(val);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return actionFail(message, path);
      }
      return { ok: true, value: val };
    } catch {
      return actionFail(message, path);
    }
  };

export const integer =
  (message = "Expected integer"): Action<number> =>
  (val, path) =>
    Number.isInteger(val) ? { ok: true, value: val } : actionFail(message, path);

export const minValue =
  (n: number, message = `Minimum value is ${n}`): Action<number> =>
  (val, path) =>
    val >= n ? { ok: true, value: val } : actionFail(message, path);

export const maxValue =
  (n: number, message = `Maximum value is ${n}`): Action<number> =>
  (val, path) =>
    val <= n ? { ok: true, value: val } : actionFail(message, path);

export const check =
  <T>(fn: (val: T) => boolean, message = "Validation failed"): Action<T> =>
  (val, path) =>
    fn(val) ? { ok: true, value: val } : actionFail(message, path);

export const transform =
  <TIn, TOut>(fn: (val: TIn) => TOut): Action<TIn, TOut> =>
  (val) => ({ ok: true, value: fn(val) });

export function safeParse<S extends Schema<any, any>>(
  schema: S,
  input: unknown,
): SafeParseResult<InferOutput<S>> {
  return schema._parse(input, []);
}

export function parse<S extends Schema<any, any>>(schema: S, input: unknown): InferOutput<S> {
  const res = schema._parse(input, []);
  if (!res.success) {
    throw new Error(res.issues[0]?.message ?? "Validation error");
  }
  return res.output;
}

export const v = {
  string,
  number,
  boolean,
  unknown,
  literal,
  picklist,
  union,
  array,
  record,
  object,
  optional,
  nullable,
  pipe,
  trim,
  minLength,
  maxLength,
  regex,
  email,
  url,
  integer,
  minValue,
  maxValue,
  check,
  transform,
  safeParse,
  parse,
};
