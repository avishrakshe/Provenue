// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IERC20Min {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function balanceOf(address who) external view returns (uint256);
}

interface IEarnoutClosed {
    function closed() external view returns (bool);
}

/// @title FinalizeKeeper
/// @notice Holds the HBAR that pays for an escrow's scheduled finalize and creates that schedule.
/// HIP-1215 charges a scheduled call's gas to the contract that scheduled it, and on Hedera that
/// charge is taken from the payer's balance while the call runs. If the escrow scheduled itself, the
/// charge would come out of the money it is measuring (deposit + customer revenue), so a separate
/// keeper schedules `escrow.finalize()` and pays for it. Unused HBAR goes back to the seller.
contract FinalizeKeeper {
    address internal constant HSS = address(0x16b);

    address public immutable escrow;
    address public immutable reclaimTo;

    error OnlyEscrow();
    error NotClosed();
    error TransferFailed();

    constructor(address reclaimTo_) payable {
        escrow = msg.sender;
        reclaimTo = reclaimTo_;
    }

    /// Top-ups for the scheduled call.
    receive() external payable {}

    function schedule(uint256 at, uint256 gasLimit, bytes calldata callData) external returns (int64 code, address scheduleAddress) {
        if (msg.sender != escrow) revert OnlyEscrow();
        (bool ok, bytes memory res) = HSS.call(
            abi.encodeWithSignature("scheduleCall(address,uint256,uint256,uint64,bytes)", escrow, at, gasLimit, uint64(0), callData)
        );
        if (ok && res.length >= 64) return abi.decode(res, (int64, address));
        return (int64(-1), address(0));
    }

    /// After the deal is closed, the unused reserve returns to the seller who funded it.
    function reclaim() external {
        if (!IEarnoutClosed(escrow).closed()) revert NotClosed();
        (bool ok,) = payable(reclaimTo).call{value: address(this).balance}("");
        if (!ok) revert TransferFailed();
    }
}

/// @title ProvenueEarnout
/// @notice Earn-out escrow for ONE listed agent business on Hedera.
///
/// Lifecycle:
///   LISTED --deposit()--> ACTIVE --(window ends, evaluator attests)--> finalize() --> SETTLED
///   LISTED --markStale()/cancel()--> STALE / CANCELLED          ACTIVE --(no attestation by deadline)--> finalize() --> REFUNDED
///
/// From listing on, the business's ENS payment address points at THIS contract, so customers keep paying
/// the same name and the money lands here: USDC as plain HTS transfers (the contract is associated with
/// the token at construction), or HBAR as plain CryptoTransfers in native mode (token = address(0)).
///   - revenue that arrived before the deposit (`baseline`) is the seller's;
///   - window revenue = balance - deposit - baseline goes to the buyer, who owns the business from deposit;
///   - anything arriving after settlement is swept to whoever owns the business then.
///
/// At `windowEnd + attestGrace` a Hedera Schedule Service (HIP-1215) scheduled call, created and paid by
/// the FinalizeKeeper, runs `finalize()`. Anyone may also call it after that time. Price = min(ask,
/// multiple x verified revenue), where verified revenue is attested by the evaluator (the Provenue
/// Auditor) from its Proof-of-Real-Revenue report (the report hash is stored on-chain, its body on HCS).
contract ProvenueEarnout is IEarnoutClosed {
    enum Status { LISTED, ACTIVE, SETTLED, REFUNDED, CANCELLED, STALE }

    address internal constant HTS = address(0x167);
    int64 internal constant HEDERA_SUCCESS = 22;
    uint256 internal constant FINALIZE_GAS = 400_000;
    /// Gas the HSS scheduleCall needs on Hedera (measured ~1.4M on testnet, with margin). Checked before
    /// scheduling so an under-gassed deposit reverts instead of silently skipping the schedule; gas
    /// estimation therefore never settles on a limit where scheduling fails.
    uint256 public constant MIN_SCHEDULE_GAS = 1_700_000;

    /// address(0) = native HBAR escrow (amounts in tinybars on Hedera); otherwise an HTS token (ERC-20 facade).
    IERC20Min public immutable token;
    bool public immutable native;
    FinalizeKeeper public immutable keeper;
    address public immutable seller;
    address public immutable evaluator;
    uint256 public immutable askPrice;
    uint64 public immutable windowSeconds;
    /// Revenue multiple in basis points (12x = 120_000).
    uint32 public immutable multipleBps;
    uint64 public immutable attestGrace;
    /// ENS name of the business and its ENSv2 token id at listing time (anti bait-and-switch).
    string public ensName;
    uint256 public immutable ensTokenIdAtListing;

    Status public status;
    address public buyer;
    uint256 public deposited;
    /// Revenue already in the escrow when the buyer deposited: the seller's.
    uint256 public baseline;
    uint64 public windowStart;
    uint64 public windowEnd;
    bool public attested;
    uint256 public verifiedRevenue;
    bytes32 public reportHash;
    address public finalizeSchedule;
    uint256 public price;

    event Listed(address indexed seller, string ensName, uint256 ensTokenId, uint256 askPrice, uint64 windowSeconds, uint32 multipleBps);
    event Deposited(address indexed buyer, uint256 amount, uint64 windowStart, uint64 windowEnd);
    event FinalizeScheduled(address schedule, uint256 at);
    event FinalizeScheduleFailed(int64 responseCode, uint256 at);
    event Attested(uint256 verifiedRevenue, bytes32 reportHash, address submittedBy);
    event Settled(address indexed buyer, address indexed seller, uint256 price, uint256 refund, uint256 windowRevenue, bytes32 reportHash);
    event Refunded(address indexed buyer, uint256 refund, uint256 windowRevenueToSeller);
    event Swept(address indexed to, uint256 amount);
    event MarkedStale(uint256 observedTokenId);
    event Cancelled();

    error WrongStatus(Status have);
    error NotEvaluator();
    error BadSignature();
    error WindowOpen();
    error TooEarly();
    error StaleListing(uint256 expected, uint256 observed);
    error TransferFailed();
    error AssociationFailed(int64 code);
    error WrongDeposit(uint256 sent, uint256 expected);
    error InsufficientGasForSchedule(uint256 have, uint256 need);

    /// msg.value funds the FinalizeKeeper (HBAR for the scheduled finalize call).
    constructor(
        address token_,
        address seller_,
        address evaluator_,
        uint256 askPrice_,
        uint64 windowSeconds_,
        uint32 multipleBps_,
        uint64 attestGrace_,
        string memory ensName_,
        uint256 ensTokenId_
    ) payable {
        token = IERC20Min(token_);
        native = token_ == address(0);
        keeper = new FinalizeKeeper{value: msg.value}(seller_);
        seller = seller_;
        evaluator = evaluator_;
        askPrice = askPrice_;
        windowSeconds = windowSeconds_;
        multipleBps = multipleBps_;
        attestGrace = attestGrace_;
        ensName = ensName_;
        ensTokenIdAtListing = ensTokenId_;
        if (!native && _onHedera()) {
            (bool ok, bytes memory res) =
                HTS.call(abi.encodeWithSignature("associateToken(address,address)", address(this), token_));
            int64 code = ok && res.length >= 32 ? abi.decode(res, (int64)) : int64(21);
            if (code != HEDERA_SUCCESS) revert AssociationFailed(code);
        }
        emit Listed(seller_, ensName_, ensTokenId_, askPrice_, windowSeconds_, multipleBps_);
    }

    /// Customer payments sent as EVM value transfers (plain CryptoTransfers credit the balance without
    /// running code). Gas-reserve top-ups go to `keeper`, not here.
    receive() external payable {}

    /// HBAR available for the scheduled finalize call.
    function gasReserve() external view returns (uint256) {
        return address(keeper).balance;
    }

    function closed() public view returns (bool) {
        return status != Status.LISTED && status != Status.ACTIVE;
    }

    // ---------------------------------------------------------------- listing phase

    /// The buyer pays the ask price into escrow. `observedEnsTokenId` is the ENSv2 token id the buyer
    /// just read on Sepolia; if roles changed since listing, the token id changed and this reverts.
    function deposit(uint256 observedEnsTokenId) external payable {
        if (status != Status.LISTED) revert WrongStatus(status);
        if (observedEnsTokenId != ensTokenIdAtListing) revert StaleListing(ensTokenIdAtListing, observedEnsTokenId);
        buyer = msg.sender;
        deposited = askPrice;
        windowStart = uint64(block.timestamp);
        windowEnd = uint64(block.timestamp) + windowSeconds;
        status = Status.ACTIVE;
        if (native) {
            if (msg.value != askPrice) revert WrongDeposit(msg.value, askPrice);
            baseline = address(this).balance - msg.value;
        } else {
            if (msg.value != 0) revert WrongDeposit(msg.value, 0);
            baseline = token.balanceOf(address(this));
            if (!token.transferFrom(msg.sender, address(this), askPrice)) revert TransferFailed();
        }
        emit Deposited(msg.sender, askPrice, windowStart, windowEnd);
        _scheduleFinalize(uint256(windowEnd) + attestGrace + 1);
    }

    /// The evaluator (or the relayer, on its behalf) reports that the name's token id changed before deposit.
    function markStale(uint256 observedTokenId) external {
        if (msg.sender != evaluator) revert NotEvaluator();
        if (status != Status.LISTED) revert WrongStatus(status);
        status = Status.STALE;
        emit MarkedStale(observedTokenId);
    }

    function cancel() external {
        if (msg.sender != seller) revert NotEvaluator();
        if (status != Status.LISTED) revert WrongStatus(status);
        status = Status.CANCELLED;
        emit Cancelled();
    }

    // ---------------------------------------------------------------- earn-out phase

    /// Customer revenue received since the deposit (everything above the deposit and the baseline).
    function windowRevenue() public view returns (uint256) {
        if (status != Status.ACTIVE) return 0;
        uint256 held = deposited + baseline;
        uint256 bal = _balance();
        return bal > held ? bal - held : 0;
    }

    /// Digest the evaluator signs (EIP-191 personal message over the packed fields).
    function attestationDigest(uint256 verifiedRevenue_, bytes32 reportHash_) public view returns (bytes32) {
        bytes32 inner = keccak256(abi.encode(block.chainid, address(this), verifiedRevenue_, reportHash_));
        return keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", inner));
    }

    /// Records verified revenue for the window. Callable by the evaluator, or by anyone carrying the
    /// evaluator's signature (so the Auditor's key never needs HBAR on this contract's network).
    function attest(uint256 verifiedRevenue_, bytes32 reportHash_, bytes calldata sig) external {
        if (status != Status.ACTIVE) revert WrongStatus(status);
        if (block.timestamp < windowEnd) revert WindowOpen();
        if (msg.sender != evaluator) {
            if (_recover(attestationDigest(verifiedRevenue_, reportHash_), sig) != evaluator) revert BadSignature();
        }
        attested = true;
        verifiedRevenue = verifiedRevenue_;
        reportHash = reportHash_;
        emit Attested(verifiedRevenue_, reportHash_, msg.sender);
    }

    /// Settles the deal. Runs as the HSS scheduled call at windowEnd + attestGrace, or by anyone later;
    /// once attested it may run as soon as the window has ended.
    function finalize() external {
        if (status != Status.ACTIVE) revert WrongStatus(status);
        if (block.timestamp < windowEnd) revert WindowOpen();
        uint256 revenue = windowRevenue();
        uint256 pre = baseline;
        if (attested) {
            uint256 byRevenue = (verifiedRevenue * multipleBps) / 10_000;
            uint256 p = byRevenue < askPrice ? byRevenue : askPrice;
            uint256 refund = deposited - p;
            price = p;
            status = Status.SETTLED;
            _pay(seller, p + pre);
            _pay(buyer, refund + revenue);
            emit Settled(buyer, seller, p, refund, revenue, reportHash);
        } else {
            if (block.timestamp < uint256(windowEnd) + attestGrace) revert TooEarly();
            status = Status.REFUNDED;
            uint256 refund = deposited;
            _pay(buyer, refund);
            _pay(seller, revenue + pre);
            emit Refunded(buyer, refund, revenue);
        }
    }

    /// After the deal is closed, payments that still arrive (the name keeps pointing here until custody
    /// releases it) go to whoever owns the business: the buyer after SETTLED, the seller otherwise.
    function sweep() external {
        if (!closed()) revert WrongStatus(status);
        uint256 amount = _balance();
        address to = status == Status.SETTLED ? buyer : seller;
        _pay(to, amount);
        emit Swept(to, amount);
    }

    // ---------------------------------------------------------------- internals

    function _onHedera() internal view returns (bool) {
        return block.chainid == 295 || block.chainid == 296 || block.chainid == 297;
    }

    function _balance() internal view returns (uint256) {
        return native ? address(this).balance : token.balanceOf(address(this));
    }

    function _pay(address to, uint256 amount) internal {
        if (amount == 0) return;
        if (native) {
            (bool ok,) = payable(to).call{value: amount}("");
            if (!ok) revert TransferFailed();
            return;
        }
        if (!token.transfer(to, amount)) revert TransferFailed();
    }

    function _scheduleFinalize(uint256 at) internal {
        if (_onHedera() && gasleft() < MIN_SCHEDULE_GAS) revert InsufficientGasForSchedule(gasleft(), MIN_SCHEDULE_GAS);
        (int64 code, address schedule) = keeper.schedule(at, FINALIZE_GAS, abi.encodeWithSelector(this.finalize.selector));
        if (code == HEDERA_SUCCESS) {
            finalizeSchedule = schedule;
            emit FinalizeScheduled(schedule, at);
            return;
        }
        emit FinalizeScheduleFailed(code, at);
    }

    function _recover(bytes32 digest, bytes calldata sig) internal pure returns (address) {
        if (sig.length != 65) return address(0);
        bytes32 r = bytes32(sig[0:32]);
        bytes32 s = bytes32(sig[32:64]);
        uint8 v = uint8(sig[64]);
        if (v < 27) v += 27;
        // reject malleable signatures (upper half s)
        if (uint256(s) > 0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0) return address(0);
        return ecrecover(digest, v, r, s);
    }
}
