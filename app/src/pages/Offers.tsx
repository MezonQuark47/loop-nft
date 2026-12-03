import { useState } from 'react'
import { answerOffer, type OfferAction } from '../../../registry/src/commands.ts'
import { api } from '../api.ts'
import { myOffers, useRegistryAdmin, type MyOffer } from '../data.ts'
import { plateNo, shortParty, timeLeft } from '../format.ts'
import { Empty, Spinner, VerifiedMedia, useLoad, useToast } from '../ui.tsx'
import { useWallet } from '../wallet.tsx'
import { ConnectPrompt } from './Connect.tsx'

function OfferCard({ offer, onDone }: { offer: MyOffer; onDone: () => void }) {
  const { wallet } = useWallet()
  const toast = useToast()
  const [busy, setBusy] = useState<OfferAction>()
  const t = offer.payload.transfer
  const expired = new Date(t.executeBefore).getTime() <= Date.now()

  async function act(action: OfferAction) {
    if (!wallet) return
    setBusy(action)
    try {
      const ctx = await api.offerContext(offer.contractId, action)
      await wallet.submit([answerOffer(offer.contractId, action, ctx)], ctx.disclosedContracts)
      toast('ok', action === 'accept' ? 'Accepted: the pieces are yours' : action === 'reject' ? 'Rejected: the pieces went back' : 'Withdrawn: the pieces are back with you')
      onDone()
    } catch (err) {
      toast('err', err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(undefined)
    }
  }

  return (
    <article className="offer reveal">
      <div className="offer-strip">
        {offer.payload.nfts.map((n) => (
          <figure key={`${n.collectionId}-${n.tokenId}`} className="offer-piece">
            <VerifiedMedia uri={n.mediaUri} sha256={n.mediaSha256} alt={n.name} seal={false} />
            <figcaption>
              <span className="plate-no">{plateNo(n.tokenId)}</span>
              <span>{n.name}</span>
            </figcaption>
          </figure>
        ))}
      </div>
      <div className="offer-meta">
        <span className="mono">{offer.incoming ? `from ${shortParty(t.sender)}` : `to ${shortParty(t.receiver)}`}</span>
        <span className={`pill${expired ? ' is-dead' : ''}`}>{timeLeft(t.executeBefore)}</span>
      </div>
      <div className="offer-actions">
        {offer.incoming ? (
          <>
            <button type="button" className="btn is-primary is-small" disabled={!!busy || expired} onClick={() => void act('accept')}>
              {busy === 'accept' ? 'Accepting…' : 'Accept'}
            </button>
            <button type="button" className="btn is-ghost is-small" disabled={!!busy} onClick={() => void act('reject')}>
              {busy === 'reject' ? 'Rejecting…' : 'Reject'}
            </button>
          </>
        ) : (
          <button type="button" className="btn is-ghost is-small" disabled={!!busy} onClick={() => void act('withdraw')}>
            {busy === 'withdraw' ? 'Withdrawing…' : 'Take back'}
          </button>
        )}
      </div>
    </article>
  )
}

export function Offers() {
  const { wallet, version, bump } = useWallet()
  const admin = useRegistryAdmin()
  const offers = useLoad(() => (wallet && admin ? myOffers(wallet, admin) : Promise.resolve([] as MyOffer[])), [wallet?.party, admin, version])

  if (!wallet) return <div className="page"><ConnectPrompt why="Offers are made to and from your wallet." /></div>

  const incoming = offers.data?.filter((o) => o.incoming) ?? []
  const outgoing = offers.data?.filter((o) => !o.incoming) ?? []
  return (
    <div className="page offers">
      <header className="page-head reveal">
        <p className="eyebrow">Transfers</p>
        <h1>
          <em>Offers</em>
        </h1>
        <p className="lede">Nothing lands in a wallet uninvited: every transfer is an offer. You see the pictures, checked against the ledger, before you accept.</p>
      </header>
      {offers.loading && !offers.data && <Spinner label="reading your offers" />}
      {offers.error && <p className="error-line">{offers.error}</p>}
      {offers.data && (
        <div className="offer-cols">
          <section>
            <header className="section-head">
              <h2>Coming to you</h2>
              <span className="rule" />
              <span className="section-note">{incoming.length}</span>
            </header>
            {incoming.length ? incoming.map((o) => <OfferCard key={o.contractId} offer={o} onDone={bump} />) : <Empty title="Nothing waiting" />}
          </section>
          <section>
            <header className="section-head">
              <h2>Sent, waiting</h2>
              <span className="rule" />
              <span className="section-note">{outgoing.length}</span>
            </header>
            {outgoing.length ? outgoing.map((o) => <OfferCard key={o.contractId} offer={o} onDone={bump} />) : <Empty title="No open offers" />}
          </section>
        </div>
      )}
    </div>
  )
}
