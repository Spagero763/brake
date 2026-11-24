import { PublicKey } from '@solana/web3.js'
import { Buffer } from 'buffer'

export class Reader {
  private at = 0

  constructor(private readonly data: Buffer) {}

  seek(offset: number): this {
    this.at = offset
    return this
  }

  bytes(length: number): Buffer {
    const out = this.data.subarray(this.at, this.at + length)
    if (out.length !== length) throw new Error('account data is shorter than its layout')
    this.at += length
    return out
  }

  u8(): number {
    return this.bytes(1)[0]
  }

  bool(): boolean {
    return this.u8() !== 0
  }

  u16(): number {
    return this.bytes(2).readUInt16LE()
  }

  u32(): number {
    return this.bytes(4).readUInt32LE()
  }

  u64(): bigint {
    return this.bytes(8).readBigUInt64LE()
  }

  /** Unix seconds fit a number. */
  time(): number {
    return Number(this.bytes(8).readBigInt64LE())
  }

  i64(): bigint {
    return this.bytes(8).readBigInt64LE()
  }

  u128(): bigint {
    return this.u64() | (this.u64() << 64n)
  }

  i128(): bigint {
    return BigInt.asIntN(128, this.u128())
  }

  key(): PublicKey {
    return new PublicKey(this.bytes(32))
  }
}

export function u8(value: number): Buffer {
  return Buffer.from([value])
}

export function u16(value: number): Buffer {
  const out = Buffer.alloc(2)
  out.writeUInt16LE(value)
  return out
}

export function u32(value: number): Buffer {
  const out = Buffer.alloc(4)
  out.writeUInt32LE(value)
  return out
}

export function u64(value: bigint): Buffer {
  const out = Buffer.alloc(8)
  out.writeBigUInt64LE(value)
  return out
}

export function i64(value: bigint | number): Buffer {
  const out = Buffer.alloc(8)
  out.writeBigInt64LE(BigInt(value))
  return out
}

export function optionU64(value: bigint | null | undefined): Buffer {
  return value == null ? u8(0) : Buffer.concat([u8(1), u64(value)])
}
