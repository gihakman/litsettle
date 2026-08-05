// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {LitSettleEscrow} from "../src/LitSettleEscrow.sol";

contract LitSettleEscrowTest is Test {
    LitSettleEscrow internal escrow;

    address internal client = makeAddr("client");
    address internal provider = makeAddr("provider");
    address internal rando = makeAddr("rando");

    uint256 internal evalKey = 0xE1A1;
    address internal evaluator;
    uint256 internal fallbackKey = 0xFA11;
    address internal fallbackEvaluator;

    bytes32 internal constant REQ = bytes32(uint256(0xBEEF));
    bytes32 internal constant SPEC = keccak256("spec");
    bytes32 internal constant STEPS = keccak256("steps");
    bytes32 internal constant OUT = keccak256("output");
    bytes32 internal constant REASON = keccak256("wrong-output");

    uint64 internal deadline;
    uint64 internal refundAt;

    uint8 internal constant OK = 1;
    uint8 internal constant DISHONOR = 2;

    function setUp() public {
        escrow = new LitSettleEscrow();
        evaluator = vm.addr(evalKey);
        fallbackEvaluator = vm.addr(fallbackKey);
        deadline = uint64(block.timestamp) + 3600;
        refundAt = uint64(block.timestamp) + 1800;
        vm.deal(client, 10 ether);
        vm.deal(rando, 10 ether);
    }

    /* ── helpers ── */

    function _attestation(
        bytes32 requestId,
        address prov,
        uint8 outcome,
        bytes32 h1,
        bytes32 h2,
        uint256 key
    ) internal view returns (bytes memory) {
        bytes32 inner = keccak256(abi.encode(block.chainid, address(escrow), requestId, prov, outcome, SPEC, h1, h2));
        bytes32 digest = keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", inner));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, digest);
        return abi.encodePacked(r, s, v);
    }

    function _lockDirected() internal {
        vm.prank(client);
        escrow.lock{value: 1 ether}(REQ, provider, evaluator, address(0), SPEC, deadline, refundAt);
    }

    /* ── lock ── */

    function test_lock_directed() public {
        _lockDirected();
        LitSettleEscrow.Lock memory l = escrow.getLock(REQ);
        assertEq(l.client, client);
        assertEq(l.provider, provider);
        assertEq(l.amount, 1 ether);
        assertEq(uint8(l.state), uint8(LitSettleEscrow.State.Locked));
        assertEq(address(escrow).balance, 1 ether);
    }

    function test_lock_revert_zeroAmount() public {
        vm.prank(client);
        vm.expectRevert(LitSettleEscrow.ZeroAmount.selector);
        escrow.lock{value: 0}(REQ, provider, evaluator, address(0), SPEC, deadline, refundAt);
    }

    function test_lock_revert_duplicate() public {
        _lockDirected();
        vm.prank(client);
        vm.expectRevert(LitSettleEscrow.AlreadyExists.selector);
        escrow.lock{value: 1 ether}(REQ, provider, evaluator, address(0), SPEC, deadline, refundAt);
    }

    function test_lock_revert_clientIsEvaluator() public {
        vm.prank(client);
        vm.expectRevert(LitSettleEscrow.BadEvaluator.selector);
        escrow.lock{value: 1 ether}(REQ, provider, client, address(0), SPEC, deadline, refundAt);
    }

    function test_lock_revert_pastTimelock() public {
        vm.prank(client);
        vm.expectRevert(LitSettleEscrow.BadTimelock.selector);
        escrow.lock{value: 1 ether}(REQ, provider, evaluator, address(0), SPEC, deadline, uint64(block.timestamp));
    }

    /* ── settle ── */

    function test_settle_happy() public {
        _lockDirected();
        bytes memory sig = _attestation(REQ, provider, OK, STEPS, OUT, evalKey);
        uint256 before = provider.balance;
        escrow.settle(REQ, provider, STEPS, OUT, sig); // relayer-submitted
        assertEq(provider.balance, before + 1 ether);
        assertEq(uint8(escrow.stateOf(REQ)), uint8(LitSettleEscrow.State.Settled));
    }

    function test_settle_fallbackEvaluator() public {
        vm.prank(client);
        escrow.lock{value: 1 ether}(REQ, provider, evaluator, fallbackEvaluator, SPEC, deadline, refundAt);
        bytes memory sig = _attestation(REQ, provider, OK, STEPS, OUT, fallbackKey);
        escrow.settle(REQ, provider, STEPS, OUT, sig);
        assertEq(uint8(escrow.stateOf(REQ)), uint8(LitSettleEscrow.State.Settled));
    }

    function test_settle_revert_wrongSigner() public {
        _lockDirected();
        bytes memory sig = _attestation(REQ, provider, OK, STEPS, OUT, 0xDEAD);
        vm.expectRevert(LitSettleEscrow.BadSignature.selector);
        escrow.settle(REQ, provider, STEPS, OUT, sig);
    }

    function test_settle_revert_wrongProvider() public {
        _lockDirected();
        bytes memory sig = _attestation(REQ, rando, OK, STEPS, OUT, evalKey);
        vm.expectRevert(LitSettleEscrow.ProviderMismatch.selector);
        escrow.settle(REQ, rando, STEPS, OUT, sig);
    }

    function test_settle_revert_tamperedHash() public {
        _lockDirected();
        // signature over the real output, submitted with a forged one
        bytes memory sig = _attestation(REQ, provider, OK, STEPS, OUT, evalKey);
        vm.expectRevert(LitSettleEscrow.BadSignature.selector);
        escrow.settle(REQ, provider, STEPS, keccak256("forged"), sig);
    }

    function test_settle_revert_double() public {
        _lockDirected();
        bytes memory sig = _attestation(REQ, provider, OK, STEPS, OUT, evalKey);
        escrow.settle(REQ, provider, STEPS, OUT, sig);
        vm.expectRevert(LitSettleEscrow.NotLocked.selector);
        escrow.settle(REQ, provider, STEPS, OUT, sig);
    }

    function test_settle_openBounty_attestationPicksWinner() public {
        vm.prank(client);
        escrow.lock{value: 2 ether}(REQ, address(0), evaluator, address(0), SPEC, deadline, refundAt);
        bytes memory sig = _attestation(REQ, rando, OK, STEPS, OUT, evalKey);
        uint256 before = rando.balance;
        escrow.settle(REQ, rando, STEPS, OUT, sig);
        assertEq(rando.balance, before + 2 ether);
    }

    /* ── dishonor ── */

    function test_dishonor_refundsClient() public {
        _lockDirected();
        bytes memory sig = _attestation(REQ, provider, DISHONOR, REASON, bytes32(0), evalKey);
        uint256 before = client.balance;
        escrow.dishonor(REQ, provider, REASON, sig);
        assertEq(client.balance, before + 1 ether);
        assertEq(uint8(escrow.stateOf(REQ)), uint8(LitSettleEscrow.State.Dishonored));
    }

    /* ── refund ── */

    function test_refund_afterTimelock() public {
        _lockDirected();
        vm.warp(refundAt + 1);
        uint256 before = client.balance;
        vm.prank(client);
        escrow.refund(REQ);
        assertEq(client.balance, before + 1 ether);
        assertEq(uint8(escrow.stateOf(REQ)), uint8(LitSettleEscrow.State.Refunded));
    }

    function test_refund_revert_beforeTimelock() public {
        _lockDirected();
        vm.prank(client);
        vm.expectRevert(LitSettleEscrow.TimelockNotReached.selector);
        escrow.refund(REQ);
    }

    function test_refund_revert_notClient() public {
        _lockDirected();
        vm.warp(refundAt + 1);
        vm.prank(rando);
        vm.expectRevert(LitSettleEscrow.NotClient.selector);
        escrow.refund(REQ);
    }

    function test_refund_revert_afterSettle() public {
        _lockDirected();
        bytes memory sig = _attestation(REQ, provider, OK, STEPS, OUT, evalKey);
        escrow.settle(REQ, provider, STEPS, OUT, sig);
        vm.warp(refundAt + 1);
        vm.prank(client);
        vm.expectRevert(LitSettleEscrow.NotLocked.selector);
        escrow.refund(REQ);
    }

    /* ── events: the reputation feed ── */

    function test_events_carryReceipt() public {
        _lockDirected();
        bytes memory sig = _attestation(REQ, provider, OK, STEPS, OUT, evalKey);
        bytes32 receiptHash = keccak256(
            abi.encode(block.chainid, address(escrow), REQ, provider, OK, SPEC, STEPS, OUT)
        );
        vm.expectEmit(true, true, false, true);
        emit LitSettleEscrow.Settled(REQ, provider, client, 1 ether, SPEC, STEPS, OUT, receiptHash);
        escrow.settle(REQ, provider, STEPS, OUT, sig);
    }
}
