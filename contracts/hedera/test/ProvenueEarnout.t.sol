// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {FinalizeKeeper, ProvenueEarnout} from "../src/ProvenueEarnout.sol";

contract MockUSDC {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address to, uint256 a) external { balanceOf[to] += a; }
    function approve(address s, uint256 a) external returns (bool) { allowance[msg.sender][s] = a; return true; }
    function transfer(address to, uint256 a) external returns (bool) {
        require(balanceOf[msg.sender] >= a, "bal");
        balanceOf[msg.sender] -= a; balanceOf[to] += a; return true;
    }
    function transferFrom(address f, address to, uint256 a) external returns (bool) {
        require(allowance[f][msg.sender] >= a, "allow");
        require(balanceOf[f] >= a, "bal");
        allowance[f][msg.sender] -= a; balanceOf[f] -= a; balanceOf[to] += a; return true;
    }
}

contract ProvenueEarnoutTest is Test {
    MockUSDC usdc;
    ProvenueEarnout e;
    address seller = address(0x5E11);
    address buyer = address(0xB0B);
    uint256 evalKey = 0xA11CE;
    address evaluator;
    uint256 constant ASK = 100e6; // $100
    uint64 constant WINDOW = 7 days;
    uint64 constant GRACE = 1 days;
    uint256 constant TOKEN_ID = 0x1234;

    function setUp() public {
        evaluator = vm.addr(evalKey);
        usdc = new MockUSDC();
        // 12x verified revenue
        e = new ProvenueEarnout(address(usdc), seller, evaluator, ASK, WINDOW, 120_000, GRACE, "weather.provenue.eth", TOKEN_ID);
        usdc.mint(buyer, 1_000e6);
        vm.prank(buyer);
        usdc.approve(address(e), type(uint256).max);
    }

    function _deposit() internal {
        vm.prank(buyer);
        e.deposit(TOKEN_ID);
    }

    function _customersPay(uint256 amt) internal { usdc.mint(address(e), amt); }

    function _sig(uint256 verified, bytes32 h) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(evalKey, e.attestationDigest(verified, h));
        return abi.encodePacked(r, s, v);
    }

    function test_depositStartsWindowAndSchedulesFinalize() public {
        _deposit();
        assertEq(uint8(e.status()), uint8(ProvenueEarnout.Status.ACTIVE));
        assertEq(e.buyer(), buyer);
        assertEq(usdc.balanceOf(address(e)), ASK);
        assertEq(e.windowEnd(), uint64(block.timestamp) + WINDOW);
        // off-Hedera the HSS call has no code: the contract records the failure and stays usable
        assertEq(e.finalizeSchedule(), address(0));
    }

    function test_customerRevenueAccruesInEscrow() public {
        _deposit();
        _customersPay(5e6);
        assertEq(e.windowRevenue(), 5e6);
    }

    function test_settlesAtMultipleOfVerifiedRevenue() public {
        _deposit();
        _customersPay(5e6);
        vm.warp(block.timestamp + WINDOW);
        bytes32 h = keccak256("report");
        vm.prank(evaluator);
        e.attest(5e6, h, "");
        e.finalize();
        // price = min(100, 12 x 5) = 60; refund 40; buyer also receives the 5 of window revenue
        assertEq(e.price(), 60e6);
        assertEq(usdc.balanceOf(seller), 60e6);
        assertEq(usdc.balanceOf(buyer), 1_000e6 - 100e6 + 40e6 + 5e6);
        assertEq(usdc.balanceOf(address(e)), 0);
        assertEq(uint8(e.status()), uint8(ProvenueEarnout.Status.SETTLED));
    }

    function test_priceCappedAtAsk() public {
        _deposit();
        vm.warp(block.timestamp + WINDOW);
        vm.prank(evaluator);
        e.attest(50e6, bytes32(0), "");
        e.finalize();
        assertEq(e.price(), ASK);
        assertEq(usdc.balanceOf(seller), ASK);
    }

    function test_fakeRevenueSettlesNearZero() public {
        _deposit();
        _customersPay(20e6); // "revenue" that the auditor finds self-funded
        vm.warp(block.timestamp + WINDOW);
        vm.prank(evaluator);
        e.attest(0, keccak256("fake"), "");
        e.finalize();
        assertEq(e.price(), 0);
        assertEq(usdc.balanceOf(seller), 0);
        assertEq(usdc.balanceOf(buyer), 1_000e6 + 20e6);
    }

    function test_attestWithEvaluatorSignatureFromAnyone() public {
        _deposit();
        vm.warp(block.timestamp + WINDOW);
        bytes32 h = keccak256("r");
        e.attest(3e6, h, _sig(3e6, h));
        assertTrue(e.attested());
        assertEq(e.verifiedRevenue(), 3e6);
    }

    function test_attestRejectsForgedSignature() public {
        _deposit();
        vm.warp(block.timestamp + WINDOW);
        bytes32 h = keccak256("r");
        bytes memory sig = _sig(3e6, h);
        vm.expectRevert(ProvenueEarnout.BadSignature.selector);
        e.attest(30e6, h, sig); // signature was for 3, not 30
    }

    function test_attestNotBeforeWindowEnd() public {
        _deposit();
        vm.prank(evaluator);
        vm.expectRevert(ProvenueEarnout.WindowOpen.selector);
        e.attest(1, bytes32(0), "");
    }

    function test_finalizeNotBeforeWindowEnd() public {
        _deposit();
        vm.expectRevert(ProvenueEarnout.WindowOpen.selector);
        e.finalize();
    }

    function test_noAttestationRefundsBuyerAfterGrace() public {
        _deposit();
        _customersPay(7e6);
        vm.warp(block.timestamp + WINDOW);
        vm.expectRevert(ProvenueEarnout.TooEarly.selector);
        e.finalize();
        vm.warp(block.timestamp + GRACE);
        e.finalize();
        assertEq(uint8(e.status()), uint8(ProvenueEarnout.Status.REFUNDED));
        assertEq(usdc.balanceOf(buyer), 1_000e6);
        assertEq(usdc.balanceOf(seller), 7e6); // deal failed: the business's revenue goes back to its owner
    }

    function test_staleListingBlocksDeposit() public {
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(ProvenueEarnout.StaleListing.selector, TOKEN_ID, TOKEN_ID + 1));
        e.deposit(TOKEN_ID + 1);
        vm.prank(evaluator);
        e.markStale(TOKEN_ID + 1);
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(ProvenueEarnout.WrongStatus.selector, ProvenueEarnout.Status.STALE));
        e.deposit(TOKEN_ID);
    }

    function test_onlyEvaluatorMarksStale_onlySellerCancels() public {
        vm.expectRevert(ProvenueEarnout.NotEvaluator.selector);
        e.markStale(1);
        vm.expectRevert(ProvenueEarnout.NotEvaluator.selector);
        e.cancel();
        vm.prank(seller);
        e.cancel();
        assertEq(uint8(e.status()), uint8(ProvenueEarnout.Status.CANCELLED));
    }

    function test_noDoubleSettlement() public {
        _deposit();
        vm.warp(block.timestamp + WINDOW);
        vm.prank(evaluator);
        e.attest(1e6, bytes32(0), "");
        e.finalize();
        vm.expectRevert(abi.encodeWithSelector(ProvenueEarnout.WrongStatus.selector, ProvenueEarnout.Status.SETTLED));
        e.finalize();
    }

    function testFuzz_conservation(uint96 verified, uint64 revenue) public {
        _deposit();
        _customersPay(revenue);
        vm.warp(block.timestamp + WINDOW);
        vm.prank(evaluator);
        e.attest(verified, bytes32(0), "");
        e.finalize();
        assertEq(usdc.balanceOf(address(e)), 0);
        assertEq(usdc.balanceOf(seller) + usdc.balanceOf(buyer), 1_000e6 + uint256(revenue));
        assertLe(e.price(), ASK);
    }

    function test_revenueBeforeDepositIsTheSellers() public {
        _customersPay(4e6); // the name points at the escrow from listing on
        _deposit();
        assertEq(e.baseline(), 4e6);
        assertEq(e.windowRevenue(), 0);
        _customersPay(5e6);
        assertEq(e.windowRevenue(), 5e6);
        vm.warp(block.timestamp + WINDOW);
        vm.prank(evaluator);
        e.attest(5e6, bytes32(0), "");
        e.finalize();
        // price 60 + the 4 earned before the deposit to the seller; refund 40 + window revenue 5 to the buyer
        assertEq(usdc.balanceOf(seller), 64e6);
        assertEq(usdc.balanceOf(buyer), 1_000e6 - 100e6 + 40e6 + 5e6);
        assertEq(usdc.balanceOf(address(e)), 0);
    }

    function test_sweepLatePaymentsToTheOwner() public {
        _deposit();
        vm.expectRevert(abi.encodeWithSelector(ProvenueEarnout.WrongStatus.selector, ProvenueEarnout.Status.ACTIVE));
        e.sweep();
        vm.warp(block.timestamp + WINDOW);
        vm.prank(evaluator);
        e.attest(1e6, bytes32(0), "");
        e.finalize();
        _customersPay(3e6); // arrives after settlement
        uint256 b0 = usdc.balanceOf(buyer);
        e.sweep();
        assertEq(usdc.balanceOf(buyer), b0 + 3e6);
    }

    function test_sweepAfterCancelGoesToSeller() public {
        _customersPay(2e6);
        vm.prank(seller);
        e.cancel();
        e.sweep();
        assertEq(usdc.balanceOf(seller), 2e6);
    }
}

/// Native-HBAR mode: token = address(0). Customer revenue arrives as plain value transfers.
contract ProvenueEarnoutNativeTest is Test {
    ProvenueEarnout e;
    address seller = address(0x5E11);
    address buyer = address(0xB0B);
    address evaluator = address(0xE7A1);
    uint256 constant ASK = 50 ether; // stands in for 50 HBAR (tinybars on Hedera)
    uint64 constant WINDOW = 1 hours;
    uint64 constant GRACE = 10 minutes;
    uint256 constant TOKEN_ID = 7;
    uint256 constant RESERVE = 5 ether;

    function setUp() public {
        e = new ProvenueEarnout{value: RESERVE}(address(0), seller, evaluator, ASK, WINDOW, 120_000, GRACE, "weather.provenue.eth", TOKEN_ID);
        vm.deal(buyer, 100 ether);
    }

    function _customersPay(uint256 amt) internal {
        // a plain CryptoTransfer credits the contract without running code: emulate with vm.deal
        vm.deal(address(e), address(e).balance + amt);
    }

    function _settle(uint256 verified) internal {
        vm.warp(block.timestamp + WINDOW);
        vm.prank(evaluator);
        e.attest(verified, keccak256("r"), "");
        e.finalize();
    }

    function test_reserveLivesInTheKeeperNotTheEscrow() public {
        assertEq(address(e.keeper()).balance, RESERVE);
        assertEq(e.gasReserve(), RESERVE);
        assertEq(address(e).balance, 0);
    }

    function test_nativeDepositMustEqualAsk() public {
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(ProvenueEarnout.WrongDeposit.selector, 1 ether, ASK));
        e.deposit{value: 1 ether}(TOKEN_ID);
        vm.prank(buyer);
        e.deposit{value: ASK}(TOKEN_ID);
        assertEq(uint8(e.status()), uint8(ProvenueEarnout.Status.ACTIVE));
    }

    function test_nativeRevenueExcludesDepositAndBaseline() public {
        _customersPay(1 ether); // before the deposit: the seller's
        vm.prank(buyer);
        e.deposit{value: ASK}(TOKEN_ID);
        assertEq(e.baseline(), 1 ether);
        assertEq(e.windowRevenue(), 0);
        _customersPay(3 ether);
        assertEq(e.windowRevenue(), 3 ether);
    }

    function test_nativeSettlesAtMultipleAndPaysOutHbar() public {
        vm.prank(buyer);
        e.deposit{value: ASK}(TOKEN_ID);
        _customersPay(3 ether);
        uint256 b0 = buyer.balance;
        _settle(2 ether); // only 2 of the 3 verified
        // price = min(50, 12 x 2) = 24; refund 26 + window revenue 3 to the buyer; seller gets 24
        assertEq(e.price(), 24 ether);
        assertEq(seller.balance, 24 ether);
        assertEq(buyer.balance, b0 + 26 ether + 3 ether);
        assertEq(address(e).balance, 0);
        assertEq(address(e.keeper()).balance, RESERVE); // untouched
    }

    /// The live testnet failure: HSS charges the scheduled call's gas to its payer while finalize runs.
    /// With the keeper as payer, that charge cannot eat the buyer's window revenue.
    function test_scheduledCallFeeDoesNotTouchRevenue() public {
        vm.prank(buyer);
        e.deposit{value: ASK}(TOKEN_ID);
        _customersPay(0.5 ether);
        vm.deal(address(e.keeper()), RESERVE - 0.4 ether); // fee taken from the payer mid-execution
        uint256 b0 = buyer.balance;
        _settle(0.1 ether);
        assertEq(e.price(), 1.2 ether);
        assertEq(buyer.balance, b0 + (ASK - 1.2 ether) + 0.5 ether);
        assertEq(address(e).balance, 0);
    }

    function test_nativeRefundWithoutAttestation() public {
        _customersPay(2 ether);
        vm.prank(buyer);
        e.deposit{value: ASK}(TOKEN_ID);
        _customersPay(1 ether);
        vm.warp(block.timestamp + WINDOW + GRACE);
        uint256 b0 = buyer.balance;
        e.finalize();
        assertEq(buyer.balance, b0 + ASK);
        assertEq(seller.balance, 3 ether); // window revenue + what it earned before the deposit
    }

    function test_keeperReclaimOnlyAfterClose() public {
        vm.prank(buyer);
        e.deposit{value: ASK}(TOKEN_ID);
        FinalizeKeeper k = e.keeper();
        vm.expectRevert(FinalizeKeeper.NotClosed.selector);
        k.reclaim();
        _settle(1 ether);
        k.reclaim();
        assertEq(seller.balance, 12 ether + RESERVE);
        assertEq(address(k).balance, 0);
    }

    function test_onlyEscrowSchedules() public {
        FinalizeKeeper k = e.keeper();
        vm.expectRevert(FinalizeKeeper.OnlyEscrow.selector);
        k.schedule(1, 1, "");
    }

    function test_sweepAfterSettleGoesToBuyer() public {
        vm.prank(buyer);
        e.deposit{value: ASK}(TOKEN_ID);
        _settle(1 ether);
        _customersPay(2 ether);
        uint256 b0 = buyer.balance;
        e.sweep();
        assertEq(buyer.balance, b0 + 2 ether);
    }

    function test_underGassedDepositRevertsOnHedera() public {
        vm.chainId(296);
        vm.prank(buyer);
        vm.expectPartialRevert(ProvenueEarnout.InsufficientGasForSchedule.selector);
        e.deposit{value: ASK, gas: 800_000}(TOKEN_ID);
        // with enough gas it goes through (the HSS call itself has no code off-Hedera: recorded as failed)
        vm.prank(buyer);
        e.deposit{value: ASK, gas: 2_000_000}(TOKEN_ID);
        assertEq(uint8(e.status()), uint8(ProvenueEarnout.Status.ACTIVE));
    }

    function testFuzz_nativeConservation(uint96 verified, uint64 pre, uint64 revenue) public {
        _customersPay(pre);
        vm.prank(buyer);
        e.deposit{value: ASK}(TOKEN_ID);
        _customersPay(revenue);
        uint256 b0 = buyer.balance;
        _settle(verified);
        assertEq(seller.balance + (buyer.balance - b0), ASK + uint256(pre) + uint256(revenue));
        assertEq(address(e).balance, 0);
        assertLe(e.price(), ASK);
    }
}

