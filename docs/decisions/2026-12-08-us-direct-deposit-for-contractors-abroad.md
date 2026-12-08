# A contractor abroad can be paid by direct deposit to a U.S. bank account

**Date:** 2026-12-08 · **Owner request:** a contractor living abroad holds a U.S. bank account (opened through an app such as Nsave) and saw only Wise or Remitly in Pay Setup.

- **Cause:** not a setting and not a regression. Since the 2026-11-14 abroad work, Pay Setup hid Direct deposit and Paper check for anyone whose tax residence is outside the U.S. The server never refused `direct_deposit` for them.
- **Change:** a contractor abroad now also sees **Direct deposit to a U.S. bank account** (after the overseas options), with a note that it needs a 9-digit U.S. routing number and that a bank outside the U.S. goes through Remitly. Same fields, validation and sealing as any direct deposit. Paper check stays hidden abroad.
- **Office side unchanged:** the invoice payment box already opens on Direct deposit (PNC) for any contractor with direct deposit details.
- **Not changed:** W-8BEN and no 1099 still follow tax residence, not the pay method.
