// Cross-validates the native dynamic codec (harness) against the reference protobuf.js:
//  - encodes the same logical message both ways and asserts byte-for-byte equality
//  - decodes the harness' bytes with protobuf.js and checks field values
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import protobuf from 'protobufjs'

const here = dirname(fileURLToPath(import.meta.url))
const desc = join(here, 'sample.desc')
const harness = join(here, 'harness')

const tsSeconds = Math.floor(Date.parse('2026-06-09T12:00:00Z') / 1000)

// proto3-canonical JSON (what createMessageType -> native receives)
const proto3Json = {
  id: 7,
  name: 'hello',
  big: '9007199254740993',
  blob: Buffer.from([0, 1, 2, 3]).toString('base64'),
  flag: true,
  nums: [1, 2, 3],
  color: 'GREEN',
  inner: { label: 'x', value: 42 },
  ts: '2026-06-09T12:00:00Z',
}

// The same logical message as a protobuf.js object
const pbjsObject = {
  id: 7,
  name: 'hello',
  big: '9007199254740993',
  blob: new Uint8Array([0, 1, 2, 3]),
  flag: true,
  nums: [1, 2, 3],
  color: 2,
  inner: { label: 'x', value: 42 },
  // Omit nanos: the canonical proto3 encoding drops zero-valued scalars, and so must this.
  ts: { seconds: tsSeconds },
}

function assert(cond, msg) {
  if (!cond) {
    console.error('✗ FAIL:', msg)
    process.exit(1)
  }
  console.log('✓', msg)
}

const root = await protobuf.load(join(here, 'sample.proto'))
const Sample = root.lookupType('sample.Sample')

// `fromObject` accepts a string for the int64 field (proto3-JSON style) and normalizes it.
const jsBytes = Buffer.from(Sample.encode(Sample.fromObject(pbjsObject)).finish())

// Native encode via harness
const jsonPath = join(here, 'input.json')
const cppBin = join(here, 'cpp_out.bin')
writeFileSync(jsonPath, JSON.stringify(proto3Json))
execFileSync(harness, [desc, 'sample.Sample', 'encode', jsonPath, cppBin])
const cppBytes = readFileSync(cppBin)

assert(
  cppBytes.equals(jsBytes),
  `native wire bytes == protobuf.js wire bytes (${cppBytes.length} bytes)`
)

// Decode the native bytes with protobuf.js and spot-check fields
const decoded = Sample.toObject(Sample.decode(jsBytes), { longs: String, bytes: Array, enums: Number })
assert(decoded.id === 7 && decoded.name === 'hello', 'protobuf.js decodes id/name')
assert(decoded.big === '9007199254740993', 'int64 survives as string')
assert(decoded.color === 2, 'enum GREEN == 2')
assert(decoded.inner.value === 42, 'nested message preserved')
assert(decoded.ts.seconds.toString() === String(tsSeconds), 'Timestamp WKT preserved')

// Decode the native bytes back to JSON via the harness (full native round-trip)
const harnessJson = JSON.parse(
  execFileSync(harness, [desc, 'sample.Sample', 'decode', cppBin]).toString()
)
assert(harnessJson.color === 'GREEN', 'native decode renders enum name')
assert(harnessJson.ts === '2026-06-09T12:00:00Z', 'native decode renders RFC3339 Timestamp')
assert(harnessJson.big === '9007199254740993', 'native decode renders int64 as string')

console.log('\nAll cross-checks passed — dynamic native codec matches protobuf.js.')
