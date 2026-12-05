// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

// Interfaces match the ENSv2 Sepolia deployment (ensdomains/contracts-v2 commit 5026725d).
interface IPermissionedRegistry {
    function safeTransferFrom(address from, address to, uint256 id, uint256 value, bytes calldata data) external;
    function unsafeTransfer(address to, uint256 tokenId, bytes calldata data) external;
    function isEmancipated() external view returns (bool);
    function setResolver(uint256 anyId, address resolver) external;
    function getTokenId(uint256 anyId) external view returns (uint256);
    function ownerOf(uint256 tokenId) external view returns (address);
    function roles(uint256 anyId, address account) external view returns (uint256);
}

interface IPermissionedResolver {
    struct Grant {
        address account;
        uint256 roleBitmap;
    }

    function initialize(Grant[] calldata grants, bytes[] calldata calls) external;
    function setText(bytes calldata name, string calldata key, string calldata value) external;
    function setData(bytes calldata name, string calldata key, bytes calldata value) external;
    function setAddress(bytes calldata name, uint256 coinType, bytes calldata addressBytes) external;
    function grantSetterRoles(bytes calldata setter, address account) external returns (bool);
    function revokeRoles(uint256 resource, uint256 roleBitmap, address account) external returns (bool);
    function grantRootRoles(uint256 roleBitmap, address account) external returns (bool);
    function revokeRootRoles(uint256 roleBitmap, address account) external returns (bool);
}

interface IVerifiableFactory {
    function deployProxy(address implementation, uint256 salt, bytes memory data) external returns (address proxy);
}

/// @title ProvenueCustody
/// @notice Holds an agent business's ENS name during a Provenue earn-out (the escrow lives on Hedera).
///
/// On `list`:
///  1. the name's registry token moves seller -> custody (with it, the seller's registry roles);
///  2. custody deploys a FRESH PermissionedResolver for this deal (EAC roles are scoped per resolver
///     instance and record key, not per name, so one resolver per business);
///  3. custody points the name at it, sets the Hedera payment address (ENSIP-11 coin type) to the
///     Hedera escrow and the ENSIP-31 payment-preference record;
///  4. custody delegates ONLY the seller agent's operational text keys (agent-endpoint[*], agent-context)
///     back to the seller with `grantSetterRoles`. The seller keeps running the business at the same
///     name, but setAddress / payment-preference revert for it (EACUnauthorizedAccountRoles).
///
/// On `release` (relayer, after the Hedera escrow finalizes): every delegated role is revoked FIRST,
/// resolver admin goes to the new owner, custody renounces, then the name moves (registry roles stay
/// single-assignee, so the transfer is safe: no TransferUnsafeWithMultipleAssignees).
contract ProvenueCustody {
    // PermissionedResolverLib (deployed commit)
    uint256 internal constant ROLE_SET_ADDRESS = 1 << 0;
    uint256 internal constant ROLE_SET_TEXT = 1 << 4;
    uint256 internal constant ROLE_SET_CONTENTHASH = 1 << 8;
    uint256 internal constant ROLE_SET_ABI = 1 << 12;
    uint256 internal constant ROLE_SET_INTERFACE = 1 << 16;
    uint256 internal constant ROLE_SET_NAME = 1 << 20;
    uint256 internal constant ROLE_SET_DATA = 1 << 24;
    uint256 internal constant ROLE_LINK = 1 << 28;
    uint256 internal constant ALL_RESOLVER_ROLES = ROLE_SET_ADDRESS | ROLE_SET_TEXT | ROLE_SET_CONTENTHASH
        | ROLE_SET_ABI | ROLE_SET_INTERFACE | ROLE_SET_NAME | ROLE_SET_DATA | ROLE_LINK;
    uint256 internal constant ALL_RESOLVER_ROLES_AND_ADMIN = ALL_RESOLVER_ROLES | (ALL_RESOLVER_ROLES << 128);

    enum Status { NONE, IN_CUSTODY, RELEASED_TO_BUYER, RETURNED_TO_SELLER }

    struct Deal {
        address seller;
        address sellerAgent;
        IPermissionedRegistry registry;
        uint256 tokenId;
        address resolver;
        Status status;
        address newOwner;
        string hederaEscrow;
        bytes dnsName;
    }

    IVerifiableFactory public immutable factory;
    address public immutable resolverImpl;
    address public owner;
    address public relayer;
    uint256 public dealCount;
    mapping(uint256 => Deal) internal _deals;
    mapping(uint256 => string[]) internal _delegatedKeys;

    event Listed(uint256 indexed dealId, address indexed seller, address sellerAgent, address registry, uint256 tokenId, address resolver, string hederaEscrow);
    event Delegated(uint256 indexed dealId, string key, address sellerAgent);
    event Released(uint256 indexed dealId, address indexed newOwner, bool toBuyer, bytes32 hederaRef);
    event RelayerChanged(address relayer);

    error NotOwner();
    error NotRelayer();
    error NotNameOwner(address actual);
    error BadStatus(Status s);
    error LengthMismatch();

    constructor(IVerifiableFactory factory_, address resolverImpl_, address relayer_) {
        factory = factory_;
        resolverImpl = resolverImpl_;
        owner = msg.sender;
        relayer = relayer_;
    }

    function setRelayer(address r) external {
        if (msg.sender != owner) revert NotOwner();
        relayer = r;
        emit RelayerChanged(r);
    }

    function deal(uint256 id) external view returns (Deal memory d, string[] memory delegatedKeys) {
        return (_deals[id], _delegatedKeys[id]);
    }

    struct ListParams {
        IPermissionedRegistry registry;
        uint256 labelhash; // uint256(keccak256(label)) in `registry`
        bytes dnsName; // DNS-encoded full name, e.g. \x07weather\x08provenue\x03eth\x00
        address sellerAgent;
        uint256 hederaCoinType; // 0x80000000 | 295 / 296
        bytes escrowAddress; // 20-byte EVM address of the Hedera escrow contract
        bytes paymentPreference; // ENSIP-31 value (ERC-7930 entries)
        string[] textKeys; // initial records (e.g. agent-context, agent-endpoint[x402])
        string[] textValues;
        string[] delegatedKeys; // keys the seller agent may keep updating
        string hederaEscrow; // Hedera contract id of the earn-out escrow, for the relayer
    }

    /// Seller first calls registry.setApprovalForAll(custody, true).
    function list(ListParams calldata p) external returns (uint256 id) {
        if (p.textKeys.length != p.textValues.length) revert LengthMismatch();
        uint256 tokenId = p.registry.getTokenId(p.labelhash);
        address current = p.registry.ownerOf(tokenId);
        if (current != msg.sender) revert NotNameOwner(current);

        id = ++dealCount;
        _move(p.registry, msg.sender, address(this), tokenId);

        IPermissionedResolver.Grant[] memory grants = new IPermissionedResolver.Grant[](1);
        grants[0] = IPermissionedResolver.Grant(address(this), ALL_RESOLVER_ROLES_AND_ADMIN);
        address resolver = factory.deployProxy(
            resolverImpl,
            uint256(keccak256(abi.encode(block.chainid, address(this), id))),
            abi.encodeCall(IPermissionedResolver.initialize, (grants, new bytes[](0)))
        );
        p.registry.setResolver(tokenId, resolver);

        IPermissionedResolver r = IPermissionedResolver(resolver);
        r.setAddress(p.dnsName, p.hederaCoinType, p.escrowAddress);
        r.setData(p.dnsName, "payment-preference", p.paymentPreference);
        for (uint256 i; i < p.textKeys.length; ++i) r.setText(p.dnsName, p.textKeys[i], p.textValues[i]);
        for (uint256 i; i < p.delegatedKeys.length; ++i) {
            r.grantSetterRoles(abi.encodeCall(IPermissionedResolver.setText, (p.dnsName, p.delegatedKeys[i], "")), p.sellerAgent);
            _delegatedKeys[id].push(p.delegatedKeys[i]);
            emit Delegated(id, p.delegatedKeys[i], p.sellerAgent);
        }

        _deals[id] = Deal({
            seller: msg.sender,
            sellerAgent: p.sellerAgent,
            registry: p.registry,
            tokenId: tokenId,
            resolver: resolver,
            status: Status.IN_CUSTODY,
            newOwner: address(0),
            hederaEscrow: p.hederaEscrow,
            dnsName: p.dnsName
        });
        emit Listed(id, msg.sender, p.sellerAgent, address(p.registry), tokenId, resolver, p.hederaEscrow);
    }

    /// Relayer: the Hedera escrow settled (toBuyer) or refunded (back to seller).
    function release(uint256 id, bool toBuyer, address buyer, bytes32 hederaRef) external {
        release(id, toBuyer, buyer, buyer, hederaRef);
    }

    /// Same, with the name token and the resolver admin going to different buyer addresses: a Bloxchain
    /// Deed Vault administers the resolver itself but holds the name through a ProvenueDeedHolder
    /// (BasicAccount does not accept ERC-1155).
    function release(uint256 id, bool toBuyer, address buyerNameHolder, address buyerResolverAdmin, bytes32 hederaRef)
        public
    {
        if (msg.sender != relayer) revert NotRelayer();
        Deal storage d = _deals[id];
        if (d.status != Status.IN_CUSTODY) revert BadStatus(d.status);
        address to = toBuyer ? buyerNameHolder : d.seller;
        address admin = toBuyer ? buyerResolverAdmin : d.seller;
        IPermissionedResolver r = IPermissionedResolver(d.resolver);

        // 1. revoke every delegated record role before anything moves
        string[] storage keys = _delegatedKeys[id];
        for (uint256 i; i < keys.length; ++i) {
            r.revokeRoles(uint256(keccak256(bytes(keys[i]))), ROLE_SET_TEXT, d.sellerAgent);
        }
        // 2. resolver admin to the new owner, then custody renounces
        r.grantRootRoles(ALL_RESOLVER_ROLES_AND_ADMIN, admin);
        r.revokeRootRoles(ALL_RESOLVER_ROLES_AND_ADMIN, address(this));
        // 3. the name (and its registry roles) moves last
        d.status = toBuyer ? Status.RELEASED_TO_BUYER : Status.RETURNED_TO_SELLER;
        d.newOwner = to;
        _move(d.registry, address(this), to, d.tokenId);
        emit Released(id, to, toBuyer, hederaRef);
    }

    /// Emancipated registries (e.g. .eth) allow safeTransferFrom. Subname registries are not emancipated and
    /// only allow unsafeTransfer (owner approval + ROLE_CAN_TRANSFER_ADMIN still required). Custody revokes every
    /// delegated role before a name moves, so skipping the multi-assignee check never leaves a stray grant.
    function _move(IPermissionedRegistry registry, address from, address to, uint256 tokenId) internal {
        bool emancipated;
        try registry.isEmancipated() returns (bool e) {
            emancipated = e;
        } catch {
            emancipated = true;
        }
        if (emancipated) registry.safeTransferFrom(from, to, tokenId, 1, "");
        else registry.unsafeTransfer(to, tokenId, "");
    }

    function onERC1155Received(address, address, uint256, uint256, bytes calldata) external pure returns (bytes4) {
        return this.onERC1155Received.selector;
    }

    function onERC1155BatchReceived(address, address, uint256[] calldata, uint256[] calldata, bytes calldata)
        external
        pure
        returns (bytes4)
    {
        return this.onERC1155BatchReceived.selector;
    }

    function supportsInterface(bytes4 id) external pure returns (bool) {
        return id == 0x4e2312e0 || id == 0x01ffc9a7; // ERC1155Receiver, ERC165
    }
}
