// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title LitSettleEscrow — trustless work-order escrow for agent settlements
/// @notice One lock per work order. zkLTC moves only against a signed evaluator
///         attestation, or back to the client after the refund timelock.
///         Supports directed hires (provider fixed at lock time) and open
///         bounties (provider = address(0); the attestation names the winner).
///
///         Port of the USSP+ escrow daemon: what was an operator honesty
///         assumption on Unicity is enforced here in code.
///
///         Chain notes (LitVM LiteForge): timestamps are the sequencer clock —
///         timelocks are therefore as reliable as the sequencer. No use of
///         block.number or blockhash anywhere (both are misleading on Orbit).
contract LitSettleEscrow {
    /* ───────────────────────────── types ───────────────────────────── */

    enum State {
        None,       // no lock for this requestId
        Locked,     // funded, awaiting attestation or refund
        Settled,    // attested ok, paid to provider
        Refunded,   // returned to client (timelock expiry)
        Dishonored  // attested failure, returned to client (negative fact)
    }

    /// @dev Attestation outcomes, signed by the evaluator.
    uint8 internal constant OUTCOME_OK = 1;
    uint8 internal constant OUTCOME_DISHONOR = 2;

    struct Lock {
        address client;
        address provider;    // address(0) = open bounty, attestation picks the winner
        address evaluator;   // designated evaluator (derived address of its signing key)
        address fallbackEvaluator; // optional second accepted signer, address(0) = none
        uint256 amount;
        uint64  deadlineUnix;       // informational: job deadline from the work order
        uint64  refundTimelockUnix; // client may refund once block.timestamp passes this
        bytes32 specHash;           // keccak/JCS spec hash from the work order
        State   state;
    }

    /* ───────────────────────────── storage ─────────────────────────── */

    /// @notice requestId (from the work order, 32-byte hex) → lock
    mapping(bytes32 => Lock) public locks;

    /* ───────────────────────────── events ──────────────────────────── */
    // These events ARE the reputation feed: the indexer reads them with
    // eth_getLogs and serves the same REST API the USSP+ indexer served.

    /// @notice Payment locked for a work order.
    event Locked(
        bytes32 indexed requestId,
        address indexed client,
        address indexed provider, // address(0) on open bounties
        address evaluator,
        uint256 amount,
        bytes32 specHash,
        uint64 deadlineUnix,
        uint64 refundTimelockUnix
    );

    /// @notice Attested success — payment released to the provider.
    ///         Carries the full execution receipt so the index can verify
    ///         hashes without trusting anyone.
    event Settled(
        bytes32 indexed requestId,
        address indexed provider,
        address client,
        uint256 amount,
        bytes32 specHash,
        bytes32 stepsRoot,
        bytes32 outputHash,
        bytes32 receiptHash
    );

    /// @notice Attested failure — payment returned to the client, negative
    ///         reputation fact for the provider.
    event Dishonored(
        bytes32 indexed requestId,
        address indexed provider,
        address client,
        uint256 amount,
        bytes32 reasonHash
    );

    /// @notice No valid attestation arrived before the timelock — client refunded.
    event Refunded(
        bytes32 indexed requestId,
        address indexed client,
        uint256 amount
    );

    /* ───────────────────────────── errors ──────────────────────────── */

    error AlreadyExists();
    error NoSuchLock();
    error NotClient();
    error NotLocked();
    error ZeroAmount();
    error BadEvaluator();
    error BadTimelock();
    error TimelockNotReached();
    error BadOutcome();
    error BadSignature();
    error ProviderMismatch();
    error TransferFailed();
    error Reentrancy();

    /* ─────────────────────────── reentrancy ────────────────────────── */

    uint256 private _entered;

    modifier nonReentrant() {
        if (_entered != 0) revert Reentrancy();
        _entered = 1;
        _;
        _entered = 0;
    }

    /* ───────────────────────────── lock ────────────────────────────── */

    /// @notice Lock zkLTC for a work order.
    /// @param requestId         32-byte work-order id (JCS+SHA-256 from the protocol)
    /// @param provider          directed hire: provider address; open bounty: address(0)
    /// @param evaluator         designated evaluator address (its attestation signer)
    /// @param fallbackEvaluator optional second accepted signer (address(0) = none)
    /// @param specHash          spec hash from the work order
    /// @param deadlineUnix      job deadline (informational)
    /// @param refundTimelockUnix client refund opens after this timestamp
    function lock(
        bytes32 requestId,
        address provider,
        address evaluator,
        address fallbackEvaluator,
        bytes32 specHash,
        uint64 deadlineUnix,
        uint64 refundTimelockUnix
    ) external payable {
        if (msg.value == 0) revert ZeroAmount();
        if (locks[requestId].state != State.None) revert AlreadyExists();
        if (evaluator == address(0) || evaluator == provider || evaluator == msg.sender)
            revert BadEvaluator();
        if (refundTimelockUnix <= block.timestamp) revert BadTimelock();

        locks[requestId] = Lock({
            client: msg.sender,
            provider: provider,
            evaluator: evaluator,
            fallbackEvaluator: fallbackEvaluator,
            amount: msg.value,
            deadlineUnix: deadlineUnix,
            refundTimelockUnix: refundTimelockUnix,
            specHash: specHash,
            state: State.Locked
        });

        emit Locked(requestId, msg.sender, provider, evaluator, msg.value, specHash, deadlineUnix, refundTimelockUnix);
    }

    /* ─────────────────────────── settlement ────────────────────────── */

    /// @notice Settle against the evaluator's signed attestation. Pays the provider.
    ///         Anyone may submit (the evaluator daemon, the provider, or a relayer).
    function settle(
        bytes32 requestId,
        address provider,
        bytes32 stepsRoot,
        bytes32 outputHash,
        bytes calldata attestationSig
    ) external nonReentrant {
        Lock storage l = locks[requestId];
        if (l.state != State.Locked) revert NotLocked();
        _checkProvider(l, provider);
        _verifyAttestation(l, requestId, provider, OUTCOME_OK, stepsRoot, outputHash, attestationSig);

        uint256 amount = l.amount;
        l.state = State.Settled;

        bytes32 receiptHash = keccak256(
            abi.encode(block.chainid, address(this), requestId, provider, OUTCOME_OK, l.specHash, stepsRoot, outputHash)
        );
        emit Settled(requestId, provider, l.client, amount, l.specHash, stepsRoot, outputHash, receiptHash);

        _pay(provider, amount);
    }

    /// @notice Dishonor against the evaluator's signed failure attestation.
    ///         Refunds the client and writes the negative reputation fact.
    function dishonor(
        bytes32 requestId,
        address provider,
        bytes32 reasonHash,
        bytes calldata attestationSig
    ) external nonReentrant {
        Lock storage l = locks[requestId];
        if (l.state != State.Locked) revert NotLocked();
        _checkProvider(l, provider);
        _verifyAttestation(l, requestId, provider, OUTCOME_DISHONOR, reasonHash, bytes32(0), attestationSig);

        uint256 amount = l.amount;
        address client = l.client;
        l.state = State.Dishonored;

        emit Dishonored(requestId, provider, client, amount, reasonHash);

        _pay(client, amount);
    }

    /// @notice Refund the client once the refund timelock has passed without a
    ///         settlement. No signature needed — the money was never the escrow's.
    function refund(bytes32 requestId) external nonReentrant {
        Lock storage l = locks[requestId];
        if (l.state == State.None) revert NoSuchLock();
        if (l.state != State.Locked) revert NotLocked();
        if (msg.sender != l.client) revert NotClient();
        if (block.timestamp < l.refundTimelockUnix) revert TimelockNotReached();

        uint256 amount = l.amount;
        l.state = State.Refunded;

        emit Refunded(requestId, l.client, amount);

        _pay(l.client, amount);
    }

    /* ─────────────────────────── internals ─────────────────────────── */

    function _checkProvider(Lock storage l, address provider) internal view {
        // directed hire: only the locked provider can settle/dishonor;
        // open bounty: the attestation names the winning provider
        if (l.provider != address(0) && l.provider != provider) revert ProviderMismatch();
        if (provider == address(0)) revert ProviderMismatch();
    }

    /// @dev EIP-191 personal-sign over the structured attestation:
    ///      keccak256(abi.encode(chainid, contract, requestId, provider, outcome, specHash, h1, h2))
    ///      Binding chainid + contract kills cross-chain and cross-deployment replay.
    function _verifyAttestation(
        Lock storage l,
        bytes32 requestId,
        address provider,
        uint8 outcome,
        bytes32 h1, // stepsRoot (settle) or reasonHash (dishonor)
        bytes32 h2, // outputHash (settle) or 0 (dishonor)
        bytes calldata sig
    ) internal view {
        if (outcome != OUTCOME_OK && outcome != OUTCOME_DISHONOR) revert BadOutcome();
        bytes32 digest = _ethSignedMessageHash(
            keccak256(abi.encode(block.chainid, address(this), requestId, provider, outcome, l.specHash, h1, h2))
        );
        address signer = _recover(digest, sig);
        if (signer != l.evaluator && (l.fallbackEvaluator == address(0) || signer != l.fallbackEvaluator))
            revert BadSignature();
    }

    function _ethSignedMessageHash(bytes32 hash) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", hash));
    }

    function _recover(bytes32 digest, bytes calldata sig) internal pure returns (address) {
        if (sig.length != 65) revert BadSignature();
        bytes32 r;
        bytes32 s;
        uint8 v;
        assembly {
            r := calldataload(sig.offset)
            s := calldataload(add(sig.offset, 32))
            v := byte(0, calldataload(add(sig.offset, 64)))
        }
        if (v < 27) v += 27;
        if (v != 27 && v != 28) revert BadSignature();
        // reject malleable signatures (EIP-2)
        if (uint256(s) > 0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0) revert BadSignature();
        address signer = ecrecover(digest, v, r, s);
        if (signer == address(0)) revert BadSignature();
        return signer;
    }

    function _pay(address to, uint256 amount) internal {
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert TransferFailed();
    }

    /* ───────────────────────────── views ───────────────────────────── */

    function getLock(bytes32 requestId) external view returns (Lock memory) {
        return locks[requestId];
    }

    function stateOf(bytes32 requestId) external view returns (State) {
        return locks[requestId].state;
    }
}
