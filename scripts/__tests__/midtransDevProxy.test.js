import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  loadLocalMidtransConfig,
  mapMidtransStatus,
  parseKeyValueFile
} from '../midtransDevProxy.js'

const tempDirs = []

function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relaypos-midtrans-dev-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('midtransDevProxy', () => {
  it('parseKeyValueFile parses Midtrans key file lines cleanly', () => {
    const parsed = parseKeyValueFile(`
      # comment
      SIGNATURE_KEY = "SB-Mid-server-TEST"
      CLIENT_KEY = 'SB-Mid-client-TEST'
      MIDTRANS_ENV = sandbox
    `)

    expect(parsed).toEqual({
      SIGNATURE_KEY: 'SB-Mid-server-TEST',
      CLIENT_KEY: 'SB-Mid-client-TEST',
      MIDTRANS_ENV: 'sandbox'
    })
  })

  it('loadLocalMidtransConfig reads MIDTRANS KEY.txt, prefers env overrides, and blocks production in dev', () => {
    const dir = makeTempDir()
    fs.writeFileSync(
      path.join(dir, 'MIDTRANS KEY.txt'),
      'SIGNATURE_KEY = Mid-server-file\nCLIENT_KEY = Mid-client-file\nMIDTRANS_ENV = sandbox\n',
      'utf-8'
    )

    const fromFile = loadLocalMidtransConfig(dir, {})
    expect(fromFile).toEqual({
      configured: true,
      serverKey: 'Mid-server-file',
      clientKey: 'Mid-client-file',
      env: 'sandbox'
    })

    fs.writeFileSync(
      path.join(dir, 'MIDTRANS KEY.txt'),
      'SIGNATURE_KEY = Mid-server-old\nSERVER_KEY = SB-Mid-server-active\nCLIENT_KEY = Mid-client-file\nMIDTRANS_ENV = sandbox\n',
      'utf-8'
    )
    const preferredServerKey = loadLocalMidtransConfig(dir, {})
    expect(preferredServerKey.serverKey).toBe('SB-Mid-server-active')

    const withOverride = loadLocalMidtransConfig(dir, {
      MIDTRANS_SERVER_KEY: 'SB-Mid-server-env-override'
    })
    expect(withOverride.configured).toBe(true)
    expect(withOverride.serverKey).toBe('SB-Mid-server-env-override')

    const blockedProd = loadLocalMidtransConfig(dir, {
      MIDTRANS_ENV: 'production'
    })
    expect(blockedProd).toEqual({
      configured: false,
      reason: 'PRODUCTION_BLOCKED_IN_DEV',
      env: 'production',
      serverKey: '',
      clientKey: ''
    })
  })

  it('mapMidtransStatus maps Midtrans transaction and fraud statuses consistently', () => {
    expect(mapMidtransStatus('settlement', 'accept')).toBe('PAID')
    expect(mapMidtransStatus('capture', 'accept')).toBe('PAID')
    expect(mapMidtransStatus('capture', 'challenge')).toBe('PENDING')
    expect(mapMidtransStatus('capture', 'deny')).toBe('FAILED')
    expect(mapMidtransStatus('pending', '')).toBe('PENDING')
    expect(mapMidtransStatus('expire', '')).toBe('EXPIRED')
    expect(mapMidtransStatus('refund', '')).toBe('REFUNDED')
    expect(mapMidtransStatus('chargeback', '')).toBe('REFUNDED')
    expect(mapMidtransStatus('deny', '')).toBe('FAILED')
    expect(mapMidtransStatus('cancel', '')).toBe('FAILED')
  })
})
