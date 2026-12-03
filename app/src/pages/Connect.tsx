import { shortParty } from '../format.ts'
import { useWallet } from '../wallet.tsx'

/** Shown where a page needs the user's wallet. */
export function ConnectPrompt({ why }: { why: string }) {
  const { devWallets, connect } = useWallet()
  return (
    <div className="connect-card reveal">
      <h2>Connect a wallet</h2>
      <p>{why}</p>
      <div className="connect-options">
        {devWallets.map((w) => (
          <button key={w.name} type="button" className="connect-option" onClick={() => connect(w.name)}>
            <span className="connect-name">{w.name}</span>
            <span className="mono">{shortParty(w.party)}</span>
            <span className="tag">LocalNet dev wallet</span>
          </button>
        ))}
        <button type="button" className="connect-option" disabled>
          <span className="connect-name">Loop wallet</span>
          <span className="mono">signs in the Loop popup</span>
          <span className="tag">DevNet</span>
        </button>
      </div>
      {!devWallets.length && <p className="muted">No dev wallets: the API is not running on LocalNet.</p>}
    </div>
  )
}
