import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { protoFile } from '../builder'

function hasProtoc(): boolean {
  try {
    execFileSync('protoc', ['--version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

describe('protoFile', () => {
  it('renders a complete proto3 document', () => {
    const text = protoFile('chat')
      .import('google/protobuf/timestamp.proto')
      .enum('Status', (e) => e.value('STATUS_UNKNOWN', 0).value('ONLINE', 1))
      .message('Message', (m) =>
        m
          .field('string', 'id', 1)
          .field('string', 'text', 2)
          .repeated('string', 'tags', 3)
          .map('string', 'string', 'metadata', 4)
          .field('google.protobuf.Timestamp', 'sent_at', 5)
          .oneof('body', (o) => o.field('string', 'note', 6).field('bytes', 'blob', 7))
      )
      .toString()

    expect(text).toContain('syntax = "proto3";')
    expect(text).toContain('package chat;')
    expect(text).toContain('import "google/protobuf/timestamp.proto";')
    expect(text).toContain('repeated string tags = 3;')
    expect(text).toContain('map<string, string> metadata = 4;')
    expect(text).toContain('oneof body {')
    expect(text).toMatch(/enum Status \{[\s\S]*STATUS_UNKNOWN = 0;/)
  })

  it('rejects duplicate field numbers', () => {
    expect(() =>
      protoFile('x').message('M', (m) => m.field('string', 'a', 1).field('int32', 'b', 1))
    ).toThrow(/Duplicate field number 1/)
  })

  it('rejects a oneof that collides with a message field number', () => {
    expect(() =>
      protoFile('x').message('M', (m) =>
        m.field('string', 'a', 1).oneof('o', (o) => o.field('string', 'b', 1))
      )
    ).toThrow(/Duplicate field number 1/)
  })

  it('requires the first proto3 enum value to be 0', () => {
    expect(() =>
      protoFile('x').enum('E', (e) => e.value('ONE', 1)).toString()
    ).toThrow(/must define its first value as 0/)
  })

  it('rejects reserved field numbers', () => {
    expect(() =>
      protoFile('x').message('M', (m) => m.field('string', 'a', 19000))
    ).toThrow(/reserved field number/)
  })

  const protoc = hasProtoc() ? it : it.skip
  protoc('emits output that protoc accepts', () => {
    const text = protoFile('gen.test')
      .enum('Kind', (e) => e.value('KIND_UNKNOWN', 0).value('A', 1))
      .message('Thing', (m) =>
        m
          .field('string', 'id', 1)
          .field('Kind', 'kind', 2)
          .repeated('int32', 'nums', 3)
          .map('string', 'int64', 'counts', 4)
      )
      .toString()

    const dir = mkdtempSync(join(tmpdir(), 'proto-builder-'))
    const file = join(dir, 'thing.proto')
    writeFileSync(file, text)
    // Throws (failing the test) if protoc rejects the generated document.
    execFileSync('protoc', [`--proto_path=${dir}`, `--descriptor_set_out=${join(dir, 'out.desc')}`, file])
  })
})
