import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { HttpError, RegistryService, pageSize } from '../src/service.ts'
import type { CollectionPayload } from '../src/templates.ts'
import { ADMIN, ALICE, BOB, FakeLedger, ID, hash } from './fake-ledger.ts'

const NOW = new Date('2026-12-03T12:00:00Z')

function world() {
  const ledger = new FakeLedger()
  ledger.setup()
  const service = new RegistryService(ledger, ADMIN, { now: () => NOW, cacheMs: 0 })
  return { ledger, service }
}

const rejectsWith = (p: Promise<unknown>, status: number, text?: RegExp) =>
  assert.rejects(p, (err: unknown) => {
    assert.ok(err instanceof HttpError, `expected HttpError, got ${err}`)
    assert.equal(err.status, status)
    if (text) assert.match(err.message, text)
    return true
  })

const transferArgs = (over: Record<string, unknown> = {}, instrument = { admin: ADMIN, id: 'col-1' }) => ({
  choiceArguments: {
    expectedAdmin: ADMIN,
    transfer: {
      sender: ALICE,
      receiver: BOB,
      amount: '1.0',
      instrumentId: instrument,
      requestedAt: NOW.toISOString(),
      executeBefore: NOW.toISOString(),
      inputHoldingCids: ['00x'],
      meta: { values: {} },
    },
    extraArgs: { context: {}, meta: {} },
    ...over,
  },
})

describe('token metadata API', () => {
  it('describes the registry', () => {
    const { service } = world()
    const info = service.info()
    assert.equal(info.adminId, ADMIN)
    assert.equal(info.supportedApis['splice-api-token-transfer-instruction-v1'], 1)
    assert.equal(info.supportedApis['splice-api-token-metadata-v1'], 1)
  })

  it('lists collections as instruments in id order, with live supply', async () => {
    const { ledger, service } = world()
    ledger.collection('col-10')
    ledger.collection('col-2')
    ledger.collection('col-1')
    ledger.nft('col-1', '1')
    ledger.nft('col-1', '2', BOB)
    ledger.nft('col-1', '3', ALICE, { expiresAt: NOW.toISOString(), context: 'offered' })
    ledger.nft('col-2', '1')

    const page1 = await service.listInstruments(2)
    assert.deepEqual(page1.instruments.map((i) => i.id), ['col-1', 'col-2'])
    assert.equal(page1.nextPageToken, 'col-2')
    assert.equal(page1.instruments[0].totalSupply, '3')
    assert.equal(page1.instruments[0].decimals, 0)
    assert.equal(page1.instruments[0].totalSupplyAsOf, NOW.toISOString())
    assert.equal(page1.instruments[1].totalSupply, '1')

    const page2 = await service.listInstruments(2, 'col-2')
    assert.deepEqual(page2.instruments.map((i) => i.id), ['col-10'])
    assert.equal(page2.nextPageToken, undefined)
    assert.equal(page2.instruments[0].totalSupply, '0')

    await rejectsWith(service.listInstruments(2, 'col-99'), 400, /pageToken/)
  })

  it('looks up one instrument', async () => {
    const { ledger, service } = world()
    ledger.collection('col-1')
    const i = await service.instrument('col-1')
    assert.equal(i.symbol, 'COL-1')
    assert.equal(i.name, 'Name col-1')
    await rejectsWith(service.instrument('col-2'), 404)
  })

  it('ignores contracts of other admins', async () => {
    const { ledger, service } = world()
    ledger.collection('col-1')
    const theirs = ledger.contracts.at(-1)!.payload as CollectionPayload
    ledger.add<CollectionPayload>(ID.Collection, { ...theirs, admin: 'other::1220dd', collectionId: 'col-7' })
    const list = await service.listInstruments(25)
    assert.deepEqual(list.instruments.map((i) => i.id), ['col-1'])
  })
})

describe('transfer factory', () => {
  it('returns the registry factory, disclosed, for an offer', async () => {
    const { ledger, service } = world()
    ledger.collection('col-1')
    const r = await service.transferFactory(transferArgs())
    const registry = ledger.contracts.find((c) => c.templateId === ID.Registry)!
    assert.equal(r.factoryId, registry.contractId)
    assert.equal(r.transferKind, 'offer')
    assert.deepEqual(r.choiceContext.choiceContextData, { values: {} })
    assert.equal(r.choiceContext.disclosedContracts.length, 1)
    assert.equal(r.choiceContext.disclosedContracts[0].createdEventBlob, `blob-${registry.contractId}`)
  })

  it('calls a transfer to oneself a self-transfer', async () => {
    const { ledger, service } = world()
    ledger.collection('col-1')
    const args = transferArgs()
    ;(args.choiceArguments.transfer as { receiver: string }).receiver = ALICE
    assert.equal((await service.transferFactory(args)).transferKind, 'self')
  })

  it('refuses requests it cannot serve', async () => {
    const { ledger, service } = world()
    ledger.collection('col-1')
    await rejectsWith(service.transferFactory({}), 400, /choiceArguments/)
    await rejectsWith(service.transferFactory({ choiceArguments: { transfer: {} } }), 400, /instrumentId/)
    await rejectsWith(service.transferFactory(transferArgs({ expectedAdmin: 'other::1' })), 400, /expectedAdmin/)
    await rejectsWith(service.transferFactory(transferArgs({}, { admin: 'other::1', id: 'col-1' })), 404)
    await rejectsWith(service.transferFactory(transferArgs({}, { admin: ADMIN, id: 'col-9' })), 404)
  })

  it('reports a registry that is not set up', async () => {
    const ledger = new FakeLedger()
    ledger.collection('col-1')
    const service = new RegistryService(ledger, ADMIN, { cacheMs: 0 })
    await rejectsWith(service.transferFactory(transferArgs()), 503)
    await rejectsWith(service.directory(), 503)
  })
})

describe('transfer offer choice contexts', () => {
  it('discloses the locked NFTs', async () => {
    const { ledger, service } = world()
    ledger.collection('col-1')
    const lock = { expiresAt: NOW.toISOString(), context: 'offered' }
    const a = ledger.nft('col-1', '1', ALICE, lock)
    const b = ledger.nft('col-1', '2', ALICE, lock)
    const offer = ledger.add(ID.Offer, { admin: ADMIN, transfer: {}, lockedNftCids: [a, b], nfts: [] })
    for (const action of ['accept', 'reject', 'withdraw'] as const) {
      const ctx = await service.transferChoiceContext(offer, action)
      assert.deepEqual(ctx.choiceContextData, { values: {} })
      assert.deepEqual(ctx.disclosedContracts.map((d) => d.contractId), [a, b])
      assert.ok(ctx.disclosedContracts.every((d) => d.createdEventBlob.startsWith('blob-')))
    }
  })

  it('answers 404 for anything but an open offer', async () => {
    const { ledger, service } = world()
    ledger.collection('col-1')
    const nft = ledger.nft('col-1', '1')
    await rejectsWith(service.transferChoiceContext('00nope', 'accept'), 404)
    await rejectsWith(service.transferChoiceContext(nft, 'accept'), 404)
    const offer = ledger.add(ID.Offer, { admin: ADMIN, transfer: {}, lockedNftCids: [nft], nfts: [] })
    ledger.archive(offer)
    await rejectsWith(service.transferChoiceContext(offer, 'accept'), 404)
  })

  it('asks for a retry when the offer and its NFTs disagree', async () => {
    const { ledger, service } = world()
    const offer = ledger.add(ID.Offer, { admin: ADMIN, transfer: {}, lockedNftCids: ['00gone'], nfts: [] })
    await rejectsWith(service.transferChoiceContext(offer, 'accept'), 409)
  })
})

describe('own API', () => {
  it('hands out the directory with its disclosure', async () => {
    const { ledger, service } = world()
    const d = await service.directory()
    const dir = ledger.contracts.find((c) => c.templateId === ID.Directory)!
    assert.equal(d.contractId, dir.contractId)
    assert.equal(d.nextCollectionId, 'col-4')
    assert.equal(d.creationOpen, true)
    assert.equal(d.disclosedContract.createdEventBlob, `blob-${dir.contractId}`)
  })

  it('lists collections with their public terms', async () => {
    const { ledger, service } = world()
    ledger.collection('col-1', { minted: '2', maxSupply: null })
    ledger.nft('col-1', '1')
    const page = await service.listCollections(25)
    assert.equal(page.items.length, 1)
    const c = page.items[0]
    assert.equal(c.id, 'col-1')
    assert.equal(c.royaltyBps, 500)
    assert.equal(c.maxSupply, null)
    assert.equal(c.minted, 2)
    assert.equal(c.supply, 1)
    assert.equal(c.creator, ALICE)
    assert.equal(c.coverSha256, hash('c'))
    assert.deepEqual(await service.collection('col-1'), c)
    await rejectsWith(service.collection('col-2'), 404)
  })

  it('lists the pieces of a collection without owners or contract ids', async () => {
    const { ledger, service } = world()
    ledger.collection('col-1')
    const ids = [ledger.nft('col-1', '10', BOB), ledger.nft('col-1', '2'), ledger.nft('col-1', '1')]
    ledger.nft('col-2', '1')
    const page = await service.listTokens('col-1', 2)
    assert.deepEqual(page.items.map((t) => t.tokenId), ['1', '2'])
    assert.equal(page.nextPageToken, '2')
    const rest = await service.listTokens('col-1', 2, '2')
    assert.deepEqual(rest.items.map((t) => t.tokenId), ['10'])
    const text = JSON.stringify([page, rest])
    for (const secret of [ALICE, BOB, ...ids]) assert.ok(!text.includes(secret), `leaked ${secret}`)
    assert.equal(page.items[0].metadataUri, null)
    await rejectsWith(service.listTokens('col-9', 2), 404)
  })

  it('validates page sizes', () => {
    assert.equal(pageSize(null), 25)
    assert.equal(pageSize('100'), 100)
    for (const bad of ['0', '101', '2.5', 'x', '-1']) assert.throws(() => pageSize(bad), HttpError)
  })
})
