# Hold & Sold

Hold & Sold helps buyers and sellers trade secondhand goods in person on Cardano. A seller signs an offer and shares a link. The buyer reserves test ADA (tADA) in a smart contract, inspects the item in person and can release payment before the deadline. Once the deadline passes, the buyer can reclaim the full reserved amount if the reservation is still open. The seller should verify the confirmed payment before handing over the item.

## Run the app

Use Bash, Node.js 22.12 or later with npm, Aiken 1.1.24 and `just`. Run the commands from the repository root. The project uses MeshJS and ContractsLibrary (Aiken v0.1.0 and MeshJS SDK v0.2.0). The initial commit was generated with cardano-init 0.6.1.

### Try the simulation

The simulation includes two signed sample offers and simulated receipts. You can try an in-person sale and a refund after expiry without a wallet or provider key.

```bash
just build-on-chain build-off-chain
```

```bash
just -f frontend/Justfile fixture
```

Open [Hold & Sold](http://127.0.0.1:4173/). Stop the server with Ctrl+C before starting Preprod or running browser tests.

### Connect to Cardano Preprod

Use two funded Preprod test wallets with CIP-30 support. Select Preprod in each wallet. Keep enough tADA available for network fees and script collateral.

Export the following variables in your shell or copy the template below and edit `frontend/.env.local`. Keep credentials out of the tracked root `.env` file.

```bash
test -e frontend/.env.local || cp .env.example frontend/.env.local
```

The root template includes the public identifiers for the Preprod deployment. Set `DEMETER_API_KEY` locally. If you already have a local configuration, compare the three Settings values below before starting the app.

| Variable | Value |
| --- | --- |
| `DEMETER_API_KEY` | Your API key for a Demeter Blockfrost port on Cardano Preprod |
| `PREPROD_SETTINGS_POLICY_ID` | `a4c513589627a42f7662f795f7417f9a5d47fab0486acfcacbd78b13` |
| `PREPROD_SETTINGS_TOKEN_NAME` | `73657474696e6773` |
| `PREPROD_SETTINGS_ADDRESS` | `addr_test1wzjv2y6cjcn6gtmkvtmeta6p07d963l6kpyx4n72e0tckyc0hshsn` |

The [Settings transaction](https://preprod.cardanoscan.io/transaction/305aac3e26c0b3a903d1f12498b9905472ec81660c72927713a6d744a9bdfeb8) created output `#0` in block 5521972. Its initial fee is 5 tADA per completed sale. Check the current fee in the app before signing.

| Reservation contract | Preprod identifier |
| --- | --- |
| Marker policy ID | `964d764eed0d6a49a119ea451b5f904128068867b482ea5dc7a81ebc` |
| Script address | `addr_test1wzty6ajwa5xk5jdpr84y2x6ljpqjsp5gv76g96jac75pa0qyq4nex` |

```bash
just frontend
```

This command builds the blueprint and off-chain package, installs the locked frontend dependencies and starts [the local app](http://127.0.0.1:4173/). The Node server authenticates requests to Demeter at `/api/cardano/preprod`. Keep port 4173 for Preprod. When sharing links between devices, run the same version locally on both devices and use the same loopback address.

1. The seller connects a wallet, lists the item, signs the terms and shares the offer link.
2. A visitor sees the availability of the item. If it is available, the buyer connects a wallet and selects **Review terms**. Check the signed payment address, price, fee and reservation period before signing the reservation.
3. After confirmation, both parties can open **Purchases & sales** and select **View receipt**. Only the buyer can release payment or request a refund. The seller should check that payment has been confirmed before handing over the item.

### Find a purchase or sale

Connect the same account and open **Purchases & sales**. Select **Refresh history** to check for new reservations or changes to a payment. The app reads the reservation contract history and matches payment credentials from the connected wallet locally. This works without a link, even after a refund or a sale. An offer with no reservation has no record on the blockchain.

The browser can remember a signed listing’s title and thumbnail on this site. A new profile or device may show just the reservation reference, date, amount, counterparty and status. The app tries to restore authorized wallet access on reload and in other open tabs on this site. Choose **Disconnect** in the wallet menu to clear the session across those tabs. A change of account, network or extension permissions can require a new connection.

Only participating wallets see receipt details in the Preprod interface. This is a display rule. Cardano transactions are public and the signed offer link contains the offer terms. Availability reflects indexed transactions. Two buyers can start a reservation at the same time, so check the confirmed receipt for each transaction.

### Try both outcomes

Use separate browser profiles for the seller and buyer. Create two separate offers. With a fee of 5 tADA per completed sale, the following examples apply. Network fees are separate.

- For a refund, set a price of 50 tADA and choose 5 minutes. Once the reservation expires, the buyer requests a refund and verifies that the full 50 tADA comes back. The platform receives nothing.
- For a sale, set a price of 30 tADA and choose 15 minutes. After the reservation confirms, the buyer releases payment before expiry. The seller receives 25 tADA and the platform receives 5 tADA. The seller verifies **Payment confirmed**.

### Deploy the Preprod app on Vercel

Import the repository with the **repository root** as the Root Directory. Use the **Other** framework preset and leave command overrides off. The root `vercel.json` configures the build, static output and direct links to `/offer` and `/reservation`.

Add `DEMETER_API_KEY` as a **Secret** in the project's Environment Variables for Production. Use a key for a Cardano Preprod Blockfrost port. Redeploy after adding or rotating the key. Only enable the secret in trusted deployments. Never prefix it with `VITE_` or put it in a file tracked by Git.

The build uses the public Preprod Settings defaults from `.env.example`. It verifies the Linux Aiken 1.1.24 download, builds the validators and off-chain package, then installs and builds the frontend. The Vercel Production environment still uses Cardano Preprod. The app is configured for the reservation contract listed above.

The server function at `api/preprod.mjs` reads the secret at runtime. It accepts a limited set of read requests, including transaction history for the configured reservation contract. The wallet signs and submits transactions. Same-origin checks help protect browsers. For a public deployment, set request limits in Vercel to protect the provider quota.

```bash
node --test test/preprod.test.mjs
```

## How reservations work

The signed offer binds the amount, recipient, validity period and photo hash. The minting policy checks the fee terms against ContractsLibrary Settings when the reservation is created. The contract locks the funds and records those terms. Later Settings updates apply to new reservations. Closing an existing reservation uses its original terms.

A receipt identifies the reserved output by `txHash#index`. To confirm a payment or refund, the app checks which transaction spent that output and verifies the amounts and recipients. Wallets keep their signing keys and submit transactions. MeshJS uses the provider for protocol parameters and cost models and can evaluate scripts locally with Scalus.

## Build and test

For the full protocol suite, use Linux x64 or WSL2 with JDK 21 and Yaci DevKit 0.12.0.

```bash
just build
```

```bash
CARDANO_INIT_REQUIRE_DEVNET=1 just test
```

The strict test starts an ephemeral Yaci devnet, checks the faucet and indexer, confirms a sale and a refund on separate outputs, then stops the devnet. It verifies that an earlier reservation retains its terms after a Settings update. The suite generates test keys in memory.

For browser tests, install Playwright Chromium after the build or set `PLAYWRIGHT_CHROMIUM_EXECUTABLE` to a compatible browser executable.

```bash
npm --prefix frontend exec -- playwright install chromium
```

```bash
just test-frontend
```

The browser suite covers the simulation and the Preprod adapter with a test wallet and intercepted provider requests. These tests do not submit transactions to public Preprod.

## Off-chain package

The build produces `hold-and-sold-off-chain` with browser and Node entry points. The `hold-and-sold-off-chain/fixture` export provides the two signed v1 examples, test identities and reservations. To share a local build of the library, run `npm pack` in `off-chain/`.
