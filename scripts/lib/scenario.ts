// The end-to-end scenario, the same for local and external parties: a
// creator opens a collection through the directory the registry API hands
// out, mints, and sends NFTs through the standard transfer factory; the
// collector accepts or rejects with the choice context from the registry API.

import { createHash } from 'node:crypto'
import { allCreatedOf, createdOf, type DamlCommand, type DisclosedContract } from '../../registry/src/ledger.ts'
import { I, META_KEYS, T, type CollectionPayload, type NftPayload, type OfferPayload } from '../../registry/src/templates.ts'
import type { Actor } from './actors.ts'

export interface Api {
  get(path: string): Promise<{ status: number; body: any }>
  post(path: string, body: unknown): Promise<{ status: number; body: any }>
}

export interface Env {
  admin: string
  api: Api
  check: (label: string, ok: boolean, detail?: unknown) => void
  log: (...args: unknown[]) => void
}

interface HoldingView {
  owner: string
  instrumentId: { admin: string; id: string }
  amount: string
  lock: unknown
  meta: { values: Record<string, string> }
}

const exercise = (templateId: string, contractId: string, choice: string, choiceArgument: unknown): DamlCommand => ({
  ExerciseCommand: { templateId, contractId, choice, choiceArgument },
})

const sha256 = (data: string) => createHash('sha256').update(data).digest('hex')
const noExtra = { context: { values: {} }, meta: { values: {} } }

export async function runScenario(env: Env, alice: Actor, bob: Actor): Promise<void> {
  const { api, admin, check, log } = env

  // 1. Open a collection through the directory. A creator racing another
  //    one for the directory just tries again with the new one.
  const dir = await api.get('/nft/v1/directory')
  check('directory is served with its disclosure', dir.status === 200 && !!dir.body.disclosedContract?.createdEventBlob, dir.body)
  const info = {
    name: 'Canton Penguins',
    symbol: 'PENGU',
    description: 'End-to-end test collection.',
    coverUri: 'ipfs://bafycover',
    coverSha256: sha256('cover image bytes'),
    royaltyBps: '500',
  }
  const createTx = await (async () => {
    for (let attempt = 1; ; attempt++) {
      const d = attempt === 1 ? dir : await api.get('/nft/v1/directory')
      try {
        return await alice.submit(
          [exercise(T.Directory, d.body.contractId, 'Directory_CreateCollection', { creator: alice.party, info, maxSupply: '10' })],
          [d.body.disclosedContract as DisclosedContract],
        )
      } catch (err) {
        if (attempt >= 3) throw err
      }
    }
  })()
  const created = createdOf(createTx, T.Collection)
  const collection = created?.createArgument as CollectionPayload | undefined
  check('collection created by the creator alone', !!collection && collection.creator === alice.party, createTx)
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
  const mintTx = await alice.submit([exercise(T.Collection, created.contractId, 'Collection_Mint', { items })])
  const minted = allCreatedOf(mintTx, T.Nft).map((e) => ({ cid: e.contractId, p: e.createArgument as NftPayload }))
  check('three NFTs minted with token ids 1-3', minted.map((m) => m.p.nft.tokenId).join() === '1,2,3', minted)
  const cids = new Map(minted.map((m) => [m.p.nft.tokenId, m.cid]))

  // 3. What a wallet sees: CIP-0056 holdings with the media in the metadata.
  const holdings = (await alice.ledger.queryInterface<HoldingView>(alice.party, I.HoldingV1)).filter((h) => h.view.instrumentId.id === collectionId)
  const first = holdings.find((h) => h.view.meta.values[META_KEYS.tokenId] === '1')
  check('wallet sees 3 holdings of the collection', holdings.length === 3, holdings)
  check(
    'holding carries amount 1 and the media link and hash',
    !!first &&
      Number(first.view.amount) === 1 &&
      first.view.meta.values[META_KEYS.mediaUri] === items[0].mediaUri &&
      first.view.meta.values[META_KEYS.mediaSha256] === items[0].mediaSha256,
    first,
  )
  const v2 = await alice.ledger.queryInterface<{ account: { owner: string | null } }>(alice.party, I.HoldingV2)
  check('CIP-0112 holding view names the owner', v2.some((h) => h.view.account.owner === alice.party))

  // 4. Registry metadata.
  const inst = await api.get(`/registry/metadata/v1/instruments/${collectionId}`)
  check('instrument metadata: symbol, 0 decimals, supply 3', inst.body.symbol === 'PENGU' && inst.body.decimals === 0 && inst.body.totalSupply === '3', inst.body)

  // 5. Send #1 to Bob and let him accept.
  const transferArgs = (tokenIds: string[], receiver = bob.party) => {
    const now = Date.now()
    return {
      expectedAdmin: admin,
      transfer: {
        sender: alice.party,
        receiver,
        amount: `${tokenIds.length}.0`,
        instrumentId: { admin, id: collectionId },
        requestedAt: new Date(now - 60_000).toISOString(),
        executeBefore: new Date(now + 3600_000).toISOString(),
        inputHoldingCids: tokenIds.map((id) => cids.get(id)!),
        meta: { values: {} },
      },
      extraArgs: noExtra,
    }
  }
  const send = async (tokenIds: string[]) => {
    const args = transferArgs(tokenIds)
    const f = await api.post('/registry/transfer-instruction/v1/transfer-factory', { choiceArguments: args })
    check(`transfer factory for #${tokenIds.join(',')} is an offer`, f.status === 200 && f.body.transferKind === 'offer', f.body)
    const tx = await alice.submit(
      [exercise(I.TransferFactoryV1, f.body.factoryId, 'TransferFactory_Transfer', { ...args, extraArgs: { context: f.body.choiceContext.choiceContextData, meta: { values: {} } } })],
      f.body.choiceContext.disclosedContracts,
    )
    const offer = createdOf(tx, T.Offer)
    if (!offer) throw new Error('no transfer offer created')
    return offer.contractId
  }
  const act = async (who: Actor, offerId: string, action: 'accept' | 'reject' | 'withdraw') => {
    const ctx = await api.post(`/registry/transfer-instruction/v1/${encodeURIComponent(offerId)}/choice-contexts/${action}`, { meta: {} })
    check(`${action} context discloses the locked NFTs`, ctx.status === 200 && ctx.body.disclosedContracts.length > 0, ctx.body)
    const choice = { accept: 'TransferInstruction_Accept', reject: 'TransferInstruction_Reject', withdraw: 'TransferInstruction_Withdraw' }[action]
    return who.submit([exercise(I.TransferInstructionV1, offerId, choice, { extraArgs: { context: ctx.body.choiceContextData, meta: { values: {} } } })], ctx.body.disclosedContracts)
  }
  const nftOf = async (owner: Actor, tokenId: string) =>
    (await owner.ledger.query<NftPayload>(owner.party, [T.Nft])).find((n) => n.payload.owner === owner.party && n.payload.nft.collectionId === collectionId && n.payload.nft.tokenId === tokenId)

  const offer1 = await send(['1'])
  const pending = await bob.ledger.queryInterface<{ transfer: { receiver: string } }>(bob.party, I.TransferInstructionV1)
  check('Bob sees the pending offer', pending.some((p) => p.contractId === offer1 && p.view.transfer.receiver === bob.party))
  const offerSeenByBob = (await bob.ledger.query<OfferPayload>(bob.party, [T.Offer])).find((o) => o.contractId === offer1)
  check('Bob sees the picture before accepting', offerSeenByBob?.payload.nfts[0]?.mediaUri === items[0].mediaUri, offerSeenByBob)
  const locked = await nftOf(alice, '1')
  check('#1 stays with Alice, locked, while pending', !!locked?.payload.lock, locked)

  // On a node that does not host Alice, the locked NFT is unknown: accepting
  // only works with the registry's disclosures.
  if (alice.ledger.baseUrl !== bob.ledger.baseUrl) {
    const blind = await bob
      .submit([exercise(I.TransferInstructionV1, offer1, 'TransferInstruction_Accept', { extraArgs: noExtra })])
      .then(() => 'accepted', (err: unknown) => (err instanceof Error ? err.message : String(err)))
    check("accepting without the registry's disclosures fails on Bob's node", /could not be found|CONTRACT_NOT_FOUND/i.test(blind), blind)
    log(`     (Bob's node said: ${blind.slice(0, 160)})`)
  }

  await act(bob, offer1, 'accept')
  const bobHoldings = (await bob.ledger.queryInterface<HoldingView>(bob.party, I.HoldingV1)).filter((h) => h.view.instrumentId.id === collectionId)
  check(
    'Bob holds #1 with its media',
    bobHoldings.length === 1 && bobHoldings[0].view.owner === bob.party && bobHoldings[0].view.meta.values[META_KEYS.mediaSha256] === items[0].mediaSha256,
    bobHoldings,
  )
  const gone = await api.post(`/registry/transfer-instruction/v1/${encodeURIComponent(offer1)}/choice-contexts/accept`, {})
  check('an accepted offer has no context any more (404)', gone.status === 404, gone.body)

  // 6. Bob rejects #2: Alice has it back, unlocked.
  const offer2 = await send(['2'])
  await act(bob, offer2, 'reject')
  const back = await nftOf(alice, '2')
  check('rejected #2 is back with Alice, unlocked', !!back && back.payload.lock == null, back)
  if (back) cids.set('2', back.contractId)

  // 7. Alice withdraws an offer of #3.
  const offer3 = await send(['3'])
  await act(alice, offer3, 'withdraw')
  const mine = (await alice.ledger.queryInterface<HoldingView>(alice.party, I.HoldingV1)).filter((h) => h.view.instrumentId.id === collectionId)
  check('Alice holds #2 and #3, both unlocked', mine.length === 2 && mine.every((h) => h.view.lock == null), mine)

  // 8. Registry API answers.
  const self = await api.post('/registry/transfer-instruction/v1/transfer-factory', { choiceArguments: transferArgs(['2'], alice.party) })
  check('a transfer to oneself is a self-transfer', self.body.transferKind === 'self', self.body)
  const wrong = await api.post('/registry/transfer-instruction/v1/transfer-factory', { choiceArguments: { ...transferArgs(['2']), expectedAdmin: bob.party } })
  check('a wrong expected admin is refused (400)', wrong.status === 400, wrong.body)
  const tokens = await api.get(`/nft/v1/collections/${collectionId}/tokens`)
  const text = JSON.stringify(tokens.body)
  check('public token list has all 3 pieces', tokens.body.items?.length === 3, tokens.body)
  check('public token list names no owner', ![alice.party, bob.party].some((p) => text.includes(p.split('::')[0]) || text.includes(p.split('::')[1])))
  const supply = await api.get(`/registry/metadata/v1/instruments/${collectionId}`)
  check('supply is still 3', supply.body.totalSupply === '3', supply.body)
}
