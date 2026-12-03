# Loop NFT

NFTs for Loop wallet users on the Canton Network, built on the Canton token
standard (CIP-0056, with CIP-0112 views). A collection is one instrument. Each
NFT is a holding of exactly one unit, and its picture's address and SHA-256
hash are stored on the ledger, so a wallet can show the right image and prove
it was not swapped.

See [docs/DESIGN.md](docs/DESIGN.md) for the model, flows and status.

## Layout

```
daml/
  dars/              Splice token standard API packages (data dependencies)
  loop-nft/          contracts: collections, minting, NFT holdings, transfers
  loop-nft-test/     Daml Script tests
registry/            registry API: the CIP-0056 off-ledger endpoints wallets
                     call, plus the collection directory and public listings
scripts/
  test.ps1           build everything and run all unit tests
  localnet.ps1       start / stop the Splice LocalNet (Docker)
  localnet-setup.ts  load the package and create the registry on LocalNet
  e2e-localnet.ts    create, mint, send, accept, reject, withdraw on LocalNet,
                     with node-signed parties and with external parties that
                     sign their own transactions, like wallet users
  lib/               the shared scenario, actors, Ed25519 signer, and the
                     checks a wallet runs before it signs
```

## Test

Requires [dpm](https://docs.digitalasset.com) with SDK 3.7.3 and Node 22.18+.

```powershell
./scripts/test.ps1
```

End to end on LocalNet (Docker Desktop running):

```powershell
./scripts/localnet.ps1 up
cd daml; dpm build --all; cd ..
cd scripts; npm install; cd ..
node scripts/e2e-localnet.ts            # local, external, or all (default)
```

After a cold start of LocalNet, the `splice` container sometimes fails to
reach its database. `docker restart splice` fixes it. The NFT flows only need
the Canton nodes.

## Registry API

```powershell
node scripts/localnet-setup.ts        # once per LocalNet
cd registry; npm start                 # http://localhost:7700
```

| Endpoint | Purpose |
|---|---|
| `GET /registry/metadata/v1/info` | registry admin and supported standards |
| `GET /registry/metadata/v1/instruments[/{id}]` | collections as instruments: name, symbol, supply |
| `POST /registry/transfer-instruction/v1/transfer-factory` | factory and disclosure for sending NFTs |
| `POST /registry/transfer-instruction/v1/{id}/choice-contexts/{accept,reject,withdraw}` | what a wallet needs to answer an offer |
| `GET /nft/v1/directory` | the directory contract creators open collections with |
| `GET /nft/v1/collections[/{id}]` | public collection terms and cover |
| `GET /nft/v1/collections/{id}/tokens` | the pieces of a collection, without owners |

No endpoint names an owner or an NFT's contract id; a wallet reads its own NFTs
from its own ledger view.
