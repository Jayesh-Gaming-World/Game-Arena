# Arena Currency (AC) terms

> **Draft, subject to final legal review before wider commercial launch.** These terms describe how Arena Currency works in the Game Arena code today. They are not a legal opinion. The owner must approve the wording before wider commercial launch (feedback #14, row 15; feedback #111).

These terms explain what Arena Currency is, how you earn it, and what you can and cannot do with it. A short summary appears in the Arena Currency dialog, which opens from the wallet button in the lobby.

## 1. What Arena Currency is

- Arena Currency (AC) is a virtual, in-game reward currency used only inside Game Arena.
- You earn AC solely through gameplay and challenges, such as daily challenges and game challenges.
- Each challenge reward is paid once. Rewards are queued and retried with stable event IDs so a reconnect or retry cannot pay the same reward twice.

## 2. No real-money value

- AC cannot be bought. Game Arena has no purchase, top-up, or payment flow for AC.
- AC cannot be cashed out, withdrawn, exchanged, or redeemed for money, goods, or services.
- AC has no monetary value and is not a payment method, deposit, or investment.
- AC is not a prize and cannot be won or lost for money.

## 3. Guest wallet and Account wallet

- **Guest wallet:** when you play as a guest, the AC you earn goes into a Guest wallet tied to a guest ID saved on this device. If that guest ID is cleared from the device (for example, by clearing site or app data), the Guest wallet can no longer be reached from that device.
- **Account wallet:** when you are signed in, the AC you earn goes into your account's Account wallet. Account AC stays with your account when you sign out, and it is available again when you sign back in.
- **One-time guest-to-new-account transfer:** Guest AC moves into an account only when you create a brand-new account for the first time while that guest wallet is on your device. The transfer happens in the same step that creates the account. The guest balance is moved, not copied, and the Guest wallet is set to zero, so the same guest AC can never be transferred twice.
- **Signing back into an existing account:** if you already have an account and sign back in, your guest AC does not transfer. Your account keeps its own saved AC, and the balance shown can change when you switch between the Guest wallet and the Account wallet.

## 4. Not transferable between players

- AC belongs to the wallet that earned it.
- You cannot send, gift, trade, sell, or share AC with another player or another account.
- Game Arena does not offer any way to move AC between players.

## 5. Adjustments, resets, and account deletion

- Balances may be adjusted or reset to correct errors, such as rewards granted by a bug, or during maintenance.
- AC earned before Arena Boosts was introduced carried over unchanged; balances were not wiped because AC became usable.
- Deleting your account immediately removes your Account wallet and its AC, along with your profile, sessions, challenge progress, and scores saved to your account. Deleted AC cannot be restored.
- Guest wallets are not linked to an account, so account deletion does not remove a Guest wallet.

## 6. Arena Boosts

You can spend AC on **Arena Boosts**, optional help during a Solo run. They appear as **Boosts** in the game.

| Arena Boost | Price | Uses per run | Where |
| --- | --- | --- | --- |
| Aim Zoom | 1 AC | 1 | Bullseye |
| Power boost (Hot Hand, Power Ball, Power Bat, Sweet Strike, Nitro, Overcharge) | 1 AC | 1 | Fast Hoops, Strike Zone, Cricket Smash, Penalty Kings, Turbo Rush, Galaxy Blitz |
| Retry | 1 AC | 2 | Fast Hoops, Bullseye, Strike Zone, Cricket Smash, Penalty Kings, Pool Masters, Arrow Legends, Mini Golf Paradise |
| Extra Life, Goal Save, Point Save | 1 AC | 1 | Turbo Rush, Galaxy Blitz, Hyper Puck, Spin Clash |

- Every boost costs 1 AC by default while automated token economy tuning is built. Prices may change as that work develops.
- Arena Boosts are Solo only. They are not offered in online 1v1 matches or shared-screen two-player games.
- Scores from a boosted Solo run count like any other Solo score.
- The prices above are the defaults. Developers can change the price of a boost in a game, from 1 to 200 AC. The Boosts bar shows the current price, and a purchase shown at an old price is refused instead of charged.
- The server sets the price, charges once for each purchase and records it. A charge is final once the boost is applied. Recent purchases are listed in the Arena Currency dialog and are included in an account data export.

## 7. Turbo Rush garage

You can spend AC on **cars** in the Turbo Rush garage. A car is kept, not used up.

| Car | Price | Solo score |
| --- | --- | --- |
| Coaster | Free | 1x |
| Dune GT | 75 AC | 1.1x |
| Midnight RS | 200 AC | 1.25x |
| Solar One | 500 AC | 1.5x |

- The score bonus applies to Solo runs only, and those scores count like any other Solo score. In online races every car scores the same.
- The server sets the price and charges once for each car. A purchase is final. Purchases are listed in the Arena Currency dialog and are included in an account data export.
- Cars belong to the wallet that bought them and cannot be sent or traded. A guest's cars move together with guest AC, only when you create a brand-new account. Deleting your account removes its cars.

## 8. Changes to these terms

We may update these terms as Arena Currency develops. Material changes will be reflected here and in the in-app summary. These terms remain subject to final legal review before wider commercial launch.

## Contact

Questions about Arena Currency can be sent through the Feedback button in the Game Arena lobby. A support contact will be named by the owner before wider commercial launch.
