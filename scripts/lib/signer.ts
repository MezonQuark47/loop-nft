// An external party's signing key, kept by the caller the way a wallet keeps
// it: an Ed25519 key that never goes to the node.

import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto'
import type { PartySignature, SigningPublicKey } from '../../registry/src/ledger.ts'

// Canton's key fingerprint: SHA-256 over (hash purpose 12, big-endian) and the
// raw key bytes, as a multihash (0x12 0x20), in hex. It becomes the namespace
// of the party, the part after '::'.
const FINGERPRINT_PURPOSE = 12

export function fingerprintOf(rawPublicKey: Uint8Array): string {
  const purpose = Buffer.alloc(4)
  purpose.writeInt32BE(FINGERPRINT_PURPOSE)
  return `1220${createHash('sha256').update(purpose).update(rawPublicKey).digest('hex')}`
}

export class Ed25519Signer {
  /** DER SubjectPublicKeyInfo (RFC 8410): 12 header bytes and the 32 key bytes. */
  readonly spki: Buffer
  readonly rawPublicKey: Buffer
  readonly fingerprint: string
  private readonly privateKey: KeyObject

  private constructor(privateKey: KeyObject, publicKey: KeyObject) {
    this.privateKey = privateKey
    this.spki = publicKey.export({ type: 'spki', format: 'der' })
    if (this.spki.length !== 44) throw new Error('unexpected Ed25519 public key encoding')
    this.rawPublicKey = this.spki.subarray(12)
    this.fingerprint = fingerprintOf(this.rawPublicKey)
  }

  static generate(): Ed25519Signer {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519')
    return new Ed25519Signer(privateKey, publicKey)
  }

  get signingPublicKey(): SigningPublicKey {
    return {
      format: 'CRYPTO_KEY_FORMAT_DER_X509_SUBJECT_PUBLIC_KEY_INFO',
      keyData: this.spki.toString('base64'),
      keySpec: 'SIGNING_KEY_SPEC_EC_CURVE25519',
    }
  }

  sign(message: Uint8Array): PartySignature {
    return {
      format: 'SIGNATURE_FORMAT_CONCAT',
      signature: sign(null, message, this.privateKey).toString('base64'),
      signedBy: this.fingerprint,
      signingAlgorithmSpec: 'SIGNING_ALGORITHM_SPEC_ED25519',
    }
  }
}
