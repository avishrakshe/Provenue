// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IRegistryTransfer {
    function safeTransferFrom(address from, address to, uint256 id, uint256 value, bytes calldata data) external;
    function setResolver(uint256 anyId, address resolver) external;
}

/// @title ProvenueDeedHolder
/// @notice Holds ENSv2 name tokens (ERC-1155) for a Bloxchain Deed Vault.
/// @dev Bloxchain's BasicAccount rejects ERC-1155 receipts (`onERC1155Received` -> NotSupported), so it
///      cannot hold ENSv2 names directly. This holder accepts them and only obeys the vault: every
///      action on a held name is a call FROM the vault, i.e. a governed Bloxchain execution (allowlisted
///      target + role permission + broadcaster, or owner time lock). The holder has no owner, no admin
///      and no upgrade path.
contract ProvenueDeedHolder {
    address public immutable vault;

    event NameTransferred(address indexed registry, uint256 indexed tokenId, address indexed to);
    event ResolverSet(address indexed registry, uint256 indexed tokenId, address resolver);

    error OnlyVault();

    constructor(address vault_) {
        vault = vault_;
    }

    modifier onlyVault() {
        if (msg.sender != vault) revert OnlyVault();
        _;
    }

    /// Moves a held name. In the vault this selector is granted to the OWNER only, behind the time lock.
    function transferName(IRegistryTransfer registry, uint256 tokenId, address to) external onlyVault {
        registry.safeTransferFrom(address(this), to, tokenId, 1, "");
        emit NameTransferred(address(registry), tokenId, to);
    }

    function setResolver(IRegistryTransfer registry, uint256 tokenId, address resolver) external onlyVault {
        registry.setResolver(tokenId, resolver);
        emit ResolverSet(address(registry), tokenId, resolver);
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
        return id == 0x4e2312e0 || id == 0x01ffc9a7;
    }
}
