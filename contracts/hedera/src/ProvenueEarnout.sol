// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IERC20Min {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function balanceOf(address who) external view returns (uint256);
}

/// @title ProvenueEarnout
/// @notice Earn-out escrow for ONE listed agent business on Hedera.
///
/// Lifecycle:
///   LISTED --deposit()--> ACTIVE --(window ends, evaluator attests)--> finalize() --> SETTLED
///   LISTED --markStale()/cancel()--> STALE / CANCELLED          ACTIVE --(no attestation by deadline)--> finalize() --> REFUNDED
///
/// During the earn-out window the business's ENS payment address points at THIS contract, so the
/// customers keep paying the same name and the money lands here (plain HTS transfers; the contract
/// is associated with the token at construction). Window revenue is therefore `balance - deposit`.
///
/// At `windowEnd + attestGrace` a Hedera Schedule Service (HIP-1215) scheduled call runs
/// `finalize()`. Anyone may also call it after that time. Price = min(ask, multiple x verified revenue),
/// where verified revenue is attested by the evaluator (the Provenue Auditor) from its
/// Proof-of-Real-Revenue report (the report hash is stored on-chain and its body is on HCS).
contract ProvenueEarnout {
    enum Status { LISTED, ACTIVE, SETTLED, REFUNDED, CANCELLED, STALE }

    address internal constant HTS = address(0x167);
    address internal constant HSS = address(0x16b);
    int64 internal constant HEDERA_SUCCESS = 22;
    uint256 internal constant FINALIZE_GAS = 400_000;

    /// address(0) = native HBAR escrow (amounts in tinybars on Hedera); otherwise an HTS token (ERC-20 facade).
    IERC20Min public immutable token;
    bool public immutable native;
    /// HBAR held for the HSS-scheduled finalize call; never counted as revenue.
    uint256 public gasReserve;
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
        gasReserve = msg.value;
        seller = seller_;
        evaluator = evaluator_;
        askPrice = askPrice_;
        windowSeconds = windowSeconds_;
        multipleBps = multipleBps_;
        attestGrace = attestGrace_;
        ensName = ensName_;
        ensTokenIdAtListing = ensTokenId_;
        if (!native && (block.chainid == 295 || block.chainid == 296 || block.chainid == 297)) {
            (bool ok, bytes memory res) =
                HTS.call(abi.encodeWithSignature("associateToken(address,address)", address(this), token_));
            int64 code = ok && res.length >= 32 ? abi.decode(res, (int64)) : int64(21);
            if (code != HEDERA_SUCCESS) revert AssociationFailed(code);
        }
        emit Listed(seller_, ensName_, ensTokenId_, askPrice_, windowSeconds_, multipleBps_);
    }

    /// HBAR for the scheduled finalize call (top-ups before the window opens). In native mode, customer
    /// payments arrive as plain CryptoTransfers (no code runs) and are measured from the balance.
    receive() external payable {
        if (status == Status.LISTED) gasReserve += msg.value;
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
        } else {
            if (msg.value != 0) revert WrongDeposit(msg.value, 0);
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

    /// Customer revenue received during the window (everything above the buyer's deposit).
    function windowRevenue() public view returns (uint256) {
        if (status != Status.ACTIVE) return 0;
        if (native) {
            uint256 nbal = address(this).balance;
            uint256 held = deposited + gasReserve;
            return nbal > held ? nbal - held : 0;
        }
        uint256 bal = token.balanceOf(address(this));
        return bal > deposited ? bal - deposited : 0;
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
        if (attested) {
            uint256 byRevenue = (verifiedRevenue * multipleBps) / 10_000;
            uint256 p = byRevenue < askPrice ? byRevenue : askPrice;
            uint256 refund = deposited - p;
            price = p;
            status = Status.SETTLED;
            _pay(seller, p);
            _pay(buyer, refund + revenue);
            emit Settled(buyer, seller, p, refund, revenue, reportHash);
        } else {
            if (block.timestamp < uint256(windowEnd) + attestGrace) revert TooEarly();
            status = Status.REFUNDED;
            uint256 refund = deposited;
            _pay(buyer, refund);
            _pay(seller, revenue);
            emit Refunded(buyer, refund, revenue);
        }
    }

    // ---------------------------------------------------------------- internals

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
        (bool ok, bytes memory res) = HSS.call(
            abi.encodeWithSignature(
                "scheduleCall(address,uint256,uint256,uint64,bytes)",
                address(this),
                at,
                FINALIZE_GAS,
                uint64(0),
                abi.encodeWithSelector(this.finalize.selector)
            )
        );
        if (ok && res.length >= 64) {
            (int64 code, address schedule) = abi.decode(res, (int64, address));
            if (code == HEDERA_SUCCESS) {
                finalizeSchedule = schedule;
                emit FinalizeScheduled(schedule, at);
                return;
            }
            emit FinalizeScheduleFailed(code, at);
            return;
        }
        emit FinalizeScheduleFailed(-1, at);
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
