// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ProvenueCustody, IPermissionedRegistry, IPermissionedResolver, IVerifiableFactory} from "../src/ProvenueCustody.sol";

interface IETHRegistrar {
    function makeCommitment(string calldata label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, bytes32 referrer) external pure returns (bytes32);
    function commit(bytes32 commitment) external;
    function register(string calldata label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, address paymentToken, bytes32 referrer) external returns (uint256);
    function getRegisterPrice(string calldata label, uint64 duration, address paymentToken) external view returns (uint256 base, uint256 premium);
}

interface IMockERC20 {
    function mint(address to, uint256 amount) external;
    function approve(address spender, uint256 amount) external returns (bool);
}

interface IRegistryFull is IPermissionedRegistry {
    function setApprovalForAll(address operator, bool approved) external;
    function grantRoles(uint256 anyId, uint256 roleBitmap, address account) external returns (bool);
}

interface IUniversalResolver {
    function resolve(bytes calldata name, bytes calldata data) external view returns (bytes memory, address);
}

interface IResolverRead {
    function text(bytes32 node, string calldata key) external view returns (string memory);
    function addr(bytes32 node, uint256 coinType) external view returns (bytes memory);
}

/// Runs against the REAL ENSv2 deployment on a Sepolia fork:
///   SEPOLIA_RPC_URL=... forge test --match-contract ProvenueCustodyFork -vv
contract ProvenueCustodyForkTest is Test {
    // Addresses from https://docs.ens.domains/learn/deployments (Sepolia ENSv2), mirrored in
    // packages/ens/src/deployments.generated.ts.
    address constant ETH_REGISTRY = 0xD4eBcbBdF463C9c45784603Db0dDD499BC44A8B4;
    address constant ETH_REGISTRAR = 0xf633e7FC17e2bbE0D0965D18ec1821dcB754a3d3;
    address constant VERIFIABLE_FACTORY = 0xDa70306C98E97eCe36F997a21368e53298572991;
    address constant RESOLVER_IMPL = 0x115eb53F0c60696633855F90b138178Fb40b2b2C;
    address constant MOCK_USDC = 0x240b0316Df57887DBBE58b586508b19e633a14aa;
    address constant UNIVERSAL_RESOLVER = 0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe;
    uint256 constant ROLE_SET_ADDRESS = 1 << 0;
    uint256 constant ROLE_SET_RESOLVER = 1 << 24;
    uint256 constant HEDERA_TESTNET_COIN = 0x80000000 | 296;

    IRegistryFull registry = IRegistryFull(ETH_REGISTRY);
    ProvenueCustody custody;
    address seller = makeAddr("seller");
    address sellerAgent = makeAddr("sellerAgent");
    address buyerVault = makeAddr("buyerVault");
    address relayer = makeAddr("relayer");
    address escrow = address(0x0000000000000000000000000000000000abcDeF);
    string label;
    bytes dnsName;
    bytes32 node;

    function setUp() public {
        vm.createSelectFork(vm.envString("SEPOLIA_RPC_URL"));
        label = string.concat("provenue-fork-", vm.toString(block.timestamp));
        dnsName = abi.encodePacked(uint8(bytes(label).length), label, uint8(3), "eth", uint8(0));
        node = keccak256(abi.encodePacked(keccak256(abi.encodePacked(bytes32(0), keccak256("eth"))), keccak256(bytes(label))));

        // seller registers a .eth name through the real ETHRegistrar (commit / reveal, MockUSDC)
        IETHRegistrar reg = IETHRegistrar(ETH_REGISTRAR);
        uint64 duration = 365 days;
        bytes32 secret = keccak256("s");
        vm.startPrank(seller);
        reg.commit(reg.makeCommitment(label, seller, secret, address(0), address(0), duration, bytes32(0)));
        vm.warp(block.timestamp + 61);
        (uint256 base, uint256 premium) = reg.getRegisterPrice(label, duration, MOCK_USDC);
        IMockERC20(MOCK_USDC).mint(seller, base + premium);
        IMockERC20(MOCK_USDC).approve(ETH_REGISTRAR, base + premium);
        reg.register(label, seller, secret, address(0), address(0), duration, MOCK_USDC, bytes32(0));
        vm.stopPrank();

        custody = new ProvenueCustody(IVerifiableFactory(VERIFIABLE_FACTORY), RESOLVER_IMPL, relayer);
    }

    function _list() internal returns (uint256 id, address resolver) {
        string[] memory keys = new string[](2);
        string[] memory vals = new string[](2);
        keys[0] = "agent-context";
        vals[0] = "weather agent: forecasts for 0.01 USDC per call via x402";
        keys[1] = "agent-endpoint[x402]";
        vals[1] = "https://weather.example/v1/forecast";
        string[] memory delegated = new string[](3);
        delegated[0] = "agent-context";
        delegated[1] = "agent-endpoint[x402]";
        delegated[2] = "agent-endpoint[mcp]";
        vm.startPrank(seller);
        registry.setApprovalForAll(address(custody), true);
        id = custody.list(
            ProvenueCustody.ListParams({
                registry: registry,
                labelhash: uint256(keccak256(bytes(label))),
                dnsName: dnsName,
                sellerAgent: sellerAgent,
                hederaCoinType: HEDERA_TESTNET_COIN,
                escrowAddress: abi.encodePacked(escrow),
                paymentPreference: hex"000100000201281400000000000000000000000000000000000068cdda",
                textKeys: keys,
                textValues: vals,
                delegatedKeys: delegated,
                hederaEscrow: "0.0.123456"
            })
        );
        vm.stopPrank();
        (ProvenueCustody.Deal memory d,) = custody.deal(id);
        resolver = d.resolver;
    }

    function _resolveText(string memory key) internal view returns (string memory) {
        (bytes memory r,) = IUniversalResolver(UNIVERSAL_RESOLVER).resolve(dnsName, abi.encodeCall(IResolverRead.text, (node, key)));
        return abi.decode(r, (string));
    }

    function _resolveHederaAddr() internal view returns (bytes memory) {
        (bytes memory r,) = IUniversalResolver(UNIVERSAL_RESOLVER).resolve(dnsName, abi.encodeCall(IResolverRead.addr, (node, HEDERA_TESTNET_COIN)));
        return abi.decode(r, (bytes));
    }

    function test_listPutsNameInCustodyAndPointsPaymentsAtEscrow() public {
        (uint256 id,) = _list();
        (ProvenueCustody.Deal memory d,) = custody.deal(id);
        assertEq(registry.ownerOf(d.tokenId), address(custody));
        assertEq(_resolveHederaAddr(), abi.encodePacked(escrow));
        assertEq(_resolveText("agent-endpoint[x402]"), "https://weather.example/v1/forecast");
    }

    function test_sellerAgentCanUpdateEndpointButNotPaymentRouting() public {
        (, address resolver) = _list();
        IPermissionedResolver r = IPermissionedResolver(resolver);
        // allowed: operational key
        vm.prank(sellerAgent);
        r.setText(dnsName, "agent-endpoint[x402]", "https://weather-v2.example/v1/forecast");
        assertEq(_resolveText("agent-endpoint[x402]"), "https://weather-v2.example/v1/forecast");
        // rejected: repoint payments away from the escrow
        vm.prank(sellerAgent);
        vm.expectRevert();
        r.setAddress(dnsName, HEDERA_TESTNET_COIN, abi.encodePacked(sellerAgent));
        vm.prank(sellerAgent);
        vm.expectRevert();
        r.setData(dnsName, "payment-preference", hex"00");
        // rejected: a key that was not delegated
        vm.prank(sellerAgent);
        vm.expectRevert();
        r.setText(dnsName, "description", "x");
        assertEq(_resolveHederaAddr(), abi.encodePacked(escrow));
    }

    function test_releaseToBuyerRevokesDelegationsThenMovesName() public {
        (uint256 id, address resolver) = _list();
        vm.prank(relayer);
        custody.release(id, true, buyerVault, keccak256("hedera-settled"));
        (ProvenueCustody.Deal memory d,) = custody.deal(id);
        assertEq(registry.ownerOf(d.tokenId), buyerVault);
        IPermissionedResolver r = IPermissionedResolver(resolver);
        // the seller lost its delegation
        vm.prank(sellerAgent);
        vm.expectRevert();
        r.setText(dnsName, "agent-endpoint[x402]", "https://hijack.example");
        // the buyer now controls everything, including payment routing
        vm.prank(buyerVault);
        r.setAddress(dnsName, HEDERA_TESTNET_COIN, abi.encodePacked(buyerVault));
        assertEq(_resolveHederaAddr(), abi.encodePacked(buyerVault));
        // and custody kept nothing
        vm.prank(address(custody));
        vm.expectRevert();
        r.setText(dnsName, "agent-context", "custody");
    }

    function test_refundReturnsNameToSeller() public {
        (uint256 id,) = _list();
        vm.prank(relayer);
        custody.release(id, false, buyerVault, keccak256("hedera-refunded"));
        (ProvenueCustody.Deal memory d,) = custody.deal(id);
        assertEq(registry.ownerOf(d.tokenId), seller);
    }

    function test_onlyRelayerReleases_onlyOwnerLists() public {
        (uint256 id,) = _list();
        vm.expectRevert(ProvenueCustody.NotRelayer.selector);
        custody.release(id, true, buyerVault, bytes32(0));
        vm.prank(relayer);
        custody.release(id, true, buyerVault, bytes32(0));
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(ProvenueCustody.BadStatus.selector, ProvenueCustody.Status.RELEASED_TO_BUYER));
        custody.release(id, true, buyerVault, bytes32(0));
    }

    function test_roleChangeRegeneratesTokenId_STALE() public {
        uint256 lh = uint256(keccak256(bytes(label)));
        uint256 before = registry.getTokenId(lh);
        // seller quietly delegates resolver control to someone else after advertising the listing
        vm.prank(seller);
        registry.grantRoles(lh, ROLE_SET_RESOLVER, makeAddr("someoneElse"));
        assertTrue(registry.getTokenId(lh) != before, "token id must regenerate on role change");
    }

    function test_transferUnsafeWhileOthersHoldRoles() public {
        uint256 lh = uint256(keccak256(bytes(label)));
        vm.prank(seller);
        registry.grantRoles(lh, ROLE_SET_RESOLVER, makeAddr("someoneElse"));
        vm.startPrank(seller);
        registry.setApprovalForAll(address(custody), true);
        uint256 tid = registry.getTokenId(lh);
        vm.expectRevert(); // TransferUnsafeWithMultipleAssignees
        registry.safeTransferFrom(seller, address(custody), tid, 1, "");
        vm.stopPrank();
    }
}
