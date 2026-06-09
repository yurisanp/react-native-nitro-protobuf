// A small, validated fluent DSL for authoring proto3 `.proto` documents from TypeScript.
//
// It produces standard proto3 source text (use it with `protoc` / the codegen script). The goal
// is ergonomics + early validation (duplicate field numbers, missing zero enum value, etc.),
// not to replace `.proto` files — emit once, commit, and generate from the result.

/** The proto3 scalar field types. */
export type ScalarType =
  | 'double' | 'float'
  | 'int32' | 'int64' | 'uint32' | 'uint64'
  | 'sint32' | 'sint64' | 'fixed32' | 'fixed64' | 'sfixed32' | 'sfixed64'
  | 'bool' | 'string' | 'bytes'

/** A field type: a scalar, or the (possibly qualified) name of a message/enum. */
export type FieldType = ScalarType | (string & {})

const VALID_KEY_TYPES = new Set<string>([
  'int32', 'int64', 'uint32', 'uint64', 'sint32', 'sint64',
  'fixed32', 'fixed64', 'sfixed32', 'sfixed64', 'bool', 'string',
])

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/
const TYPE_REF = /^\.?[A-Za-z_][A-Za-z0-9_.]*$/

function assertIdent(name: string, what: string): void {
  if (!IDENT.test(name)) throw new Error(`Invalid ${what} name: "${name}"`)
}

function assertFieldNumber(number: number, name: string): void {
  if (!Number.isInteger(number) || number < 1 || number > 536870911) {
    throw new Error(`Field "${name}" has an invalid field number: ${number} (must be 1..536870911)`)
  }
  // 19000-19999 is reserved by protobuf itself.
  if (number >= 19000 && number <= 19999) {
    throw new Error(`Field "${name}" uses a reserved field number: ${number} (19000-19999)`)
  }
}

interface FieldNode {
  kind: 'single' | 'repeated' | 'optional'
  type: string
  name: string
  number: number
}
interface MapNode { keyType: string; valueType: string; name: string; number: number }
interface OneofNode { name: string; fields: { type: string; name: string; number: number }[] }
interface EnumNode { name: string; values: { name: string; number: number }[] }
interface MessageNode {
  name: string
  fields: FieldNode[]
  maps: MapNode[]
  oneofs: OneofNode[]
  messages: MessageNode[]
  enums: EnumNode[]
  reserved: number[]
}

/** Builds a single oneof block. */
export class OneofBuilder {
  constructor(private readonly node: OneofNode, private readonly seen: Set<number>) {}

  field(type: FieldType, name: string, number: number): this {
    assertIdent(name, 'field')
    assertFieldNumber(number, name)
    if (!TYPE_REF.test(type)) throw new Error(`Field "${name}" has an invalid type: "${type}"`)
    if (this.seen.has(number)) throw new Error(`Duplicate field number ${number} (field "${name}")`)
    this.seen.add(number)
    this.node.fields.push({ type, name, number })
    return this
  }
}

/** Builds a message body. */
export class MessageBuilder {
  /** @internal */ readonly node: MessageNode
  private readonly seen = new Set<number>()

  constructor(name: string) {
    assertIdent(name, 'message')
    this.node = { name, fields: [], maps: [], oneofs: [], messages: [], enums: [], reserved: [] }
  }

  private use(number: number, name: string): void {
    assertFieldNumber(number, name)
    if (this.seen.has(number)) throw new Error(`Duplicate field number ${number} (field "${name}")`)
    this.seen.add(number)
  }

  /** A singular field, e.g. `field('string', 'name', 1)`. */
  field(type: FieldType, name: string, number: number): this {
    assertIdent(name, 'field')
    if (!TYPE_REF.test(type)) throw new Error(`Field "${name}" has an invalid type: "${type}"`)
    this.use(number, name)
    this.node.fields.push({ kind: 'single', type, name, number })
    return this
  }

  /** An explicitly-present singular field (`optional` in proto3). */
  optional(type: FieldType, name: string, number: number): this {
    this.field(type, name, number)
    this.node.fields[this.node.fields.length - 1]!.kind = 'optional'
    return this
  }

  /** A `repeated` field. */
  repeated(type: FieldType, name: string, number: number): this {
    this.field(type, name, number)
    this.node.fields[this.node.fields.length - 1]!.kind = 'repeated'
    return this
  }

  /** A `map<key, value>` field. */
  map(keyType: ScalarType, valueType: FieldType, name: string, number: number): this {
    assertIdent(name, 'field')
    if (!VALID_KEY_TYPES.has(keyType)) throw new Error(`Invalid map key type "${keyType}" for "${name}"`)
    if (!TYPE_REF.test(valueType)) throw new Error(`Invalid map value type "${valueType}" for "${name}"`)
    this.use(number, name)
    this.node.maps.push({ keyType, valueType, name, number })
    return this
  }

  /** A `oneof` group. */
  oneof(name: string, build: (o: OneofBuilder) => void): this {
    assertIdent(name, 'oneof')
    const node: OneofNode = { name, fields: [] }
    build(new OneofBuilder(node, this.seen))
    this.node.oneofs.push(node)
    return this
  }

  /** A nested message. */
  message(name: string, build: (m: MessageBuilder) => void): this {
    const nested = new MessageBuilder(name)
    build(nested)
    this.node.messages.push(nested.node)
    return this
  }

  /** A nested enum. */
  enum(name: string, build: (e: EnumBuilder) => void): this {
    const nested = new EnumBuilder(name)
    build(nested)
    this.node.enums.push(nested.node)
    return this
  }

  /** Reserve field numbers so they cannot be reused. */
  reserved(...numbers: number[]): this {
    this.node.reserved.push(...numbers)
    return this
  }
}

/** Builds a proto3 enum. */
export class EnumBuilder {
  /** @internal */ readonly node: EnumNode
  private readonly seen = new Set<number>()

  constructor(name: string) {
    assertIdent(name, 'enum')
    this.node = { name, values: [] }
  }

  value(name: string, number: number): this {
    assertIdent(name, 'enum value')
    if (!Number.isInteger(number)) throw new Error(`Enum value "${name}" must be an integer`)
    if (this.seen.has(number)) throw new Error(`Duplicate enum number ${number} (value "${name}")`)
    this.seen.add(number)
    this.node.values.push({ name, number })
    return this
  }
}

/** Builds a proto3 file. */
export class ProtoFileBuilder {
  private readonly imports: string[] = []
  private readonly messages: MessageNode[] = []
  private readonly enums: EnumNode[] = []

  constructor(private readonly packageName?: string) {
    if (packageName !== undefined) {
      for (const part of packageName.split('.')) assertIdent(part, 'package')
    }
  }

  /** Add an `import "path";`. Duplicate imports are de-duplicated. */
  import(path: string): this {
    if (!this.imports.includes(path)) this.imports.push(path)
    return this
  }

  /** Add a top-level message. */
  message(name: string, build: (m: MessageBuilder) => void): this {
    const m = new MessageBuilder(name)
    build(m)
    this.messages.push(m.node)
    return this
  }

  /** Add a top-level enum. */
  enum(name: string, build: (e: EnumBuilder) => void): this {
    const e = new EnumBuilder(name)
    build(e)
    this.enums.push(e.node)
    return this
  }

  /** Render the proto3 source text. */
  toString(): string {
    const lines: string[] = ['syntax = "proto3";', '']
    if (this.packageName) lines.push(`package ${this.packageName};`, '')
    if (this.imports.length > 0) {
      for (const path of this.imports) lines.push(`import "${path}";`)
      lines.push('')
    }
    for (const e of this.enums) lines.push(...renderEnum(e, 0), '')
    for (const m of this.messages) lines.push(...renderMessage(m, 0), '')
    return lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n'
  }

  /** Alias for {@link toString}. */
  build(): string {
    return this.toString()
  }
}

function indent(depth: number): string {
  return '  '.repeat(depth)
}

function renderEnum(node: EnumNode, depth: number): string[] {
  if (node.values.length === 0 || node.values[0]!.number !== 0) {
    throw new Error(`proto3 enum "${node.name}" must define its first value as 0 (the default)`)
  }
  const pad = indent(depth)
  const out = [`${pad}enum ${node.name} {`]
  for (const v of node.values) out.push(`${pad}  ${v.name} = ${v.number};`)
  out.push(`${pad}}`)
  return out
}

function renderMessage(node: MessageNode, depth: number): string[] {
  const pad = indent(depth)
  const inner = indent(depth + 1)
  const out = [`${pad}message ${node.name} {`]

  if (node.reserved.length > 0) {
    out.push(`${inner}reserved ${[...node.reserved].sort((a, b) => a - b).join(', ')};`)
  }
  for (const e of node.enums) out.push(...renderEnum(e, depth + 1))
  for (const m of node.messages) out.push(...renderMessage(m, depth + 1))

  for (const f of node.fields) {
    const prefix = f.kind === 'repeated' ? 'repeated ' : f.kind === 'optional' ? 'optional ' : ''
    out.push(`${inner}${prefix}${f.type} ${f.name} = ${f.number};`)
  }
  for (const m of node.maps) {
    out.push(`${inner}map<${m.keyType}, ${m.valueType}> ${m.name} = ${m.number};`)
  }
  for (const o of node.oneofs) {
    out.push(`${inner}oneof ${o.name} {`)
    for (const f of o.fields) out.push(`${inner}  ${f.type} ${f.name} = ${f.number};`)
    out.push(`${inner}}`)
  }

  out.push(`${pad}}`)
  return out
}

/**
 * Create a proto3 file builder.
 *
 * @example
 * ```ts
 * const proto = protoFile('chat')
 *   .import('google/protobuf/timestamp.proto')
 *   .enum('Status', (e) => e.value('UNKNOWN', 0).value('ONLINE', 1))
 *   .message('Message', (m) => m
 *     .field('string', 'id', 1)
 *     .field('string', 'text', 2)
 *     .field('google.protobuf.Timestamp', 'sent_at', 3))
 *   .toString()
 * ```
 */
export function protoFile(packageName?: string): ProtoFileBuilder {
  return new ProtoFileBuilder(packageName)
}
