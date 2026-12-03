import { shortParty } from '../format.ts'
import { NETWORK, NETWORK_LABEL } from '../networks.ts'
import { useWallet } from '../wallet.tsx'

/** Shown where a page needs the user's wallet. */
export function ConnectPrompt({ why }: { why: string }) {
  const { devWallets, connect } = useWallet()
  const local = NETWORK === 'localnet'
  return (
    <div className="connect-card reveal">
      <h2>Connect a wallet</h2>
      <p>{why}</p>
      <div className="connect-options">
        {local &&
          devWallets.map((w) => (
            <button key={w.name} type="button" className="connect-option" onClick={() => connect(w.name)}>
              <span className="connect-name">{w.name}</span>
              <span className="mono">{shortParty(w.party)}</span>
              <span className="tag">LocalNet dev wallet</span>
            </button>
          ))}
        <button type="button" className="connect-option" disabled={local} onClick={() => connect('loop')}>
          <span className="connect-name">Loop wallet</span>
          <span className="mono">signs in the Loop window</span>
          <span className="tag">{local ? 'DevNet' : NETWORK_LABEL[NETWORK]}</span>
        </button>
      </div>
      {local && !devWallets.length && <p className="muted">No dev wallets: the API is not running on LocalNet.</p>}
    </div>
  )
}
