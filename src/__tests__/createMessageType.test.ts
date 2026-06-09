import { createMessageType } from '../createMessageType'

// An internal shape whose canonical proto3-JSON form differs from the JS object,
// so we can prove the codec (ts-proto's toJSON/fromJSON) is actually applied.
interface Money {
  cents: number
}

const moneyCodec = {
  toJSON: (m: Money): unknown => ({ cents: String(m.cents) }), // int64 -> string
  fromJSON: (o: unknown): Money => ({ cents: Number((o as { cents: string }).cents) }),
}

describe('createMessageType', () => {
  const Money = createMessageType<Money>('pkg.Money', moneyCodec)

  it('round-trips through the codec and the native ArrayBuffer boundary', () => {
    const bytes = Money.encode({ cents: 1500 })
    expect(bytes).toBeInstanceOf(ArrayBuffer)
    expect(Money.decode(bytes)).toEqual({ cents: 1500 })
  })

  it('emits proto3-canonical JSON via the codec', () => {
    expect(Money.toJSON({ cents: 1500 })).toBe('{"cents":"1500"}')
    expect(Money.fromJSON('{"cents":"1500"}')).toEqual({ cents: 1500 })
  })

  it('supports async variants', async () => {
    const bytes = await Money.encodeAsync({ cents: 42 })
    expect(await Money.decodeAsync(bytes)).toEqual({ cents: 42 })
  })

  it('exposes the fully-qualified type name', () => {
    expect(Money.typeName).toBe('pkg.Money')
  })
})
