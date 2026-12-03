// Which network the app runs against, and what is deployed there.
//
// LocalNet: the API's dev wallets stand in for the Loop wallet.
// DevNet: the Loop wallet (Loop SDK). The registry below was deployed through
// 5N Seaport on the 5N Sandbox validator on 2026-12-03.

export type NetworkName = 'localnet' | 'devnet'

export const NETWORK: NetworkName = import.meta.env.VITE_NETWORK === 'devnet' ? 'devnet' : 'localnet'

export interface Deployment {
  packageName: string
  packageId: string
  admin: string
  synchronizerId: string
  registryCid: string
  /** The directory changes with every new collection; this is the first one. */
  directoryCid: string
  validator: string
}

export const DEVNET: Deployment = {
  packageName: 'loop-nft',
  packageId: 'b63a07b8493dad78c61f3d2ed7ab846fe2d7b1f159b6742285793c9e65dddb47',
  admin: 'loop-nft-registry-admin::1220a14ca128063b8dc9d1ebb0bd22633be9f2168500f4dbc1ecaeb1855b14e5acf8',
  synchronizerId: 'global-domain::1220be58c29e65de40bf273be1dc2b266d43a9a002ea5b18955aeef7aac881bb471a',
  registryCid: '00a9c661c64a1a9ab0430b1ce772b599d013f3232d9a8156cc3ad0e93905e91830ca12122053107e7d6f89075aee297f569c76af7c1eb4da4867e764bcdb15bc67124bc230',
  directoryCid: '00f6282ee239a45f3e069272b4957a5d439a6767e290abde1ff42e041ab50bcda4ca1212208bf51eb67922d4617934622e021b9321d5462b6e361f6310eba45ba80f1b1edb',
  validator: '5N Sandbox (via 5N Seaport)',
}

export const NETWORK_LABEL: Record<NetworkName, string> = { localnet: 'LocalNet', devnet: 'DevNet' }
