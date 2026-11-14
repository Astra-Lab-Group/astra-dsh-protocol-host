/**
 * Durable `(protocol, externalId) → sessionId` mapping.
 *
 * One JSON file, atomic replace-on-write. The host owns this state; adapters
 * must never keep a second copy (two sources of truth are the failure mode
 * this exists to prevent).
 */

import { readFileSync } from 'node:fs'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { MappingRecord } from './types.ts'

export interface MappingStoreOptions {
  /** Absolute path of the backing JSON file; parent directories are created. */
  readonly file: string
}

export class MappingStore {
  readonly #file: string
  #records = new Map<string, MappingRecord>()

  private constructor(file: string, records: MappingRecord[]) {
    this.#file = file
    for (const record of records) this.#records.set(keyOf(record.protocol, record.externalId), record)
  }

  /** Load the store from disk; a missing file starts empty. */
  static async load(options: MappingStoreOptions): Promise<MappingStore> {
    let records: MappingRecord[] = []
    try {
      records = JSON.parse(await readFile(options.file, 'utf8')) as MappingRecord[]
    } catch (error) {
      if (!isNotFoundError(error)) throw error
    }
    return new MappingStore(options.file, records)
  }

  /** Synchronous variant for cordis service constructors; same semantics. */
  static loadSync(options: MappingStoreOptions): MappingStore {
    let records: MappingRecord[] = []
    try {
      records = JSON.parse(readFileSync(options.file, 'utf8')) as MappingRecord[]
    } catch (error) {
      if (!isNotFoundError(error)) throw error
    }
    return new MappingStore(options.file, records)
  }

  get(protocol: string, externalId: string): MappingRecord | undefined {
    return this.#records.get(keyOf(protocol, externalId))
  }

  list(protocol?: string): MappingRecord[] {
    return [...this.#records.values()].filter(record => protocol === undefined || record.protocol === protocol)
  }

  /** Insert or replace a record and persist atomically. */
  async put(record: MappingRecord): Promise<void> {
    this.#records.set(keyOf(record.protocol, record.externalId), record)
    await this.#flush()
  }

  /** Drop a record and persist atomically. Returns whether it existed. */
  async delete(protocol: string, externalId: string): Promise<boolean> {
    const k = keyOf(protocol, externalId)
    if (!this.#records.delete(k)) return false
    await this.#flush()
    return true
  }

  async #flush(): Promise<void> {
    try {
      await this.#writeAtomic()
    } catch (error) {
      // The backing directory may have been removed underneath a pending
      // flush; recreate it once and retry before giving up.
      if (!isNotFoundError(error)) throw error
      await this.#writeAtomic()
    }
  }

  async #writeAtomic(): Promise<void> {
    await mkdir(dirname(this.#file), { recursive: true })
    const tmp = `${this.#file}.tmp-${process.pid}-${Date.now()}`
    await writeFile(tmp, JSON.stringify([...this.#records.values()], null, 2), 'utf8')
    await rename(tmp, this.#file)
  }
}

function keyOf(protocol: string, externalId: string): string {
  return `${protocol}\u0000${externalId}`
}

function isNotFoundError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as NodeJS.ErrnoException).code === 'ENOENT'
}

