// Validates the native length-delimited decode algorithm (harness `decode-delimited`) against
// protobuf.js `encodeDelimited` (Google's writeDelimitedTo framing): asserts frame count,
// bytesConsumed, and that a buffer truncated mid-frame yields only the complete frames.
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import protobuf from 'protobufjs'

const here = dirname(fileURLToPath(import.meta.url))
const desc = join(here, 'sample.desc')
const harness = join(here, 'harness')

function assert(cond, msg) {
  if (!cond) {
    console.error('✗ FAIL:', msg)
    process.exit(1)
  }
  console.log('✓', msg)
}

function runDelimited(buffer) {
  const path = join(here, 'delimited_in.bin')
  writeFileSync(path, buffer)
  const out = execFileSync(harness, [desc, 'sample.Sample', 'decode-delimited', path]).toString()
  const lines = out.trimEnd().split('\n')
  const consumed = Number(lines.pop().replace('CONSUMED ', ''))
  const messages = lines.filter((l) => l.length > 0).map((l) => JSON.parse(l))
  return { messages, consumed }
}

const root = await protobuf.load(join(here, 'sample.proto'))
const Sample = root.lookupType('sample.Sample')

// Build a length-delimited stream of 4 messages.
const inputs = [
  { id: 1, name: 'one', nums: [1] },
  { id: 2, name: 'two', color: 2 },
  { id: 3, name: 'three', inner: { label: 'x', value: 9 } },
  { id: 4, name: 'four', big: '9007199254740993' },
]
const frames = inputs.map((o) => Buffer.from(Sample.encodeDelimited(Sample.fromObject(o)).finish()))
const stream = Buffer.concat(frames)

// 1. Full buffer -> all 4 messages, fully consumed.
const full = runDelimited(stream)
assert(full.messages.length === 4, `decodes all 4 delimited frames (got ${full.messages.length})`)
assert(full.consumed === stream.length, `consumes the whole buffer (${full.consumed}/${stream.length})`)
assert(full.messages[3].big === '9007199254740993', 'int64 in a framed message survives')
assert(full.messages[2].inner.value === 9, 'nested message in a framed message survives')

// 2. Truncated mid-last-frame -> only the first 3 complete frames, consumed up to frame 3.
const completeLen = frames[0].length + frames[1].length + frames[2].length
const truncated = stream.subarray(0, completeLen + 2) // 2 bytes into frame 4
const part = runDelimited(truncated)
assert(part.messages.length === 3, `truncated buffer yields only complete frames (got ${part.messages.length})`)
assert(part.consumed === completeLen, `stops at the last whole frame boundary (${part.consumed}/${completeLen})`)

// 3. Buffer with no complete frame -> nothing consumed (caller keeps the tail).
const tiny = stream.subarray(0, 1)
const none = runDelimited(tiny)
assert(none.messages.length === 0 && none.consumed === 0, 'no complete frame -> bytesConsumed = 0')

console.log('\nAll delimited cross-checks passed — native framing matches protobuf.js writeDelimited.')
