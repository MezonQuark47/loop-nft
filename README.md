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
  dars/            Splice token standard API packages (data dependencies)
  loop-nft/        contracts: collections, minting, NFT holdings, transfers
  loop-nft-test/   Daml Script tests
scripts/
  test.ps1         build all packages and run the tests
```

## Test

Requires [dpm](https://docs.digitalasset.com) with SDK 3.7.3.

```powershell
./scripts/test.ps1
```
