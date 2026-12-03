import { api } from '../api.ts'
import { shortHash, shortParty, shortUri } from '../format.ts'
import { href } from '../router.ts'
import { CopyText, Empty, HashBars, Plate, Spinner, VerifiedMedia, useLoad } from '../ui.tsx'
import { useWallet } from '../wallet.tsx'

export function CollectionPage({ id }: { id: string }) {
  const { wallet, version } = useWallet()
  const col = useLoad(() => api.collection(id), [id, version])
  const pieces = useLoad(() => api.pieces(id), [id, version])
  const c = col.data

  if (col.error) return <div className="page"><p className="error-line">{col.error}</p></div>
  if (!c) return <div className="page"><Spinner label="reading the collection" /></div>

  const mine = wallet?.party === c.creator
  return (
    <div className="page collection">
      <section className="coll-head reveal">
        <div className="coll-head-cover">
          <VerifiedMedia uri={c.coverUri} sha256={c.coverSha256} alt={`${c.name} cover`} />
        </div>
        <div className="coll-head-text">
          <p className="eyebrow">
            {c.symbol} · instrument <code>{c.id}</code>
          </p>
          <h1>{c.name}</h1>
          {c.description && <p className="lede">{c.description}</p>}
          <dl className="facts">
            <div>
              <dt>Creator</dt>
              <dd>
                <CopyText text={c.creator} label={<span className="mono">{shortParty(c.creator)}</span>} />
              </dd>
            </div>
            <div>
              <dt>Pieces</dt>
              <dd>
                {c.supply} {c.maxSupply !== null ? `of ${c.maxSupply}` : '(open edition)'}
              </dd>
            </div>
            <div>
              <dt>Royalty</dt>
              <dd>{(c.royaltyBps / 100).toFixed(c.royaltyBps % 100 ? 1 : 0)}% on resales</dd>
            </div>
            <div>
              <dt>Minting</dt>
              <dd>{c.mintingOpen ? 'open' : 'closed'}</dd>
            </div>
            <div>
              <dt>Cover</dt>
              <dd className="mono">{shortUri(c.coverUri)}</dd>
            </div>
            <div>
              <dt>Cover SHA-256</dt>
              <dd className="mono hash-row">
                <HashBars sha256={c.coverSha256} width={64} lit />
                {shortHash(c.coverSha256, 8, 6)}
              </dd>
            </div>
          </dl>
          {mine && c.mintingOpen && (
            <a className="btn is-primary" href={href({ page: 'mint', collectionId: c.id })}>
              Mint pieces
            </a>
          )}
        </div>
      </section>

      <section>
        <header className="section-head">
          <h2>Pieces</h2>
          <span className="rule" />
          <span className="section-note">who holds them stays private</span>
        </header>
        {pieces.loading && !pieces.data && <Spinner label="reading the pieces" />}
        {pieces.data && !pieces.data.length && <Empty title="Nothing minted yet">{mine ? 'Mint the first pieces of your collection.' : 'The creator has not minted yet.'}</Empty>}
        {pieces.data && pieces.data.length > 0 && (
          <div className="plate-grid">
            {pieces.data.map((p, i) => (
              <Plate key={p.tokenId} tokenId={p.tokenId} name={p.name} mediaUri={p.mediaUri} mediaSha256={p.mediaSha256} delay={60 + Math.min(i, 16) * 45} />
            ))}
          </div>
        )}
      </section>
    </div>
  )
}
