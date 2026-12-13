# Hold & Sold

Hold & Sold helps buyers and sellers trade secondhand goods in person on Cardano. A seller signs an offer and shares a link or publishes it in Marketplace. The buyer reserves test ADA (tADA) in a smart contract, inspects the item in person and can release payment before the deadline. Once the deadline passes, the buyer can reclaim the full reserved amount if the reservation is still open. The seller should verify the confirmed payment before handing over the item.

## Project pitch

[Open the Preprod app](https://hackaton-hold-and-sold.vercel.app/) · [View the pitch deck (PDF)](Hold-and-Sold_Pitch.pdf) · [Watch the 90-second video on YouTube](https://youtu.be/NCt3vFY2MLE)

## Team

- [@esis8](https://github.com/esis8) — sole team member.

## Run the app

Use Bash, Node.js 22.13 or later with npm, Aiken 1.1.24 and `just`. Run the commands from the repository root. The project uses MeshJS and ContractsLibrary (Aiken v0.1.0 and MeshJS SDK v0.2.0). The initial commit was generated with cardano-init 0.6.1.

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

This command builds the blueprint and off-chain package, installs the locked server and frontend dependencies and starts [the local app](http://127.0.0.1:4173/). The Node server authenticates requests to Demeter at `/api/cardano/preprod`. Keep port 4173 for Preprod. When sharing links between devices, run the same version locally on both devices and use the same loopback address.

1. The seller connects a wallet, lists the item, signs the terms and shares the offer link.
2. A visitor sees the availability of the item. If it is available, the buyer connects a wallet and selects **Review terms**. Check the signed payment address, price, fee and reservation period before signing the reservation.
3. After confirmation, both parties can open **Purchases & sales** and select **View receipt**. Only the buyer can release payment or request a refund. The seller should check that payment has been confirmed before handing over the item.

### Public and Unlisted offers

A seller can use **Unlisted** at `/sell` without creating a profile. Anyone with the signed link can open it and forward it. The acceptance window defaults to one hour. Before signing, choose a duration in whole minutes. The app supports 1 minute to 30 days so it can safely bound the lifetime of a missing link. Signing the offer creates a portable v1 link with a thumbnail. Choosing **Sign and upload photo** separately authorizes the larger photo for people with that link. Opening or forwarding an offer never adds it to Marketplace.

When you create an Unlisted offer, a second data signature authorizes saving its signed link and thumbnail in private storage. On another device, open the same site, connect the same seller wallet, go to **My listings → Sync Unlisted** and select **Sign to sync**. This read signature retrieves your saved links, including expired ones. Neither signature moves funds. Sync preserves the signed expiration date and leaves any existing reservation deadline unchanged.

If you decline the save request or storage is unavailable, keep a copy of the link. Choose **Retry saving link** or **My listings → More options → Save across devices** to sign later. To recover an older link, open the complete signed URL with the seller wallet first. A title or thumbnail alone cannot reconstruct the link. This browser keeps local copies after disconnecting, subject to browser storage limits. Use a separate browser profile on shared devices. Anyone with access to a complete link can forward it.

1. To open a storefront, connect a Preprod wallet and visit `/profile`. Confirm the payment address, choose a unique username and review the public fields before signing. The signature proves control of that address. The seller supplies the name, area, bio and optional photo.
2. With **Show my listings in the marketplace** enabled, choose **Public** on `/sell`. Sign the offer and then authorize publication of that exact offer and photo. These data signatures do not transfer funds. If storage is unavailable, keep the original signed link.
3. In a second browser profile on the same site, search by item or seller or open `/@username`. Select a card to open the original signed offer. Public offers accept reservations for 30 days from the reviewed Preprod time. The seller chooses a separate 5 or 15 minute reservation period. It starts when the reservation is built. An existing reservation keeps its full deadline even if the listing expires.
4. Turn off listing visibility and sign the profile update to hide the listings and block further presentation photo reads. The profile stays public. Turning visibility back on restores previously authorized Public listings. Unlisted offers stay out of search and storefronts. Existing copies of links, thumbnails and downloaded photos cannot be revoked.

### Renew a public listing

Expired offers leave the catalog. In your profile, choose **Manage expired listings**, then **Sign to load expired listings** with the original seller account. This read-only signature retrieves your expired public offers, including those that never received a reservation. A sale, an unsettled reservation or an unverified status prevents renewal.

Choose **Renew listing**, review the item, current fee and new deadline, then choose **Sign and renew listing**. Sign the new offer and authorize publication for another 30 days. The app reuses the authorized photo. The listing gets a fresh ID and link. Older signed links keep their original deadlines, including legacy one-hour offers. Renewal is never automatic. After an interrupted submission, refresh your listings before trying again.

### Marketplace storage and verification

The app optimizes images before upload. Product photos are limited to 1280 px on the longest side and 200 KiB, square avatars to 384 px and 40 KiB. The v1 thumbnail remains capped at 2 KiB. The server decodes the JPEG or WebP, checks dimensions and metadata and verifies the signed content hash. Do not include contact details in public text or images. No personal fields or photos are added to the blockchain.

The catalog stores signed profile data, consent proofs, photo references and timestamps. The server verifies CIP-30 signatures against the action, site, Settings policy, address and content. Each API authorization lasts five minutes. Signed profile revisions, unique offer IDs and atomic writes protect updates from replay and conflicting edits. Neither this authorization nor the preview cache sets the listing lifetime. An Unlisted photo read requires a capability derived from the entire signed link. The app checks access on each request and serves the bytes with private, no-store caching. It never returns a Blob URL. Existing v1 links and reservation receipts work independently of presentation photo storage.

The server checks Preprod history in one scan per catalog read. A listing counts as sold only with a matching confirmed payout. An open reservation stays reserved until settled, including when a refund is available. An unexpired offer can reopen after a confirmed refund. Incomplete chain evidence gives an unknown status. The catalog omits buyer information, balances and receipts.

Local Preprod uses SQLite at `.marketplace/catalog.sqlite` and files under `.marketplace/images/`, both ignored by Git and outside the frontend root. Browser sessions on the same running app share this storage. Separate machines running their own servers have independent catalogs. Listing uploads require an active Preprod provider. The simulation remains independent of external storage.

### Find a purchase or sale

Connect the same account and open **Purchases & sales**. Select **Refresh history** to check for new reservations or changes to a payment. The app reads the reservation contract history and matches payment credentials from the connected wallet locally. This works without a link, even after a refund or a sale. An offer with no reservation has no record on the blockchain.

After **Refund confirmed**, the original seller can select **Relist item** on the receipt. The app checks for a later reservation or sale before opening a draft. If the original offer is still available, share its existing link. Otherwise, review the price, photo, title, reservation period and current fee. When the signed offer is missing, the app recovers the price and waits until the longest supported offer lifetime has passed since the first reservation. The upper bound is 30 days, or one hour for deposits known to predate configurable offers.

A relisted item starts as **Unlisted**. Choose **Public** explicitly to publish it. Signing creates a new offer and link without changing the refund or moving funds. Marketplace accepts only one saved replacement per original offer and seller. An Unlisted link saved for your devices stays outside the public catalog.

The browser can remember a signed listing’s title and thumbnail on this site. A new profile or device may show just the reservation reference, date, amount, counterparty and status. The app tries to restore authorized wallet access on reload and in other open tabs on this site. Choose **Disconnect** in the wallet menu to clear the session across those tabs. A change of account, network or extension permissions can require a new connection.

Only participating wallets see receipt details in the Preprod interface. This is a display rule. Cardano transactions are public and the signed offer link contains the offer terms. Availability reflects indexed transactions. Two buyers can start a reservation at the same time, so check the confirmed receipt for each transaction.

### Try both outcomes

Use separate browser profiles for the seller and buyer. Create two separate offers. With a fee of 5 tADA per completed sale, the following examples apply. Network fees are separate.

- For a refund, set a price of 50 tADA and choose 5 minutes. Once the reservation expires, the buyer requests a refund and verifies that the full 50 tADA comes back. The platform receives nothing.
- For a sale, set a price of 30 tADA and choose 15 minutes. After the reservation confirms, the buyer releases payment before expiry. The seller receives 25 tADA and the platform receives 5 tADA. The seller verifies **Payment confirmed**.

### Deploy the Preprod app on Vercel

Import the repository with the **repository root** as the Root Directory. Use the **Other** framework preset and leave command overrides off. The root `vercel.json` configures the build, static output and direct links to `/sell`, `/profile`, `/@username`, `/offer` and `/reservation`.

Add `DEMETER_API_KEY` as a **Secret** in the project's Environment Variables for Production. Use a key for a Cardano Preprod Blockfrost port. Redeploy after adding or rotating the key. Only enable the secret in trusted deployments. Never prefix it with `VITE_` or put it in a file tracked by Git.

The build uses the public Preprod Settings defaults from `.env.example`. It verifies the Linux Aiken 1.1.24 download, builds the validators and off-chain package, then installs and builds the frontend. The Vercel Production environment still uses Cardano Preprod. The app is configured for the reservation contract listed above.

### Connect storage in Production

Use dedicated storage for this app. Connect it only to trusted Production deployments. Vite uses local storage. The Vercel handler disables remote storage in Preview and Development. Never use public client prefixes for any storage credential.

1. In Vercel Storage, connect a **private** [Vercel Blob store](https://vercel.com/docs/vercel-blob/private-storage) to the project. With `BLOB_STORE_ID` and Vercel OIDC available, the SDK uses the server identity. The optional `BLOB_READ_WRITE_TOKEN` is an alternative when OIDC and the store ID are unavailable. The server selects one method per request. No browser upload token is needed.
2. Connect a dedicated [Upstash Redis](https://upstash.com/docs/redis/features/restapi) database with GET and atomic EVAL support. Use the native pair `KV_REST_API_URL` and `KV_REST_API_TOKEN`, or the explicit pair `MARKETPLACE_REDIS_REST_URL` and `MARKETPLACE_REDIS_REST_TOKEN`. A complete explicit pair takes precedence. Credentials from different pairs are never combined. Redis holds signed records and references. The presentation photos and public v1 previews live in private Blob.
3. Redeploy after changing the connections. Check profile creation, Public and Unlisted uploads and photo visibility in two independent sessions. Confirm that the private Blob store denies direct unauthenticated reads. Missing Redis returns HTTP 503 for Marketplace. Missing Blob blocks new photo uploads and reads. The direct offer and receipt routes remain separate.

The server downloads full photos only on request. Saving an Unlisted link uses one private Blob write. An avatar or an optional full Unlisted photo each needs a separate write. Public publication adds a second write for the v1 preview. Text edits retain the existing avatar. A warm function reuses up to 128 immutable public previews for five minutes after checking visibility. There are no Blob listings, metadata lookups or automatic upload retries. A failed write across both stores can leave an unreferenced object. Monitor capacity and usage before opening public writes. This demo uses a 2 MiB catalog snapshot and a 288 KiB request limit, including base64 overhead. Configure rate limits, backups and a retention policy for larger deployments.

The server function at `api/preprod.mjs` reads the secret at runtime. It accepts a limited set of read requests, including transaction history for the configured reservation contract. The wallet signs and submits transactions. Same-origin checks help protect browsers. For a public deployment, set request limits in Vercel to protect the provider quota.

After building the off-chain package, run the API tests with the public defaults and simulated services.

```bash
npm --prefix scripts ci --include=optional --no-audit --no-fund
node --env-file=.env.example --experimental-strip-types scripts/build-marketplace.mjs
node --test test/preprod.test.mjs test/marketplace.test.mjs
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
