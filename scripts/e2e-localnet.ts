// End-to-end run on LocalNet, doing what a wallet and the launchpad do:
// a creator opens a collection through the directory the registry API hands
// out, mints, and sends NFTs through the standard transfer factory; the
// receiver accepts or rejects with the choice context from the registry API.
//
// Usage (from the repo root, LocalNet up, daml built):
//   node scripts/e2e-localnet.ts

import { createHash } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { LOCALNET, authFrom } from '../registry/src/config.ts'
import { serve } from '../registry/src/http.ts'
import { JsonLedger, allCreatedOf, createdOf, type DamlCommand, type DisclosedContract } from '../registry/src/ledger.ts'
import { RegistryService } from '../registry/src/service.ts'
import { I, META_KEYS, T, type CollectionPayload, type NftPayload, type OfferPayload } from '../registry/src/templates.ts'
import { log, retry, setupLocalnet } from './localnet-setup.ts'

let failures = 0
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) log(`ok   ${label}`)
  else {
    failures++
    log(`FAIL ${label}`, detail ?? '')
  }
}

const exercise = (templateId: string, contractId: string, choice: string, choiceArgument: unknown): DamlCommand => ({
  ExerciseCommand: { templateId, contractId, choice, choiceArgument },
})

const sha256 = (data: string) => createHash('sha256').update(data).digest('hex')
const noExtra = { context: { values: {} }, meta: { values: {} } }

interface HoldingView {
  owner: string
  instrumentId: { admin: string; id: string }
  amount: string
  lock: unknown
  meta: { values: Record<string, string> }
}

async function main() {
  const { adminParty: admin } = await setupLocalnet()
  const auth = authFrom(process.env, 'localnet')

  // The registry API, in-process, reading as the registry admin.
  const provider = new JsonLedger(LOCALNET.providerUrl, LOCALNET.registryUser, auth)
  const server = await serve(new RegistryService(provider, admin, { cacheMs: 0 }), 0, log)
  const api = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const get = async (path: string) => {
    const r = await fetch(`${api}${path}`)
    return { status: r.status, body: (await r.json()) as any }
  }
  const post = async (path: string, body: unknown) => {
    const r = await fetch(`${api}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    return { status: r.status, body: (await r.json()) as any }
  }

  try {
    // Creator and collector, hosted on the other participant than the admin.
    const userAdmin = new JsonLedger(LOCALNET.userUrl, LOCALNET.adminUser, auth)
    const known = await userAdmin.listParties()
    const party = async (hint: string) => known.find((p) => p.startsWith(`${hint}::`)) ?? (await userAdmin.allocateParty(hint))
    const alice = await party('loop-nft-alice')
    const bob = await party('loop-nft-bob')
    await userAdmin.ensureUser('loop-nft-e2e', [alice, bob])
    const wallet = userAdmin.as('loop-nft-e2e')

    // 1. Open a collection through the directory.
    const dir = await get('/nft/v1/directory')
    check('directory is served with its disclosure', dir.status === 200 && !!dir.body.disclosedContract?.createdEventBlob, dir.body)
    const cover = sha256('cover image bytes')
    const createTx = await retry('create collection', () =>
      wallet.submit(
        [alice],
        [
          exercise(T.Directory, dir.body.contractId, 'Directory_CreateCollection', {
            creator: alice,
            info: { name: 'Canton Penguins', symbol: 'PENGU', description: 'End-to-end test collection.', coverUri: 'ipfs://bafycover', coverSha256: cover, royaltyBps: '500' },
            maxSupply: '10',
          }),
        ],
        [dir.body.disclosedContract as DisclosedContract],
      ),
    3)
    const created = createdOf(createTx, T.Collection)
    const collection = created?.createArgument as CollectionPayload | undefined
    check('collection created', !!collection && collection.creator === alice, createTx)
    if (!created || !collection) throw new Error('no collection, cannot continue')
    const collectionId = collection.collectionId
    log(`collection ${collectionId}`)

    // 2. Mint three pieces.
    const items = ['1', '2', '3'].map((n) => ({
      name: `Penguin #${n}`,
      mediaUri: `ipfs://bafypenguin${n}`,
      mediaSha256: sha256(`penguin ${n} image bytes`),
      metadataUri: `ipfs://bafymeta${n}`,
      metadataSha256: sha256(`penguin ${n} metadata`),
    }))
    const mintTx = await wallet.submit([alice], [exercise(T.Collection, created.contractId, 'Collection_Mint', { items })])
    const minted = allCreatedOf(mintTx, T.Nft).map((e) => ({ cid: e.contractId, p: e.createArgument as NftPayload }))
    check('three NFTs minted with token ids 1-3', minted.map((m) => m.p.nft.tokenId).join() === '1,2,3', minted)
    const cidOf = (tokenId: string) => minted.find((m) => m.p.nft.tokenId === tokenId)!.cid

    // 3. What a wallet sees: CIP-0056 holdings with the media in the metadata.
    const holdings = (await wallet.queryInterface<HoldingView>(alice, I.HoldingV1)).filter((h) => h.view.instrumentId.id === collectionId)
    const first = holdings.find((h) => h.view.meta.values[META_KEYS.tokenId] === '1')
    check('wallet sees 3 holdings of the collection', holdings.length === 3, holdings)
    check(
      'holding carries amount 1 and the media link and hash',
      !!first && Number(first.view.amount) === 1 && first.view.meta.values[META_KEYS.mediaUri] === items[0].mediaUri && first.view.meta.values[META_KEYS.mediaSha256] === items[0].mediaSha256,
      first,
    )
    const v2 = await wallet.queryInterface<{ account: { owner: string | null } }>(alice, I.HoldingV2)
    check('CIP-0112 holding view names the owner', v2.some((h) => h.view.account.owner === alice))

    // 4. Registry metadata.
    const inst = await get(`/registry/metadata/v1/instruments/${collectionId}`)
    check('instrument metadata: symbol, 0 decimals, supply 3', inst.body.symbol === 'PENGU' && inst.body.decimals === 0 && inst.body.totalSupply === '3', inst.body)

    // 5. Send #1 to Bob and let him accept.
    const now = Date.now()
    const transferArgs = (tokenIds: string[], receiver = bob) => ({
      expectedAdmin: admin,
      transfer: {
        sender: alice,
        receiver,
        amount: `${tokenIds.length}.0`,
        instrumentId: { admin, id: collectionId },
        requestedAt: new Date(now - 60_000).toISOString(),
        executeBefore: new Date(now + 3600_000).toISOString(),
        inputHoldingCids: tokenIds.map(cidOf),
        meta: { values: {} },
      },
      extraArgs: noExtra,
    })
    const send = async (tokenIds: string[]) => {
      const args = transferArgs(tokenIds)
      const f = await post('/registry/transfer-instruction/v1/transfer-factory', { choiceArguments: args })
      check(`transfer factory for #${tokenIds.join(',')} is an offer`, f.status === 200 && f.body.transferKind === 'offer', f.body)
      const tx = await wallet.submit(
        [alice],
        [exercise(I.TransferFactoryV1, f.body.factoryId, 'TransferFactory_Transfer', { ...args, extraArgs: { context: f.body.choiceContext.choiceContextData, meta: { values: {} } } })],
        f.body.choiceContext.disclosedContracts,
      )
      const offer = createdOf(tx, T.Offer)
      if (!offer) throw new Error('no transfer offer created')
      return offer.contractId
    }
    const act = async (who: string, offerId: string, action: 'accept' | 'reject' | 'withdraw') => {
      const ctx = await post(`/registry/transfer-instruction/v1/${encodeURIComponent(offerId)}/choice-contexts/${action}`, { meta: {} })
      check(`${action} context discloses the locked NFTs`, ctx.status === 200 && ctx.body.disclosedContracts.length > 0, ctx.body)
      const choice = { accept: 'TransferInstruction_Accept', reject: 'TransferInstruction_Reject', withdraw: 'TransferInstruction_Withdraw' }[action]
      return wallet.submit([who], [exercise(I.TransferInstructionV1, offerId, choice, { extraArgs: { context: ctx.body.choiceContextData, meta: { values: {} } } })], ctx.body.disclosedContracts)
    }

    const offer1 = await send(['1'])
    const pending = await wallet.queryInterface<{ transfer: { receiver: string; instrumentId: { id: string } } }>(bob, I.TransferInstructionV1)
    check('Bob sees the pending offer', pending.some((p) => p.contractId === offer1 && p.view.transfer.receiver === bob))
    const offerSeenByBob = (await wallet.query<OfferPayload>(bob, [T.Offer])).find((o) => o.contractId === offer1)
    check('Bob sees the picture before accepting', offerSeenByBob?.payload.nfts[0]?.mediaUri === items[0].mediaUri, offerSeenByBob)
    const locked = (await wallet.query<NftPayload>(alice, [T.Nft])).find((n) => n.payload.nft.collectionId === collectionId && n.payload.nft.tokenId === '1')
    check('#1 stays with Alice, locked, while pending', !!locked?.payload.lock, locked)

    await act(bob, offer1, 'accept')
    const bobHoldings = (await wallet.queryInterface<HoldingView>(bob, I.HoldingV1)).filter((h) => h.view.instrumentId.id === collectionId)
    check('Bob holds #1 with its media', bobHoldings.length === 1 && bobHoldings[0].view.owner === bob && bobHoldings[0].view.meta.values[META_KEYS.mediaSha256] === items[0].mediaSha256, bobHoldings)
    const gone = await post(`/registry/transfer-instruction/v1/${encodeURIComponent(offer1)}/choice-contexts/accept`, {})
    check('an accepted offer has no context any more (404)', gone.status === 404, gone.body)

    // 6. Bob rejects #2: Alice has it back, unlocked.
    const offer2 = await send(['2'])
    await act(bob, offer2, 'reject')
    const back = (await wallet.query<NftPayload>(alice, [T.Nft])).find((n) => n.payload.nft.collectionId === collectionId && n.payload.nft.tokenId === '2')
    check('rejected #2 is back with Alice, unlocked', back?.payload.owner === alice && back.payload.lock == null, back)
    minted.find((m) => m.p.nft.tokenId === '2')!.cid = back!.contractId

    // 7. Alice withdraws an offer of #3.
    const offer3 = await send(['3'])
    await act(alice, offer3, 'withdraw')
    const mine = (await wallet.queryInterface<HoldingView>(alice, I.HoldingV1)).filter((h) => h.view.instrumentId.id === collectionId)
    check('Alice holds #2 and #3, both unlocked', mine.length === 2 && mine.every((h) => h.view.lock === null), mine)

    // 8. Registry API answers.
    const self = await post('/registry/transfer-instruction/v1/transfer-factory', { choiceArguments: transferArgs(['2'], alice) })
    check('a transfer to oneself is a self-transfer', self.body.transferKind === 'self', self.body)
    const wrong = await post('/registry/transfer-instruction/v1/transfer-factory', { choiceArguments: { ...transferArgs(['2']), expectedAdmin: bob } })
    check('a wrong expected admin is refused (400)', wrong.status === 400, wrong.body)
    const tokens = await get(`/nft/v1/collections/${collectionId}/tokens`)
    const text = JSON.stringify(tokens.body)
    check('public token list has all 3 pieces', tokens.body.items?.length === 3, tokens.body)
    check('public token list names no owner', !text.includes(alice.split('::')[0]) && !text.includes(bob.split('::')[0]))
    const supply = await get(`/registry/metadata/v1/instruments/${collectionId}`)
    check('supply is still 3', supply.body.totalSupply === '3', supply.body)
  } finally {
    server.close()
  }

  if (failures) {
    log(`${failures} check(s) failed`)
    process.exit(1)
  }
  log('all checks passed')
}

main().catch((err) => {
  console.error(err instanceof Error ? (err.stack ?? err.message) : err)
  process.exit(1)
})
