# Bot folder rename recovery

The rename intent is a dormant prerequisite. It does not enable folder rename or perform recovery.

Before a future rename moves a bot home, the host must hold an exclusion shared by every process that can start work, open a stale path, or change that bot's credentials. The exclusion is keyed by the stable bot and workspace identities and lives outside the moving folder. The host must refuse the rename when it cannot prove the bot is idle or the exclusion is supported; stopping an active session is not an admission check.

The intent stores only the bot ID, workspace ID, old and new folder names, and the original directory's filesystem identity. It is published without replacing an earlier intent. Publication currently fails closed on Windows and wherever exclusive rename or directory fsync are unsupported. A helper failure leaves the stage and any published target untouched for reconciliation; neither may be guessed away. It contains no bot settings, messages, credentials, or image bytes. Startup must reconcile pending intents before any operation can create or open a bot home, including automatic wake and reconnect paths.

The classifier recognizes an unchanged old home, a completed new home, or a moved directory whose durable bot and workspace records still name the old home. A missing, unreadable, replaced, or competing directory, mismatched records, or any other combination blocks automatic recovery. The caller must re-observe identity while holding the exclusion, use no-replace operations, preserve credential copies until their destination is verified, and retain the intent if any recovery step fails. Running recovery again must be safe.

The classifier alone cannot prove credential state, session quiescence, durability of a directory move, or lock ownership. No caller may enable rename until those boundaries, ambiguous helper exits, and cross-process crash recovery are implemented and tested together.

The dormant admission reservation hashes the stable bot ID into a file outside the home and uses the existing native process-shared lock. Every participant must use the same persistent identity and must not remove or replace that lock file. This reservation is not yet a safe admission boundary: detecting helper exit in JavaScript does not fence an already running child, and no session, terminal, wake, reopen, or credential path uses it. It must not be used to authorize a move until inherited ownership of in-flight operations, startup recovery, and all admission paths are proven together.
