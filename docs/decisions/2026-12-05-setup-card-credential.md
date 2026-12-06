# Setup card read the credential from the wrong place (2026-12-05)

The clinician "account not fully set up" card on My Day checked `req.user.prescriberCredential`.
`req.user` never carries that field (or `protocolNumber`), so every provider was told their
credential was missing, even with NP or MD on file. The status route now reads both off the
stored user before building the checks. Found while setting up the TEST Provider.
